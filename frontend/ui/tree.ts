// The file tree: colored folder icons that open and close, indent guides, a
// selection, inline rename, drag and drop, and new note / new folder actions
// that create items inline, inside the selected folder.

import type { NoteMeta, Tree } from "../api";
import { dirOf, shiftPath } from "../util";
import { openMenu } from "./contextMenu";
import { collect } from "./finderFiles";
import { FOLDER_ICON, FOLDER_OPEN_ICON, folderColor, iconFor } from "./fileIcons";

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
  /** Copies files dropped from Finder, each into its folder ("" = root). */
  importFiles(files: { dir: string; file: File }[]): Promise<void>;
}

type ItemKind = "note" | "folder";

/** A folder of the tree, built from the flat lists the backend sends. */
interface Folder {
  folders: Map<string, Folder>;
  notes: NoteMeta[];
  assets: string[];
}

/** A row the tree acts on: its path, and whether it's a folder. */
interface Item {
  path: string;
  folder: boolean;
}

/** Per nesting level: about an icon's width, since no chevron marks the depth. */
const INDENT_PX = 16;
/** A private drag type, not text/plain, which the editor would insert as text. */
const DRAG_TYPE = "application/x-notes-path";

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const childPath = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
const indent = (depth: number) => `${8 + depth * INDENT_PX}px`;

export class FileTree {
  private handlers: TreeHandlers | null = null;
  private tree: Tree = { notes: [], folders: [], assets: [] };
  /** The note or file shown in the main pane. */
  private shown: string | null = null;
  private readonly openFolders = new Set<string>();
  /** The row last clicked; new items go in it (a folder) or beside it (a file). */
  private selected: Item | null = null;
  /** A new note or folder being named inline, and the folder it goes in. */
  private pending: { kind: ItemKind; parent: string } | null = null;
  /** The row being renamed inline. */
  private renaming: string | null = null;
  private dragging: Item | null = null;

  constructor(private readonly root: HTMLElement) {
    this.listen();
  }

  /** Sets what the tree's actions do; called once at startup. */
  setHandlers(handlers: TreeHandlers): void {
    this.handlers = handlers;
  }

  /** Draws `tree`, with `shown` (the note or file in the main pane) highlighted and revealed. */
  show(tree: Tree, shown: string | null): void {
    this.tree = tree;
    if (shown && shown !== this.shown) {
      // Reveal it, like VS Code's "auto reveal".
      for (let dir = dirOf(shown); dir; dir = dirOf(dir)) this.openFolders.add(dir);
      this.selected = { path: shown, folder: false };
    }
    this.shown = shown;
    this.render();
  }

  /** Starts an inline new note or folder in the selected folder (or the selected file's folder). */
  startCreate(kind: ItemKind): void {
    const parent = !this.selected ? "" : this.selected.folder ? this.selected.path : dirOf(this.selected.path);
    if (parent) this.openFolders.add(parent);
    this.pending = { kind, parent };
    this.render();
  }

  private render(): void {
    this.root.replaceChildren(this.list(this.build(), "", 0));
    this.root.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }

  private build(): Folder {
    const root: Folder = { folders: new Map(), notes: [], assets: [] };
    const folderAt = (path: string): Folder => {
      let folder = root;
      for (const part of path ? path.split("/") : []) {
        let next = folder.folders.get(part);
        if (!next) folder.folders.set(part, (next = { folders: new Map(), notes: [], assets: [] }));
        folder = next;
      }
      return folder;
    };
    for (const path of this.tree.folders) folderAt(path);
    for (const note of this.tree.notes) folderAt(dirOf(note.path)).notes.push(note);
    for (const asset of this.tree.assets) folderAt(dirOf(asset)).assets.push(asset);
    return root;
  }

  /** The rows of `folder` (at `prefix`): a pending new item, folders, notes, then other files. */
  private list(folder: Folder, prefix: string, depth: number): HTMLUListElement {
    const ul = document.createElement("ul");
    // The guide runs under the parent folder's icon (2px margin + half its 17px width).
    if (depth > 0) ul.style.setProperty("--guide", `${8 + (depth - 1) * INDENT_PX + 10}px`);
    const add = (...children: HTMLElement[]) => {
      const li = document.createElement("li");
      li.append(...children);
      ul.append(li);
    };
    if (this.pending?.parent === prefix) add(this.createInput(depth, this.pending.kind, prefix));
    for (const [name, child] of [...folder.folders].sort(([a], [b]) => a.localeCompare(b))) {
      const path = childPath(prefix, name);
      if (this.renaming === path) {
        add(this.renameInput(depth, { path, folder: true }));
        continue;
      }
      const isOpen = this.openFolders.has(path);
      const button = this.row(depth, { path, folder: true }, name, { html: isOpen ? FOLDER_OPEN_ICON : FOLDER_ICON, color: folderColor(path) });
      button.classList.add("tree-folder");
      button.classList.toggle("open", isOpen);
      button.addEventListener("click", () => {
        if (isOpen) this.openFolders.delete(path);
        else this.openFolders.add(path);
        this.selected = { path, folder: true };
        this.render();
      });
      if (isOpen) add(button, this.list(child, path, depth + 1));
      else add(button);
    }
    for (const note of [...folder.notes].sort((a, b) => a.path.localeCompare(b.path))) {
      if (this.renaming === note.path) {
        add(this.renameInput(depth, { path: note.path, folder: false }));
        continue;
      }
      const name = baseName(note.path).replace(/\.md$/, "");
      const button = this.row(depth, { path: note.path, folder: false }, name, iconFor(baseName(note.path)));
      button.classList.add("tree-note");
      // A tooltip that repeats the label only lingers over the editor (WebKit).
      if (note.title !== name) button.title = note.title;
      button.addEventListener("click", () => {
        this.selected = { path: note.path, folder: false };
        this.handlers?.open(note.path);
      });
      add(button);
    }
    for (const asset of [...folder.assets].sort((a, b) => a.localeCompare(b))) {
      if (this.renaming === asset) {
        add(this.renameInput(depth, { path: asset, folder: false }));
        continue;
      }
      // Assets keep their extension, so "photo.png" reads as a file, not a note.
      const button = this.row(depth, { path: asset, folder: false }, baseName(asset), iconFor(baseName(asset)));
      button.classList.add("tree-asset");
      const isPdf = /\.pdf$/i.test(asset);
      button.title = isPdf ? "Open (double-click: default app)" : "Open in the default app";
      button.addEventListener("click", () => {
        this.selected = { path: asset, folder: false };
        if (isPdf) this.handlers?.openPdf(asset);
        else this.render();
      });
      button.addEventListener("dblclick", () => this.handlers?.openAsset(asset));
      add(button);
    }
    return ul;
  }

  /** A tree row: icon and label, with the selection, a right-click menu and dragging. */
  private row(depth: number, item: Item, label: string, icon: { html: string; cls?: string; color?: string }): HTMLButtonElement {
    const button = document.createElement("button");
    button.className = "tree-row";
    button.style.paddingLeft = indent(depth);
    const glyph = document.createElement("span");
    glyph.className = "tree-icon";
    glyph.innerHTML = icon.html;
    if (icon.cls) glyph.classList.add(icon.cls);
    if (icon.color) glyph.style.color = icon.color;
    const text = document.createElement("span");
    text.className = "tree-label";
    text.textContent = label;
    button.append(glyph, text);
    button.classList.toggle("selected", this.selected?.path === item.path);
    button.classList.toggle("active", !item.folder && this.shown === item.path);
    button.dataset.path = item.path;
    button.dataset.folder = item.folder ? "1" : "";
    button.draggable = true;
    button.addEventListener("contextmenu", (e) => this.showMenu(e, item));
    button.addEventListener("dragstart", (e) => {
      this.dragging = item;
      e.dataTransfer?.setData(DRAG_TYPE, item.path);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    });
    button.addEventListener("dragend", () => {
      this.dragging = null;
      this.clearDropTarget();
    });
    return button;
  }

  private showMenu(e: MouseEvent, item: Item): void {
    this.selected = item;
    this.render();
    const label = item.folder ? "Delete Folder" : /\.md$/i.test(item.path) ? "Delete Note" : "Delete File";
    openMenu(e, [
      {
        label: "Rename",
        run: () => {
          this.renaming = item.path;
          this.render();
        },
      },
      { label, danger: true, run: () => void this.handlers?.remove(item.path) },
    ]);
  }

  /** The inline box for renaming a row, prefilled with its name; the extension stays out of it. */
  private renameInput(depth: number, item: Item): HTMLElement {
    const name = baseName(item.path);
    const icon = item.folder ? { html: FOLDER_ICON, color: folderColor(item.path) } : iconFor(name);
    // The type never changes by rename, so the extension is kept out of the box and put back.
    const ext = item.folder ? "" : (/\.[^./]+$/.exec(name)?.[0] ?? "");
    const initial = ext ? name.slice(0, -ext.length) : name;
    const { wrap, box } = this.nameBox(depth, icon, async (typed) => {
      this.renaming = null;
      const next = typed?.replace(/\//g, "");
      if (!next || next === initial) return;
      // A typed-in copy of the extension isn't doubled.
      const stem = ext && next.toLowerCase().endsWith(ext.toLowerCase()) ? next.slice(0, -ext.length) : next;
      const to = childPath(dirOf(item.path), stem + ext);
      if (to !== item.path) await this.move(item, to);
    });
    box.value = initial;
    queueMicrotask(() => box.select());
    return wrap;
  }

  /** The inline name box VS Code shows for a new file or folder. */
  private createInput(depth: number, kind: ItemKind, parent: string): HTMLElement {
    const icon = kind === "note" ? iconFor("new.md") : { html: FOLDER_ICON, color: folderColor(parent) };
    const { wrap, box } = this.nameBox(depth, icon, async (typed) => {
      this.pending = null;
      const name = typed?.replace(/^\/+|\/+$/g, "");
      if (!name) return;
      const path = childPath(parent, name);
      if (kind === "note") return this.handlers?.createNote(path.replace(/\.md$/, ""));
      await this.handlers?.createFolder(path);
      this.openFolders.add(path);
      this.selected = { path, folder: true };
    });
    box.placeholder = kind === "note" ? "Note name" : "Folder name";
    if (kind === "folder") {
      // The icon takes on the color the folder will have (it comes from the path) as you type.
      const glyph = wrap.querySelector<HTMLElement>(".tree-icon")!;
      box.addEventListener("input", () => (glyph.style.color = folderColor(childPath(parent, box.value.trim()))));
    }
    return wrap;
  }

  /**
   * A name box laid out like a tree row (indent, icon, then the box where the
   * label would be). Enter or leaving it runs `settle` with the trimmed name,
   * Escape with null; then the tree redraws.
   */
  private nameBox(depth: number, icon: { html: string; cls?: string; color?: string }, settle: (name: string | null) => Promise<unknown>) {
    const wrap = document.createElement("div");
    wrap.className = "tree-input";
    wrap.style.paddingLeft = indent(depth);
    const glyph = document.createElement("span");
    glyph.className = `tree-icon${icon.cls ? ` ${icon.cls}` : ""}`;
    glyph.innerHTML = icon.html;
    if (icon.color) glyph.style.color = icon.color;
    const box = document.createElement("input");
    box.spellcheck = false;
    wrap.append(glyph, box);
    let done = false;
    const finish = async (keep: boolean) => {
      if (done) return;
      done = true;
      await settle(keep ? box.value.trim() : null);
      this.render();
    };
    box.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void finish(true);
      else if (e.key === "Escape") void finish(false);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    box.addEventListener("blur", () => void finish(true));
    queueMicrotask(() => box.focus());
    return { wrap, box };
  }

  /** Moves an item, carrying open folders and the selection to its new path. */
  private async move(item: Item, to: string): Promise<void> {
    if (!this.handlers) return;
    await this.handlers.move(item.path, to);
    if (item.folder) {
      for (const p of [...this.openFolders]) {
        const next = shiftPath(p, item.path, to);
        if (next !== p) this.openFolders.delete(p), this.openFolders.add(next);
      }
    }
    if (this.selected) this.selected = { ...this.selected, path: shiftPath(this.selected.path, item.path, to) };
    if (dirOf(to)) this.openFolders.add(dirOf(to));
  }

  /** Where a drop on the row under `target` lands: into a folder row, beside a file row, else the root. */
  private dropFolder(target: EventTarget | null): string {
    const row = (target as HTMLElement).closest<HTMLElement>(".tree-row");
    if (!row) return "";
    return row.dataset.folder === "1" ? row.dataset.path! : dirOf(row.dataset.path!);
  }

  /** Whether `drag` may drop into folder `into`: not where it already is, nor into itself. */
  private canDrop(into: string, drag: Item | null): boolean {
    if (!drag || dirOf(drag.path) === into) return false;
    return !(drag.folder && (into === drag.path || into.startsWith(`${drag.path}/`)));
  }

  private clearDropTarget(): void {
    this.root.classList.remove("drop-root");
    for (const el of this.root.querySelectorAll(".drop-target")) el.classList.remove("drop-target");
  }

  /** Highlights the folder a drop would land in (the whole tree for the root). */
  private showDropTarget(into: string): void {
    this.clearDropTarget();
    if (!into) this.root.classList.add("drop-root");
    else this.root.querySelector<HTMLElement>(`.tree-folder[data-path="${CSS.escape(into)}"]`)?.classList.add("drop-target");
  }

  private listen(): void {
    // Clicking empty space below the rows selects the folder root, so new items go there.
    this.root.addEventListener("click", (e) => {
      if (e.target !== this.root) return;
      this.selected = null;
      this.render();
    });
    // Dropping: onto a folder moves into it, onto a file beside it, onto empty space to the root.
    const fromFinder = (e: DragEvent) => !this.dragging && !!e.dataTransfer?.types.includes("Files");
    this.root.addEventListener("dragover", (e) => {
      const into = this.dropFolder(e.target);
      if (fromFinder(e)) {
        // Files from Finder copy into the folder under the pointer.
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        this.showDropTarget(into);
      } else if (this.canDrop(into, this.dragging)) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        this.showDropTarget(into);
      } else {
        this.clearDropTarget();
      }
    });
    this.root.addEventListener("dragleave", (e) => {
      if (!this.root.contains(e.relatedTarget as Node)) this.clearDropTarget();
    });
    this.root.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.clearDropTarget();
      const into = this.dropFolder(e.target);
      const drag = this.dragging;
      this.dragging = null;
      if (drag) {
        if (this.canDrop(into, drag)) void this.move(drag, childPath(into, baseName(drag.path))).then(() => this.render());
        return;
      }
      // The entries must be taken now: the drop's data is gone once this handler returns.
      const entries = [...(e.dataTransfer?.items ?? [])]
        .filter((item) => item.kind === "file")
        .map((item) => item.webkitGetAsEntry())
        .filter((entry): entry is FileSystemEntry => entry !== null);
      if (!entries.length) return;
      if (into) this.openFolders.add(into);
      void collect(entries, into, (p) => this.tree.folders.includes(p)).then((files) => this.handlers?.importFiles(files));
    });
    // Anywhere else, a drop does nothing. Unhandled, the webview would open the
    // dropped item in place of the app. The editor still handles its own drags
    // (moving selected text), because it acts on the event before it gets here.
    document.addEventListener("dragover", (e) => e.preventDefault());
    document.addEventListener("drop", (e) => {
      e.preventDefault();
      this.dragging = null;
      this.clearDropTarget();
    });
  }
}

export const fileTree = new FileTree(document.getElementById("tree")!);
