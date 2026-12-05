//! Backend of the notes app. It owns everything on disk: reading and
//! writing notes, watching the folder for outside edits, the note index,
//! and search. The frontend draws everything else.

mod commands;
mod folder;
mod history;
mod index;
#[cfg(target_os = "macos")]
mod macos;
mod open_folder;
mod relink;
mod search;
mod state;
mod watch;

use commands::{files, notes, open, tools};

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
            tools::search,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
