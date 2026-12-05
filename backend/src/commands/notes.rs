//! Notes and folders: reading, saving, creating, and their kept versions.

use tauri::State;

use crate::history::Version;
use crate::state::{AppState, Result};

#[tauri::command]
pub fn create_folder(state: State<AppState>, path: String) -> Result<()> {
    state.with_open(|f| f.create_folder(&path))
}

#[tauri::command]
pub fn read_note(state: State<AppState>, path: String) -> Result<String> {
    state.with_open(|f| f.read_note(&path))
}

#[tauri::command]
pub fn write_note(state: State<AppState>, path: String, content: String) -> Result<()> {
    state.with_open(|f| f.write_note(&path, content))
}

/// Creates an empty note and returns its path. Fails if it already exists.
#[tauri::command]
pub fn create_note(state: State<AppState>, path: String) -> Result<String> {
    state.with_open(|f| f.create_note(&path))
}

/// Returns the kept versions of the note at `path`, newest first.
#[tauri::command]
pub fn versions(state: State<AppState>, path: String) -> Result<Vec<Version>> {
    state.with_open(|f| f.versions(&path))
}

/// Returns the text of the note at `path` as it was at `saved_at`.
#[tauri::command]
pub fn version(state: State<AppState>, path: String, saved_at: u64) -> Result<String> {
    state.with_open(|f| f.version(&path, saved_at))
}

/// Keeps the note at `path` as it is on disk now, so restoring an older version can be undone.
#[tauri::command]
pub fn keep_version(state: State<AppState>, path: String) -> Result<()> {
    state.with_open(|f| f.keep_version(&path))
}
