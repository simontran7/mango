// Typed wrappers around the Rust commands in backend/src/commands/.

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isWebOrData } from "./util";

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

/** Where a draft was saved: the folder to open, and the note's path in it. */
export interface SavedDraft {
  folder: string;
  note: string;
}

/** How a save's error starts when the file changed on disk since the app read it. */
export const CONFLICT = "conflict: ";

export interface FolderChange {
  changed: string[];
  removed: string[];
  folders: boolean;
}

/**
 * Goes in the URL of every image from the folder. The webview caches images
 * by URL, so one replaced on disk would keep showing its old version.
 */
let assetVersion = Date.now();
const versioned = (url: string) => `${url.replace(/\?v=\d+$/, "")}?v=${assetVersion}`;

/** Loads the images on screen again, after files changed on disk. */
export function reloadAssets(): void {
  assetVersion++;
  const base = convertFileSrc("");
  for (const img of document.querySelectorAll("img")) {
    if (img.src.startsWith(base)) img.src = versioned(img.src);
  }
}

export const api = {
  /** Opens `path`; when omitted, returns the folder already open (a reloaded window), or null if none is. */
  openFolder: (path?: string) => invoke<FolderInfo | null>("open_folder", { path: path ?? null }),
  /** Asks for a folder to open; null if cancelled. */
  pickFolder: () => invoke<string | null>("pick_folder"),
  listTree: () => invoke<Tree>("list_tree"),
  /** Reads the folder again for changes the watcher missed. */
  reconcile: () => invoke<FolderChange>("reconcile"),
  createFolder: (path: string) => invoke<void>("create_folder", { path }),
  readNote: (path: string) => invoke<string>("read_note", { path }),
  /** Saves a note; rejects with an error starting with `CONFLICT` if it changed on disk since read, unless `force`. */
  writeNote: (path: string, content: string, force = false) => invoke<void>("write_note", { path, content, force }),
  createNote: (path: string) => invoke<string>("create_note", { path }),
  /**
   * Moves a note (with `.md`), file or folder to the Trash after a native confirm.
   * "trashed" when the Trash can't say where it put the item, so it can't be put back.
   */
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
  /** The untitled note's text, "" if there is none. */
  readDraft: () => invoke<string>("read_draft"),
  /** Keeps the untitled note across launches; empty text removes it. */
  writeDraft: (content: string) => invoke<void>("write_draft", { content }),
  /** Asks where to save the untitled note, suggesting `name`; the file's path, or null if cancelled. */
  pickDraftFile: (name: string) => invoke<string | null>("pick_draft_file", { name }),
  saveDraft: (path: string, content: string) => invoke<SavedDraft>("save_draft", { path, content }),
  /** Asks where to save the page's print sheet as a PDF named `name`, and writes it; its path, or null if cancelled. */
  exportPdf: (name: string) => invoke<string | null>("export_pdf", { name }),
  search: (query: string) => invoke<LineRef[]>("search", { query }),

  /** URL the webview can load for an image a note refers to. */
  async assetUrl(target: string, from: string): Promise<string | null> {
    if (isWebOrData(target)) return target;
    const abs = await invoke<string | null>("resolve_asset", { target, from }).catch(() => null);
    return abs && versioned(convertFileSrc(abs));
  },

  onChange: (cb: (change: FolderChange) => void): Promise<UnlistenFn> =>
    listen<FolderChange>("folder-changed", (e) => cb(e.payload)),
};
