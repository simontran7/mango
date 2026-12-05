//! Opening a folder and watching it, so changes other programs make reach the
//! index and the frontend.

use std::path::PathBuf;

use notify::{EventKind, RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter, Manager};

use crate::open_folder::OpenFolder;
use crate::state::{AppState, Result};

/// Opens the folder at `root`, watching it for outside changes.
pub fn open(app: &AppHandle, root: PathBuf) -> Result<OpenFolder> {
    let root = root.canonicalize().map_err(|e| format!("can't open {root:?}: {e}"))?;
    if !root.is_dir() {
        return Err(format!("{root:?} is not a folder"));
    }
    let handle = app.clone();
    let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            on_event(&handle, event);
        }
    })
    .and_then(|mut w| w.watch(&root, RecursiveMode::Recursive).map(|()| w))
    .map_err(|e| eprintln!("warning: not watching {root:?}: {e}"))
    .ok();

    // Images are served to the webview through the asset protocol, scoped to this folder.
    app.asset_protocol_scope().allow_directory(&root, true).map_err(|e| e.to_string())?;
    let data_dir = app.path().app_data_dir().map_err(|e| format!("can't find the app's data folder: {e}"))?;
    Ok(OpenFolder::new(root, &data_dir, watcher))
}

/// Applies a watcher event to the open folder and tells the frontend about
/// changes that didn't come from this app.
fn on_event(app: &AppHandle, event: notify::Event) {
    if matches!(event.kind, EventKind::Access(_)) {
        return;
    }
    let Ok(change) = app.state::<AppState>().with_open(|open| Ok(open.apply_changes(&event.paths))) else { return };
    if !change.is_empty() {
        let _ = app.emit("folder-changed", change);
    }
}
