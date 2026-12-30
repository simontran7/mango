// The Export button: saves the open note as a PDF, with the answers under its
// tape or, as a sheet to test yourself with, without them.

import { api } from "../api";
import { PrintSheet } from "../editor/printSheet";
import { TAPE_TEXT } from "../editor/tape";
import { openMenu } from "../ui/contextMenu";
import { baseName, stem } from "../util";
import { reportError, setStatus } from "./header";
import { current, save, view } from "./session";

/** Exports the open note, first asking about its tape if it has any. */
export function exportNote(event: MouseEvent): void {
  if (view.state.doc.toString().search(TAPE_TEXT) < 0) return void exportPdf(true);
  openMenu(event, [
    { label: "Export PDF with answers", run: () => void exportPdf(true) },
    { label: "Export PDF with answers covered", run: () => void exportPdf(false) },
  ]);
}

/** One export at a time: each puts its own sheet in the page. */
let exporting = false;

async function exportPdf(answers: boolean): Promise<void> {
  if (!current || exporting) return;
  exporting = true;
  const path = current;
  let sheet: PrintSheet | null = null;
  try {
    // Takes in a table cell still being typed in.
    await save();
    sheet = await PrintSheet.draw(view.state.doc.toString(), path, answers);
    const saved = await api.exportPdf(answers ? stem(path) : `${stem(path)} (covered)`);
    if (saved) setStatus(`Exported ${baseName(saved)}`, "success");
  } catch (error) {
    reportError(error);
  } finally {
    sheet?.destroy();
    exporting = false;
  }
}
