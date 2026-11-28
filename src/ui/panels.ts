// The file tree, in the style of VS Code's explorer: chevrons, indent
// guides, a selection, and new note / new folder actions that create
// items inline, inside the selected folder.

import type { NoteMeta, Tree } from "../api";
import { openMenu } from "./contextMenu";

export interface TreeHandlers {
  open(path: string): void;
  /** `path` is folder-relative, without `.md`. */
  createNote(path: string): Promise<void>;
  createFolder(path: string): Promise<void>;
  /** `path` is a note (with `.md`) or a folder. */
  remove(path: string): Promise<void>;
  /** Moves or renames a note, file or folder; both paths root-relative. */
  move(from: string, to: string): Promise<void>;
  /** Opens a non-note file in the system's default app. */
  openAsset(path: string): void;
  /** Opens a PDF in the main pane. */
  openPdf(path: string): void;
}

interface Folder {
  folders: Map<string, Folder>;
  notes: NoteMeta[];
  assets: string[];
}

type Pending = { kind: "note" | "folder"; parent: string };

const treeRoot = document.getElementById("tree")!;
const INDENT_PX = 12;
const CHEVRON = `<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M6 4l4 4-4 4V4z"/></svg>`;
// Solid folder: a darker back with its tab, and a lighter front panel.
const FOLDER_ICON = `<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" opacity=".6" d="M1.5 4.6A2 2 0 0 1 3.5 2.6h2.4c.4 0 .8.16 1.1.44l1 .96h4.5a2 2 0 0 1 2 2V11.5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2z"/><rect x="1.5" y="5.4" width="13" height="8.1" rx="2.2" fill="currentColor"/></svg>`;
// Outlined page with a folded corner: lighter than the solid folders, so they lead.
const NOTE_ICON = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 1.75h4.25l3.25 3.25v7.75a1.75 1.75 0 0 1-1.75 1.75h-5.75a1.75 1.75 0 0 1-1.75-1.75v-9.25a1.75 1.75 0 0 1 1.75-1.75z"/><path d="M9.25 1.75v2.5a.75.75 0 0 0 .75.75h2.5"/></svg>`;
// Picture frame with a sun and a hill, for image files.
const IMAGE_ICON = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><circle cx="5.75" cy="6.5" r="1.1"/><path d="M2 12l3.6-3.4a1 1 0 0 1 1.4 0L9.5 11l1.4-1.3a1 1 0 0 1 1.4 0L14 11.5"/></svg>`;
// Blank page for any other file.
const FILE_ICON = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M5 1.75h4.25l3.25 3.25v7.75a1.75 1.75 0 0 1-1.75 1.75h-5.75a1.75 1.75 0 0 1-1.75-1.75v-9.25a1.75 1.75 0 0 1 1.75-1.75z"/></svg>`;
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp)$/i;

/** Folder colors, muted to sit with the olive accent; each folder keeps one, picked from a hash of its path. */
const FOLDER_COLORS = ["#8a8f5c", "#c0714f", "#5f7fa3", "#c9a44a", "#6f9a72", "#b97a8c", "#4f8f8a", "#9a8f7d"];

function folderColor(path: string): string {
  let h = 0;
  for (const ch of path) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FOLDER_COLORS[h % FOLDER_COLORS.length];
}

const openFolders = new Set<string>();
let tree: Tree = { notes: [], folders: [], assets: [] };
let current: string | null = null;
let handlers: TreeHandlers | null = null;
/** The row last clicked; new items go in it (a folder) or beside it (a note). */
let selected: { path: string; folder: boolean } | null = null;
let pending: Pending | null = null;
/** The row being renamed inline. */
let renaming: string | null = null;
/** The row being dragged. */
let dragging: { path: string; folder: boolean } | null = null;

const parentOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

function build(): Folder {
  const root: Folder = { folders: new Map(), notes: [], assets: [] };
  const folderAt = (path: string): Folder => {
    let folder = root;
    for (const part of path ? path.split("/") : []) {
      let next = folder.folders.get(part);
      if (!next) {
        next = { folders: new Map(), notes: [], assets: [] };
        folder.folders.set(part, next);
      }
      folder = next;
    }
    return folder;
  };
  for (const path of tree.folders) folderAt(path);
  for (const note of tree.notes) folderAt(parentOf(note.path)).notes.push(note);
  for (const asset of tree.assets ?? []) folderAt(parentOf(asset)).assets.push(asset);
  return root;
}

function row(depth: number, cls: string, label: string, title?: string, color?: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = `tree-row ${cls}`;
  button.style.paddingLeft = `${8 + depth * INDENT_PX}px`;
  const twisty = document.createElement("span");
  twisty.className = "tree-twisty";
  const isFolder = cls.includes("tree-folder");
  if (isFolder) twisty.innerHTML = CHEVRON;
  const icon = document.createElement("span");
  icon.className = "tree-icon";
  icon.innerHTML = isFolder ? FOLDER_ICON : cls.includes("tree-asset") ? (IMAGE_EXT.test(label) ? IMAGE_ICON : FILE_ICON) : NOTE_ICON;
  if (color) icon.style.color = color;
  const text = document.createElement("span");
  text.className = "tree-label";
  text.textContent = label;
  button.append(twisty, icon, text);
  if (title) button.title = title;
  return button;
}

/** A right-click menu for a tree row. */
function showMenu(e: MouseEvent, path: string, folder: boolean): void {
  selected = { path, folder };
  render();
  const label = folder ? "Delete Folder" : /\.md$/i.test(path) ? "Delete Note" : "Delete File";
  openMenu(e, [
    {
      label: "Rename",
      run: () => {
        renaming = path;
        render();
      },
    },
    { label, danger: true, run: () => void handlers?.remove(path) },
  ]);
}

/** Where a drop on this row lands: into a folder row, beside a file row. */
const dropFolder = (row: HTMLElement | null): string =>
  !row ? "" : row.dataset.folder === "1" ? row.dataset.path! : parentOf(row.dataset.path!);

/** Whether `dragging` may drop into folder `into`: not where it already is, nor into itself. */
function canDrop(into: string, drag = dragging): boolean {
  if (!drag) return false;
  if (parentOf(drag.path) === into) return false;
  return !(drag.folder && (into === drag.path || into.startsWith(`${drag.path}/`)));
}

/** A tree row's shared behavior: right-click menu, and dragging it elsewhere. */
function wire(button: HTMLButtonElement, path: string, folder: boolean): void {
  button.dataset.path = path;
  button.dataset.folder = folder ? "1" : "";
  button.draggable = true;
  button.addEventListener("contextmenu", (e) => showMenu(e, path, folder));
  button.addEventListener("dragstart", (e) => {
    dragging = { path, folder };
    e.dataTransfer?.setData("text/plain", path);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  });
  button.addEventListener("dragend", () => {
    dragging = null;
    clearDropTarget();
  });
}

function clearDropTarget(): void {
  treeRoot.classList.remove("drop-root");
  for (const el of treeRoot.querySelectorAll(".drop-target")) el.classList.remove("drop-target");
}

/** Highlights the folder a drop would land in (the whole tree for the root). */
function showDropTarget(into: string): void {
  clearDropTarget();
  if (!into) treeRoot.classList.add("drop-root");
  else treeRoot.querySelector<HTMLElement>(`.tree-folder[data-path="${CSS.escape(into)}"]`)?.classList.add("drop-target");
}

/** The inline box for renaming a row, prefilled with its name (notes without `.md`). */
function renameInput(depth: number, path: string, folder: boolean): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "tree-input";
  wrap.style.paddingLeft = `${8 + depth * INDENT_PX + 16 + 22}px`;
  const box = document.createElement("input");
  box.spellcheck = false;
  const isNote = !folder && /\.md$/i.test(path);
  const name = path.slice(path.lastIndexOf("/") + 1);
  box.value = isNote ? name.replace(/\.md$/i, "") : name;
  let done = false;
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    renaming = null;
    const next = box.value.trim().replace(/\//g, "");
    if (commit && next && next !== box.defaultValue && handlers) {
      const parent = parentOf(path);
      const to = `${parent ? `${parent}/` : ""}${isNote ? `${next.replace(/\.md$/i, "")}.md` : next}`;
      if (to !== path) await moved(path, to, folder);
    }
    render();
  };
  box.defaultValue = box.value;
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void finish(true);
    else if (e.key === "Escape") void finish(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  box.addEventListener("blur", () => void finish(true));
  wrap.append(box);
  queueMicrotask(() => {
    box.focus();
    box.select();
  });
  return wrap;
}

/** Runs a move, carrying open folders and the selection to the new path. */
async function moved(from: string, to: string, folder: boolean): Promise<void> {
  if (!handlers) return;
  const shift = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
  await handlers.move(from, to);
  if (folder) for (const p of [...openFolders]) if (shift(p) !== p) openFolders.delete(p), openFolders.add(shift(p));
  if (selected) selected = { ...selected, path: shift(selected.path) };
  const parent = parentOf(to);
  if (parent) openFolders.add(parent);
}

/** The inline name box VS Code shows for a new file or folder. */
function input(depth: number, kind: Pending["kind"], parent: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "tree-input";
  wrap.style.paddingLeft = `${8 + depth * INDENT_PX + 16 + 22}px`;
  const box = document.createElement("input");
  box.spellcheck = false;
  box.placeholder = kind === "note" ? "Note name" : "Folder name";
  let done = false;
  const finish = async (commit: boolean) => {
    if (done) return;
    done = true;
    pending = null;
    const name = box.value.trim().replace(/^\/+|\/+$/g, "");
    if (commit && name && handlers) {
      const path = parent ? `${parent}/${name}` : name;
      if (kind === "note") await handlers.createNote(path.replace(/\.md$/, ""));
      else {
        await handlers.createFolder(path);
        openFolders.add(path);
        selected = { path, folder: true };
      }
    }
    render();
  };
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void finish(true);
    else if (e.key === "Escape") void finish(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  box.addEventListener("blur", () => void finish(true));
  wrap.append(box);
  queueMicrotask(() => box.focus());
  return wrap;
}

function render(): void {
  const list = (folder: Folder, prefix: string, depth: number): HTMLUListElement => {
    const ul = document.createElement("ul");
    // The guide runs under the parent folder's chevron.
    if (depth > 0) ul.style.setProperty("--guide", `${8 + (depth - 1) * INDENT_PX + 8}px`);
    if (pending && pending.parent === prefix) {
      const li = document.createElement("li");
      li.append(input(depth, pending.kind, prefix));
      ul.append(li);
    }
    for (const [name, child] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      const isOpen = openFolders.has(path);
      const li = document.createElement("li");
      if (renaming === path) {
        li.append(renameInput(depth, path, true));
        ul.append(li);
        continue;
      }
      const button = row(depth, `tree-folder${isOpen ? " open" : ""}`, name, undefined, folderColor(path));
      if (selected?.path === path) button.classList.add("selected");
      button.addEventListener("click", () => {
        if (isOpen) openFolders.delete(path);
        else openFolders.add(path);
        selected = { path, folder: true };
        render();
      });
      wire(button, path, true);
      li.append(button);
      if (isOpen) li.append(list(child, path, depth + 1));
      ul.append(li);
    }
    for (const note of [...folder.notes].sort((a, b) => a.path.localeCompare(b.path))) {
      const li = document.createElement("li");
      if (renaming === note.path) {
        li.append(renameInput(depth, note.path, false));
        ul.append(li);
        continue;
      }
      const button = row(depth, "tree-note", fileName(note.path), note.title);
      if (note.path === current) button.classList.add("active");
      if (selected?.path === note.path) button.classList.add("selected");
      button.addEventListener("click", () => {
        selected = { path: note.path, folder: false };
        handlers?.open(note.path);
      });
      wire(button, note.path, false);
      li.append(button);
      ul.append(li);
    }
    for (const asset of [...folder.assets].sort((a, b) => a.localeCompare(b))) {
      const li = document.createElement("li");
      if (renaming === asset) {
        li.append(renameInput(depth, asset, false));
        ul.append(li);
        continue;
      }
      // Assets keep their extension, so "photo.png" reads as a file, not a note.
      const button = row(depth, "tree-asset", asset.slice(asset.lastIndexOf("/") + 1), "Open in the default app");
      if (selected?.path === asset) button.classList.add("selected");
      if (asset === current) button.classList.add("active");
      const isPdf = /\.pdf$/i.test(asset);
      if (isPdf) button.title = "Open (double-click: default app)";
      button.addEventListener("click", () => {
        selected = { path: asset, folder: false };
        if (isPdf) handlers?.openPdf(asset);
        else render();
      });
      button.addEventListener("dblclick", () => handlers?.openAsset(asset));
      wire(button, asset, false);
      li.append(button);
      ul.append(li);
    }
    return ul;
  };
  treeRoot.replaceChildren(list(build(), "", 0));
  treeRoot.querySelector(".active")?.scrollIntoView({ block: "nearest" });
}

export function renderTree(next: Tree, open: string | null, on: TreeHandlers): void {
  tree = next;
  handlers = on;
  if (open !== current && open) {
    // Reveal the open note, like VS Code's "auto reveal".
    const parts = open.split("/");
    for (let i = 1; i < parts.length; i++) openFolders.add(parts.slice(0, i).join("/"));
    selected = { path: open, folder: false };
  }
  current = open;
  render();
}

/** Starts an inline new note or folder in the selected folder (or the selected note's folder). */
export function startCreate(kind: Pending["kind"]): void {
  const parent = !selected ? "" : selected.folder ? selected.path : parentOf(selected.path);
  if (parent) openFolders.add(parent);
  pending = { kind, parent };
  render();
}

// Clicking empty space below the rows selects the folder root, so new items go there.
treeRoot.addEventListener("click", (e) => {
  if (e.target === treeRoot) {
    selected = null;
    render();
  }
});

// Dropping: onto a folder moves into it, onto a file beside it, onto empty space to the root.
treeRoot.addEventListener("dragover", (e) => {
  if (!dragging) return;
  const into = dropFolder((e.target as HTMLElement).closest<HTMLElement>(".tree-row"));
  if (!canDrop(into)) {
    clearDropTarget();
    return;
  }
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  showDropTarget(into);
});
treeRoot.addEventListener("dragleave", (e) => {
  if (!treeRoot.contains(e.relatedTarget as Node)) clearDropTarget();
});
treeRoot.addEventListener("drop", (e) => {
  e.preventDefault();
  clearDropTarget();
  const drag = dragging;
  dragging = null;
  if (!drag) return;
  const into = dropFolder((e.target as HTMLElement).closest<HTMLElement>(".tree-row"));
  if (!canDrop(into, drag)) return;
  const name = drag.path.slice(drag.path.lastIndexOf("/") + 1);
  void moved(drag.path, into ? `${into}/${name}` : name, drag.folder).then(render);
});
