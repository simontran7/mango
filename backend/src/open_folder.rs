//! The folder of notes the app has open, and everything done to it: reading
//! and saving notes, moving and trashing files, keeping versions, and taking
//! in changes other programs make.
//!
//! The index is kept up to date one file at a time; only `reconcile` reads
//! the whole folder again, to catch changes the watcher missed.

use std::any::Any;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::folder;
use crate::history::{History, Version};
use crate::index::{Index, Tree};
use crate::relink::{self, Moves};
use crate::state::{Result, hash};
use crate::trashed::InTrash;

/// Starts the error a save returns when the file changed on disk since the
/// app last read or wrote it, so the frontend can offer to keep either version.
pub const CONFLICT: &str = "conflict: ";

const BOM: char = '\u{feff}';

/// The open folder: its index, its version history, and what this app last saw on disk.
pub struct OpenFolder {
    root: PathBuf,
    index: Index,
    /// Hash of each note's content on disk as this app last read or wrote it:
    /// the watcher tells our own saves from other programs' edits with it, and
    /// a save refuses to overwrite a file that changed since.
    known: HashMap<String, u64>,
    /// Earlier text of each note, kept outside the folder.
    history: History,
    /// The last note, file or folder moved to the Trash, so it can be put back.
    last_trashed: Option<Trashed>,
    /// Kept alive while the folder is open; dropping it stops the watching.
    _watcher: Option<Box<dyn Any + Send>>,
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

/// Where a deleted item came from (folder-relative) and the item it now is in the Trash.
struct Trashed {
    path: String,
    item: InTrash,
}

impl OpenFolder {
    /// Opens the folder at `root` (already canonical), with its history under `data_dir`.
    pub fn new(root: PathBuf, data_dir: &Path, watcher: Option<Box<dyn Any + Send>>) -> Self {
        let index = Index::build(&root);
        let history = History::new(data_dir, &root);
        Self { root, index, known: HashMap::new(), history, last_trashed: None, _watcher: watcher }
    }

    /// Returns the folder's absolute path.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Returns what the frontend gets on opening the folder.
    pub fn info(&self) -> FolderInfo {
        FolderInfo { root: self.root.to_string_lossy().into_owned(), tree: self.index.tree() }
    }

    /// Returns what the file tree shows.
    pub fn tree(&self) -> Tree {
        self.index.tree()
    }

    /// Returns each note's title, by path.
    pub fn titles(&self) -> HashMap<String, String> {
        self.index.list().into_iter().map(|n| (n.path, n.title)).collect()
    }

    /// Returns the absolute path of folder-relative `rel`; see `folder::resolve`.
    /// It must also stay inside the folder once symlinks are followed, checked
    /// on its nearest part that exists (a new file's folder, say).
    pub fn resolve(&self, rel: &str) -> Result<PathBuf> {
        let path = folder::resolve(&self.root, rel)?;
        let existing = path.ancestors().find(|p| p.exists()).and_then(|p| p.canonicalize().ok());
        // Both in std's canonical form, which on Windows differs from the root's.
        let root = self.root.canonicalize().ok();
        match (existing, root) {
            (Some(real), Some(root)) if real.starts_with(&root) => Ok(path),
            _ => Err(format!("{rel} leads outside the folder")),
        }
    }

    /// Takes in a note's text just read from disk (see `read_note`), remembering
    /// it for conflict checks, and returns it without a byte order mark.
    pub fn note_read(&mut self, path: &str, raw: String) -> String {
        self.known.insert(path.to_string(), hash(&raw));
        match raw.strip_prefix(BOM) {
            Some(text) => text.to_string(),
            None => raw,
        }
    }

    /// Reads a note under the lock; the command reads outside it (see `commands::notes`).
    #[cfg(test)]
    fn read_note(&mut self, path: &str) -> Result<String> {
        let raw = fs::read_to_string(self.resolve(path)?).map_err(|e| format!("can't read {path}: {e}"))?;
        Ok(self.note_read(path, raw))
    }

    /// Saves a note, first keeping what it held as a version. The file keeps
    /// its line endings and byte order mark. Unless `force`, fails with
    /// `CONFLICT` when the file changed on disk since this app last read or wrote it.
    pub fn write_note(&mut self, path: &str, content: &str, force: bool) -> Result<()> {
        if !folder::is_note(path) {
            return Err(format!("not a note: {path}"));
        }
        let file = self.resolve(path)?;
        let disk = fs::read_to_string(&file).ok();
        if let (Some(disk), Some(&known)) = (&disk, self.known.get(path))
            && hash(disk) != known
            && !force
        {
            return Err(format!("{CONFLICT}{path} changed on disk"));
        }
        let raw = match &disk {
            Some(disk) => same_format(disk, content),
            None => content.to_string(),
        };
        if let Some(old) = &disk
            && *old != raw
            && let Err(e) = self.history.keep(path, old, false)
        {
            eprintln!("warning: can't keep a version of {path}: {e}");
        }
        self.save_note(path, &file, &raw).map_err(|e| format!("can't save {path}: {e}"))
    }

    /// Creates a note titled after its file name and returns its path, `.md`
    /// added when missing. Fails if it already exists.
    pub fn create_note(&mut self, path: &str) -> Result<String> {
        let path = if folder::is_note(path) { path.to_string() } else { format!("{path}.md") };
        let file = self.resolve(&path)?;
        if file.exists() {
            return Err(format!("{path} already exists"));
        }
        let title = folder::file_stem(Path::new(&path));
        self.save_note(&path, &file, &format!("# {title}\n\n")).map_err(|e| format!("can't create {path}: {e}"))?;
        Ok(path)
    }

    /// Creates an empty folder. Fails if it already exists.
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
        let text = fs::read_to_string(self.resolve(path)?).map_err(|e| format!("can't read {path}: {e}"))?;
        self.history.keep(path, &text, true).map_err(|e| format!("can't keep a version of {path}: {e}"))
    }

    /// Moves or renames a note, file or folder from `from` to `to`, then fixes
    /// relative links the move would break: in the notes that link to the
    /// moved files (found by their backlinks), and in the moved notes themselves.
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
        if from_abs.is_dir() && to.starts_with(&format!("{from}/")) {
            return Err("can't move a folder into itself".into());
        }

        let existing = self.file_paths();
        let moved: HashMap<String, String> = existing
            .iter()
            .filter_map(|path| {
                let rest = path.strip_prefix(from)?;
                (rest.is_empty() || rest.starts_with('/')).then(|| (path.clone(), format!("{to}{rest}")))
            })
            .collect();
        // Found before the index changes: the notes whose links may break.
        let mut affected = self.index.linking_to(&moved.keys().cloned().collect());
        affected.extend(moved.keys().filter(|path| folder::is_note(path)).cloned());
        affected.sort();
        affected.dedup();

        create_parent(&to_abs).map_err(|e| format!("can't create the folder for {to}: {e}"))?;
        fs::rename(&from_abs, &to_abs).map_err(|e| format!("can't move {from}: {e}"))?;
        if let Err(e) = self.history.rename(from, to) {
            eprintln!("warning: can't move the history of {from}: {e}");
        }
        self.index.rename(from, to);
        for (old, new) in &moved {
            if let Some(hash) = self.known.remove(old) {
                self.known.insert(new.clone(), hash);
            }
        }
        self.fix_links(&affected, &moved, &existing)
    }

    /// Drops `path`, just moved to the Trash, from the index, and remembers
    /// the `item` it now is there (when known) so the delete can be undone. Returns whether it can.
    pub fn forget_trashed(&mut self, path: &str, item: Option<InTrash>) -> bool {
        let mut change = FolderChange::default();
        self.remove_path(path.to_string(), &mut change);
        self.last_trashed = item.map(|item| Trashed { path: path.to_string(), item });
        self.last_trashed.is_some()
    }

    /// Puts the last deleted item back where it was and returns its path, or
    /// None if there is nothing to undo. It stays undoable until it succeeds.
    pub fn undo_delete(&mut self) -> Result<Option<String>> {
        let Some(Trashed { path, item }) = &self.last_trashed else { return Ok(None) };
        let path = path.clone();
        let original = self.resolve(&path)?;
        if original.exists() {
            return Err(format!("{path} already exists"));
        }
        create_parent(&original).map_err(|e| format!("can't recreate the folder for {path}: {e}"))?;
        item.restore(&original).map_err(|e| format!("can't restore {path}: {e}"))?;
        self.last_trashed = None;
        self.apply_changes(std::slice::from_ref(&original));
        Ok(Some(path))
    }

    /// Links image `picked` from `note`, copying it into an `images/` folder
    /// beside the note unless it's already in this folder. Returns its path
    /// relative to the note.
    pub fn import_image(&mut self, picked: &Path, note: &str) -> Result<String> {
        let note_dir = folder::parent_dir(note);
        // Already inside the folder: link to it where it is instead of copying.
        if let Some(rel) = folder::relative(&self.root, picked) {
            return Ok(folder::relative_from(note_dir, &rel));
        }
        let images = if note_dir.is_empty() { "images".to_string() } else { format!("{note_dir}/images") };
        let dir = self.resolve(&images)?;
        fs::create_dir_all(&dir).map_err(|e| format!("can't create {images}: {e}"))?;
        let name = free_name(&dir, &folder::file_name(picked), "image");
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
            self.save_note(&rel, &file, &String::from_utf8_lossy(bytes))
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

    /// Returns the folder-relative paths of every note, in path order.
    pub fn note_paths(&self) -> Vec<String> {
        self.index.list().into_iter().map(|n| n.path).collect()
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

    /// Reads the whole folder again and returns what changed since the index
    /// was last right: for when the app comes back to the front, in case the
    /// watcher missed something (sleep, a network drive, a sync tool).
    pub fn reconcile(&mut self) -> FolderChange {
        let fresh = Index::build(&self.root);
        let (changed, removed, folders) = self.index.diff(&fresh);
        for path in &removed {
            self.known.remove(path);
        }
        self.index = fresh;
        FolderChange { changed, removed, folders }
    }

    /// Fixes the links in the notes `affected` (by their old paths) after a
    /// move: `moved` maps old paths to new, and `existing` held every file before it.
    fn fix_links(&mut self, affected: &[String], moved: &HashMap<String, String>, existing: &HashSet<String>) -> Result<()> {
        let moves = Moves { moved: &|path| moved.get(path).cloned(), exists: &|path| existing.contains(path) };
        for old in affected {
            let new = moved.get(old).unwrap_or(old);
            let file = self.root.join(new);
            let Ok(content) = fs::read_to_string(&file) else { continue };
            let Some(fixed) = relink::rewrite(&content, old, new, &moves) else { continue };
            // A version from before the rewrite, so the note's own history can undo it.
            if let Err(e) = self.history.keep(new, &content, true) {
                eprintln!("warning: can't keep a version of {new}: {e}");
            }
            self.save_note(new, &file, &fixed).map_err(|e| format!("moved, but can't update links in {new}: {e}"))?;
        }
        Ok(())
    }

    /// Returns the folder-relative paths of every note and asset.
    fn file_paths(&self) -> HashSet<String> {
        self.index.list().into_iter().map(|n| n.path).chain(self.index.assets().iter().cloned()).collect()
    }

    /// Writes a note atomically, noting it as this app's own write, and indexes it.
    fn save_note(&mut self, rel: &str, file: &Path, content: &str) -> io::Result<()> {
        folder::write_atomic(file, content)?;
        self.known.insert(rel.to_string(), hash(content));
        self.index.upsert(rel, content);
        Ok(())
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
                self.index.upsert(&inner, &content);
                change.changed.push(inner);
            }
        }
    }

    /// Indexes a file that appeared or changed.
    fn add_file(&mut self, path: &Path, rel: String, change: &mut FolderChange) {
        if !folder::is_note(&rel) {
            self.index.add_asset(&rel);
            // The tree lists assets too, so it needs a refresh.
            change.folders = true;
            return;
        }
        let Ok(content) = fs::read_to_string(path) else { return };
        let ours = self.known.get(&rel) == Some(&hash(&content));
        let known = self.index.contains(&rel);
        self.index.upsert(&rel, &content);
        if !ours || !known {
            change.changed.push(rel);
        }
    }

    /// Drops a note, file or folder that went from the index.
    fn remove_path(&mut self, rel: String, change: &mut FolderChange) {
        if self.index.remove_folder(&rel) {
            let prefix = format!("{rel}/");
            self.known.retain(|path, _| !path.starts_with(&prefix));
            change.folders = true;
        } else if folder::is_note(&rel) && self.index.contains(&rel) {
            self.index.remove(&rel);
            self.known.remove(&rel);
            change.removed.push(rel);
        } else {
            self.index.remove_asset(&rel);
            change.folders = true;
        }
    }
}

impl FolderChange {
    /// Returns whether nothing changed.
    pub fn is_empty(&self) -> bool {
        self.changed.is_empty() && self.removed.is_empty() && !self.folders
    }
}

/// Returns `content` (from the editor: `\n` line endings, no byte order mark)
/// with the line endings and byte order mark of `disk`, the file it replaces.
fn same_format(disk: &str, content: &str) -> String {
    let mut out = if disk.contains("\r\n") { content.replace("\r\n", "\n").replace('\n', "\r\n") } else { content.to_string() };
    if disk.starts_with(BOM) && !out.starts_with(BOM) {
        out.insert(0, BOM);
    }
    out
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
        (OpenFolder::new(root.canonicalize().unwrap(), &base.join("data"), None), base)
    }

    #[test]
    fn moving_a_note_fixes_links_to_it_and_its_own() {
        let (mut f, base) = open("move", &[("index.md", "[P](p.md)\n"), ("p.md", "# P\n[i](index.md)\n"), ("other.md", "x")]);
        f.move_path("p.md", "life/p.md").unwrap();
        assert_eq!(f.read_note("index.md").unwrap(), "[P](life/p.md)\n");
        assert_eq!(f.read_note("life/p.md").unwrap(), "# P\n[i](../index.md)\n");
        assert_eq!(f.tree().folders, ["life"]);
        assert_eq!(f.note_paths(), ["index.md", "life/p.md", "other.md"]);
        assert!(f.move_path("life", "life/inner").is_err());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn own_saves_are_not_reported_as_outside_changes() {
        let (mut f, base) = open("watch", &[("a.md", "one")]);
        let file = f.resolve("a.md").unwrap();
        f.write_note("a.md", "two", false).unwrap();
        assert!(f.apply_changes(std::slice::from_ref(&file)).is_empty());
        fs::write(&file, "three").unwrap();
        assert_eq!(f.apply_changes(&[file]).changed, ["a.md"]);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_save_over_an_outside_edit_is_a_conflict_unless_forced() {
        let (mut f, base) = open("conflict", &[("a.md", "one")]);
        assert_eq!(f.read_note("a.md").unwrap(), "one");
        fs::write(f.resolve("a.md").unwrap(), "theirs").unwrap();
        assert!(f.write_note("a.md", "mine", false).unwrap_err().starts_with(CONFLICT));
        f.write_note("a.md", "mine", true).unwrap();
        assert_eq!(f.read_note("a.md").unwrap(), "mine");
        f.write_note("a.md", "mine again", false).unwrap();
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn saves_keep_line_endings_and_byte_order_mark() {
        let (mut f, base) = open("format", &[("a.md", "\u{feff}one\r\ntwo\r\n")]);
        assert_eq!(f.read_note("a.md").unwrap(), "one\r\ntwo\r\n");
        f.write_note("a.md", "one\ntwo\nthree\n", false).unwrap();
        assert_eq!(fs::read_to_string(f.resolve("a.md").unwrap()).unwrap(), "\u{feff}one\r\ntwo\r\nthree\r\n");
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn reconcile_finds_what_the_watcher_missed() {
        let (mut f, base) = open("reconcile", &[("a.md", "one"), ("b.md", "two")]);
        fs::write(f.resolve("a.md").unwrap(), "one!").unwrap();
        fs::remove_file(f.resolve("b.md").unwrap()).unwrap();
        let change = f.reconcile();
        assert_eq!((change.changed, change.removed), (vec!["a.md".to_string()], vec!["b.md".to_string()]));
        assert!(f.reconcile().is_empty());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn undoing_a_delete_indexes_what_came_back() {
        let (mut f, base) = open("undo", &[("d/a.md", "# A")]);
        let folder = f.resolve("d").unwrap();
        #[cfg(target_os = "macos")]
        let item = {
            let trash = base.join("trash");
            fs::rename(folder, &trash).unwrap();
            Some(InTrash::at(trash))
        };
        #[cfg(not(target_os = "macos"))]
        let item = crate::trashed::move_to_trash(&folder).unwrap();
        assert!(f.forget_trashed("d", item));
        assert!(f.note_paths().is_empty());
        assert_eq!(f.undo_delete().unwrap().as_deref(), Some("d"));
        assert_eq!(f.note_paths(), ["d/a.md"]);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn an_image_already_in_the_folder_is_linked_from_the_note() {
        let (mut f, base) = open("import", &[("life/a.md", ""), ("images/x.png", "")]);
        let image = f.resolve("images/x.png").unwrap();
        assert_eq!(f.import_image(&image, "life/a.md").unwrap(), "../images/x.png");
        assert_eq!(f.import_image(&image, "a.md").unwrap(), "images/x.png");
        fs::write(base.join("y.png"), "").unwrap();
        assert_eq!(f.import_image(&base.join("y.png"), "life/a.md").unwrap(), "images/y.png");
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

    #[cfg(unix)]
    #[test]
    fn symlinks_out_of_the_folder_are_refused() {
        let (f, base) = open("symlink", &[("a.md", "")]);
        fs::create_dir_all(base.join("outside/sub")).unwrap();
        std::os::unix::fs::symlink(base.join("outside"), f.root().join("out")).unwrap();
        assert!(f.resolve("out/sub").is_err());
        assert!(f.resolve("out/new.md").is_err());
        assert!(f.resolve("new/deeper.md").is_ok());
        assert!(f.resolve("a.md").is_ok());
        fs::remove_dir_all(base).unwrap();
    }
}
