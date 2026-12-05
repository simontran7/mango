// The PDF pane: a PDF from the folder shown in place of the editor, with a
// toolbar for the page, zoom and find. PDFs embedded in notes open here too.

import { api } from "../api";
import { pdfActions } from "../editor/widgets";
import { mountPdf, type PdfHandle } from "../ui/pdfView";
import { $ } from "../util";
import { reportError, setBreadcrumbs, setStatus } from "./header";
import { onPaneChange, showPdfPane } from "./mainPane";
import { current, leaveNote, showFile } from "./session";

/** The PDF shown, if any. */
let shown: string | null = null;
export let pdf: PdfHandle | null = null;

onPaneChange(() => {
  pdf?.destroy();
  pdf = null;
  shown = null;
  $("pdf-pane").hidden = true;
});

/** Opens a PDF from the folder (root-relative path) at `page`. */
export async function openPdf(path: string, page = 1): Promise<void> {
  await leaveNote();
  showPdfPane();
  shown = path;
  showFile(path);
  setBreadcrumbs(path);
  setStatus("Opening…");
  try {
    const bytes = await api.readFile(path);
    if (shown !== path) return;
    const handle = await mountPdf($("pdf-host"), bytes, page);
    if (shown !== path) return handle.destroy();
    pdf = handle;
    $("pdf-count").textContent = String(handle.pages);
    const pageBox = $("pdf-page") as HTMLInputElement;
    pageBox.value = String(page);
    handle.onPage = (n) => {
      if (document.activeElement !== pageBox) pageBox.value = String(n);
    };
    setStatus("");
  } catch (error) {
    setStatus(`Can't open PDF: ${error}`, "error");
  }
}

/** Focuses the find box (⌘F while a PDF is open). */
export const focusFind = () => ($("pdf-find") as HTMLInputElement).select();

// An embedded PDF's "Open" button: `target` is as written in the note.
pdfActions.open = (target, page) => {
  const note = current;
  if (!note) return;
  api
    .assetPath(decodeURI(target), note)
    .then((path) => (path ? openPdf(path, page) : setStatus(`No file ${target}`, "warning")))
    .catch(reportError);
};

// Toolbar: page box (Enter jumps), zoom, find (Enter next, Shift+Enter previous).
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
