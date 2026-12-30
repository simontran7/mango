// What the file tree's actions do: open, create, move, delete, import.

import { api } from "../api";
import type { TreeHandlers } from "../ui/tree";
import { reportError } from "./header";
import { openImage } from "./imagePane";
import { openPdf } from "./pdfPane";
import { createNote, deleted, moved, openNote, refreshTree, save } from "./session";

export const treeHandlers: TreeHandlers = {
  open: (path) => void openNote(path),
  openPdf: (path) => void openPdf(path),
  openImage: (path) => void openImage(path),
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
