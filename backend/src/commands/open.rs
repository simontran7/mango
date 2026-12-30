//! Opening a folder: picking one, listing its tree.

use std::path::PathBuf;

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::index::Tree;
use crate::open_folder::{FolderChange, FolderInfo};
use crate::state::{AppState, Result};
use crate::watch;

/// Opens the folder at `path`. When `path` is `None`, returns the folder already
/// open (a reloaded window), or `None` at startup: the app starts with no folder open.
#[tauri::command]
pub fn open_folder(app: AppHandle, state: State<AppState>, path: Option<String>) -> Result<Option<FolderInfo>> {
    let Some(path) = path else {
        return state.if_open(|f| f.info());
    };
    let open = watch::open(&app, PathBuf::from(path))?;
    let info = open.info();
    // Dropped only once the lock is released: its watcher thread may be waiting on it.
    drop(state.replace(open)?);
    Ok(Some(info))
}

/// Asks for a folder to open and returns its path; `None` if cancelled.
#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("Open a folder")
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

/// Reads the folder again and returns what changed that the watcher missed.
#[tauri::command]
pub fn reconcile(state: State<AppState>) -> Result<FolderChange> {
    state.with_open(|f| Ok(f.reconcile()))
}

/// Returns the open folder's notes, folders and other files.
#[tauri::command]
pub fn list_tree(state: State<AppState>) -> Result<Tree> {
    state.with_open(|f| Ok(f.tree()))
}
