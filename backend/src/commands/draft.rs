//! The untitled note: kept in the app's data folder until it's saved to a file.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::folder;
use crate::state::{AppState, Result};

/// Where a draft was saved: the folder to open, and the note's path in it.
#[derive(Serialize, Debug, PartialEq)]
pub struct SavedDraft {
    folder: String,
    note: String,
}

/// Returns the draft's text, "" if there is none.
#[tauri::command]
pub fn read_draft(app: AppHandle) -> Result<String> {
    match fs::read_to_string(draft_file(&app)?) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("can't read the untitled note: {e}")),
    }
}

/// Keeps `content` as the draft; empty text removes it.
#[tauri::command]
pub fn write_draft(app: AppHandle, content: String) -> Result<()> {
    let file = draft_file(&app)?;
    let written = if content.is_empty() {
        match fs::remove_file(&file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    } else {
        folder::write_atomic(&file, &content)
    };
    written.map_err(|e| format!("can't keep the untitled note: {e}"))
}

/// Asks where to save the draft, suggesting `name` in the folder last saved to.
/// Returns the file's path; `None` if cancelled.
#[tauri::command]
pub async fn pick_draft_file(app: AppHandle, name: String) -> Result<Option<String>> {
    let last = save_folder_file(&app).and_then(|f| fs::read_to_string(f).ok()).map(PathBuf::from);
    let mut dialog = app.dialog().file().set_title("Save note").set_file_name(format!("{name}.md")).add_filter("Markdown", &["md"]);
    if let Some(dir) = last.filter(|d| d.is_dir()).or_else(|| app.path().document_dir().ok()) {
        dialog = dialog.set_directory(dir);
    }
    let Some(picked) = dialog.blocking_save_file().and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    Ok(Some(note_file(picked)?.to_string_lossy().into_owned()))
}

/// Writes `content` to the picked `path`, and remembers its folder for the next save.
#[tauri::command]
pub fn save_draft(app: AppHandle, state: State<AppState>, path: String, content: String) -> Result<SavedDraft> {
    let path = PathBuf::from(path);
    folder::write_atomic(&path, &content).map_err(|e| format!("can't save {}: {e}", path.display()))?;
    let path = dunce::canonicalize(&path).map_err(|e| e.to_string())?;
    if let (Some(file), Some(dir)) = (save_folder_file(&app), path.parent()) {
        let _ = file.parent().map(fs::create_dir_all);
        if let Err(e) = fs::write(file, dir.to_string_lossy().as_bytes()) {
            eprintln!("warning: can't remember the folder saved to: {e}");
        }
    }
    let open = state.if_open(|f| f.root().to_path_buf())?;
    locate(&path, open.as_deref()).ok_or_else(|| format!("can't open {}", path.display()))
}

/// Returns `picked` as a note's path, adding `.md` if it's missing.
fn note_file(picked: PathBuf) -> Result<PathBuf> {
    let name = folder::file_name(&picked);
    if folder::is_ignored(&name) {
        return Err(format!("{name} would be hidden: pick a name that doesn't start with a dot"));
    }
    if folder::is_note(&name) {
        return Ok(picked);
    }
    let file = picked.with_file_name(format!("{name}.md"));
    // The dialog only asked about replacing the name without `.md`.
    if file.exists() {
        return Err(format!("{name}.md already exists"));
    }
    Ok(file)
}

/// Finds the saved file in the open folder if it's inside, else in its own folder.
fn locate(file: &Path, open: Option<&Path>) -> Option<SavedDraft> {
    let inside = open.and_then(|root| Some((root, folder::relative(root, file)?))).filter(|(_, rel)| !folder::is_ignored(rel));
    let (root, note) = match inside {
        Some(found) => found,
        None => {
            let dir = file.parent()?;
            (dir, folder::relative(dir, file)?)
        }
    };
    Some(SavedDraft { folder: root.to_string_lossy().into_owned(), note })
}

fn draft_file(app: &AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_data_dir().map_err(|e| format!("can't find the app's data folder: {e}"))?;
    Ok(dir.join("untitled.md"))
}

/// Where the folder last saved to is kept across launches.
fn save_folder_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("save-folder"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picked_names_become_notes() {
        let dir = std::env::temp_dir().join(format!("notes-draft-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("taken.md"), "").unwrap();
        assert_eq!(note_file(dir.join("a.md")).unwrap(), dir.join("a.md"));
        assert_eq!(note_file(dir.join("v1.2")).unwrap(), dir.join("v1.2.md"));
        assert!(note_file(dir.join("taken")).is_err());
        assert!(note_file(dir.join(".hidden.md")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_draft_saved_in_the_open_folder_stays_in_it() {
        let saved = |folder: &str, note: &str| Some(SavedDraft { folder: folder.into(), note: note.into() });
        let file = Path::new("/notes/sub/a.md");
        assert_eq!(locate(file, None), saved("/notes/sub", "a.md"));
        assert_eq!(locate(file, Some(Path::new("/notes"))), saved("/notes", "sub/a.md"));
        assert_eq!(locate(file, Some(Path::new("/other"))), saved("/notes/sub", "a.md"));
        // The open folder doesn't show what's in its hidden folders.
        assert_eq!(locate(Path::new("/notes/.x/a.md"), Some(Path::new("/notes"))), saved("/notes/.x", "a.md"));
    }
}
