//! Windows-only services of the webview, WebView2.

use std::path::Path;
use std::sync::mpsc::Sender;

use tauri::webview::PlatformWebview;
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_7, ICoreWebView2Environment6};
use webview2_com::PrintToPdfCompletedHandler;
use windows::Win32::Globalization::{GetLocaleInfoEx, LOCALE_IPAPERSIZE, LOCALE_RETURN_NUMBER};
use windows::core::{HSTRING, Interface, PCWSTR};

/// The margins of an exported page, in inches.
const PAGE_MARGIN: f64 = 0.75;

/// Paper sizes, in inches.
const LETTER: (f64, f64) = (8.5, 11.0);
const A4: (f64, f64) = (8.27, 11.69);

/// Prints the page in `webview` to a PDF at `path`, on the paper usual in the
/// user's region, and tells `done` whether it worked. Returns before the job ends.
pub fn print_to_pdf(webview: &PlatformWebview, path: &Path, done: Sender<bool>) -> Result<(), String> {
    let start = || {
        let (width, height) = if uses_letter() { LETTER } else { A4 };
        // SAFETY: called on the main thread, where the webview lives, with settings of our own.
        unsafe {
            let settings = webview.environment().cast::<ICoreWebView2Environment6>()?.CreatePrintSettings()?;
            settings.SetPageWidth(width)?;
            settings.SetPageHeight(height)?;
            settings.SetMarginTop(PAGE_MARGIN)?;
            settings.SetMarginBottom(PAGE_MARGIN)?;
            settings.SetMarginLeft(PAGE_MARGIN)?;
            settings.SetMarginRight(PAGE_MARGIN)?;
            settings.SetShouldPrintBackgrounds(true)?;
            settings.SetShouldPrintHeaderAndFooter(false)?;
            let finished = PrintToPdfCompletedHandler::create(Box::new(move |result, written| {
                // The receiver is gone only if the app is quitting.
                let _ = done.send(result.is_ok() && written);
                Ok(())
            }));
            webview.controller().CoreWebView2()?.cast::<ICoreWebView2_7>()?.PrintToPdf(&HSTRING::from(path), &settings, &finished)
        }
    };
    start().map_err(|e: windows::core::Error| e.message())
}

/// Returns whether the user's region prints on US Letter rather than A4.
fn uses_letter() -> bool {
    // A number comes back as a u32 over two UTF-16 units; 1 is US Letter.
    let mut size = [0u16; 2];
    // SAFETY: the buffer has the two units a number takes; a null name means the user's locale.
    let read = unsafe { GetLocaleInfoEx(PCWSTR::null(), LOCALE_IPAPERSIZE | LOCALE_RETURN_NUMBER, Some(&mut size)) };
    read != 0 && size == [1, 0]
}
