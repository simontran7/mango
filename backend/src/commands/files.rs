//! Files in the folder: moving, deleting, importing, and reading them raw.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use crate::state::{AppState, Result};

/// What came of a delete.
#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Deleted {
    Cancelled,
    /// In the Trash, but where isn't known, so it can't be put back.
    Trashed,
    Undoable,
}

/// Moves or renames a note, file or folder from `from` to `to` (both
/// root-relative), fixing the relative links the move would break.
#[tauri::command]
pub fn move_path(state: State<AppState>, from: String, to: String) -> Result<()> {
    state.with_open(|f| f.move_path(&from, &to))
}

/// Moves a note or folder to the Trash after the user confirms.
#[tauri::command]
pub async fn delete_path(app: AppHandle, state: State<'_, AppState>, path: String) -> Result<Deleted> {
    let target = state.with_open(|f| f.resolve(&path))?;
    if !target.exists() {
        return Err(format!("{path} no longer exists"));
    }
    let name = Path::new(&path).file_name().map_or_else(|| path.clone(), |n| n.to_string_lossy().into_owned());
    let what = if target.is_dir() { "folder and everything in it" } else { "note" };
    let confirmed = app
        .dialog()
        .message(format!("Move the {what} \"{name}\" to the Trash?"))
        .title("Delete")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Move to Trash".into(), "Cancel".into()))
        .blocking_show();
    if !confirmed {
        return Ok(Deleted::Cancelled);
    }
    let in_trash = move_to_trash(&target).map_err(|e| format!("can't delete {path}: {e}"))?;
    let undoable = state.with_open(|f| Ok(f.forget_trashed(&path, in_trash)))?;
    Ok(if undoable { Deleted::Undoable } else { Deleted::Trashed })
}

/// Puts the last deleted item back where it was and returns its path, or
/// None if there is nothing to undo. It stays undoable until it succeeds.
#[tauri::command]
pub fn undo_delete(state: State<'_, AppState>) -> Result<Option<String>> {
    state.with_open(|f| f.undo_delete())
}

/// Asks for an image and links it from `note`, copying it into an `images/`
/// folder beside the note. Returns its path relative to the note; None if cancelled.
#[tauri::command]
pub async fn import_image(app: AppHandle, state: State<'_, AppState>, note: String) -> Result<Option<String>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Insert image")
        .add_filter("Images", &["png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "bmp"])
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok());
    match picked {
        Some(picked) => state.with_open(|f| f.import_image(&picked, &note)).map(Some),
        None => Ok(None),
    }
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
    state.with_open(|f| f.save_file(&dir, &name, bytes))
}

/// Returns a folder file's raw bytes (a PDF, say), sent as binary rather than JSON.
#[tauri::command]
pub async fn read_file(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response> {
    let file = state.with_open(|f| f.resolve(&path))?;
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(file))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("can't read {path}: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens a file from the folder (an image, say) in the system's default app.
#[tauri::command]
pub fn open_asset(app: AppHandle, state: State<AppState>, path: String) -> Result<()> {
    let file = state.with_open(|f| f.resolve(&path))?;
    app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|e| format!("can't open {path}: {e}"))
}

/// Returns the folder-relative path of an asset a note refers to, e.g. for deleting it.
#[tauri::command]
pub fn asset_path(state: State<AppState>, target: String, from: String) -> Result<Option<String>> {
    state.with_open(|f| Ok(f.resolve_asset(&target, &from)))
}

/// Returns the absolute path of an asset a note refers to, for the asset protocol.
#[tauri::command]
pub fn resolve_asset(state: State<AppState>, target: String, from: String) -> Result<Option<String>> {
    state.with_open(|f| Ok(f.resolve_asset(&target, &from).map(|rel| f.root().join(rel).to_string_lossy().into_owned())))
}

/// Decodes `encodeURIComponent` output (IPC headers must be ASCII).
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(b) = u8::from_str_radix(&text[i + 1..i + 3], 16)
        {
            out.push(b);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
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
