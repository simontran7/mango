//! Loading a folder into an index, and keeping the index in step with the
//! disk as other programs change files.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use notify::{EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::folder;
use crate::history::History;
use crate::index::Index;
use crate::state::{hash, AppState, OpenFolder, Result};

#[derive(Serialize, Clone)]
struct FolderChange {
    /// Notes changed or created by another program.
    changed: Vec<String>,
    removed: Vec<String>,
    /// Folders appeared or disappeared.
    folders: bool,
}

/// Applies watcher events to the index and tells the frontend about edits
/// that didn't come from this app.
fn on_fs_event(app: &AppHandle, event: notify::Event) {
    if matches!(event.kind, EventKind::Access(_)) {
        return;
    }
    let state = app.state::<AppState>();
    let Ok(mut guard) = state.0.lock() else { return };
    let Some(open) = guard.as_mut() else { return };
    let mut change = FolderChange { changed: Vec::new(), removed: Vec::new(), folders: false };
    for path in &event.paths {
        let Some(rel) = folder::relative(&open.root, path) else { continue };
        if folder::is_ignored(&rel) || rel.ends_with(".tmp") {
            continue;
        }
        let is_note = folder::is_note(&rel);
        if path.is_dir() {
            open.index.add_folder(&rel);
            change.folders = true;
            // A folder moved in whole (restored from the Trash, dragged from
            // Finder) raises one event for itself, none for what's inside.
            let (files, dirs) = folder::scan(path);
            for dir in dirs {
                open.index.add_folder(&format!("{rel}/{dir}"));
            }
            for file in files {
                let inner = format!("{rel}/{file}");
                if !folder::is_note(&inner) {
                    open.index.add_asset(&inner);
                } else if let Ok(content) = fs::read_to_string(path.join(&file)) {
                    open.index.upsert(&inner, content);
                    change.changed.push(inner);
                }
            }
        } else if path.is_file() {
            if !is_note {
                open.index.add_asset(&rel);
                // The tree lists assets too, so it needs a refresh.
                change.folders = true;
                continue;
            }
            let Ok(content) = fs::read_to_string(path) else { continue };
            let ours = open.written.get(&rel) == Some(&hash(&content));
            let known = open.index.contains(&rel);
            open.index.upsert(&rel, content);
            if !ours || !known {
                change.changed.push(rel);
            }
        } else if !path.exists() {
            if open.index.remove_folder(&rel) {
                change.folders = true;
            } else if is_note && open.index.contains(&rel) {
                open.index.remove(&rel);
                open.written.remove(&rel);
                change.removed.push(rel);
            } else {
                open.index.remove_asset(&rel);
                change.folders = true;
            }
        }
    }
    if !change.changed.is_empty() || !change.removed.is_empty() || change.folders {
        let _ = app.emit("folder-changed", change);
    }
}

/// Reads the whole folder into a fresh index.
pub fn build_index(root: &Path) -> Index {
    let mut index = Index::default();
    let (files, folders) = folder::scan(root);
    let (notes, assets): (Vec<String>, Vec<String>) = files.into_iter().partition(|rel| folder::is_note(rel));
    for folder in &folders {
        index.add_folder(folder);
    }
    for rel in notes {
        if let Ok(content) = fs::read_to_string(root.join(&rel)) {
            index.upsert(&rel, content);
        }
    }
    index.set_assets(assets);
    index
}

pub fn load(app: &AppHandle, root: PathBuf) -> Result<OpenFolder> {
    let root = root.canonicalize().map_err(|e| format!("can't open {root:?}: {e}"))?;
    if !root.is_dir() {
        return Err(format!("{root:?} is not a folder"));
    }
    let index = build_index(&root);

    let handle = app.clone();
    let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            on_fs_event(&handle, event);
        }
    })
    .and_then(|mut w| w.watch(&root, RecursiveMode::Recursive).map(|()| w))
    .map_err(|e| eprintln!("warning: not watching {root:?}: {e}"))
    .ok();

    // Images are served to the webview through the asset protocol, scoped to this folder.
    app.asset_protocol_scope()
        .allow_directory(&root, true)
        .map_err(|e| e.to_string())?;

    let data_dir = app.path().app_data_dir().map_err(|e| format!("can't find the app's data folder: {e}"))?;
    let history = History::new(&data_dir, &root);

    Ok(OpenFolder { root, index, written: HashMap::new(), _watcher: watcher, history, last_trashed: None })
}
