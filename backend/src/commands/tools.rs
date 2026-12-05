//! Slow work that runs off the main thread: full-text search.

use tauri::State;

use crate::index::LineRef;
use crate::state::{AppState, Result};

const SEARCH_LIMIT: usize = 200;

/// Searching reads every note from disk, so it runs off the main thread.
#[tauri::command]
pub async fn search(state: State<'_, AppState>, query: String) -> Result<Vec<LineRef>> {
    let (root, titles) = state.with_open(|f| Ok((f.root().to_path_buf(), f.titles())))?;
    let hits = tauri::async_runtime::spawn_blocking(move || crate::search::search(&root, &query, SEARCH_LIMIT))
        .await
        .map_err(|e| e.to_string())??;
    Ok(hits
        .into_iter()
        .map(|h| LineRef { title: titles.get(&h.path).cloned().unwrap_or_default(), path: h.path, line: h.line, text: h.text })
        .collect())
}
