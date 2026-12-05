//! Opening a folder and watching it, so changes other programs make reach the
//! index and the frontend.

use std::path::PathBuf;
use std::time::Duration;

use notify_debouncer_full::notify::{EventKind, RecursiveMode};
use notify_debouncer_full::{new_debouncer, DebounceEventResult};
use tauri::{AppHandle, Emitter, Manager};

use crate::open_folder::OpenFolder;
use crate::state::{AppState, Result};

/// How long events gather before they're applied, so a burst (a sync, a git
/// checkout, an editor saving through a temporary file) arrives as one change.
const DEBOUNCE: Duration = Duration::from_millis(200);

/// Opens the folder at `root`, watching it for outside changes.
pub fn open(app: &AppHandle, root: PathBuf) -> Result<OpenFolder> {
    let root = root.canonicalize().map_err(|e| format!("can't open {root:?}: {e}"))?;
    if !root.is_dir() {
        return Err(format!("{root:?} is not a folder"));
    }
    let handle = app.clone();
    let watcher = new_debouncer(DEBOUNCE, None, move |result: DebounceEventResult| {
        if let Ok(events) = result {
            on_events(&handle, events.into_iter().filter(|e| !matches!(e.kind, EventKind::Access(_))).flat_map(|e| e.event.paths).collect());
        }
    })
    .and_then(|mut w| w.watch(&root, RecursiveMode::Recursive).map(|()| w))
    .map_err(|e| eprintln!("warning: not watching {root:?}: {e}"))
    .ok()
    .map(|w| Box::new(w) as Box<dyn std::any::Any + Send>);

    // Images are served to the webview through the asset protocol, scoped to this folder.
    app.asset_protocol_scope().allow_directory(&root, true).map_err(|e| e.to_string())?;
    let data_dir = app.path().app_data_dir().map_err(|e| format!("can't find the app's data folder: {e}"))?;
    Ok(OpenFolder::new(root, &data_dir, watcher))
}

/// Stops serving a folder that's no longer open through the asset protocol.
pub fn close(app: &AppHandle, folder: &OpenFolder) {
    if let Err(e) = app.asset_protocol_scope().forbid_directory(folder.root(), true) {
        eprintln!("warning: can't stop serving {:?}: {e}", folder.root());
    }
}

/// Applies changed paths to the open folder and tells the frontend about
/// changes that didn't come from this app.
fn on_events(app: &AppHandle, mut paths: Vec<PathBuf>) {
    paths.sort();
    paths.dedup();
    let Ok(change) = app.state::<AppState>().with_open(|open| Ok(open.apply_changes(&paths))) else { return };
    if !change.is_empty() {
        let _ = app.emit("folder-changed", change);
    }
}
