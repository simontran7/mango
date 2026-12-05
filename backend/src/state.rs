//! The open folder and the state every command works on.

use std::collections::HashMap;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use notify::RecommendedWatcher;
use serde::Serialize;
use tauri::State;

use crate::history::History;
use crate::index::{Index, Tree};

pub type Result<T> = std::result::Result<T, String>;

pub struct OpenFolder {
    pub root: PathBuf,
    pub index: Index,
    /// Hash of the last content this app wrote to each note, so the watcher
    /// can tell our own saves from edits made by other programs.
    pub written: HashMap<String, u64>,
    pub _watcher: Option<RecommendedWatcher>,
    /// Earlier text of each note, kept outside the folder.
    pub history: History,
    /// The last note, file or folder moved to the Trash, so it can be put back.
    pub last_trashed: Option<Trashed>,
}

/// Where a deleted item came from (folder-relative) and where it now sits in the Trash.
pub struct Trashed {
    pub path: String,
    pub in_trash: PathBuf,
}

#[derive(Default)]
pub struct AppState(pub Mutex<Option<OpenFolder>>);

#[derive(Serialize)]
pub struct FolderInfo {
    pub root: String,
    #[serde(flatten)]
    pub tree: Tree,
}

impl OpenFolder {
    pub fn info(&self) -> FolderInfo {
        FolderInfo { root: self.root.to_string_lossy().into_owned(), tree: self.index.tree() }
    }
}

/// The app's own folder (config or data) under the identifier it had before
/// it was renamed, so what was kept there can be carried over.
pub fn legacy_app_dir(dir: &Path) -> PathBuf {
    dir.with_file_name("app.notes.desktop")
}

pub fn hash(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

/// Runs `f` on the open folder; an error if none is open.
pub fn with_open<T>(state: &State<AppState>, f: impl FnOnce(&mut OpenFolder) -> Result<T>) -> Result<T> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    let open = guard.as_mut().ok_or("no folder is open")?;
    f(open)
}
