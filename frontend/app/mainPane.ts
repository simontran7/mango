// What the main pane shows: the editor, a PDF, or the welcome screen.

import { $ } from "../util";

/** What the PDF pane and the version history do to step aside when the pane changes. */
const closers: (() => void)[] = [];

/** Runs `close` whenever the main pane changes, to tear down what it showed. */
export const onPaneChange = (close: () => void) => closers.push(close);

/** Header buttons that act on a note, so hidden while a PDF or the welcome screen shows. */
const NOTE_BUTTONS = ["history-button", "outline-toggle", "mode-toggle"];

/** Whether a folder is open; the welcome screen only offers "Open folder" when none is. */
let folderOpen = false;
export const setFolderOpen = (open: boolean) => (folderOpen = open);
export const folderIsOpen = () => folderOpen;

/** Shows the editor, or the welcome screen with `message`. */
export function showEditor(show: boolean, message?: string): void {
  for (const close of closers) close();
  // The whole row (editor and outline) goes, or it would keep the space and push the welcome down.
  $("editor-row").hidden = !show;
  $("editor").hidden = !show;
  for (const id of NOTE_BUTTONS) $(id).hidden = !show;
  $("welcome").hidden = show;
  const text = $("welcome").querySelector("p")!;
  text.textContent = message ?? "";
  text.hidden = !text.textContent;
  $("welcome-open").hidden = folderOpen;
  $("welcome-actions").hidden = !folderOpen;
}

/** Shows the PDF pane in place of the editor. */
export function showPdfPane(): void {
  showEditor(false);
  $("welcome").hidden = true;
  $("pdf-pane").hidden = false;
}
