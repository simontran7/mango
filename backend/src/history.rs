//! Version history: earlier text of each note, kept outside the notes folder
//! (so it isn't synced or shown in the tree) to recover from bad edits.
//!
//! A folder's history lives in `<app data>/versions/<hash of the folder path>/`:
//!
//! - `objects/ab/cdef…`: each distinct text once, named by its SHA-256, so
//!   versions that repeat earlier text cost nothing.
//! - `logs/<note path>.jsonl`: one line per version of that note, oldest
//!   first, `{"saved_at":…,"hash":"…"}`.
//!
//! Objects are written atomically (to a temporary file, then renamed) and log
//! lines are appended whole, so a crash can at worst leave a torn last line,
//! which reading skips. Pruning rewrites a log atomically, and objects no log
//! refers to are removed when the folder is opened.

use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::folder;
use crate::state::{hash, legacy_app_dir};

/// The least time between two versions of one note kept by ordinary saves.
const MIN_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// The newest versions of a note, all kept; older ones thin out (see `retained`).
const RECENT_VERSIONS: usize = 20;
/// How long older versions keep one a day; past that, one a week.
const DAILY_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// The most versions kept per note, however they thin out.
const MAX_VERSIONS: usize = 60;
/// Notes larger than this aren't versioned, so one huge note can't fill the disk.
const MAX_TEXT_BYTES: usize = 1 << 20;
const LOG_EXTENSION: &str = ".jsonl";

/// The version history of one open folder.
pub struct History {
    objects_dir: PathBuf,
    logs_dir: PathBuf,
}

/// One kept version of a note, as listed to the frontend.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    /// When it was kept, in milliseconds since the Unix epoch; also its id.
    pub saved_at: u64,
}

/// One line of a note's log.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct LogEntry {
    saved_at: u64,
    /// SHA-256 of the text, in lowercase hex: the name of its object.
    hash: String,
}

impl History {
    /// Creates the history of the folder at `root`, stored under `data_dir`,
    /// and removes objects that no log refers to any more.
    pub fn new(data_dir: &Path, root: &Path) -> Self {
        let dir = history_dir(data_dir, root);
        if !dir.exists() {
            adopt_legacy_history(data_dir, &root.to_string_lossy(), &dir);
        }
        let history = Self { objects_dir: dir.join("objects"), logs_dir: dir.join("logs") };
        if let Err(e) = history.collect_garbage() {
            eprintln!("warning: can't clean up version history: {e}");
        }
        history
    }

    /// Returns the versions of the note at `path`, newest first.
    pub fn versions(&self, path: &str) -> Vec<Version> {
        let mut versions: Vec<Version> = self
            .entries(path)
            .into_iter()
            .filter(|entry| self.object_path(&entry.hash).exists())
            .map(|entry| Version { saved_at: entry.saved_at })
            .collect();
        versions.reverse();
        versions
    }

    /// Returns the text of the note at `path` as it was at `saved_at`.
    pub fn version(&self, path: &str, saved_at: u64) -> io::Result<String> {
        let entry = self
            .entries(path)
            .into_iter()
            .find(|entry| entry.saved_at == saved_at)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no such version"))?;
        fs::read_to_string(self.object_path(&entry.hash))
    }

    /// Keeps `text` as a version of the note at `path`, unless it matches the
    /// newest version, is too large or, when not `forced`, the newest is too recent.
    pub fn keep(&self, path: &str, text: &str, forced: bool) -> io::Result<()> {
        if MAX_TEXT_BYTES < text.len() {
            return Ok(());
        }
        let now = now_millis();
        let hash = sha256_hex(text);
        let entries = self.entries(path);
        if let Some(newest) = entries.last() {
            let age = Duration::from_millis(now.saturating_sub(newest.saved_at));
            if newest.hash == hash || (!forced && age < MIN_INTERVAL) {
                return Ok(());
            }
            // Two versions in one millisecond would share an id.
            if now <= newest.saved_at {
                return Ok(());
            }
        }
        self.write_object(&hash, text)?;
        self.append_entry(path, &LogEntry { saved_at: now, hash })?;
        if RECENT_VERSIONS < entries.len() + 1 {
            self.prune(path, now)?;
        }
        Ok(())
    }

    /// Moves the history of a note or folder along with it. A deleted note
    /// keeps its history (so undoing the delete brings it back), so history
    /// already at `to` is a deleted note's, and the moved one replaces it.
    pub fn rename(&self, from: &str, to: &str) -> io::Result<()> {
        // On a case-insensitive disk, a case-only rename's `to` is `from` itself.
        let same = from.to_lowercase() == to.to_lowercase();
        // A note's log is a file beside its path; a folder's logs are a directory.
        for (from_log, to_log) in [(self.log_path(from), self.log_path(to)), (self.logs_dir.join(from), self.logs_dir.join(to))] {
            if from_log.exists() {
                if !same {
                    match fs::symlink_metadata(&to_log) {
                        Ok(meta) if meta.is_dir() => fs::remove_dir_all(&to_log)?,
                        Ok(_) => fs::remove_file(&to_log)?,
                        Err(_) => {}
                    }
                }
                if let Some(parent) = to_log.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::rename(from_log, to_log)?;
            }
        }
        Ok(())
    }

    fn object_path(&self, hash: &str) -> PathBuf {
        assert!(is_sha256_hex(hash), "bad object hash {hash:?}");
        self.objects_dir.join(&hash[..2]).join(&hash[2..])
    }

    fn log_path(&self, path: &str) -> PathBuf {
        self.logs_dir.join(format!("{path}{LOG_EXTENSION}"))
    }

    /// Returns the readable entries of the note's log, oldest first; a torn or
    /// otherwise unreadable line is skipped.
    fn entries(&self, path: &str) -> Vec<LogEntry> {
        fs::read_to_string(self.log_path(path)).map(|log| parse_log(&log)).unwrap_or_default()
    }

    /// Writes `text` as the object named `hash`, unless it already exists.
    fn write_object(&self, hash: &str, text: &str) -> io::Result<()> {
        let object_path = self.object_path(hash);
        if object_path.exists() {
            return Ok(());
        }
        folder::write_atomic(&object_path, text)
    }

    /// Appends `entry` to the note's log as one whole line.
    fn append_entry(&self, path: &str, entry: &LogEntry) -> io::Result<()> {
        let log_path = self.log_path(path);
        if let Some(parent) = log_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut line = serde_json::to_string(entry).map_err(io::Error::other)?;
        line.push('\n');
        let mut log = fs::OpenOptions::new().create(true).append(true).open(log_path)?;
        log.write_all(line.as_bytes())?;
        log.sync_data()
    }

    /// Rewrites the note's log with only the entries `retained` keeps.
    fn prune(&self, path: &str, now: u64) -> io::Result<()> {
        let entries = self.entries(path);
        let kept = retained(&entries, now);
        if kept.len() == entries.len() {
            return Ok(());
        }
        let log: String = kept
            .iter()
            .map(|entry| serde_json::to_string(entry).map(|line| line + "\n"))
            .collect::<serde_json::Result<_>>()
            .map_err(io::Error::other)?;
        folder::write_atomic(&self.log_path(path), &log)
    }

    /// Removes objects that no log refers to.
    fn collect_garbage(&self) -> io::Result<()> {
        if !self.objects_dir.exists() {
            return Ok(());
        }
        let mut referenced = HashSet::new();
        for log_path in files_under(&self.logs_dir)? {
            referenced.extend(parse_log(&fs::read_to_string(log_path)?).into_iter().map(|entry| entry.hash));
        }
        for object_path in files_under(&self.objects_dir)? {
            let shard = object_path.parent().and_then(Path::file_name).and_then(|n| n.to_str()).unwrap_or_default();
            let rest = object_path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            if !referenced.contains(&format!("{shard}{rest}")) {
                fs::remove_file(object_path)?;
            }
        }
        Ok(())
    }
}

/// Returns the entries of a log (oldest first) worth keeping: the newest
/// `RECENT_VERSIONS`, then the newest of each day for `DAILY_FOR`, then the
/// newest of each week, at most `MAX_VERSIONS` in all.
fn retained(entries: &[LogEntry], now: u64) -> Vec<LogEntry> {
    const DAY_MS: u64 = 24 * 60 * 60 * 1000;
    let daily_for = DAILY_FOR.as_millis() as u64;
    let mut kept = Vec::new();
    let mut last_bucket = None;
    for (rank, entry) in entries.iter().rev().enumerate() {
        let age = now.saturating_sub(entry.saved_at);
        let bucket = if age < daily_for { (0, entry.saved_at / DAY_MS) } else { (1, entry.saved_at / (7 * DAY_MS)) };
        if rank < RECENT_VERSIONS {
            kept.push(entry.clone());
        } else if last_bucket != Some(bucket) {
            kept.push(entry.clone());
            last_bucket = Some(bucket);
        }
    }
    kept.truncate(MAX_VERSIONS);
    kept.reverse();
    kept
}

/// Returns the well-formed entries of a log, skipping torn or corrupt lines.
fn parse_log(log: &str) -> Vec<LogEntry> {
    log.lines()
        .filter_map(|line| serde_json::from_str::<LogEntry>(line).ok())
        .filter(|entry| is_sha256_hex(&entry.hash))
        .collect()
}

fn is_sha256_hex(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Returns every file under `dir`, at any depth; none if `dir` doesn't exist.
fn files_under(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        for entry in entries {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                pending.push(entry.path());
            } else {
                files.push(entry.path());
            }
        }
    }
    Ok(files)
}

/// Moves this folder's history to `dir` from where older builds kept it: named
/// with std's hasher, in this app's data folder or the one from before the rename.
fn adopt_legacy_history(data_dir: &Path, root: &str, dir: &Path) {
    let key = format!("{:016x}", hash(root));
    let found = [data_dir.to_path_buf(), legacy_app_dir(data_dir)]
        .into_iter()
        .map(|d| d.join("versions").join(&key))
        .find(|d| d.is_dir());
    if let Some(old) = found {
        let moved = dir.parent().map_or(Ok(()), fs::create_dir_all).and_then(|()| fs::rename(&old, dir));
        if let Err(e) = moved {
            eprintln!("warning: can't move version history from {old:?}: {e}");
        }
    }
}

/// Returns where the history of the folder at `root` is kept under `data_dir`.
fn history_dir(data_dir: &Path, root: &Path) -> PathBuf {
    // SHA-256, not std's hasher, whose output may change between Rust releases.
    data_dir.join("versions").join(&sha256_hex(&root.to_string_lossy())[..16])
}

/// Moves the history of the folder at `from` to the folder at `to`, which has
/// none yet, when the folder itself moved there.
pub fn move_history(data_dir: &Path, from: &Path, to: &Path) -> io::Result<()> {
    // Opening the old history first adopts one an older build kept elsewhere.
    drop(History::new(data_dir, from));
    let (old, new) = (history_dir(data_dir, from), history_dir(data_dir, to));
    if old.is_dir() && !new.exists() {
        fs::rename(old, new)?;
    }
    Ok(())
}

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn now_millis() -> u64 {
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    u64::try_from(since_epoch.as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Creates a history in a fresh temporary directory, named after the test.
    fn history(test: &str) -> (History, PathBuf) {
        let data_dir = std::env::temp_dir().join(format!("notes-history-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data_dir);
        (History::new(&data_dir, Path::new("/notes")), data_dir)
    }

    fn pause() {
        std::thread::sleep(Duration::from_millis(2));
    }

    #[test]
    fn history_follows_a_moved_folder() {
        let data_dir = std::env::temp_dir().join(format!("notes-history-moved-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data_dir);
        History::new(&data_dir, Path::new("/old")).keep("a.md", "one", true).unwrap();
        move_history(&data_dir, Path::new("/old"), Path::new("/new")).unwrap();
        assert_eq!(History::new(&data_dir, Path::new("/new")).versions("a.md").len(), 1);
        let _ = fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn keeps_skips_and_lists_versions() {
        let (history, data_dir) = history("keeps");
        history.keep("a.md", "one", false).unwrap();
        // Too soon after the last version: skipped unless forced.
        history.keep("a.md", "two", false).unwrap();
        assert_eq!(history.versions("a.md").len(), 1);
        // The same text as the newest version is never kept twice.
        pause();
        history.keep("a.md", "one", true).unwrap();
        assert_eq!(history.versions("a.md").len(), 1);

        pause();
        history.keep("a.md", "two", true).unwrap();
        let versions = history.versions("a.md");
        assert_eq!(versions.len(), 2);
        assert!(versions[1].saved_at < versions[0].saved_at);
        assert_eq!(history.version("a.md", versions[0].saved_at).unwrap(), "two");
        assert_eq!(history.version("a.md", versions[1].saved_at).unwrap(), "one");
        fs::remove_dir_all(data_dir).unwrap();
    }

    #[test]
    fn stores_repeated_text_once() {
        let (history, data_dir) = history("dedupes");
        for text in ["one", "two", "one", "two"] {
            pause();
            history.keep("a.md", text, true).unwrap();
        }
        assert_eq!(history.versions("a.md").len(), 4);
        assert_eq!(files_under(&history.objects_dir).unwrap().len(), 2);
        fs::remove_dir_all(data_dir).unwrap();
    }

    #[test]
    fn skips_a_torn_last_line() {
        let (history, data_dir) = history("torn");
        history.keep("a.md", "one", true).unwrap();
        let mut log = fs::OpenOptions::new().append(true).open(history.log_path("a.md")).unwrap();
        log.write_all(b"{\"saved_at\":12").unwrap();
        assert_eq!(history.versions("a.md").len(), 1);
        fs::remove_dir_all(data_dir).unwrap();
    }

    #[test]
    fn moves_history_with_notes_and_folders() {
        let (history, data_dir) = history("renames");
        history.keep("a.md", "one", true).unwrap();
        history.keep("dir/b.md", "two", true).unwrap();

        history.rename("a.md", "c.md").unwrap();
        assert!(history.versions("a.md").is_empty());
        assert_eq!(history.versions("c.md").len(), 1);

        history.rename("dir", "moved").unwrap();
        assert_eq!(history.versions("moved/b.md").len(), 1);
        fs::remove_dir_all(data_dir).unwrap();
    }

    #[test]
    fn a_moved_folder_replaces_a_deleted_folders_history() {
        let (history, data_dir) = history("replaces");
        history.keep("x/old.md", "deleted note", true).unwrap();
        history.keep("y/new.md", "kept note", true).unwrap();

        history.rename("y", "x").unwrap();
        assert!(history.versions("x/old.md").is_empty());
        assert_eq!(history.versions("x/new.md").len(), 1);
        fs::remove_dir_all(data_dir).unwrap();
    }

    #[test]
    fn adopts_history_kept_under_the_old_name_and_identifier() {
        let base = std::env::temp_dir().join(format!("notes-history-legacy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let old_dir = base.join("app.notes.desktop");
        let legacy = History {
            objects_dir: old_dir.join("versions").join(format!("{:016x}", hash("/notes"))).join("objects"),
            logs_dir: old_dir.join("versions").join(format!("{:016x}", hash("/notes"))).join("logs"),
        };
        legacy.keep("a.md", "kept before the rename", true).unwrap();

        let history = History::new(&base.join("app.mango.desktop"), Path::new("/notes"));
        let versions = history.versions("a.md");
        assert_eq!(versions.len(), 1);
        assert_eq!(history.version("a.md", versions[0].saved_at).unwrap(), "kept before the rename");
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn prunes_old_versions_and_their_objects() {
        let (history, data_dir) = history("prunes");
        for i in 0..RECENT_VERSIONS + 3 {
            pause();
            history.keep("a.md", &i.to_string(), true).unwrap();
        }
        // All from one day: the recent ones, and the newest of the rest.
        let versions = history.versions("a.md");
        assert_eq!(versions.len(), RECENT_VERSIONS + 1);
        assert_eq!(history.version("a.md", versions[0].saved_at).unwrap(), (RECENT_VERSIONS + 2).to_string());

        // Reopening removes the objects of pruned versions.
        let reopened = History::new(&data_dir, Path::new("/notes"));
        assert_eq!(files_under(&reopened.objects_dir).unwrap().len(), RECENT_VERSIONS + 1);
        fs::remove_dir_all(data_dir).unwrap();
    }

    #[test]
    fn older_versions_thin_to_one_a_day_then_one_a_week() {
        const DAY: u64 = 24 * 60 * 60 * 1000;
        let now = 400 * DAY;
        let entry = |saved_at| LogEntry { saved_at, hash: "0".repeat(64) };
        // Four a day for 100 days, oldest first.
        let entries: Vec<LogEntry> = (0..400).map(|i| entry(now - (400 - i) * DAY / 4)).collect();
        let kept = retained(&entries, now);
        assert_eq!(kept.last(), entries.last());
        assert!(kept.len() <= MAX_VERSIONS);
        let older = &kept[..kept.len() - RECENT_VERSIONS];
        let days: HashSet<u64> = older.iter().filter(|e| now - e.saved_at < 30 * DAY).map(|e| e.saved_at / DAY).collect();
        assert_eq!(days.len(), older.iter().filter(|e| now - e.saved_at < 30 * DAY).count());
    }

    #[test]
    fn skips_huge_notes() {
        let (history, data_dir) = history("huge");
        history.keep("a.md", &"x".repeat(MAX_TEXT_BYTES + 1), true).unwrap();
        assert!(history.versions("a.md").is_empty());
        let _ = fs::remove_dir_all(data_dir);
    }
}
