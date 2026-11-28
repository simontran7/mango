// PDF viewing with PDF.js, as Obsidian does: a full pane for a PDF opened
// from the tree, and a fixed-height inline viewer for `![](x.pdf)` in a note.
// PDF.js loads on first use, so notes without PDFs don't pay for it.

import "pdfjs-dist/web/pdf_viewer.css";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

type PdfJs = typeof import("pdfjs-dist");
type PdfViewerLib = typeof import("pdfjs-dist/web/pdf_viewer.mjs");

let libs: Promise<[PdfJs, PdfViewerLib]> | null = null;

function load(): Promise<[PdfJs, PdfViewerLib]> {
  libs ??= (async () => {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    // The viewer module reads the core library from this global.
    (globalThis as { pdfjsLib?: PdfJs }).pdfjsLib = pdfjs;
    const viewer = await import("pdfjs-dist/web/pdf_viewer.mjs");
    return [pdfjs, viewer];
  })();
  return libs;
}

export interface PdfHandle {
  /** Total pages, once loaded. */
  pages: number;
  page(): number;
  goTo(page: number): void;
  zoom(by: number): void;
  fitWidth(): void;
  /** Highlights `query` and scrolls to its next match (or previous). */
  find(query: string, previous?: boolean): void;
  destroy(): void;
  /** Called with the current page whenever it changes. */
  onPage?: (page: number) => void;
}

/**
 * Renders the PDF in `bytes` into `host`, which must be positioned
 * (relative/absolute) with a set height: PDF.js scrolls inside it.
 */
export async function mountPdf(host: HTMLElement, bytes: ArrayBuffer, startPage = 1): Promise<PdfHandle> {
  const [pdfjs, lib] = await load();
  host.replaceChildren();
  host.classList.add("pdf-host");
  const scroller = document.createElement("div");
  scroller.className = "pdf-scroller";
  const pagesEl = document.createElement("div");
  pagesEl.className = "pdfViewer";
  scroller.append(pagesEl);
  host.append(scroller);

  const eventBus = new lib.EventBus();
  const linkService = new lib.PDFLinkService({ eventBus });
  const findController = new lib.PDFFindController({ eventBus, linkService });
  const viewer = new lib.PDFViewer({
    container: scroller,
    viewer: pagesEl,
    eventBus,
    linkService,
    findController,
    removePageBorders: true,
  });
  linkService.setViewer(viewer);

  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  const doc = await task.promise;
  viewer.setDocument(doc);
  linkService.setDocument(doc, null);

  const handle: PdfHandle = {
    pages: doc.numPages,
    page: () => viewer.currentPageNumber,
    goTo: (page) => {
      viewer.currentPageNumber = Math.min(Math.max(1, page), doc.numPages);
    },
    zoom: (by) => {
      viewer.currentScale = Math.min(Math.max(viewer.currentScale * by, 0.25), 5);
    },
    fitWidth: () => {
      viewer.currentScaleValue = "page-width";
    },
    find: (query, previous = false) => {
      eventBus.dispatch("find", {
        source: handle,
        type: "again",
        query,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: previous,
        matchDiacritics: false,
      });
    },
    destroy: () => {
      viewer.setDocument(null as never);
      void task.destroy();
      host.replaceChildren();
    },
  };
  eventBus.on("pagesinit", () => {
    viewer.currentScaleValue = "page-width";
    if (startPage > 1) handle.goTo(startPage);
  });
  eventBus.on("pagechanging", (e: { pageNumber: number }) => handle.onPage?.(e.pageNumber));
  return handle;
}
