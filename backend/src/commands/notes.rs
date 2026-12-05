//! Notes and folders: reading, saving, creating.

use std::fs;
use std::path::Path;

use tauri::State;

use crate::folder;
use crate::history::Version;
use crate::state::{hash, with_open, AppState, Result};

#[tauri::command]
pub fn create_folder(state: State<AppState>, path: String) -> Result<()> {
    with_open(&state, |v| {
        let dir = folder::resolve(&v.root, &path)?;
        if dir.exists() {
            return Err(format!("{path} already exists"));
        }
        fs::create_dir_all(&dir).map_err(|e| format!("can't create {path}: {e}"))?;
        v.index.add_folder(&path);
        Ok(())
    })
}

#[tauri::command]
pub fn read_note(state: State<AppState>, path: String) -> Result<String> {
    with_open(&state, |v| {
        let file = folder::resolve(&v.root, &path)?;
        fs::read_to_string(&file).map_err(|e| format!("can't read {path}: {e}"))
    })
}

#[tauri::command]
pub fn write_note(state: State<AppState>, path: String, content: String) -> Result<()> {
    with_open(&state, |v| {
        if !folder::is_note(&path) {
            return Err(format!("not a note: {path}"));
        }
        let file = folder::resolve(&v.root, &path)?;
        if let Ok(old) = fs::read_to_string(&file)
            && old != content
            && let Err(e) = v.history.keep(&path, &old, false)
        {
            eprintln!("warning: can't keep a version of {path}: {e}");
        }
        v.written.insert(path.clone(), hash(&content));
        folder::write_atomic(&file, &content).map_err(|e| format!("can't save {path}: {e}"))?;
        v.index.upsert(&path, content);
        Ok(())
    })
}

/// Returns the kept versions of the note at `path`, newest first.
#[tauri::command]
pub fn versions(state: State<AppState>, path: String) -> Result<Vec<Version>> {
    with_open(&state, |v| {
        folder::resolve(&v.root, &path)?;
        Ok(v.history.versions(&path))
    })
}

/// Returns the text of the note at `path` as it was at `saved_at`.
#[tauri::command]
pub fn version(state: State<AppState>, path: String, saved_at: u64) -> Result<String> {
    with_open(&state, |v| {
        folder::resolve(&v.root, &path)?;
        v.history.version(&path, saved_at).map_err(|e| format!("can't read that version of {path}: {e}"))
    })
}

/// Keeps the note at `path` as it is on disk now, however recent the last
/// version, so that restoring an older one can itself be undone.
#[tauri::command]
pub fn keep_version(state: State<AppState>, path: String) -> Result<()> {
    with_open(&state, |v| {
        let file = folder::resolve(&v.root, &path)?;
        let text = fs::read_to_string(&file).map_err(|e| format!("can't read {path}: {e}"))?;
        v.history.keep(&path, &text, true).map_err(|e| format!("can't keep a version of {path}: {e}"))
    })
}

/// Creates an empty note and returns its path. Fails if it already exists.
#[tauri::command]
pub fn create_note(state: State<AppState>, path: String) -> Result<String> {
    with_open(&state, |v| {
        let path = if folder::is_note(&path) { path } else { format!("{path}.md") };
        let file = folder::resolve(&v.root, &path)?;
        if file.exists() {
            return Err(format!("{path} already exists"));
        }
        let title = Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let content = format!("# {title}\n\n");
        v.written.insert(path.clone(), hash(&content));
        folder::write_atomic(&file, &content).map_err(|e| format!("can't create {path}: {e}"))?;
        v.index.upsert(&path, content);
        Ok(path)
    })
}
