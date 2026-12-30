// What the images and PDFs drawn in a note ask of the app: an image's
// right-click menu, and opening a PDF in the full pane.

import { api } from "../api";
import type { MediaHooks } from "../editor/hooks";
import { openMenu } from "../ui/contextMenu";
import { isWebOrData } from "../util";
import { reportError, setStatus } from "./header";
import { openPdf } from "./pdfPane";
import { current, offerUndo } from "./session";

export const mediaHooks: MediaHooks = {
  openPdf: (target, page) => void openEmbedded(target, page),
  imageMenu(event, target, remove) {
    openMenu(event, [
      { label: "Remove from Note", run: () => void remove() },
      { label: "Delete Image File…", danger: true, run: () => void deleteImage(target, remove) },
    ]);
  },
};

async function openEmbedded(target: string, page: number): Promise<void> {
  if (!current) return;
  try {
    const path = await api.assetPath(target, current);
    if (path) await openPdf(path, page);
    else setStatus(`No file ${target}`, "warning");
  } catch (error) {
    reportError(error);
  }
}

/** Moves the image's file to the Trash and takes the image out of the note; Undo brings both back. */
async function deleteImage(target: string, remove: () => (() => void) | undefined): Promise<void> {
  const note = current;
  if (!note) return;
  try {
    const path = isWebOrData(target) ? null : await api.assetPath(target, note);
    if (!path) return setStatus(`Not a file in this folder: ${target}`, "warning");
    const result = await api.deletePath(path);
    if (result === "cancelled") return;
    const putBack = remove();
    // Put the image back in its note too, if that note is still open.
    offerUndo(result === "undoable", () => current === note && putBack?.());
  } catch (error) {
    reportError(error);
  }
}
