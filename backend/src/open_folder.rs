//! The folder of notes the app has open, and everything done to it: reading
//! and saving notes, moving and trashing files, keeping versions, and taking
//! in changes other programs make.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use notify::RecommendedWatcher;
use serde::Serialize;

use crate::folder;
use crate::history::{History, Version};
use crate::index::{Index, Tree};
use crate::relink;
use crate::state::{hash, Result};

/// The open folder: its index, its version history, and what this app wrote.
pub struct OpenFolder {
    root: PathBuf,
    index: Index,
    /// Hash of the last content this app wrote to each note, so the watcher
    /// can tell our own saves from edits made by other programs.
    written: HashMap<String, u64>,
    /// Earlier text of each note, kept outside the folder.
    history: History,
    /// The last note, file or folder moved to the Trash, so it can be put back.
    last_trashed: Option<Trashed>,
    /// Kept alive while the folder is open; dropping it stops the watching.
    _watcher: Option<RecommendedWatcher>,
}

/// What the frontend gets on opening a folder: its root and its tree.
#[derive(Serialize)]
pub struct FolderInfo {
    pub root: String,
    #[serde(flatten)]
    pub tree: Tree,
}

/// What changed on disk without this app's doing, as told to the frontend.
#[derive(Serialize, Clone, Default)]
pub struct FolderChange {
    /// Notes changed or created by another program.
    pub changed: Vec<String>,
    pub removed: Vec<String>,
    /// Folders or non-note files appeared or disappeared.
    pub folders: bool,
}

/// Where a deleted item came from (folder-relative) and where it now sits in the Trash.
struct Trashed {
    path: String,
    in_trash: PathBuf,
}

impl OpenFolder {
    /// Opens the folder at `root` (already canonical), with its history under `data_dir`.
    pub fn new(root: PathBuf, data_dir: &Path, watcher: Option<RecommendedWatcher>) -> Self {
        let index = Index::build(&root);
        let history = History::new(data_dir, &root);
        Self { root, index, written: HashMap::new(), history, last_trashed: None, _watcher: watcher }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn info(&self) -> FolderInfo {
        FolderInfo { root: self.root.to_string_lossy().into_owned(), tree: self.index.tree() }
    }

    pub fn tree(&self) -> Tree {
        self.index.tree()
    }

    /// Returns each note's title, by path.
    pub fn titles(&self) -> HashMap<String, String> {
        self.index.list().into_iter().map(|n| (n.path, n.title)).collect()
    }

    /// Returns the absolute path of folder-relative `rel`; see `folder::resolve`.
    pub fn resolve(&self, rel: &str) -> Result<PathBuf> {
        folder::resolve(&self.root, rel)
    }

    pub fn read_note(&self, path: &str) -> Result<String> {
        fs::read_to_string(self.resolve(path)?).map_err(|e| format!("can't read {path}: {e}"))
    }

    /// Saves a note, first keeping what it held as a version.
    pub fn write_note(&mut self, path: &str, content: String) -> Result<()> {
        if !folder::is_note(path) {
            return Err(format!("not a note: {path}"));
        }
        let file = self.resolve(path)?;
        if let Ok(old) = fs::read_to_string(&file)
            && old != content
            && let Err(e) = self.history.keep(path, &old, false)
        {
            eprintln!("warning: can't keep a version of {path}: {e}");
        }
        self.save_note(path, &file, content).map_err(|e| format!("can't save {path}: {e}"))
    }

    /// Creates a note titled after its file name and returns its path, `.md`
    /// added when missing. Fails if it already exists.
    pub fn create_note(&mut self, path: &str) -> Result<String> {
        let path = if folder::is_note(path) { path.to_string() } else { format!("{path}.md") };
        let file = self.resolve(&path)?;
        if file.exists() {
            return Err(format!("{path} already exists"));
        }
        let title = Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        self.save_note(&path, &file, format!("# {title}\n\n")).map_err(|e| format!("can't create {path}: {e}"))?;
        Ok(path)
    }

    pub fn create_folder(&mut self, path: &str) -> Result<()> {
        let dir = self.resolve(path)?;
        if dir.exists() {
            return Err(format!("{path} already exists"));
        }
        fs::create_dir_all(&dir).map_err(|e| format!("can't create {path}: {e}"))?;
        self.index.add_folder(path);
        Ok(())
    }

    /// Returns the kept versions of the note at `path`, newest first.
    pub fn versions(&self, path: &str) -> Result<Vec<Version>> {
        self.resolve(path)?;
        Ok(self.history.versions(path))
    }

    /// Returns the text of the note at `path` as it was at `saved_at`.
    pub fn version(&self, path: &str, saved_at: u64) -> Result<String> {
        self.resolve(path)?;
        self.history.version(path, saved_at).map_err(|e| format!("can't read that version of {path}: {e}"))
    }

    /// Keeps the note at `path` as it is on disk now, however recent the last
    /// version, so that restoring an older one can itself be undone.
    pub fn keep_version(&self, path: &str) -> Result<()> {
        let text = self.read_note(path)?;
        self.history.keep(path, &text, true).map_err(|e| format!("can't keep a version of {path}: {e}"))
    }

    /// Moves or renames a note, file or folder from `from` to `to`, then fixes
    /// relative links the move would break: links to the moved files, and a
    /// moved note's own links.
    pub fn move_path(&mut self, from: &str, to: &str) -> Result<()> {
        let from_abs = self.resolve(from)?;
        let to_abs = self.resolve(to)?;
        if from == to {
            return Ok(());
        }
        if !from_abs.exists() {
            return Err(format!("{from} no longer exists"));
        }
        // A case-only rename (a.md to A.md) is the same file on macOS.
        if to_abs.exists() && from.to_lowercase() != to.to_lowercase() {
            return Err(format!("{to} already exists"));
        }
        let is_dir = from_abs.is_dir();
        let prefix = format!("{from}/");
        if is_dir && to.starts_with(&prefix) {
            return Err("can't move a folder into itself".into());
        }

        // Every file that moves, old path to new, and what existed before.
        let notes: Vec<String> = self.index.list().into_iter().map(|n| n.path).collect();
        let mut known: HashSet<String> = notes.iter().cloned().collect();
        known.extend(self.index.assets().iter().cloned());
        let moved: HashMap<String, String> = known
            .iter()
            .filter_map(|p| {
                if is_dir {
                    p.strip_prefix(&prefix).map(|rest| (p.clone(), format!("{to}/{rest}")))
                } else {
                    (p == from).then(|| (p.clone(), to.to_string()))
                }
            })
            .collect();

        create_parent(&to_abs).map_err(|e| format!("can't create the folder for {to}: {e}"))?;
        fs::rename(&from_abs, &to_abs).map_err(|e| format!("can't move {from}: {e}"))?;
        if let Err(e) = self.history.rename(from, to) {
            eprintln!("warning: can't move the history of {from}: {e}");
        }

        let lookup = |p: &str| moved.get(p).cloned();
        let exists = |p: &str| known.contains(p);
        for old in &notes {
            let new = moved.get(old).unwrap_or(old);
            let file = self.root.join(new);
            let Ok(content) = fs::read_to_string(&file) else { continue };
            if let Some(fixed) = relink::rewrite(&content, old, new, &lookup, &exists) {
                self.written.insert(new.clone(), hash(&fixed));
                folder::write_atomic(&file, &fixed).map_err(|e| format!("moved, but can't update links in {new}: {e}"))?;
            }
        }
        self.reindex();
        Ok(())
    }

    /// Drops `path`, just moved to the Trash, from the index, and remembers
    /// where it went (when known) so the delete can be undone. Returns whether it can.
    pub fn forget_trashed(&mut self, path: &str, in_trash: Option<PathBuf>) -> bool {
        if !self.index.remove_folder(path) {
            self.index.remove(path);
            self.index.remove_asset(path);
            self.written.remove(path);
        }
        self.last_trashed = in_trash.map(|in_trash| Trashed { path: path.to_string(), in_trash });
        self.last_trashed.is_some()
    }

    /// Puts the last deleted item back where it was and returns its path, or
    /// None if there is nothing to undo. It stays undoable until it succeeds.
    pub fn undo_delete(&mut self) -> Result<Option<String>> {
        let Some(Trashed { path, in_trash }) = &self.last_trashed else { return Ok(None) };
        let path = path.clone();
        let original = self.resolve(&path)?;
        if original.exists() {
            return Err(format!("{path} already exists"));
        }
        if !in_trash.exists() {
            return Err(format!("{path} is no longer in the Trash"));
        }
        create_parent(&original).map_err(|e| format!("can't recreate the folder for {path}: {e}"))?;
        fs::rename(in_trash, &original).map_err(|e| format!("can't restore {path}: {e}"))?;
        self.last_trashed = None;
        self.reindex();
        Ok(Some(path))
    }

    /// Links image `picked` from `note`, copying it into an `images/` folder
    /// beside the note unless it's already in this folder. Returns its path
    /// relative to the note.
    pub fn import_image(&mut self, picked: &Path, note: &str) -> Result<String> {
        let note_dir = folder::parent_dir(note);
        // Already inside the folder: link to it where it is instead of copying.
        if let Some(rel) = folder::relative(&self.root, picked) {
            return Ok(match rel.strip_prefix(&format!("{note_dir}/")) {
                Some(from_note) if !note_dir.is_empty() => from_note.to_string(),
                _ => rel,
            });
        }
        let images = if note_dir.is_empty() { "images".to_string() } else { format!("{note_dir}/images") };
        let dir = self.resolve(&images)?;
        fs::create_dir_all(&dir).map_err(|e| format!("can't create {images}: {e}"))?;
        let picked_name = picked.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let name = free_name(&dir, &picked_name, "image");
        fs::copy(picked, dir.join(&name)).map_err(|e| format!("can't copy the image: {e}"))?;
        self.index.add_folder(&images);
        self.index.add_asset(&format!("{images}/{name}"));
        Ok(format!("images/{name}"))
    }

    /// Saves `bytes` (a dropped or pasted file) into folder `dir` ("" for the
    /// root) as `name`, or a free variant of it (name-2.pdf, …). Returns its path.
    pub fn save_file(&mut self, dir: &str, name: &str, bytes: &[u8]) -> Result<String> {
        let dir_abs = if dir.is_empty() { self.root.clone() } else { self.resolve(dir)? };
        fs::create_dir_all(&dir_abs).map_err(|e| format!("can't create {dir}: {e}"))?;
        let name = free_name(&dir_abs, name, "file");
        let rel = if dir.is_empty() { name.clone() } else { format!("{dir}/{name}") };
        let file = dir_abs.join(&name);
        let saved = if folder::is_note(&rel) {
            self.save_note(&rel, &file, String::from_utf8_lossy(bytes).into_owned())
        } else {
            fs::write(&file, bytes).map(|()| self.index.add_asset(&rel))
        };
        saved.map_err(|e| format!("can't save {name}: {e}"))?;
        if !dir.is_empty() {
            self.index.add_folder(dir);
        }
        Ok(rel)
    }

    /// Returns the folder-relative path of an asset a note refers to; see `Index::resolve_asset`.
    pub fn resolve_asset(&self, target: &str, from: &str) -> Option<String> {
        self.index.resolve_asset(target, from)
    }

    /// Takes in changes to `paths` made on disk and returns those that didn't
    /// come from this app.
    pub fn apply_changes(&mut self, paths: &[PathBuf]) -> FolderChange {
        let mut change = FolderChange::default();
        for path in paths {
            let Some(rel) = folder::relative(&self.root, path) else { continue };
            if folder::is_ignored(&rel) || rel.ends_with(".tmp") {
                continue;
            }
            if path.is_dir() {
                self.add_dir(path, &rel, &mut change);
            } else if path.is_file() {
                self.add_file(path, rel, &mut change);
            } else if !path.exists() {
                self.remove_path(rel, &mut change);
            }
        }
        change
    }

    /// Writes a note atomically, noting it as this app's own write, and indexes it.
    fn save_note(&mut self, rel: &str, file: &Path, content: String) -> io::Result<()> {
        self.written.insert(rel.to_string(), hash(&content));
        folder::write_atomic(file, &content)?;
        self.index.upsert(rel, content);
        Ok(())
    }

    fn reindex(&mut self) {
        self.index = Index::build(&self.root);
    }

    /// Indexes a folder that appeared. One moved in whole (restored from the
    /// Trash, dragged from Finder) raises one event for itself, none for what's inside.
    fn add_dir(&mut self, path: &Path, rel: &str, change: &mut FolderChange) {
        self.index.add_folder(rel);
        change.folders = true;
        let (files, dirs) = folder::scan(path);
        for dir in dirs {
            self.index.add_folder(&format!("{rel}/{dir}"));
        }
        for file in files {
            let inner = format!("{rel}/{file}");
            if !folder::is_note(&inner) {
                self.index.add_asset(&inner);
            } else if let Ok(content) = fs::read_to_string(path.join(&file)) {
                self.index.upsert(&inner, content);
                change.changed.push(inner);
            }
        }
    }

    fn add_file(&mut self, path: &Path, rel: String, change: &mut FolderChange) {
        if !folder::is_note(&rel) {
            self.index.add_asset(&rel);
            // The tree lists assets too, so it needs a refresh.
            change.folders = true;
            return;
        }
        let Ok(content) = fs::read_to_string(path) else { return };
        let ours = self.written.get(&rel) == Some(&hash(&content));
        let known = self.index.contains(&rel);
        self.index.upsert(&rel, content);
        if !ours || !known {
            change.changed.push(rel);
        }
    }

    fn remove_path(&mut self, rel: String, change: &mut FolderChange) {
        if self.index.remove_folder(&rel) {
            change.folders = true;
        } else if folder::is_note(&rel) && self.index.contains(&rel) {
            self.index.remove(&rel);
            self.written.remove(&rel);
            change.removed.push(rel);
        } else {
            self.index.remove_asset(&rel);
            change.folders = true;
        }
    }
}

impl FolderChange {
    pub fn is_empty(&self) -> bool {
        self.changed.is_empty() && self.removed.is_empty() && !self.folders
    }
}

/// Creates the folder `path` goes in, if missing.
fn create_parent(path: &Path) -> io::Result<()> {
    path.parent().map_or(Ok(()), fs::create_dir_all)
}

/// Returns `name`, or the first variant of it free in `dir`: name.png,
/// name-2.png, … A name with no stem gets `default_stem`.
fn free_name(dir: &Path, name: &str, default_stem: &str) -> String {
    let file = Path::new(name);
    let stem = file.file_stem().map_or_else(|| default_stem.into(), |s| s.to_string_lossy().into_owned());
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut name = format!("{stem}{ext}");
    let mut n = 2;
    while dir.join(&name).exists() {
        name = format!("{stem}-{n}{ext}");
        n += 1;
    }
    name
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Opens a fresh folder holding `files`, with its history beside it.
    fn open(test: &str, files: &[(&str, &str)]) -> (OpenFolder, PathBuf) {
        let base = std::env::temp_dir().join(format!("notes-open-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("notes");
        for (path, content) in files {
            folder::write_atomic(&root.join(path), content).unwrap();
        }
        (OpenFolder::new(root, &base.join("data"), None), base)
    }

    #[test]
    fn moving_a_note_fixes_links_to_it() {
        let (mut f, base) = open("move", &[("index.md", "[P](p.md)\n"), ("p.md", "# P\n")]);
        f.move_path("p.md", "life/p.md").unwrap();
        assert_eq!(f.read_note("index.md").unwrap(), "[P](life/p.md)\n");
        assert_eq!(f.tree().folders, ["life"]);
        assert!(f.move_path("life", "life/inner").is_err());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn own_saves_are_not_reported_as_outside_changes() {
        let (mut f, base) = open("watch", &[("a.md", "one")]);
        let file = f.resolve("a.md").unwrap();
        f.write_note("a.md", "two".into()).unwrap();
        assert!(f.apply_changes(std::slice::from_ref(&file)).is_empty());
        fs::write(&file, "three").unwrap();
        assert_eq!(f.apply_changes(&[file]).changed, ["a.md"]);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn saved_files_get_free_names() {
        let (mut f, base) = open("save", &[("doc.pdf", "")]);
        assert_eq!(f.save_file("", "doc.pdf", b"x").unwrap(), "doc-2.pdf");
        assert_eq!(f.save_file("sub", "n.md", b"# N").unwrap(), "sub/n.md");
        assert_eq!(f.titles()["sub/n.md"], "N");
        fs::remove_dir_all(base).unwrap();
    }
}
