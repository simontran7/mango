//! Mango's backend. It owns everything on disk: reading and
//! writing notes, watching the open folder for outside edits, the note index,
//! and search. The frontend draws everything else.

mod commands;
mod folder;
mod history;
mod index;
#[cfg(target_os = "macos")]
mod macos;
mod markdown;
mod open_folder;
mod relink;
mod search;
mod state;
mod trashed;
mod watch;
#[cfg(windows)]
mod webview2;

use commands::{draft, export, files, notes, open, search as search_command};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    macos::configure_text_checking();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state::AppState::default())
        .invoke_handler(tauri::generate_handler![
            open::open_folder,
            open::pick_folder,
            open::list_tree,
            open::reconcile,
            notes::create_folder,
            notes::read_note,
            notes::write_note,
            notes::create_note,
            files::move_path,
            files::delete_path,
            files::undo_delete,
            notes::versions,
            notes::version,
            notes::keep_version,
            files::import_image,
            files::save_file,
            files::read_file,
            files::open_asset,
            files::asset_path,
            files::resolve_asset,
            draft::read_draft,
            draft::write_draft,
            draft::pick_draft_file,
            draft::save_draft,
            export::export_pdf,
            search_command::search,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
