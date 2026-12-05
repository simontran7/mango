//! Opening a folder: picking one, remembering the last, listing its tree.

use std::fs;
use std::path::PathBuf;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::index::Tree;
use crate::state::{legacy_app_dir, with_open, AppState, FolderInfo, Result};
use crate::watch;

fn last_folder_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("last-folder"))
}

/// A folder given on the command line (`notes ~/notes`), used once at startup.
fn folder_argument() -> Option<PathBuf> {
    std::env::args_os().skip(1).map(PathBuf::from).find(|p| p.is_dir())
}

/// Opens `path`; when `path` is `None` (startup), the folder given on the
/// command line, else the last folder opened.
#[tauri::command]
pub fn open_folder(app: AppHandle, state: State<AppState>, path: Option<String>) -> Result<FolderInfo> {
    let remembered = last_folder_file(&app);
    let startup = path.is_none() && state.0.lock().map_err(|e| e.to_string())?.is_none();
    let root = match path {
        Some(p) => PathBuf::from(p),
        None => startup
            .then(folder_argument)
            .flatten()
            .or_else(|| {
                let file = remembered.as_ref()?;
                // Before the rename, the last folder was kept under the old identifier.
                let old = file.parent().map(|d| legacy_app_dir(d).join("last-folder"));
                let text = fs::read_to_string(file).ok().or_else(|| fs::read_to_string(old?).ok())?;
                Some(PathBuf::from(text.trim()))
            })
            .ok_or("no folder opened yet")?,
    };
    let open = watch::load(&app, root)?;
    let result = open.info();
    if let Some(file) = remembered {
        let _ = file.parent().map(fs::create_dir_all);
        let _ = fs::write(file, &result.root);
    }
    // Swap under the lock, but drop the old folder (and its watcher thread,
    // which may be waiting on this lock) only after releasing it.
    let old = state.0.lock().map_err(|e| e.to_string())?.replace(open);
    drop(old);
    Ok(result)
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
    with_open(&state, |v| Ok(v.index.tree()))
}
