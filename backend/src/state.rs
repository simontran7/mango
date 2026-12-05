//! The app's shared state: the open folder, if any, behind a lock.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::open_folder::OpenFolder;

pub type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
pub struct AppState(Mutex<Option<OpenFolder>>);

impl AppState {
    /// Makes `folder` the open one and returns the folder it replaces. Drop
    /// that only after this returns: its watcher thread may be waiting on the lock.
    pub fn replace(&self, folder: OpenFolder) -> Result<Option<OpenFolder>> {
        Ok(self.0.lock().map_err(|e| e.to_string())?.replace(folder))
    }

    pub fn is_open(&self) -> Result<bool> {
        Ok(self.0.lock().map_err(|e| e.to_string())?.is_some())
    }

    /// Runs `f` on the open folder; an error if none is open.
    pub fn with_open<T>(&self, f: impl FnOnce(&mut OpenFolder) -> Result<T>) -> Result<T> {
        let mut guard = self.0.lock().map_err(|e| e.to_string())?;
        f(guard.as_mut().ok_or("no folder is open")?)
    }
}

/// Returns the app's own folder (config or data) under the identifier it had
/// before it was renamed, so what was kept there can be carried over.
pub fn legacy_app_dir(dir: &Path) -> PathBuf {
    dir.with_file_name("app.notes.desktop")
}

/// Returns a quick, non-cryptographic hash of `text`.
pub fn hash(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}
