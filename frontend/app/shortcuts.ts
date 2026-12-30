// Keyboard shortcuts and the header buttons.

import { coverTape } from "../editor/tape";
import { fileTree } from "../ui/tree";
import { $, IS_MAC } from "../util";
import { exportNote } from "./exportPdf";
import { setUpHistory } from "./history";
import { folderIsOpen } from "./mainPane";
import { focusFind, pdf } from "./pdfPane";
import { folderSearch, quickSwitcher } from "./search";
import { openDraft, pickFolder, saveNote, view } from "./session";
import { toggleOutline, toggleReading, toggleSidebar } from "./toggles";

/** `run`, doing nothing while no folder is open. */
const inFolder = (run: () => void) => () => {
  if (folderIsOpen()) run();
};

/** A new note: named in the file tree, or untitled while no folder is open. */
const newNote = () => (folderIsOpen() ? fileTree.startCreate("note") : void openDraft());

/** ⌘ (Ctrl elsewhere) + key, with or without Shift. The editor's own keys live in editor/setup. */
const SHORTCUTS: { key: string; shift?: boolean; run: () => void; when?: () => boolean }[] = [
  { key: "p", run: inFolder(quickSwitcher) },
  { key: "f", shift: true, run: inFolder(folderSearch) },
  { key: "f", run: focusFind, when: () => pdf !== null },
  { key: "n", run: newNote },
  { key: "s", run: () => void saveNote() },
  { key: "o", run: () => void pickFolder() },
  { key: "o", shift: true, run: () => toggleOutline() },
  { key: "e", run: toggleReading },
  { key: "e", shift: true, run: () => coverTape(view) },
  { key: "\\", run: () => toggleSidebar() },
];

export function bindShortcuts(): void {
  window.addEventListener(
    "keydown",
    (e) => {
      if (!(IS_MAC ? e.metaKey : e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      const hit = SHORTCUTS.find((s) => s.key === key && !!s.shift === e.shiftKey && (s.when?.() ?? true));
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      hit.run();
    },
    true,
  );

  $("new-note").addEventListener("click", () => fileTree.startCreate("note"));
  $("new-folder").addEventListener("click", () => fileTree.startCreate("folder"));
  $("folder-name").addEventListener("click", () => void pickFolder());
  bindWelcomeActions();
  $("search-button").addEventListener("click", folderSearch);
  $("command-center").addEventListener("click", inFolder(quickSwitcher));
  if (!IS_MAC) $("command-center").querySelector("kbd")!.textContent = "Ctrl P";
  $("mode-toggle").addEventListener("click", toggleReading);
  setUpHistory();
  $("outline-toggle").addEventListener("click", () => toggleOutline());
  $("export-button").addEventListener("click", exportNote);
  $("sidebar-toggle").addEventListener("click", () => toggleSidebar());
}

/** Runs the welcome screen's actions, labelled with their shortcuts. */
function bindWelcomeActions(): void {
  const actions: Record<string, () => void> = {
    folder: () => void pickFolder(),
    switch: quickSwitcher,
    new: newNote,
    search: folderSearch,
  };
  for (const button of $("welcome-actions").querySelectorAll<HTMLButtonElement>("button")) {
    button.addEventListener("click", actions[button.dataset.action!]);
    if (!IS_MAC) for (const kbd of button.querySelectorAll("kbd")) kbd.textContent = kbd.textContent!.replace("⌘", "Ctrl").replace("⇧", "Shift");
  }
}
