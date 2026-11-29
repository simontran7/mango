// Wires the panels, the editor and the Rust backend together.

import "katex/dist/katex.min.css";
import "./style.css";

import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type NoteMeta, type Tree } from "./api";
import { readingExtension, readingMode, refreshPreview } from "./editor/livePreview";
import { imageActions, pdfActions } from "./editor/widgets";
import { openMenu } from "./ui/contextMenu";
import { iconFor } from "./ui/fileIcons";
import { createOutline } from "./ui/outline";
import { mountPdf, type PdfHandle } from "./ui/pdfView";
import { createState, type EditorHooks } from "./editor/setup";
import { fuzzyScore, openPalette, type PaletteItem } from "./ui/palette";
import { renderTree, startCreate, type TreeHandlers } from "./ui/panels";

const SAVE_DELAY_MS = 300;
const PALETTE_LIMIT = 100;
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

const $ = (id: string) => document.getElementById(id)!;

let tree: Tree = { notes: [], folders: [], assets: [] };
let notes: NoteMeta[] = [];
let current: string | null = null;
let dirty = false;
/** True while the app itself rewrites the buffer, so it isn't saved back. */
let reloading = false;
let saveTimer: number | undefined;
let saving: Promise<void> = Promise.resolve();
/** Editor state per visited note, so undo history and cursor survive switching. */
const states = new Map<string, EditorState>();
/** Notes opened before the current one, oldest first; orders the quick switcher. */
const recent: string[] = [];

const view = new EditorView({ parent: $("editor") });

const bare = (path: string) => path.replace(/\.md$/, "");
const stem = (path: string) => bare(path).slice(path.lastIndexOf("/") + 1);
const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

function joinPath(base: string, href: string): string | null {
  const parts = href.startsWith("/") ? [] : base.split("/").filter(Boolean);
  for (const part of href.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return null;
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

const CRUMB_FOLDER = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.75 4.5a1.75 1.75 0 0 1 1.75-1.75h2.4l1.6 1.6h5a1.75 1.75 0 0 1 1.75 1.75v5.65a1.75 1.75 0 0 1-1.75 1.75H3.5a1.75 1.75 0 0 1-1.75-1.75z"/></svg>`;
const CRUMB_SEP = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>`;

/** Shows `path` (without `.md`) as folder crumbs ending in the note. */
function setBreadcrumbs(path: string): void {
  const parts = path ? path.split("/") : [];
  $("note-path").replaceChildren(
    ...parts.flatMap((part, i) => {
      const last = i === parts.length - 1;
      const crumb = document.createElement("span");
      crumb.className = last ? "crumb current" : "crumb";
      if (last) {
        // Notes come in without ".md" (see bare()); PDFs keep their extension.
        const file = iconFor(/\.[^./]+$/.test(part) ? part : `${part}.md`, 16);
        crumb.innerHTML = file.html;
        crumb.classList.add(file.cls);
      } else crumb.innerHTML = CRUMB_FOLDER;
      crumb.append(part);
      if (last) return [crumb];
      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.innerHTML = CRUMB_SEP;
      return [crumb, sep];
    }),
  );
  $("note-path").title = path;
}

function setStatus(text: string): void {
  $("save-state").textContent = text;
}

/** The PDF shown in the main pane instead of a note, if any. */
let pdfPath: string | null = null;
let pdf: PdfHandle | null = null;

function closePdf(): void {
  pdf?.destroy();
  pdf = null;
  pdfPath = null;
  $("pdf-pane").hidden = true;
}

/** Whether a folder is open; the empty screen only offers "Open folder" when none is. */
let folderOpen = false;
/** The open folder's path, to remember the last note per folder. */
let folderRoot: string | null = null;

function showEditor(show: boolean, message?: string): void {
  closePdf();
  // The whole row (editor and outline) goes, or it would keep the space and push the welcome down.
  $("editor-row").hidden = !show;
  $("editor").hidden = !show;
  $("welcome").hidden = show;
  // The shortcut hints below already list ⌘N, so the message doesn't repeat it.
  $("welcome").querySelector("p")!.textContent =
    message ?? (folderOpen ? "Pick a note from the sidebar." : "Open a folder of markdown files to start.");
  $("welcome-open").hidden = folderOpen;
}

function setTree(next: Tree): void {
  tree = next;
  notes = next.notes;
  view.dispatch({ effects: refreshPreview.of(null) });
  renderTree(tree, pdfPath ?? current, treeHandlers);
}

function save(): Promise<void> {
  window.clearTimeout(saveTimer);
  if (!dirty || !current) return saving;
  const path = current;
  const content = view.state.doc.toString();
  dirty = false;
  saving = saving
    .then(() => api.writeNote(path, content))
    .then(
      async () => {
        if (!dirty) setStatus("");
        // A save can change a note's title.
        setTree(await api.listTree());
      },
      (error) => {
        if (path === current) dirty = true;
        setStatus(`Not saved: ${error}`);
      },
    );
  return saving;
}

const hooks: EditorHooks = {
  onChange() {
    outline.schedule();
    if (reloading) return;
    dirty = true;
    setStatus("Edited");
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void save(), SAVE_DELAY_MS);
  },
  async importImage() {
    if (!current) return null;
    try {
      return await api.importImage(current);
    } catch (error) {
      setStatus(String(error));
      return null;
    }
  },
  async saveDropped(file) {
    if (!current) return null;
    const dir = dirOf(current);
    const isImage = file.type.startsWith("image/");
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    // Images go in images/ beside the note, as pasted ones do; everything else beside it.
    const target = isImage ? (dir ? `${dir}/images` : "images") : dir;
    try {
      const saved = await api.saveFile(target, file.name || "file", new Uint8Array(await file.arrayBuffer()));
      const rel = dir ? saved.slice(dir.length + 1) : saved;
      const url = encodeURI(rel);
      const name = rel.slice(rel.lastIndexOf("/") + 1);
      setTree(await api.listTree());
      if (isImage) return `<img src="${url.replace(/"/g, "&quot;")}" alt="" width="480">`;
      if (isPdf) return `![](${url})`;
      return `[${name.replace(/\.md$/i, "")}](${url})`;
    } catch (error) {
      setStatus(String(error));
      return null;
    }
  },
  async saveImage(file) {
    if (!current) return null;
    // Screenshots arrive as "image.png"; give those a dated name, keep real names.
    const ext = file.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") || "png";
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const name = file.name && !/^image\.\w+$/i.test(file.name) ? file.name : `pasted-image-${stamp}.${ext}`;
    try {
      return await api.saveImage(current, name, new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      setStatus(String(error));
      return null;
    }
  },
  openHref: (href) => void openHref(href),
};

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

async function openNote(path: string, line?: number, heading?: string): Promise<void> {
  await save();
  if (path !== current) {
    let state = states.get(path);
    if (!state) {
      try {
        state = createState(await api.readNote(path), path, hooks, reading);
      } catch (error) {
        setStatus(String(error));
        return;
      }
    }
    if (current) {
      states.set(current, view.state);
      recent.push(current);
    }
    current = path;
    dirty = false;
    if (folderRoot) localStorage.setItem(`last-note:${folderRoot}`, path);
    view.setState(state);
    // A cached note may have been left in the other mode.
    view.dispatch({ effects: readingMode.reconfigure(readingExtension(reading)) });
    outline.refresh();
    setBreadcrumbs(bare(path));
    setStatus("");
    showEditor(true);
    renderTree(tree, current, treeHandlers);
  }
  jumpTo(line, heading);
  view.focus();
}

/** Opens a PDF from the folder in the main pane, in place of the editor. */
async function openPdf(path: string, page = 1): Promise<void> {
  await save();
  if (current) {
    states.set(current, view.state);
    recent.push(current);
    current = null;
  }
  showEditor(false);
  $("welcome").hidden = true;
  $("pdf-pane").hidden = false;
  pdfPath = path;
  setBreadcrumbs(path);
  setStatus("Opening…");
  renderTree(tree, pdfPath, treeHandlers);
  try {
    const bytes = await api.readFile(path);
    if (pdfPath !== path) return;
    const handle = await mountPdf($("pdf-host"), bytes, page);
    if (pdfPath !== path) return handle.destroy();
    pdf = handle;
    ($("pdf-count") as HTMLElement).textContent = String(handle.pages);
    const pageBox = $("pdf-page") as HTMLInputElement;
    pageBox.value = String(page);
    handle.onPage = (n) => {
      if (document.activeElement !== pageBox) pageBox.value = String(n);
    };
    setStatus("");
  } catch (error) {
    setStatus(`Can't open PDF: ${error}`);
  }
}

async function createNote(name: string): Promise<string | null> {
  try {
    const path = await api.createNote(name.endsWith(".md") ? name : `${name}.md`);
    setTree(await api.listTree());
    return path;
  } catch (error) {
    setStatus(String(error));
    return null;
  }
}

const treeHandlers: TreeHandlers = {
  open: (path) => void openNote(path),
  async createNote(path) {
    const created = await createNote(path);
    if (created) await openNote(created);
  },
  async createFolder(path) {
    try {
      await api.createFolder(path);
      setTree(await api.listTree());
    } catch (error) {
      setStatus(String(error));
    }
  },
  async move(from, to) {
    await save();
    try {
      await api.movePath(from, to);
    } catch (error) {
      setStatus(String(error));
      return;
    }
    // Moved notes and notes whose links were fixed changed on disk: drop cached editors.
    states.clear();
    const shift = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
    for (let i = 0; i < recent.length; i++) recent[i] = shift(recent[i]);
    if (current) {
      const next = shift(current);
      current = null;
      await openNote(next);
    }
    setTree(await api.listTree());
  },
  openPdf: (path) => void openPdf(path),
  async importFiles(_dir, files) {
    for (const { dir, file } of files) {
      try {
        await api.saveFile(dir, file.name || "file", new Uint8Array(await file.arrayBuffer()));
      } catch (error) {
        setStatus(String(error));
      }
    }
    setTree(await api.listTree());
  },
  openAsset(path) {
    api.openAsset(path).catch((error) => setStatus(String(error)));
  },
  async remove(path) {
    try {
      if (!(await api.deletePath(path))) return;
    } catch (error) {
      setStatus(String(error));
      return;
    }
    const gone = (p: string) => p === path || p.startsWith(`${path}/`);
    for (const p of [...states.keys()]) if (gone(p)) states.delete(p);
    if (current && gone(current)) {
      // Drop unsaved edits too: the file is in the Trash now.
      window.clearTimeout(saveTimer);
      dirty = false;
      current = null;
      setBreadcrumbs("");
      showEditor(false);
      setStatus("Moved to the Trash");
    }
    setTree(await api.listTree());
  },
};

async function openHref(href: string): Promise<void> {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return openUrl(href);
  const [file, heading] = href.split("#");
  if (!file) return jumpTo(undefined, heading?.replace(/-/g, " "));
  const path = joinPath(dirOf(current ?? ""), decodeURI(file));
  if (path && notes.some((n) => n.path === path)) await openNote(path, undefined, heading?.replace(/-/g, " "));
  else setStatus(`No note at ${file}`);
}

async function openFolder(path?: string): Promise<void> {
  await save();
  try {
    const info = await api.openFolder(path);
    folderOpen = true;
    folderRoot = info.root;
    states.clear();
    recent.length = 0;
    current = null;
    $("folder-name").textContent = info.root.split(/[\\/]/).pop() ?? info.root;
    $("folder-name").title = `${info.root}\nClick to open another folder (${IS_MAC ? "⌘" : "Ctrl"} O)`;
    setBreadcrumbs("");
    setTree(info);
    const depth = (n: NoteMeta) => n.path.split("/").length;
    const start = info.notes.find((n) => depth(n) === 1 && /^(readme|index)\.md$/i.test(n.path));
    // Reopen the note last open in this folder; else a top-level README/index.
    const last = localStorage.getItem(`last-note:${info.root}`);
    const resume = last && info.notes.some((n) => n.path === last) ? last : null;
    if (resume) await openNote(resume);
    else if (start) await openNote(start.path);
    else if (info.notes.length) showEditor(false);
    else showEditor(false, "This folder has no notes yet.");
  } catch (error) {
    if (path) setStatus(String(error));
    showEditor(false);
  }
}

async function pickFolder(): Promise<void> {
  const path = await api.pickFolder();
  if (path) await openFolder(path);
}

type NoteItem = PaletteItem & { path?: string; create?: string };

function quickSwitcher(): void {
  openPalette<NoteItem>({
    placeholder: "Open or create a note…",
    items(query) {
      const q = query.trim();
      const item = (n: NoteMeta): NoteItem => ({
        label: bare(n.path),
        detail: n.title !== stem(n.path) ? n.title : undefined,
        path: n.path,
      });
      if (!q) {
        const latest = [...new Set([...recent].reverse())];
        const rank = (p: string) => (latest.includes(p) ? latest.indexOf(p) : latest.length);
        return [...notes].filter((n) => n.path !== current).sort((a, b) => rank(a.path) - rank(b.path)).slice(0, PALETTE_LIMIT).map(item);
      }
      const items: NoteItem[] = notes
        .map((n) => ({ n, score: Math.max(fuzzyScore(q, bare(n.path)), fuzzyScore(q, n.title)) }))
        .filter((s) => s.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, PALETTE_LIMIT)
        .map((s) => item(s.n));
      if (!notes.some((n) => bare(n.path).toLowerCase() === q.toLowerCase())) {
        items.push({ label: `Create “${q}”`, create: q });
      }
      return items;
    },
    async pick(item) {
      const path = item.create ? await createNote(item.create) : item.path;
      if (path) await openNote(path);
    },
  });
}

type HitItem = PaletteItem & { path: string; line: number };

function folderSearch(): void {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  openPalette<HitItem>(
    {
      placeholder: "Search all notes: text, or /regex/",
      debounceMs: 120,
      async items(query) {
        if (!query.trim()) return [];
        try {
          const hits = await api.search(query);
          return hits.map((h) => ({
            label: h.title || bare(h.path),
            detail: `${bare(h.path)}:${h.line}`,
            excerpt: h.text,
            path: h.path,
            line: h.line,
          }));
        } catch (error) {
          return [{ label: String(error), path: "", line: 0 }];
        }
      },
      pick(item) {
        if (item.path) void openNote(item.path, item.line);
      },
    },
    selected.includes("\n") ? "" : selected,
  );
}

api.onChange(async ({ changed, removed }) => {
  for (const path of [...changed, ...removed]) if (path !== current) states.delete(path);
  setTree(await api.listTree());
  if (current && removed.includes(current)) {
    setStatus("Deleted on disk");
  } else if (current && changed.includes(current) && !dirty) {
    const text = await api.readNote(current);
    if (text !== view.state.doc.toString()) {
      reloading = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      reloading = false;
    }
  }
});

window.addEventListener(
  "keydown",
  (e) => {
    if (!(IS_MAC ? e.metaKey : e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    // ⌘P switches notes; ⌘O is the Mac's "Open…", here a folder.
    if (key === "p" && !e.shiftKey) quickSwitcher();
    else if (key === "f" && e.shiftKey) folderSearch();
    else if (key === "n" && !e.shiftKey) startCreate("note");
    else if (key === "o" && !e.shiftKey) void pickFolder();
    else if (key === "o" && e.shiftKey) toggleOutline();
    else if (key === "\\") toggleSidebar();
    else if (key === "e" && !e.shiftKey) setReading(!reading);
    else if (key === "f" && !e.shiftKey && pdf) ($("pdf-find") as HTMLInputElement).select();
    else return;
    e.preventDefault();
    e.stopPropagation();
  },
  true,
);

$("new-note").addEventListener("click", () => startCreate("note"));
$("new-folder").addEventListener("click", () => startCreate("folder"));
$("folder-name").addEventListener("click", () => void pickFolder());
$("welcome-open").addEventListener("click", () => void pickFolder());
$("search-button").addEventListener("click", () => folderSearch());

imageActions.menu = (e, target, remove) => {
  const note = current;
  openMenu(e, [
    { label: "Remove from Note", run: remove },
    {
      label: "Delete Image File…",
      danger: true,
      async run() {
        if (!note) return;
        try {
          const path = /^(https?:|data:)/i.test(target) ? null : await api.assetPath(target, note);
          if (!path) {
            setStatus(`Not a file in this folder: ${target}`);
            return;
          }
          if (await api.deletePath(path)) remove();
        } catch (error) {
          setStatus(String(error));
        }
      },
    },
  ]);
};

/** Reading mode (Obsidian's "reading view"): all rendered, read-only. Remembered across launches. */
let reading = localStorage.getItem("reading") === "1";
function setReading(on: boolean): void {
  reading = on;
  localStorage.setItem("reading", on ? "1" : "");
  view.dispatch({ effects: readingMode.reconfigure(readingExtension(on)) });
  const button = $("mode-toggle");
  button.classList.toggle("reading", on);
  button.title = on ? `Reading: click to edit (${IS_MAC ? "⌘" : "Ctrl"} E)` : `Editing: click to read (${IS_MAC ? "⌘" : "Ctrl"} E)`;
  if (!on) view.focus();
}
setReading(reading);
$("mode-toggle").addEventListener("click", () => setReading(!reading));

pdfActions.open = (target, page) => {
  const note = current;
  if (!note) return;
  api
    .assetPath(decodeURI(target), note)
    .then((path) => (path ? openPdf(path, page) : setStatus(`No file ${target}`)))
    .catch((error) => setStatus(String(error)));
};

// PDF toolbar: page box, zoom, find (Enter next, Shift+Enter previous).
$("pdf-page").addEventListener("change", (e) => {
  const n = Number.parseInt((e.target as HTMLInputElement).value, 10);
  if (pdf && n) pdf.goTo(n);
});
$("pdf-page").addEventListener("keydown", (e) => {
  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
});
$("pdf-zoom-in").addEventListener("click", () => pdf?.zoom(1.2));
$("pdf-zoom-out").addEventListener("click", () => pdf?.zoom(1 / 1.2));
$("pdf-fit").addEventListener("click", () => pdf?.fitWidth());
$("pdf-find").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const query = (e.target as HTMLInputElement).value;
  if (query) pdf?.find(query, e.shiftKey);
});

/** The outline panel, on the right; open or closed is remembered across launches. */
const outline = createOutline(view, $("outline"));
function toggleOutline(show = $("outline").hidden === true): void {
  $("outline").hidden = !show;
  $("outline-toggle").classList.toggle("active", show);
  localStorage.setItem("outline", show ? "1" : "");
  outline.refresh();
}
toggleOutline(localStorage.getItem("outline") === "1");
$("outline-toggle").addEventListener("click", () => toggleOutline());

/** Hides the file tree to write without it; remembered across launches. */
function toggleSidebar(hide = !$("app").classList.contains("sidebar-hidden")): void {
  $("app").classList.toggle("sidebar-hidden", hide);
  localStorage.setItem("sidebar-hidden", hide ? "1" : "");
}
toggleSidebar(localStorage.getItem("sidebar-hidden") === "1");
$("sidebar-toggle").addEventListener("click", () => toggleSidebar());
window.addEventListener("blur", () => void save());
void getCurrentWindow().onCloseRequested(() => save());

showEditor(false);
void openFolder();
