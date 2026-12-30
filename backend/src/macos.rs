//! macOS-only setup and services.

use std::cell::Cell;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;

use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob};
use objc2_foundation::{NSCopying, NSFileManager, NSObject, NSString, NSURL, NSUserDefaults};
use objc2_web_kit::WKWebView;
use tauri::webview::PlatformWebview;

/// The margins of an exported page, in points (3/4 inch).
const PAGE_MARGIN: f64 = 54.0;

define_class!(
    /// Hears from AppKit when a print job ends, and passes on whether it worked.
    // SAFETY: NSObject has no subclassing requirements, and this type has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Cell<Option<Sender<bool>>>]
    struct PrintDelegate;

    impl PrintDelegate {
        #[unsafe(method(printOperationDidRun:success:contextInfo:))]
        fn did_run(&self, _operation: &NSPrintOperation, success: bool, _context: *mut c_void) {
            if let Some(done) = self.ivars().take() {
                // The receiver is gone only if the app is quitting.
                let _ = done.send(success);
            }
        }
    }
);

/// The webview's typing behavior lives in the app's own macOS preferences, and
/// for an app embedding WebKit, "check spelling while typing" starts off.
/// Turn it on, as Safari has it, and turn off the substitutions that would
/// rewrite Markdown: smart quotes, smart dashes, text replacement, autocorrect.
pub fn configure_text_checking() {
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

/// Moves `path` to the Trash the way Finder does, so that "Put Back" works,
/// and returns where it landed.
pub fn move_to_trash(path: &Path) -> Result<PathBuf, String> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    let mut landed = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut landed))
        .map_err(|e| e.localizedDescription().to_string())?;
    landed
        .and_then(|url| url.path())
        .map(|landed_path| PathBuf::from(landed_path.to_string()))
        .ok_or_else(|| "the Trash didn't say where the item went".into())
}

/// Prints the page in `webview` to a PDF at `path`, on the user's usual paper
/// size, and tells `done` whether it worked. Returns before the job ends.
pub fn print_to_pdf(webview: &PlatformWebview, path: &Path, done: Sender<bool>) -> Result<(), String> {
    // SAFETY: on macOS this is the window's WKWebView, alive during this call on the main thread.
    let webview = unsafe { &*webview.inner().cast::<WKWebView>() };
    let window = webview.window().ok_or("the window is closed")?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    let info = NSPrintInfo::sharedPrintInfo().copy();
    info.setTopMargin(PAGE_MARGIN);
    info.setBottomMargin(PAGE_MARGIN);
    info.setLeftMargin(PAGE_MARGIN);
    info.setRightMargin(PAGE_MARGIN);
    info.setHorizontallyCentered(false);
    info.setVerticallyCentered(false);
    // SAFETY: the constants are AppKit's own, and a saving URL is what the key takes.
    unsafe {
        info.setJobDisposition(NSPrintSaveJob);
        info.dictionary().setObject_forKey(&url, ProtocolObject::from_ref(NSPrintJobSavingURL));
    }

    // SAFETY: called on the main thread, with a print info of our own.
    let operation = unsafe { webview.printOperationWithPrintInfo(&info) };
    operation.setShowsPrintPanel(false);
    operation.setShowsProgressPanel(false);
    // WebKit's print view starts empty, and an empty view prints nothing.
    if let Some(view) = operation.view() {
        view.setFrame(webview.bounds());
    }
    let delegate = PrintDelegate::new(webview.mtm(), done);
    // SAFETY: the selector is the delegate's own, with the signature AppKit
    // calls. AppKit doesn't keep the delegate, so it's leaked to outlive the job.
    unsafe {
        operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
            &window,
            Some(&*Retained::into_raw(delegate).cast()),
            Some(sel!(printOperationDidRun:success:contextInfo:)),
            std::ptr::null_mut(),
        );
    }
    Ok(())
}

impl PrintDelegate {
    fn new(mtm: MainThreadMarker, done: Sender<bool>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Cell::new(Some(done)));
        // SAFETY: NSObject's init has this signature.
        unsafe { msg_send![super(this), init] }
    }
}
