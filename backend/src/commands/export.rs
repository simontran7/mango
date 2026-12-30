//! Exporting a note as a PDF.

use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::state::Result;

/// Asks where to save a PDF, suggesting `name`, and writes the page to it as it
/// prints: the frontend's print sheet. Returns its path; None if cancelled.
#[tauri::command]
pub async fn export_pdf(app: AppHandle, window: WebviewWindow, name: String) -> Result<Option<String>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Export as PDF")
        .set_file_name(format!("{name}.pdf"))
        .add_filter("PDF", &["pdf"])
        .blocking_save_file()
        .and_then(|p| p.into_path().ok());
    let Some(path) = picked else {
        return Ok(None);
    };
    let written = path.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || write_pdf(&window, path)).await.map_err(|e| e.to_string())??;
    Ok(Some(written))
}

/// Writes the page in `window` to a PDF at `path`, and waits until it's done.
#[cfg(target_os = "macos")]
fn write_pdf(window: &WebviewWindow, path: std::path::PathBuf) -> Result<()> {
    use std::sync::mpsc;

    use objc2_web_kit::WKWebView;

    let (started, start) = mpsc::channel();
    let (done, finished) = mpsc::channel();
    window
        .with_webview(move |webview| {
            // SAFETY: on macOS this is the window's WKWebView, alive during this call on the main thread.
            let webview = unsafe { &*webview.inner().cast::<WKWebView>() };
            // The receiver waits below, so this can't fail.
            let _ = started.send(crate::macos::print_to_pdf(webview, &path, done));
        })
        .map_err(|e| e.to_string())?;
    start.recv().map_err(|e| e.to_string())??;
    match finished.recv() {
        Ok(true) => Ok(()),
        _ => Err("macOS couldn't write the PDF".into()),
    }
}

#[cfg(not(target_os = "macos"))]
fn write_pdf(_window: &WebviewWindow, _path: std::path::PathBuf) -> Result<()> {
    Err("exporting works only on macOS so far".into())
}
