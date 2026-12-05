// Layout toggles, each remembered across launches: reading mode, the outline
// panel, and the sidebar.

import { readingExtension, readingMode } from "../editor/reading";
import { $, MOD } from "../util";
import { pref, setPref } from "./prefs";
import { outline, view } from "./session";

/** Reading mode (Obsidian's "reading view"): everything rendered, read-only. */
export function setReading(on: boolean): void {
  setPref("reading", on);
  view.dispatch({ effects: readingMode.reconfigure(readingExtension(on)) });
  const button = $("mode-toggle");
  button.classList.toggle("reading", on);
  button.title = on ? `Reading: click to edit (${MOD} E)` : `Editing: click to read (${MOD} E)`;
  if (!on) view.focus();
}
export const toggleReading = () => setReading(!pref("reading"));

/** The outline panel on the right. */
export function toggleOutline(show = !pref("outline")): void {
  setPref("outline", show);
  $("outline").hidden = !show;
  $("outline-toggle").classList.toggle("active", show);
  outline.refresh();
}

/** Hides the file tree, to write without it. */
export function toggleSidebar(hide = !pref("sidebar-hidden")): void {
  setPref("sidebar-hidden", hide);
  $("app").classList.toggle("sidebar-hidden", hide);
}

/** Applies the remembered settings at startup. */
export function restoreToggles(): void {
  setReading(pref("reading"));
  toggleOutline(pref("outline"));
  toggleSidebar(pref("sidebar-hidden"));
}
