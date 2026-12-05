//! Slow work that runs off the main thread: full-text search.

use std::sync::atomic::{AtomicU64, Ordering};

use tauri::State;

use crate::index::LineRef;
use crate::state::{AppState, Result};

const SEARCH_LIMIT: usize = 200;

/// Counts searches, so one that a newer search replaced stops early.
static LATEST_SEARCH: AtomicU64 = AtomicU64::new(0);

/// Searching reads every note from disk, so it runs off the main thread; a
/// newer search makes an older one stop and return what it found so far.
#[tauri::command]
pub async fn search(state: State<'_, AppState>, query: String) -> Result<Vec<LineRef>> {
    let id = LATEST_SEARCH.fetch_add(1, Ordering::SeqCst) + 1;
    let (root, paths, titles) = state.with_open(|f| Ok((f.root().to_path_buf(), f.note_paths(), f.titles())))?;
    let stale = move || LATEST_SEARCH.load(Ordering::SeqCst) != id;
    let hits = tauri::async_runtime::spawn_blocking(move || crate::search::search(&root, &paths, &query, SEARCH_LIMIT, stale))
        .await
        .map_err(|e| e.to_string())??;
    Ok(hits
        .into_iter()
        .map(|h| LineRef { title: titles.get(&h.path).cloned().unwrap_or_default(), path: h.path, line: h.line, text: h.text })
        .collect())
}
