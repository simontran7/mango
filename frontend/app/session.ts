// The core of the app: the open folder, the open note, and saving it.
// Everything that changes which note is open goes through here.

import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, CONFLICT, type FolderChange, type NoteMeta, type Tree } from "../api";
import { readingExtension, readingMode } from "../editor/reading";
import { filesChanged, setKnownFiles } from "../editor/knownFiles";
import { createState, type EditorHooks } from "../editor/setup";
import { commitTableEdits } from "../editor/widgets/table";
import { createOutline } from "../ui/outline";
import { fileTree } from "../ui/tree";
import { $, bare, baseName, dirOf, joinPath, MOD, shiftPath } from "../util";
import { pickImage, saveDroppedFile, savePastedImage } from "./attachments";
import { reportError, setBreadcrumbs, setEdited, setStatus } from "./header";
import { folderIsOpen, setFolderOpen, showEditor } from "./mainPane";
import { pref } from "./prefs";

const SAVE_DELAY_MS = 300;

export const view = new EditorView({ parent: $("editor") });
export const outline = createOutline(view, $("outline"));

/** The note in the editor, if any. */
export let current: string | null = null;
/** Every note in the folder, for the switcher and link checks. */
export let notes: NoteMeta[] = [];
/** Notes opened before the current one, oldest first; orders the quick switcher. */
export const recent: string[] = [];

let tree: Tree = { notes: [], folders: [], assets: [] };
/** Editor state per visited note, so undo history and cursor survive switching. */
const states = new Map<string, EditorState>();
/** The highlighted row in the tree when no note is open (an open PDF). */
let shownFile: string | null = null;

let dirty = false;
/** True while the app itself rewrites the buffer, so it isn't saved back. */
let reloading = false;
let saveTimer: number | undefined;
let saving: Promise<void> = Promise.resolve();

export function setTree(next: Tree): void {
  tree = next;
  notes = next.notes;
  setKnownFiles([...next.notes.map((n) => n.path), ...next.assets]);
  view.dispatch({ effects: filesChanged.of(null) });
  fileTree.show(tree, current ?? shownFile);
}

export const refreshTree = async () => setTree(await api.listTree());

/** Marks a non-note file (a PDF) as the one shown, for the tree's highlight. */
export function showFile(path: string | null): void {
  shownFile = path;
  fileTree.show(tree, current ?? shownFile);
}

/** Saves the open note if it has edits; `force` overwrites a version changed on disk. */
export function save(force = false): Promise<void> {
  window.clearTimeout(saveTimer);
  commitTableEdits(view);
  if (!dirty || !current) return saving;
  const path = current;
  const content = view.state.doc.toString();
  dirty = false;
  saving = saving
    .then(() => api.writeNote(path, content, force))
    .then(
      async () => {
        if (!dirty) setEdited(false);
        // A save can change a note's title.
        await refreshTree();
      },
      (error) => {
        if (path === current) dirty = true;
        if (String(error).startsWith(CONFLICT)) offerConflict(path);
        else setStatus(`Not saved: ${error}`, "error");
      },
    );
  return saving;
}

/** The open note changed on disk while it has edits: keep this version or take the disk's. */
function offerConflict(path: string): void {
  if (path !== current) return;
  window.clearTimeout(saveTimer);
  setStatus(
    `${baseName(path)} was changed in another app`,
    "warning",
    [
      { label: "Keep my version", run: () => void save(true) },
      { label: "Use the other version", run: () => void reload(path) },
    ],
    true,
  );
}

/** Replaces the open note's text with what's on disk now, dropping its edits. */
async function reload(path: string): Promise<void> {
  if (path !== current) return;
  try {
    const text = await api.readNote(path);
    window.clearTimeout(saveTimer);
    dirty = false;
    setEdited(false);
    if (text === view.state.doc.toString()) return;
    reloading = true;
    // The disk's text as it is: no filter reshapes it.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, filter: false });
    reloading = false;
  } catch (error) {
    reportError(error);
  }
}

const hooks: EditorHooks = {
  onChange() {
    outline.schedule();
    if (reloading) return;
    dirty = true;
    setEdited(true);
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void save(), SAVE_DELAY_MS);
  },
  importImage: () => (current ? pickImage(current) : Promise.resolve(null)),
  savePasted: async (file) => {
    const markup = current ? await savePastedImage(current, file) : null;
    if (markup) await refreshTree();
    return markup;
  },
  saveDropped: async (file) => {
    const markup = current ? await saveDroppedFile(current, file) : null;
    if (markup) await refreshTree();
    return markup;
  },
  openHref: (href) => void openHref(href),
};

/** Moves the cursor to `line`, or to the heading named `heading`, and centers it. */
function jumpTo(line?: number, heading?: string): void {
  const doc = view.state.doc;
  if (heading) {
    const want = heading.trim().toLowerCase();
    for (let n = 1; n <= doc.lines; n++) {
      const match = /^#{1,6}\s+(.*?)\s*#*$/.exec(doc.line(n).text);
      if (match && match[1].toLowerCase() === want) {
        line = n;
        break;
      }
    }
  }
  if (!line || line < 1) return;
  const pos = doc.line(Math.min(line, doc.lines)).from;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
}

/** Saves and sets aside the open note (its editor state kept), leaving none open. */
export async function leaveNote(): Promise<void> {
  await save();
  if (!current) return;
  states.set(current, view.state);
  recent.push(current);
  current = null;
}

export async function openNote(path: string, line?: number, heading?: string): Promise<void> {
  await save();
  if (path !== current) {
    let state = states.get(path);
    if (!state) {
      try {
        state = createState(await api.readNote(path), path, hooks, pref("reading"));
      } catch (error) {
        reportError(error);
        return;
      }
    }
    if (current) {
      states.set(current, view.state);
      recent.push(current);
    }
    current = path;
    shownFile = null;
    dirty = false;
    view.setState(state);
    // A cached note may have been left in the other mode.
    view.dispatch({ effects: readingMode.reconfigure(readingExtension(pref("reading"))) });
    outline.refresh();
    setBreadcrumbs(bare(path));
    setEdited(false);
    setStatus("");
    showEditor(true);
    fileTree.show(tree, current);
  } else {
    // Already open, but version history or a PDF may be covering the editor.
    showEditor(true);
  }
  jumpTo(line, heading);
  view.focus();
}

export async function createNote(name: string): Promise<string | null> {
  try {
    const path = await api.createNote(name.endsWith(".md") ? name : `${name}.md`);
    await refreshTree();
    return path;
  } catch (error) {
    reportError(error);
    return null;
  }
}

/** After a move or rename on disk: cached editors are stale, paths shift. */
export async function moved(from: string, to: string): Promise<void> {
  states.clear();
  for (let i = 0; i < recent.length; i++) recent[i] = shiftPath(recent[i], from, to);
  if (current) {
    const next = shiftPath(current, from, to);
    current = null;
    await openNote(next);
  }
  await refreshTree();
}

/** After a delete: drops what was inside, and closes the open note if it went. */
export async function deleted(path: string, undoable: boolean): Promise<void> {
  const gone = (p: string) => p === path || p.startsWith(`${path}/`);
  for (const p of [...states.keys()]) if (gone(p)) states.delete(p);
  const wasOpen = current && gone(current) ? current : null;
  if (wasOpen) {
    // Drop unsaved edits too: the file is in the Trash now.
    window.clearTimeout(saveTimer);
    dirty = false;
    current = null;
    setBreadcrumbs("");
    showEditor(false);
  }
  await refreshTree();
  offerUndo(undoable, wasOpen ? () => openNote(wasOpen) : undefined);
}

/** Says the delete happened, with an Undo (when `undoable`) that restores the item, then runs `afterRestore`. */
export function offerUndo(undoable: boolean, afterRestore?: () => unknown): void {
  if (!undoable) return setStatus("Moved to the Trash", "success");
  setStatus("Moved to the Trash", "success", { label: "Undo", run: () => void undoDelete(afterRestore) });
}

async function undoDelete(afterRestore?: () => unknown): Promise<void> {
  try {
    const restored = await api.undoDelete();
    if (!restored) return;
    await refreshTree();
    await afterRestore?.();
    setStatus(`Restored ${baseName(restored)}`, "success");
  } catch (error) {
    reportError(error);
  }
}

/** Follows a link: URLs open in the browser; note paths and `#headings` open here. */
async function openHref(href: string): Promise<void> {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return openUrl(href);
  const [file, heading] = href.split("#");
  if (!file) return jumpTo(undefined, heading?.replace(/-/g, " "));
  const path = joinPath(dirOf(current ?? ""), decodeURI(file));
  if (path && notes.some((n) => n.path === path)) await openNote(path, undefined, heading?.replace(/-/g, " "));
  else setStatus(`No note at ${file}`, "warning");
}

/** Opens `path`, or the last folder, on the welcome screen. */
export async function openFolder(path?: string): Promise<void> {
  await save();
  try {
    const info = await api.openFolder(path);
    setFolderOpen(true);
    states.clear();
    recent.length = 0;
    current = null;
    const name = info.root.split(/[\\/]/).pop() ?? info.root;
    $("folder-name").textContent = name;
    $("folder-name").title = `${info.root}\nClick to open another folder (${MOD} O)`;
    $("command-center-label").textContent = name;
    setBreadcrumbs("");
    setTree(info);
    showEditor(false);
  } catch (error) {
    if (path) reportError(error);
    showEditor(false);
  }
}

export async function pickFolder(): Promise<void> {
  const path = await api.pickFolder();
  if (path) await openFolder(path);
}

/**
 * Files changed on disk by other programs: refresh the tree, and reload the
 * open note, or offer a choice when it has edits of its own.
 */
async function takeOutsideChanges({ changed, removed, folders }: FolderChange): Promise<void> {
  if (!changed.length && !removed.length && !folders) return;
  for (const path of [...changed, ...removed]) if (path !== current) states.delete(path);
  await refreshTree();
  if (!current) return;
  if (removed.includes(current)) setStatus(`${baseName(current)} was deleted in another app`, "warning");
  else if (changed.includes(current)) {
    if (dirty) offerConflict(current);
    else await reload(current);
  }
}

api.onChange((change) => void takeOutsideChanges(change));

// Never lose an edit: save when the window loses focus or closes. Coming back,
// catch up on changes the watcher may have missed (sleep, a sync tool).
window.addEventListener("blur", () => void save());
window.addEventListener("focus", () => {
  if (folderIsOpen()) void api.reconcile().then(takeOutsideChanges, () => {});
});
