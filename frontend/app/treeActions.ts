// What the file tree's actions do: open, create, move, delete, import.

import { api } from "../api";
import { imageActions } from "../editor/widgets";
import { openMenu } from "../ui/contextMenu";
import type { TreeHandlers } from "../ui/tree";
import { reportError, setStatus } from "./header";
import { openPdf } from "./pdfPane";
import { createNote, current, deleted, moved, offerUndo, openNote, refreshTree, save } from "./session";

export const treeHandlers: TreeHandlers = {
  open: (path) => void openNote(path),
  openPdf: (path) => void openPdf(path),
  openAsset: (path) => void api.openAsset(path).catch(reportError),
  async createNote(path) {
    const created = await createNote(path);
    if (created) await openNote(created);
  },
  async createFolder(path) {
    try {
      await api.createFolder(path);
      await refreshTree();
    } catch (error) {
      reportError(error);
    }
  },
  async move(from, to) {
    await save();
    try {
      await api.movePath(from, to);
    } catch (error) {
      reportError(error);
      return;
    }
    await moved(from, to);
  },
  async remove(path) {
    try {
      // Save first: an Undo should bring the note back as it was left.
      await save();
      const result = await api.deletePath(path);
      if (result !== "cancelled") await deleted(path, result === "undoable");
    } catch (error) {
      reportError(error);
    }
  },
  async importFiles(files) {
    for (const { dir, file } of files) {
      try {
        await api.saveFile(dir, file.name || "file", new Uint8Array(await file.arrayBuffer()));
      } catch (error) {
        reportError(error);
      }
    }
    await refreshTree();
  },
};

// Right-click on an image in a note: remove it from the note, or delete its file too.
imageActions.menu = (e, target, remove) => {
  const note = current;
  openMenu(e, [
    { label: "Remove from Note", run: () => void remove() },
    {
      label: "Delete Image File…",
      danger: true,
      async run() {
        if (!note) return;
        try {
          const path = /^(https?:|data:)/i.test(target) ? null : await api.assetPath(target, note);
          if (!path) return setStatus(`Not a file in this folder: ${target}`, "warning");
          const result = await api.deletePath(path);
          if (result === "cancelled") return;
          const putBack = remove();
          // Put the image back in its note too, if that note is still open.
          offerUndo(result === "undoable", () => current === note && putBack?.());
        } catch (error) {
          reportError(error);
        }
      },
    },
  ]);
};
