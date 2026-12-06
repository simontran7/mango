//! The app's own notes library: where the notes live, and moving in the folder
//! of notes the user picked back when the app opened folders.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::history;

/// The library's folder name, inside the app's data folder.
const LIBRARY: &str = "Notes";

/// Returns the library under `data_dir`, creating it on first use. A new
/// library takes in the notes at `old`, if any, with their version history.
pub fn prepare(data_dir: &Path, old: Option<&Path>) -> io::Result<PathBuf> {
    let library = data_dir.join(LIBRARY);
    if library.is_dir() {
        return Ok(library);
    }
    fs::create_dir_all(data_dir)?;
    match old.filter(|p| p.is_dir()).map(Path::canonicalize).transpose()? {
        Some(old) => {
            move_folder(&old, &library)?;
            let library = library.canonicalize()?;
            if let Err(e) = history::move_history(data_dir, &old, &library) {
                eprintln!("warning: can't carry version history over to the library: {e}");
            }
        }
        None => fs::create_dir(&library)?,
    }
    Ok(library)
}

/// Moves the folder `from` to `to`; across disks, copies it and then removes it.
fn move_folder(from: &Path, to: &Path) -> io::Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    copy_folder(from, to)?;
    fs::remove_dir_all(from)
}

fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_folder(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(test: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("notes-library-{test}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_new_library_takes_in_the_old_folder() {
        let dir = temp("moves");
        let (data, old) = (dir.join("data"), dir.join("notes"));
        fs::create_dir_all(old.join("sub")).unwrap();
        fs::write(old.join("sub/a.md"), "hi").unwrap();
        let library = prepare(&data, Some(&old)).unwrap();
        assert_eq!(fs::read_to_string(library.join("sub/a.md")).unwrap(), "hi");
        assert!(!old.exists());
        // Once made, the library stays as it is.
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("b.md"), "later").unwrap();
        assert!(!prepare(&data, Some(&old)).unwrap().join("b.md").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn with_no_old_folder_the_library_starts_empty() {
        let dir = temp("empty");
        let library = prepare(&dir.join("data"), None).unwrap();
        assert!(library.is_dir() && fs::read_dir(&library).unwrap().next().is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
