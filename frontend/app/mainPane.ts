// What the main pane shows: the editor, a PDF, an image, or the welcome screen.

import { $ } from "../util";

/** What the PDF pane, the image pane and the version history do to step aside when the pane changes. */
const closers: (() => void)[] = [];

/** Runs `close` whenever the main pane changes, to tear down what it showed. */
export const onPaneChange = (close: () => void) => closers.push(close);

/** Header buttons that act on a note, so hidden while a PDF, an image or the welcome screen shows. */
const NOTE_BUTTONS = ["outline-toggle", "mode-toggle"];
/** Those that need the note's file, so hidden for the untitled one too. */
const FILE_BUTTONS = ["history-button", "export-button"];

/** Whether a folder is open; until one is (home), the welcome screen only offers to open one or write an untitled note. */
let folderOpen = false;
export const setFolderOpen = (open: boolean) => (folderOpen = open);
export const folderIsOpen = () => folderOpen;

/** Shows the editor, with a note that has a file or the `untitled` one. */
export function showEditor({ untitled = false } = {}): void {
  switchTo("editor-row");
  for (const id of NOTE_BUTTONS) $(id).hidden = false;
  for (const id of FILE_BUTTONS) $(id).hidden = untitled;
}

/** Shows the welcome screen, with `message` if there is one. */
export function showWelcome(message = ""): void {
  switchTo("welcome");
  const text = $("welcome-message");
  text.textContent = message;
  text.hidden = !message;
  for (const button of $("welcome-actions").querySelectorAll<HTMLButtonElement>("button")) {
    const action = button.dataset.action!;
    button.hidden = folderOpen ? action === "folder" : action !== "folder" && action !== "new";
  }
}

export const showPdfPane = () => switchTo("pdf-pane");
export const showImagePane = () => switchTo("image-pane");

/** Tears down what the pane showed, and shows only the element `id` in it. */
function switchTo(id: string): void {
  for (const close of closers) close();
  for (const pane of ["editor-row", "welcome", "pdf-pane", "image-pane"]) $(pane).hidden = pane !== id;
  for (const button of [...NOTE_BUTTONS, ...FILE_BUTTONS]) $(button).hidden = true;
  $("app").classList.toggle("no-folder", !folderOpen);
}
