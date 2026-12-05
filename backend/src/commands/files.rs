//! Files in the folder: moving, deleting, importing, and reading them raw.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::state::{hash, with_open, AppState, Result, Trashed};
use crate::{folder, relink, watch};

/// `stem.ext`, or the first free variant of it in `dir`: name.png, name-2.png, …
fn free_name(dir: &Path, stem: &str, ext: &str) -> String {
    let mut name = format!("{stem}{ext}");
    let mut n = 2;
    while dir.join(&name).exists() {
        name = format!("{stem}-{n}{ext}");
        n += 1;
    }
    name
}

/// A file name's stem and extension (with its dot), with fallbacks.
fn split_name(name: &str, default_stem: &str) -> (String, String) {
    let file = Path::new(name);
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| default_stem.into());
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (stem, ext)
}

/// Moves or renames a note, file or folder from `from` to `to` (both
/// root-relative), then fixes relative links that the move would break:
/// links to the moved files, and a moved note's own links.
#[tauri::command]
pub fn move_path(state: State<AppState>, from: String, to: String) -> Result<()> {
    with_open(&state, |v| {
        let from_abs = folder::resolve(&v.root, &from)?;
        let to_abs = folder::resolve(&v.root, &to)?;
        if from == to {
            return Ok(());
        }
        if !from_abs.exists() {
            return Err(format!("{from} no longer exists"));
        }
        // A case-only rename (a.md to A.md) is the same file on macOS.
        if to_abs.exists() && from.to_lowercase() != to.to_lowercase() {
            return Err(format!("{to} already exists"));
        }
        let is_dir = from_abs.is_dir();
        if is_dir && to.starts_with(&format!("{from}/")) {
            return Err("can't move a folder into itself".into());
        }

        // Every file that moves, old path to new, and what existed before.
        let notes: Vec<String> = v.index.list().into_iter().map(|n| n.path).collect();
        let mut known: HashSet<String> = notes.iter().cloned().collect();
        known.extend(v.index.assets().iter().cloned());
        let prefix = format!("{from}/");
        let moved: HashMap<String, String> = known
            .iter()
            .filter_map(|p| {
                if is_dir {
                    p.strip_prefix(&prefix).map(|rest| (p.clone(), format!("{to}/{rest}")))
                } else {
                    (p == &from).then(|| (p.clone(), to.clone()))
                }
            })
            .collect();

        if let Some(parent) = to_abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("can't create the folder for {to}: {e}"))?;
        }
        fs::rename(&from_abs, &to_abs).map_err(|e| format!("can't move {from}: {e}"))?;
        if let Err(e) = v.history.rename(&from, &to) {
            eprintln!("warning: can't move the history of {from}: {e}");
        }

        let lookup = |p: &str| moved.get(p).cloned();
        let exists = |p: &str| known.contains(p);
        for old in &notes {
            let new = moved.get(old).cloned().unwrap_or_else(|| old.clone());
            let file = v.root.join(&new);
            let Ok(content) = fs::read_to_string(&file) else { continue };
            if let Some(fixed) = relink::rewrite(&content, old, &new, &lookup, &exists) {
                v.written.insert(new.clone(), hash(&fixed));
                folder::write_atomic(&file, &fixed).map_err(|e| format!("moved, but can't update links in {new}: {e}"))?;
            }
        }
        v.index = watch::build_index(&v.root);
        Ok(())
    })
}

/// What came of a delete.
#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Deleted {
    Cancelled,
    /// In the Trash, but where isn't known, so it can't be put back.
    Trashed,
    Undoable,
}

/// Moves a note or folder to the Trash after the user confirms.
#[tauri::command]
pub async fn delete_path(app: AppHandle, state: State<'_, AppState>, path: String) -> Result<Deleted> {
    let target = with_open(&state, |v| folder::resolve(&v.root, &path))?;
    if !target.exists() {
        return Err(format!("{path} no longer exists"));
    }
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(path.clone());
    let what = if target.is_dir() { "folder and everything in it" } else { "note" };
    let confirmed = app
        .dialog()
        .message(format!("Move the {what} \"{name}\" to the Trash?"))
        .title("Delete")
        .kind(tauri_plugin_dialog::MessageDialogKind::Warning)
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom("Move to Trash".into(), "Cancel".into()))
        .blocking_show();
    if !confirmed {
        return Ok(Deleted::Cancelled);
    }
    let in_trash = move_to_trash(&target).map_err(|e| format!("can't delete {path}: {e}"))?;
    with_open(&state, |v| {
        if !v.index.remove_folder(&path) {
            v.index.remove(&path);
            v.index.remove_asset(&path);
            v.written.remove(&path);
        }
        let undoable = in_trash.is_some();
        v.last_trashed = in_trash.map(|in_trash| Trashed { path: path.clone(), in_trash });
        Ok(if undoable { Deleted::Undoable } else { Deleted::Trashed })
    })
}

/// Puts the last deleted item back where it was and returns its path, or
/// None if there is nothing to undo. It stays undoable until it succeeds.
#[tauri::command]
pub fn undo_delete(state: State<'_, AppState>) -> Result<Option<String>> {
    with_open(&state, |v| {
        let Some(trashed) = v.last_trashed.as_ref() else { return Ok(None) };
        let (path, in_trash) = (&trashed.path.clone(), trashed.in_trash.clone());
        let original = folder::resolve(&v.root, path)?;
        if original.exists() {
            return Err(format!("{path} already exists"));
        }
        if !in_trash.exists() {
            return Err(format!("{path} is no longer in the Trash"));
        }
        if let Some(parent) = original.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("can't recreate the folder for {path}: {e}"))?;
        }
        fs::rename(&in_trash, &original).map_err(|e| format!("can't restore {path}: {e}"))?;
        v.last_trashed = None;
        v.index = watch::build_index(&v.root);
        Ok(Some(path.clone()))
    })
}

/// Asks for an image, copies it into an `images/` folder beside `note`, and
/// returns its path relative to the note (`images/name.png`). None if cancelled.
#[tauri::command]
pub async fn import_image(app: AppHandle, state: State<'_, AppState>, note: String) -> Result<Option<String>> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Insert image")
        .add_filter("Images", &["png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "bmp"])
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(None);
    };
    with_open(&state, |v| {
        // Already inside the folder: link to it where it is instead of copying.
        if let Ok(rel) = picked.strip_prefix(&v.root) {
            let rel = rel.to_string_lossy().replace('\\', "/");
            let note_dir = Path::new(&note).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            if !note_dir.is_empty()
                && let Some(from_note) = rel.strip_prefix(&format!("{note_dir}/")) {
                    return Ok(Some(from_note.to_string()));
                }
            return Ok(Some(rel));
        }
        let (stem, ext) = split_name(&picked.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), "image");
        let note_dir = Path::new(&note).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        let images_rel = if note_dir.is_empty() { "images".to_string() } else { format!("{note_dir}/images") };
        let dir = folder::resolve(&v.root, &images_rel)?;
        fs::create_dir_all(&dir).map_err(|e| format!("can't create {images_rel}: {e}"))?;
        let name = free_name(&dir, &stem, &ext);
        fs::copy(&picked, dir.join(&name)).map_err(|e| format!("can't copy the image: {e}"))?;
        v.index.add_folder(&images_rel);
        v.index.add_asset(&format!("{images_rel}/{name}"));
        Ok(Some(format!("images/{name}")))
    })
}

/// Decodes `encodeURIComponent` output (IPC headers must be ASCII).
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len()
            && let Ok(b) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Saves a dropped or pasted file (the raw request body) into the folder
/// named by the `dir` header (root-relative, "" for the root), as the `name`
/// header or a free variant of it (name-2.pdf, …). Returns its root-relative path.
#[tauri::command]
pub fn save_file(state: State<AppState>, request: tauri::ipc::Request<'_>) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected file bytes".into());
    };
    let header = |key: &str| request.headers().get(key).and_then(|v| v.to_str().ok()).map(percent_decode);
    let dir = header("dir").unwrap_or_default();
    let name = header("name").ok_or("missing name")?;
    let (stem, ext) = split_name(&name, "file");
    with_open(&state, |v| {
        let folder_abs = if dir.is_empty() { v.root.clone() } else { folder::resolve(&v.root, &dir)? };
        fs::create_dir_all(&folder_abs).map_err(|e| format!("can't create {dir}: {e}"))?;
        let name = free_name(&folder_abs, &stem, &ext);
        let rel = if dir.is_empty() { name.clone() } else { format!("{dir}/{name}") };
        if folder::is_note(&rel) {
            let content = String::from_utf8_lossy(bytes).into_owned();
            v.written.insert(rel.clone(), hash(&content));
            folder::write_atomic(&folder_abs.join(&name), &content).map_err(|e| format!("can't save {name}: {e}"))?;
            v.index.upsert(&rel, content);
        } else {
            fs::write(folder_abs.join(&name), bytes).map_err(|e| format!("can't save {name}: {e}"))?;
            v.index.add_asset(&rel);
        }
        if !dir.is_empty() {
            v.index.add_folder(&dir);
        }
        Ok(rel)
    })
}

/// A folder file's raw bytes (a PDF, say), sent as binary rather than JSON.
#[tauri::command]
pub async fn read_file(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response> {
    let file = with_open(&state, |v| folder::resolve(&v.root, &path))?;
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(file))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("can't read {path}: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens a file from the folder (an image, say) in the system's default app.
#[tauri::command]
pub fn open_asset(app: AppHandle, state: State<AppState>, path: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let file = with_open(&state, |v| folder::resolve(&v.root, &path))?;
    app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|e| format!("can't open {path}: {e}"))
}

/// Folder-relative path of an asset a note refers to, e.g. for deleting it.
#[tauri::command]
pub fn asset_path(state: State<AppState>, target: String, from: String) -> Result<Option<String>> {
    with_open(&state, |v| Ok(v.index.resolve_asset(&target, &from)))
}

/// Absolute path of an asset a note refers to, for the asset protocol.
#[tauri::command]
pub fn resolve_asset(state: State<AppState>, target: String, from: String) -> Result<Option<String>> {
    with_open(&state, |v| {
        Ok(v.index
            .resolve_asset(&target, &from)
            .map(|rel| v.root.join(rel).to_string_lossy().into_owned()))
    })
}

/// Moves `target` to the Trash and returns where it landed, if the platform
/// says (macOS does), so that the delete can be undone.
fn move_to_trash(target: &Path) -> Result<Option<PathBuf>> {
    #[cfg(target_os = "macos")]
    return crate::macos::move_to_trash(target).map(Some);
    #[cfg(not(target_os = "macos"))]
    {
        trash::delete(target).map_err(|e| e.to_string())?;
        Ok(None)
    }
}
