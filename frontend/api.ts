// Typed wrappers around the Rust commands in backend/src/commands/.

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface NoteMeta {
  path: string;
  title: string;
}

/** A search hit. */
export interface LineRef {
  path: string;
  title: string;
  line: number;
  text: string;
}

export interface Tree {
  notes: NoteMeta[];
  /** Every folder, including empty ones. */
  folders: string[];
  /** Non-note files: images and the like. */
  assets: string[];
}

/** A kept earlier version of a note. */
export interface Version {
  /** When it was kept, in ms since the epoch; also its id. */
  savedAt: number;
}

export interface FolderInfo extends Tree {
  root: string;
}

/** How a save's error starts when the file changed on disk since the app read it. */
export const CONFLICT = "conflict: ";

export interface FolderChange {
  changed: string[];
  removed: string[];
  folders: boolean;
}

export const api = {
  /** Opens `path`, or the last folder when omitted. */
  openFolder: (path?: string) => invoke<FolderInfo>("open_folder", { path: path ?? null }),
  pickFolder: () => invoke<string | null>("pick_folder"),
  listTree: () => invoke<Tree>("list_tree"),
  /** Reads the folder again for changes the watcher missed. */
  reconcile: () => invoke<FolderChange>("reconcile"),
  createFolder: (path: string) => invoke<void>("create_folder", { path }),
  readNote: (path: string) => invoke<string>("read_note", { path }),
  /** Saves a note; rejects with an error starting with `CONFLICT` if it changed on disk since read, unless `force`. */
  writeNote: (path: string, content: string, force = false) => invoke<void>("write_note", { path, content, force }),
  createNote: (path: string) => invoke<string>("create_note", { path }),
  /** Moves a note (with `.md`) or folder to the Trash after a native confirm; false if cancelled. */
  /** "trashed" when the item went to a Trash that can't say where, so it can't be put back. */
  deletePath: (path: string) => invoke<"cancelled" | "trashed" | "undoable">("delete_path", { path }),
  /** Puts the last deleted item back from the Trash; its path, or null if nothing to undo. */
  undoDelete: () => invoke<string | null>("undo_delete"),
  /** The note's kept earlier versions, newest first. */
  versions: (path: string) => invoke<Version[]>("versions", { path }),
  /** The note's text as it was at `savedAt`. */
  version: (path: string, savedAt: number) => invoke<string>("version", { path, savedAt }),
  /** Keeps the note as it is on disk now as a version, however recent the last one. */
  keepVersion: (path: string) => invoke<void>("keep_version", { path }),
  /** Moves or renames a note, file or folder, fixing relative links it would break. */
  movePath: (from: string, to: string) => invoke<void>("move_path", { from, to }),
  /** Folder-relative path of an image `target` that note `from` refers to. */
  assetPath: (target: string, from: string) => invoke<string | null>("asset_path", { target, from }),
  /** Saves bytes as `name` (or a free variant) in folder `dir` ("" = root); its root-relative path. */
  saveFile: (dir: string, name: string, bytes: Uint8Array) =>
    invoke<string>("save_file", bytes, { headers: { dir: encodeURIComponent(dir), name: encodeURIComponent(name) } }),
  /** A folder file's raw bytes (root-relative path). */
  readFile: (path: string) => invoke<ArrayBuffer>("read_file", { path }),
  /** Opens a folder file (an image, say) in the system's default app. */
  openAsset: (path: string) => invoke<void>("open_asset", { path }),
  /** Picks an image, copies it beside `note` under `images/`; its note-relative path, or null if cancelled. */
  importImage: (note: string) => invoke<string | null>("import_image", { note }),
  search: (query: string) => invoke<LineRef[]>("search", { query }),

  /** URL the webview can load for an image a note refers to. */
  async assetUrl(target: string, from: string): Promise<string | null> {
    if (/^(https?:|data:)/i.test(target)) return target;
    const abs = await invoke<string | null>("resolve_asset", { target, from });
    return abs && convertFileSrc(abs);
  },

  onChange: (cb: (change: FolderChange) => void): Promise<UnlistenFn> =>
    listen<FolderChange>("folder-changed", (e) => cb(e.payload)),
};
