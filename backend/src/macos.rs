//! macOS-only setup and services.

use std::path::{Path, PathBuf};

use objc2_foundation::{NSFileManager, NSString, NSURL, NSUserDefaults};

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
