// The core of the app: the open folder, the open note, and saving it.
// Everything that changes which note is open goes through here.

import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, CONFLICT, type FolderChange, type NoteMeta, reloadAssets, type Tree } from "../api";
import { readingExtension, readingMode } from "../editor/reading";
import { filesChanged, setKnownFiles } from "../editor/knownFiles";
import { type EditorHooks, type MediaHooks, NO_HOOKS } from "../editor/hooks";
import { createState } from "../editor/setup";
import { commitTableEdits } from "../editor/widgets/table";
import { createOutline } from "../ui/outline";
import { fileTree } from "../ui/tree";
import { $, bare, baseName, decodePath, dirOf, hasScheme, joinPath, MOD, shiftPath } from "../util";
import { pickImage, saveDroppedFile, savePastedImage } from "./attachments";
import { reportError, setBreadcrumbs, setEdited, setStatus } from "./header";
import { folderIsOpen, setFolderOpen, showEditor, showWelcome } from "./mainPane";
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

/** The untitled note is in the editor: not in any folder yet, so `current` is null. */
let drafting = false;
/** The untitled note's save dialog is up. */
let picking = false;

let tree: Tree = { notes: [], folders: [], assets: [] };
/** Editor state per visited note, so undo history and cursor survive switching. */
const states = new Map<string, EditorState>();
/** The highlighted row in the tree when no note is open (an open PDF or image). */
let shownFile: string | null = null;

let dirty = false;
/** True while the app itself rewrites the buffer, so it isn't saved back. */
let reloading = false;
let saveTimer: number | undefined;
let saving: Promise<void> = Promise.resolve();

function setTree(next: Tree): void {
  tree = next;
  notes = next.notes;
  setKnownFiles([...next.notes.map((n) => n.path), ...next.assets]);
  view.dispatch({ effects: filesChanged.of(null) });
  fileTree.show(tree, current ?? shownFile);
}

export const refreshTree = async () => setTree(await api.listTree());

/** Marks a non-note file (a PDF or an image) as the one shown, for the tree's highlight. */
export function showFile(path: string | null): void {
  shownFile = path;
  fileTree.show(tree, current ?? shownFile);
}

/** Saves the open note if it has edits; `force` overwrites a version changed on disk. */
export function save(force = false): Promise<void> {
  window.clearTimeout(saveTimer);
  commitTableEdits(view);
  if (drafting) return keepDraft();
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

/** Keeps the untitled note's edits in the app's data folder. */
function keepDraft(): Promise<void> {
  if (!dirty) return saving;
  const content = view.state.doc.toString();
  dirty = false;
  saving = saving
    .then(() => api.writeDraft(content))
    .catch((error) => {
      if (drafting) dirty = true;
      setStatus(`Not saved: ${error}`, "error");
    });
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

/** Images and files are saved beside the note, so the untitled one must be saved first. */
async function needsFile(): Promise<null> {
  if (drafting) setStatus("Save the note first to add files to it", "warning", { label: "Save", run: () => void saveNote() });
  return null;
}

/** Set at startup: what a note's images and PDFs do lives in modules that need this one. */
let mediaHooks: MediaHooks = NO_HOOKS;
export const setMediaHooks = (hooks: MediaHooks) => (mediaHooks = hooks);

const hooks: EditorHooks = {
  onChange() {
    outline.schedule();
    if (reloading) return;
    dirty = true;
    setEdited(true);
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void save(), SAVE_DELAY_MS);
  },
  importImage: () => (current ? pickImage(current) : needsFile()),
  savePasted: async (file) => {
    const markup = current ? await savePastedImage(current, file) : await needsFile();
    if (markup) await refreshTree();
    return markup;
  },
  saveDropped: async (file) => {
    const markup = current ? await saveDroppedFile(current, file) : await needsFile();
    if (markup) await refreshTree();
    return markup;
  },
  openHref: (href) => void openHref(href),
  openPdf: (target, page) => mediaHooks.openPdf(target, page),
  imageMenu: (event, target, remove) => mediaHooks.imageMenu(event, target, remove),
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
  drafting = false;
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
    drafting = false;
    shownFile = null;
    dirty = false;
    view.setState(state);
    // A cached note may have been left in the other mode.
    view.dispatch({ effects: readingMode.reconfigure(readingExtension(pref("reading"))) });
    outline.refresh();
    setBreadcrumbs(bare(path));
    setEdited(false);
    setStatus("");
    showEditor();
    fileTree.show(tree, current);
  } else {
    // Already open, but version history may be covering the editor.
    showEditor();
  }
  jumpTo(line, heading);
  view.focus();
}

/** Opens the untitled note, as it was left. */
export async function openDraft(): Promise<void> {
  await save();
  if (!drafting) {
    let text: string;
    try {
      text = await api.readDraft();
    } catch (error) {
      reportError(error);
      return;
    }
    await leaveNote();
    // The save failed or hit a conflict, and says so.
    if (dirty) return;
    drafting = true;
    shownFile = null;
    view.setState(createState(text, "", hooks, pref("reading")));
    outline.refresh();
    setBreadcrumbs("Untitled");
    setEdited(text !== "");
    setStatus("");
    showEditor({ untitled: true });
    fileTree.show(tree, null);
  }
  view.focus();
}

/** ⌘S: saves the open note now; the untitled one asks where, then opens that folder. */
export async function saveNote(): Promise<void> {
  await save();
  if (!drafting || picking) return;
  picking = true;
  try {
    const path = await api.pickDraftFile(draftName(view.state.doc.toString()));
    if (!path || !drafting) return;
    // Takes in what was typed since.
    await save();
    const { folder, note } = await api.saveDraft(path, view.state.doc.toString());
    await api.writeDraft("");
    const { selection } = view.state;
    await openFolder(folder);
    // It couldn't be opened, and says so.
    if (drafting) return;
    await openNote(note);
    if (current === note && selection.main.to <= view.state.doc.length) view.dispatch({ selection, scrollIntoView: true });
  } catch (error) {
    reportError(error);
  } finally {
    picking = false;
  }
}

/** A file name for the untitled note: its first line of text, without markup. */
export function draftName(text: string): string {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  const name = line
    .replace(/^\s*(#{1,6}|[-*+>]|\d+\.)\s+/, "")
    .replace(/[\\/:*?"<>|`]/g, "")
    .replace(/^[.\s]+/, "");
  return [...name].slice(0, 60).join("").trim() || "Untitled";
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
    showWelcome();
  } else if (!current && shownFile && gone(shownFile)) {
    // The PDF or image on screen went.
    shownFile = null;
    setBreadcrumbs("");
    showWelcome();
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
  if (hasScheme(href)) return openUrl(href);
  const [file, heading] = href.split("#");
  const title = heading && decodePath(heading).replace(/-/g, " ");
  if (!file) return jumpTo(undefined, title);
  const path = joinPath(dirOf(current ?? ""), decodePath(file));
  if (path && notes.some((n) => n.path === path)) await openNote(path, undefined, title);
  else setStatus(`No note at ${file}`, "warning");
}

/** Opens `path` on the welcome screen. Without it, shows the folder already open (a reloaded window), if any. */
export async function openFolder(path?: string): Promise<void> {
  await save();
  // The save failed or hit a conflict, and says so: stay, or the edits would be lost.
  if (dirty) return;
  try {
    const info = await api.openFolder(path);
    if (!info) {
      $("welcome-new").textContent = (await api.readDraft()) ? "Continue untitled note" : "New note";
      return;
    }
    const left = drafting && (await api.readDraft()) !== "";
    drafting = false;
    setFolderOpen(true);
    states.clear();
    recent.length = 0;
    current = null;
    shownFile = null;
    $("welcome-new").textContent = "New note";
    $("folder-name").textContent = info.root.split(/[\\/]/).pop() || info.root;
    $("folder-name").title = `${info.root}\nClick to open another folder (${MOD} O)`;
    setBreadcrumbs("");
    setEdited(false);
    setStatus("");
    setTree(info);
    showWelcome();
    if (left) setStatus("Your untitled note is kept", "info", { label: "Continue", run: () => void openDraft() });
  } catch (error) {
    if (path) reportError(error);
    else showWelcome(String(error));
  }
}

/** Asks for a folder and opens it. */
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
  // Says only that some non-note file changed, not which.
  if (folders) reloadAssets();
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
