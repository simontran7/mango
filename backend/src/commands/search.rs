//! Full-text search over the open folder's notes.

use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tauri::State;

use crate::search;
use crate::state::{AppState, Result};

const SEARCH_LIMIT: usize = 200;

/// One line that matched a search.
#[derive(Serialize)]
pub struct LineRef {
    path: String,
    title: String,
    line: u64,
    text: String,
}

/// Counts searches, so one that a newer search replaced stops early.
static LATEST_SEARCH: AtomicU64 = AtomicU64::new(0);

/// Returns the lines that match `query`. Reading every note from disk is slow,
/// so it runs off the main thread; a newer search makes an older one stop and
/// return what it found so far.
#[tauri::command]
pub async fn search(state: State<'_, AppState>, query: String) -> Result<Vec<LineRef>> {
    let id = LATEST_SEARCH.fetch_add(1, Ordering::SeqCst) + 1;
    let (root, paths, titles) = state.with_open(|f| Ok((f.root().to_path_buf(), f.note_paths(), f.titles())))?;
    let stale = move || LATEST_SEARCH.load(Ordering::SeqCst) != id;
    let hits = tauri::async_runtime::spawn_blocking(move || search::search(&root, &paths, &query, SEARCH_LIMIT, stale))
        .await
        .map_err(|e| e.to_string())??;
    Ok(hits
        .into_iter()
        .map(|h| LineRef { title: titles.get(&h.path).cloned().unwrap_or_default(), path: h.path, line: h.line, text: h.text })
        .collect())
}
