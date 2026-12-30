//! Notes and folders: reading, saving, creating, and their kept versions.

use std::fs;

use tauri::State;

use crate::history::Version;
use crate::state::{AppState, Result};

/// Creates an empty folder. Fails if it already exists.
#[tauri::command]
pub fn create_folder(state: State<AppState>, path: String) -> Result<()> {
    state.with_open(|f| f.create_folder(&path))
}

/// Reads a note outside the lock, then remembers what it read for conflict checks.
#[tauri::command]
pub fn read_note(state: State<AppState>, path: String) -> Result<String> {
    let file = state.with_open(|f| f.resolve(&path))?;
    let raw = fs::read_to_string(file).map_err(|e| format!("can't read {path}: {e}"))?;
    state.with_open(|f| Ok(f.note_read(&path, raw)))
}

/// Saves a note; fails with `open_folder::CONFLICT` if it changed on disk, unless `force`.
#[tauri::command]
pub fn write_note(state: State<AppState>, path: String, content: String, force: Option<bool>) -> Result<()> {
    state.with_open(|f| f.write_note(&path, &content, force.unwrap_or(false)))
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
