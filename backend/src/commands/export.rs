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
#[cfg(any(target_os = "macos", windows))]
fn write_pdf(window: &WebviewWindow, path: std::path::PathBuf) -> Result<()> {
    use std::sync::mpsc;

    #[cfg(target_os = "macos")]
    use crate::macos::print_to_pdf;
    #[cfg(windows)]
    use crate::webview2::print_to_pdf;

    let (started, start) = mpsc::channel();
    let (done, finished) = mpsc::channel();
    window
        .with_webview(move |webview| {
            // The receiver waits below, so this can't fail.
            let _ = started.send(print_to_pdf(&webview, &path, done));
        })
        .map_err(|e| e.to_string())?;
    start.recv().map_err(|e| e.to_string())??;
    match finished.recv() {
        Ok(true) => Ok(()),
        _ => Err("can't write the PDF".into()),
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn write_pdf(_window: &WebviewWindow, _path: std::path::PathBuf) -> Result<()> {
    Err("exporting works only on macOS and Windows so far".into())
}

#[cfg(all(test, windows))]
mod tests {
    use std::sync::{Mutex, mpsc};
    use std::time::Duration;

    use tauri::Manager;
    use tauri::webview::PageLoadEvent;

    use super::*;

    /// Runs the app's own window, since only a real webview can print.
    #[test]
    fn a_page_prints_to_a_pdf() {
        let path = std::env::temp_dir().join(format!("notes-export-{}.pdf", std::process::id()));
        let (loaded, load) = mpsc::channel();
        let loaded = Mutex::new(loaded);
        let app = tauri::Builder::default()
            .any_thread()
            .on_page_load(move |_, page| {
                if page.event() == PageLoadEvent::Finished {
                    let _ = loaded.lock().unwrap().send(());
                }
            })
            .build(tauri::generate_context!())
            .unwrap();
        let handle = app.handle().clone();
        let target = path.clone();
        let (report, written) = mpsc::channel();
        std::thread::spawn(move || {
            let (done, finished) = mpsc::channel();
            let app = handle.clone();
            std::thread::spawn(move || {
                // The window exists only once the app runs.
                let _ = load.recv();
                let window = app.get_webview_window("main").unwrap();
                let _ = done.send(write_pdf(&window, target));
            });
            let _ = report.send(finished.recv_timeout(Duration::from_secs(60)));
            handle.exit(0);
        });
        app.run_return(|_, _| {});
        written.recv().unwrap().expect("the page never loaded or printed").unwrap();
        assert!(std::fs::read(&path).unwrap().starts_with(b"%PDF-"));
        std::fs::remove_file(path).unwrap();
    }
}
