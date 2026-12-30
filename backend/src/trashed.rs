//! Moving files to the Trash (the Recycle Bin on Windows) and putting them back.

use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;

use crate::state::Result;

/// Something moved to the Trash, by where it now sits there.
#[cfg(target_os = "macos")]
pub struct InTrash(PathBuf);

/// Something moved to the Trash, as the Trash lists it.
#[cfg(not(target_os = "macos"))]
pub struct InTrash(trash::TrashItem);

/// Moves `path` to the Trash and returns the item there; None if the Trash
/// can't say which one it is, so that it can't be put back.
#[cfg(target_os = "macos")]
pub fn move_to_trash(path: &Path) -> Result<Option<InTrash>> {
    crate::macos::move_to_trash(path).map(|landed| Some(InTrash(landed)))
}

/// Moves `path` to the Trash and returns the item there; None if the Trash
/// can't say which one it is, so that it can't be put back.
#[cfg(not(target_os = "macos"))]
pub fn move_to_trash(path: &Path) -> Result<Option<InTrash>> {
    // The Trash lists items by their real path, which is gone after the move.
    let real = path.parent().zip(path.file_name()).and_then(|(dir, name)| Some(dunce::canonicalize(dir).ok()?.join(name)));
    trash::delete(path).map_err(|e| e.to_string())?;
    // It's deleted by now: a Trash that can't be read only means no undo.
    let items = trash::os_limited::list().unwrap_or_default();
    let newest = items.into_iter().filter(|item| Some(item.original_path()) == real).max_by_key(|item| item.time_deleted);
    Ok(newest.map(InTrash))
}

impl InTrash {
    /// Moves the item back to `original`, where it was.
    #[cfg(target_os = "macos")]
    pub fn restore(&self, original: &Path) -> Result<()> {
        if !self.0.exists() {
            return Err("it's no longer in the Trash".into());
        }
        std::fs::rename(&self.0, original).map_err(|e| e.to_string())
    }

    /// Moves the item back to `original`, where it was.
    #[cfg(not(target_os = "macos"))]
    pub fn restore(&self, original: &Path) -> Result<()> {
        trash::os_limited::restore_all([self.0.clone()]).map_err(|e| e.to_string())?;
        // Windows reports success even when it skipped the item.
        if original.exists() { Ok(()) } else { Err("it's no longer in the Trash".into()) }
    }

    /// Stands in for an item in the Trash, so that tests leave the real one alone.
    #[cfg(all(test, target_os = "macos"))]
    pub fn at(path: PathBuf) -> Self {
        Self(path)
    }
}
