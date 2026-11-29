//! Backend of the notes app. It owns everything on disk: reading and
//! writing notes, watching the folder for outside edits, the note index,
//! search, and TikZ rendering. The frontend draws everything else.

mod index;
mod relink;
mod search;
mod tikz;
mod folder;

use std::collections::HashMap;
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use index::{Index, LineRef, Tree};

const SEARCH_LIMIT: usize = 200;

struct OpenFolder {
    root: PathBuf,
    index: Index,
    /// Hash of the last content this app wrote to each note, so the watcher
    /// can tell our own saves from edits made by other programs.
    written: HashMap<String, u64>,
    _watcher: Option<RecommendedWatcher>,
}

#[derive(Default)]
struct AppState(Mutex<Option<OpenFolder>>);

#[derive(Serialize)]
struct FolderInfo {
    root: String,
    #[serde(flatten)]
    tree: Tree,
}

#[derive(Serialize, Clone)]
struct FolderChange {
    /// Notes changed or created by another program.
    changed: Vec<String>,
    removed: Vec<String>,
    /// Folders appeared or disappeared.
    folders: bool,
}

type Result<T> = std::result::Result<T, String>;

fn hash(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

fn with_open<T>(state: &State<AppState>, f: impl FnOnce(&mut OpenFolder) -> Result<T>) -> Result<T> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    let open = guard.as_mut().ok_or("no folder is open")?;
    f(open)
}

fn last_folder_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("last-folder"))
}

fn info(open: &OpenFolder) -> FolderInfo {
    FolderInfo { root: open.root.to_string_lossy().into_owned(), tree: open.index.tree() }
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
fn build_index(root: &Path) -> Index {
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

fn load(app: &AppHandle, root: PathBuf) -> Result<OpenFolder> {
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

    Ok(OpenFolder { root, index, written: HashMap::new(), _watcher: watcher })
}

/// A folder given on the command line (`notes ~/notes`), used once at startup.
fn folder_argument() -> Option<PathBuf> {
    std::env::args_os().skip(1).map(PathBuf::from).find(|p| p.is_dir())
}

/// Opens `path`; when `path` is `None` (startup), the folder given on the
/// command line, else the last folder opened.
#[tauri::command]
fn open_folder(app: AppHandle, state: State<AppState>, path: Option<String>) -> Result<FolderInfo> {
    let remembered = last_folder_file(&app);
    let startup = path.is_none() && state.0.lock().map_err(|e| e.to_string())?.is_none();
    let root = match path {
        Some(p) => PathBuf::from(p),
        None => startup
            .then(folder_argument)
            .flatten()
            .or_else(|| {
                let file = remembered.as_ref()?;
                fs::read_to_string(file).ok().map(|p| PathBuf::from(p.trim()))
            })
            .ok_or("no folder opened yet")?,
    };
    let open = load(&app, root)?;
    let result = info(&open);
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
async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("Open a folder of notes")
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn list_tree(state: State<AppState>) -> Result<Tree> {
    with_open(&state, |v| Ok(v.index.tree()))
}

#[tauri::command]
fn create_folder(state: State<AppState>, path: String) -> Result<()> {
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
fn read_note(state: State<AppState>, path: String) -> Result<String> {
    with_open(&state, |v| {
        let file = folder::resolve(&v.root, &path)?;
        fs::read_to_string(&file).map_err(|e| format!("can't read {path}: {e}"))
    })
}

#[tauri::command]
fn write_note(state: State<AppState>, path: String, content: String) -> Result<()> {
    with_open(&state, |v| {
        if !folder::is_note(&path) {
            return Err(format!("not a note: {path}"));
        }
        let file = folder::resolve(&v.root, &path)?;
        v.written.insert(path.clone(), hash(&content));
        folder::write_atomic(&file, &content).map_err(|e| format!("can't save {path}: {e}"))?;
        v.index.upsert(&path, content);
        Ok(())
    })
}

/// Creates an empty note and returns its path. Fails if it already exists.
#[tauri::command]
fn create_note(state: State<AppState>, path: String) -> Result<String> {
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

/// Moves or renames a note, file or folder from `from` to `to` (both
/// root-relative), then fixes relative links that the move would break:
/// links to the moved files, and a moved note's own links.
#[tauri::command]
fn move_path(state: State<AppState>, from: String, to: String) -> Result<()> {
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
        let mut known: std::collections::HashSet<String> = notes.iter().cloned().collect();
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
        v.index = build_index(&v.root);
        Ok(())
    })
}

/// Moves a note or folder to the Trash after the user confirms. False if they cancel.
#[tauri::command]
async fn delete_path(app: AppHandle, state: State<'_, AppState>, path: String) -> Result<bool> {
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
        return Ok(false);
    }
    trash::delete(&target).map_err(|e| format!("can't delete {path}: {e}"))?;
    with_open(&state, |v| {
        if !v.index.remove_folder(&path) {
            v.index.remove(&path);
            v.index.remove_asset(&path);
            v.written.remove(&path);
        }
        Ok(true)
    })
}

/// A free spot for `stem.ext` in the `images/` folder beside `note`: the
/// folder's root-relative path and a name that won't overwrite anything
/// (name.png, name-2.png, …). Creates the folder.
fn image_slot(v: &mut OpenFolder, note: &str, stem: &str, ext: &str) -> Result<(PathBuf, String, String)> {
    let note_dir = Path::new(note).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let images_rel = if note_dir.is_empty() { "images".to_string() } else { format!("{note_dir}/images") };
    let dir = folder::resolve(&v.root, &images_rel)?;
    fs::create_dir_all(&dir).map_err(|e| format!("can't create {images_rel}: {e}"))?;
    let mut name = format!("{stem}{ext}");
    let mut n = 2;
    while dir.join(&name).exists() {
        name = format!("{stem}-{n}{ext}");
        n += 1;
    }
    v.index.add_folder(&images_rel);
    Ok((dir.join(&name), images_rel, name))
}

/// Asks for an image, copies it into an `images/` folder beside `note`, and
/// returns its path relative to the note (`images/name.png`). None if cancelled.
#[tauri::command]
async fn import_image(app: AppHandle, state: State<'_, AppState>, note: String) -> Result<Option<String>> {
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
            if !note_dir.is_empty() {
                if let Some(from_note) = rel.strip_prefix(&format!("{note_dir}/")) {
                    return Ok(Some(from_note.to_string()));
                }
            }
            return Ok(Some(rel));
        }
        let stem = picked.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "image".into());
        let ext = picked.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let (target, images_rel, name) = image_slot(v, &note, &stem, &ext)?;
        fs::copy(&picked, &target).map_err(|e| format!("can't copy the image: {e}"))?;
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
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Saves pasted image bytes (the raw request body) into `images/` beside the
/// note named by the `note` header, as `stem.ext` from the `name` header.
/// Returns the note-relative path.
#[tauri::command]
fn save_image(state: State<AppState>, request: tauri::ipc::Request<'_>) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected image bytes".into());
    };
    let header = |key: &str| request.headers().get(key).and_then(|v| v.to_str().ok()).map(percent_decode);
    let note = header("note").ok_or("missing note")?;
    let name = header("name").ok_or("missing name")?;
    let file = Path::new(&name);
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "image".into());
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_else(|| ".png".into());
    with_open(&state, |v| {
        let (target, images_rel, name) = image_slot(v, &note, &stem, &ext)?;
        fs::write(&target, bytes).map_err(|e| format!("can't save the image: {e}"))?;
        v.index.add_asset(&format!("{images_rel}/{name}"));
        Ok(format!("images/{name}"))
    })
}

/// Saves a file dropped from Finder (the raw request body) into the folder
/// named by the `dir` header (root-relative, "" for the root), as the `name`
/// header or a free variant of it (name-2.pdf, …). Returns its root-relative path.
#[tauri::command]
fn save_file(state: State<AppState>, request: tauri::ipc::Request<'_>) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected file bytes".into());
    };
    let header = |key: &str| request.headers().get(key).and_then(|v| v.to_str().ok()).map(percent_decode);
    let dir = header("dir").unwrap_or_default();
    let name = header("name").ok_or("missing name")?;
    let file = Path::new(&name);
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    with_open(&state, |v| {
        let folder_abs = if dir.is_empty() { v.root.clone() } else { folder::resolve(&v.root, &dir)? };
        fs::create_dir_all(&folder_abs).map_err(|e| format!("can't create {dir}: {e}"))?;
        let mut name = format!("{stem}{ext}");
        let mut n = 2;
        while folder_abs.join(&name).exists() {
            name = format!("{stem}-{n}{ext}");
            n += 1;
        }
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
async fn read_file(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response> {
    let file = with_open(&state, |v| folder::resolve(&v.root, &path))?;
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(file))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("can't read {path}: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens a file from the folder (an image, say) in the system's default app.
#[tauri::command]
fn open_asset(app: AppHandle, state: State<AppState>, path: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let file = with_open(&state, |v| folder::resolve(&v.root, &path))?;
    app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|e| format!("can't open {path}: {e}"))
}

/// Folder-relative path of an asset a note refers to, e.g. for deleting it.
#[tauri::command]
fn asset_path(state: State<AppState>, target: String, from: String) -> Result<Option<String>> {
    with_open(&state, |v| Ok(v.index.resolve_asset(&target, &from)))
}

/// Absolute path of an asset a note refers to, for the asset protocol.
#[tauri::command]
fn resolve_asset(state: State<AppState>, target: String, from: String) -> Result<Option<String>> {
    with_open(&state, |v| {
        Ok(v.index
            .resolve_asset(&target, &from)
            .map(|rel| v.root.join(rel).to_string_lossy().into_owned()))
    })
}

/// Searching reads every note from disk, so it runs off the main thread.
#[tauri::command]
async fn search(state: State<'_, AppState>, query: String) -> Result<Vec<LineRef>> {
    let (root, titles) = with_open(&state, |v| {
        let titles: HashMap<String, String> = v.index.list().into_iter().map(|n| (n.path, n.title)).collect();
        Ok((v.root.clone(), titles))
    })?;
    let hits = tauri::async_runtime::spawn_blocking(move || search::search(&root, &query, SEARCH_LIMIT))
        .await
        .map_err(|e| e.to_string())??;
    Ok(hits
        .into_iter()
        .map(|h| LineRef { title: titles.get(&h.path).cloned().unwrap_or_default(), path: h.path, line: h.line, text: h.text })
        .collect())
}

/// Compiling TeX takes seconds, so it runs off the main thread.
#[tauri::command]
async fn render_tikz(state: State<'_, AppState>, code: String) -> Result<String> {
    let root = with_open(&state, |v| Ok(v.root.clone()))?;
    tauri::async_runtime::spawn_blocking(move || tikz::render(&root, &code))
        .await
        .map_err(|e| e.to_string())?
}

/// The webview's typing behavior lives in the app's own macOS preferences, and
/// for an app embedding WebKit, "check spelling while typing" starts off.
/// Turn it on, as Safari has it, and turn off the substitutions that would
/// rewrite Markdown: smart quotes, smart dashes, text replacement, autocorrect.
#[cfg(target_os = "macos")]
fn configure_text_checking() {
    use objc2_foundation::{NSString, NSUserDefaults};
    let defaults = NSUserDefaults::standardUserDefaults();
    for (key, on) in [
        ("WebContinuousSpellCheckingEnabled", true),
        ("WebGrammarCheckingEnabled", false),
        ("WebAutomaticSpellingCorrectionEnabled", false),
        ("WebAutomaticQuoteSubstitutionEnabled", false),
        ("WebAutomaticDashSubstitutionEnabled", false),
        ("WebAutomaticTextReplacementEnabled", false),
    ] {
        defaults.setBool_forKey(on, &NSString::from_str(key));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    configure_text_checking();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            open_folder,
            pick_folder,
            list_tree,
            create_folder,
            read_note,
            write_note,
            create_note,
            delete_path,
            move_path,
            import_image,
            save_image,
            save_file,
            open_asset,
            read_file,
            asset_path,
            resolve_asset,
            search,
            render_tikz,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
