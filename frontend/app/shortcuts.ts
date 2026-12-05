// Keyboard shortcuts and the header buttons.

import { fileTree } from "../ui/tree";
import { $, IS_MAC } from "../util";
import { setUpHistory } from "./history";
import { focusFind, pdf } from "./pdfPane";
import { folderSearch, quickSwitcher } from "./search";
import { pickFolder } from "./session";
import { toggleOutline, toggleReading, toggleSidebar } from "./toggles";

/** ⌘ (Ctrl elsewhere) + key, with or without Shift. The editor's own keys live in editor/setup. */
const SHORTCUTS: { key: string; shift?: boolean; run: () => void; when?: () => boolean }[] = [
  { key: "p", run: quickSwitcher },
  { key: "f", shift: true, run: folderSearch },
  { key: "f", run: focusFind, when: () => pdf !== null },
  { key: "n", run: () => fileTree.startCreate("note") },
  { key: "o", run: () => void pickFolder() },
  { key: "o", shift: true, run: () => toggleOutline() },
  { key: "e", run: toggleReading },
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
  $("welcome-open").addEventListener("click", () => void pickFolder());
  bindWelcomeActions();
  $("search-button").addEventListener("click", folderSearch);
  $("command-center").addEventListener("click", quickSwitcher);
  if (!IS_MAC) $("command-center").querySelector("kbd")!.textContent = "Ctrl P";
  $("mode-toggle").addEventListener("click", toggleReading);
  setUpHistory();
  $("outline-toggle").addEventListener("click", () => toggleOutline());
  $("sidebar-toggle").addEventListener("click", () => toggleSidebar());
}

/** Runs the welcome screen's actions, labelled with their shortcuts. */
function bindWelcomeActions(): void {
  const actions: Record<string, () => void> = {
    switch: quickSwitcher,
    new: () => fileTree.startCreate("note"),
    search: folderSearch,
  };
  for (const button of $("welcome-actions").querySelectorAll<HTMLButtonElement>("button")) {
    button.addEventListener("click", actions[button.dataset.action!]);
    if (!IS_MAC) for (const kbd of button.querySelectorAll("kbd")) kbd.textContent = kbd.textContent!.replace("⌘", "Ctrl").replace("⇧", "Shift");
  }
}
