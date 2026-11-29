// Typed wrappers around the Rust commands in backend/src/lib.rs.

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

export interface FolderInfo extends Tree {
  root: string;
}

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
  createFolder: (path: string) => invoke<void>("create_folder", { path }),
  readNote: (path: string) => invoke<string>("read_note", { path }),
  writeNote: (path: string, content: string) => invoke<void>("write_note", { path, content }),
  createNote: (path: string) => invoke<string>("create_note", { path }),
  /** Moves a note (with `.md`) or folder to the Trash after a native confirm; false if cancelled. */
  deletePath: (path: string) => invoke<boolean>("delete_path", { path }),
  /** Moves or renames a note, file or folder, fixing relative links it would break. */
  movePath: (from: string, to: string) => invoke<void>("move_path", { from, to }),
  /** Picks an image, copies it beside `note` under `images/`; its note-relative path, or null if cancelled. */
  /** Opens a folder file (an image, say) in the system's default app. */
  /** Folder-relative path of an image `target` that note `from` refers to. */
  assetPath: (target: string, from: string) => invoke<string | null>("asset_path", { target, from }),
  /** Saves bytes as `name` (or a free variant) in folder `dir` ("" = root); its root-relative path. */
  saveFile: (dir: string, name: string, bytes: Uint8Array) =>
    invoke<string>("save_file", bytes, { headers: { dir: encodeURIComponent(dir), name: encodeURIComponent(name) } }),
  /** A folder file's raw bytes (root-relative path). */
  readFile: (path: string) => invoke<ArrayBuffer>("read_file", { path }),
  openAsset: (path: string) => invoke<void>("open_asset", { path }),
  importImage: (note: string) => invoke<string | null>("import_image", { note }),
  /** Saves image bytes beside `note` under `images/` as `name` (or a free variant); its note-relative path. */
  saveImage: (note: string, name: string, bytes: Uint8Array) =>
    invoke<string>("save_image", bytes, {
      headers: { note: encodeURIComponent(note), name: encodeURIComponent(name) },
    }),
  search: (query: string) => invoke<LineRef[]>("search", { query }),
  renderTikz: (code: string) => invoke<string>("render_tikz", { code }),

  /** URL the webview can load for an image a note refers to. */
  async assetUrl(target: string, from: string): Promise<string | null> {
    if (/^(https?:|data:)/i.test(target)) return target;
    const abs = await invoke<string | null>("resolve_asset", { target, from });
    return abs && convertFileSrc(abs);
  },

  onChange: (cb: (change: FolderChange) => void): Promise<UnlistenFn> =>
    listen<FolderChange>("folder-changed", (e) => cb(e.payload)),
};
