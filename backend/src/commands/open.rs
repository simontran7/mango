//! Opening the notes library and listing its tree.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, State};

use crate::index::Tree;
use crate::library;
use crate::open_folder::{FolderChange, FolderInfo};
use crate::state::{legacy_app_dir, AppState, Result};
use crate::watch;

/// Opens the notes library, the first time moving in the folder the app had
/// open before it kept its own notes. Again (a reloaded window), returns it as is.
#[tauri::command]
pub fn open_library(app: AppHandle, state: State<AppState>) -> Result<FolderInfo> {
    if state.is_open()? {
        return state.with_open(|f| Ok(f.info()));
    }
    let data_dir = app.path().app_data_dir().map_err(|e| format!("can't find the app's data folder: {e}"))?;
    let remembered = last_folder_file(&app);
    let old = remembered.as_deref().and_then(read_last_folder);
    let root = library::prepare(&data_dir, old.as_deref()).map_err(|e| format!("can't set up your notes: {e}"))?;
    if let Some(file) = remembered {
        let _ = fs::remove_file(file);
    }
    let open = watch::open(&app, root)?;
    let info = open.info();
    drop(state.replace(open)?);
    Ok(info)
}

/// Reads the library again and returns what changed that the watcher missed.
#[tauri::command]
pub fn reconcile(state: State<AppState>) -> Result<FolderChange> {
    state.with_open(|f| Ok(f.reconcile()))
}

#[tauri::command]
pub fn list_tree(state: State<AppState>) -> Result<Tree> {
    state.with_open(|f| Ok(f.tree()))
}

/// Where older builds kept the path of the last folder opened.
fn last_folder_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("last-folder"))
}

/// Returns the folder kept in `file`, or where it was kept before the app was renamed.
fn read_last_folder(file: &Path) -> Option<PathBuf> {
    let old = file.parent().map(|d| legacy_app_dir(d).join("last-folder"));
    let text = fs::read_to_string(file).ok().or_else(|| fs::read_to_string(old?).ok())?;
    Some(PathBuf::from(text.trim()))
}
