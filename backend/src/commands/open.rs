//! Opening a folder: picking one, remembering the last, listing its tree.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::index::Tree;
use crate::open_folder::{FolderChange, FolderInfo};
use crate::state::{legacy_app_dir, AppState, Result};
use crate::watch;

/// Opens `path`; when `path` is `None` (startup), the folder given on the
/// command line, else the last folder opened.
#[tauri::command]
pub fn open_folder(app: AppHandle, state: State<AppState>, path: Option<String>) -> Result<FolderInfo> {
    let remembered = last_folder_file(&app);
    let root = match path {
        Some(p) => PathBuf::from(p),
        None => (!state.is_open()?)
            .then(folder_argument)
            .flatten()
            .or_else(|| remembered.as_ref().and_then(|file| read_last_folder(file)))
            .ok_or("no folder opened yet")?,
    };
    let open = watch::open(&app, root)?;
    let info = open.info();
    if let Some(file) = remembered {
        let _ = file.parent().map(fs::create_dir_all);
        let _ = fs::write(file, &info.root);
    }
    // Dropped only once the lock is released: its watcher thread may be waiting on it.
    if let Some(old) = state.replace(open)? {
        if old.root() != Path::new(&info.root) {
            watch::close(&app, &old);
        }
        drop(old);
    }
    Ok(info)
}

/// Reads the folder again and returns what changed that the watcher missed.
#[tauri::command]
pub fn reconcile(state: State<AppState>) -> Result<FolderChange> {
    state.with_open(|f| Ok(f.reconcile()))
}

#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("Open a folder of notes")
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn list_tree(state: State<AppState>) -> Result<Tree> {
    state.with_open(|f| Ok(f.tree()))
}

fn last_folder_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("last-folder"))
}

/// Returns the folder kept in `file`, or where it was kept before the app was renamed.
fn read_last_folder(file: &Path) -> Option<PathBuf> {
    let old = file.parent().map(|d| legacy_app_dir(d).join("last-folder"));
    let text = fs::read_to_string(file).ok().or_else(|| fs::read_to_string(old?).ok())?;
    Some(PathBuf::from(text.trim()))
}

/// Returns a folder given on the command line (`notes ~/notes`), used once at startup.
fn folder_argument() -> Option<PathBuf> {
    std::env::args_os().skip(1).map(PathBuf::from).find(|p| p.is_dir())
}
