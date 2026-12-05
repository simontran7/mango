// Version history, in the style of Google Docs: the note's versions listed by
// day on the right, bursts of edits grouped into sessions, and the chosen
// version in the middle, rendered like the note, with what changed since the
// version before it marked word by word and a control to step through changes.

import { EditorView } from "@codemirror/view";
import { api } from "../api";
import { diffNotes, diffState, type MergedChanges, mergeChanges, showDiff } from "../editor/diffMarks";
import { $ } from "../util";
import { reportError, setStatus } from "./header";
import { historyPane, showEditor } from "./mainPane";
import { current, save, view } from "./session";

/** An entry in the list: a kept version, or the note as it is now (`savedAt` null). */
interface Entry {
  savedAt: number | null;
  text: string;
  /** How it differs from the entry before it; null for the oldest version. */
  merged: MergedChanges | null;
}

/** Versions kept close together, newest first, by their entry indices. */
type Session = number[];

/** The open history: whose it is, its entries newest first, and what is shown. */
interface HistorySession {
  path: string;
  entries: Entry[];
  sessions: Session[];
  selected: number;
  /** Sessions opened in the list, by their newest entry. */
  expanded: Set<number>;
  merged: MergedChanges | null;
  currentHunk: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Versions less than this far apart belong to one session. */
const SESSION_GAP = 30 * MINUTE;
/** Squares in a change bar, as on GitHub. */
const BAR_SQUARES = 5;
/** Changed lines previewed under each entry in the list. */
const PREVIEW_LINES = 3;


let session: HistorySession | null = null;
let diffView: EditorView | null = null;

export function setUpHistory(): void {
  historyPane.close = hideHistory;
  $("history-button").addEventListener("click", () => void toggleHistory());
  $("history-close").addEventListener("click", closeHistory);
  $("history-show-changes").addEventListener("change", renderText);
  $("history-restore").addEventListener("click", () => void restoreSelected());
  $("history-prev-change").addEventListener("click", () => stepChange(-1));
  $("history-next-change").addEventListener("click", () => stepChange(1));
}

/** Opens the open note's version history, or closes it if it's showing. */
export async function toggleHistory(): Promise<void> {
  if (session) return closeHistory();
  const path = current;
  if (!path) return;
  try {
    await save();
    const versions = await api.versions(path);
    const texts = [view.state.doc.toString(), ...(await Promise.all(versions.map((v) => api.version(path, v.savedAt))))];
    const savedAts = [null, ...versions.map((v) => v.savedAt)];
    const entries = texts.map((text, i) => ({
      savedAt: savedAts[i],
      text,
      merged: i + 1 < texts.length ? mergeChanges(diffNotes(texts[i + 1], text)) : null,
    }));
    session = { path, entries, sessions: groupSessions(entries), selected: 0, expanded: new Set(), merged: null, currentHunk: 0 };
    $("editor-row").hidden = true;
    $("history-view").hidden = false;
    $("history-button").classList.add("active");
    document.addEventListener("keydown", onKey);
    select(0);
  } catch (error) {
    reportError(error);
  }
}

/** Closes the history and shows the note again. */
export function closeHistory(): void {
  if (!session) return;
  hideHistory();
  showEditor(true);
  view.focus();
}

/** Hides the history without touching the editor, as when another note opens. */
export function hideHistory(): void {
  session = null;
  $("history-view").hidden = true;
  $("history-button").classList.remove("active");
  document.removeEventListener("keydown", onKey);
}

function onKey(e: KeyboardEvent): void {
  if (!session) return;
  if (e.key === "Escape") return closeHistory();
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const step = e.key === "ArrowDown" ? 1 : -1;
  // ⌥↑/⌥↓ step through the changes; ↑/↓ through the versions.
  if (e.altKey) stepChange(step);
  else select(session.selected + step);
}

/** Groups the kept versions (all but the current one) into sessions. */
function groupSessions(entries: Entry[]): Session[] {
  const sessions: Session[] = [];
  for (let i = 1; i < entries.length; i++) {
    const last = sessions.at(-1);
    if (last && entries[last.at(-1)!].savedAt! - entries[i].savedAt! < SESSION_GAP) last.push(i);
    else sessions.push([i]);
  }
  return sessions;
}

function select(index: number): void {
  if (!session || index < 0 || session.entries.length <= index) return;
  session.selected = index;
  const containing = session.sessions.find((versions) => versions.includes(index));
  if (containing && 1 < containing.length) session.expanded.add(containing[0]);
  renderList();
  renderText();
}

/** Draws the list: the current version, then sessions under day headings. */
function renderList(): void {
  if (!session) return;
  const open = session;
  const rows: HTMLElement[] = [entryRow(open, 0, "Current version", false)];
  let lastDay = "";
  for (const versions of open.sessions) {
    const newest = open.entries[versions[0]];
    const day = dayLabel(newest.savedAt!);
    if (day !== lastDay) {
      rows.push(listItem("history-day", day));
      lastDay = day;
    }
    if (versions.length === 1) {
      rows.push(entryRow(open, versions[0], timeLabel(newest.savedAt!), false));
      continue;
    }
    rows.push(sessionRow(open, versions));
    if (open.expanded.has(versions[0])) {
      for (const index of versions) rows.push(entryRow(open, index, timeLabel(open.entries[index].savedAt!), true));
    }
  }
  if (open.sessions.length === 0) rows.push(emptyState());
  const list = $("history-entries");
  list.replaceChildren(...rows);
  list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

/** A row for one entry: its time, how long ago, and how much it changed. */
function entryRow(open: HistorySession, index: number, label: string, nested: boolean): HTMLElement {
  const entry = open.entries[index];
  const row = listItem(`history-entry${nested ? " nested" : ""}${index === open.selected ? " selected" : ""}`, "");
  const detail = textSpan("history-entry-detail", "");
  appendDetail(detail, entry.savedAt === null ? null : ago(entry.savedAt), changeSummary(entry.merged));
  row.append(textSpan("history-entry-label", label), detail);
  appendPreview(row, entry.merged);
  row.addEventListener("click", () => select(index));
  return row;
}

/** A row for a session of versions, opening to list them; its change is the session's whole. */
function sessionRow(open: HistorySession, versions: Session): HTMLElement {
  const newest = open.entries[versions[0]];
  const oldest = open.entries[versions.at(-1)!];
  const before = open.entries[versions.at(-1)! + 1];
  const merged = before ? mergeChanges(diffNotes(before.text, newest.text)) : null;
  const expanded = open.expanded.has(versions[0]);

  const row = listItem(`history-entry history-session${expanded ? " expanded" : ""}`, "");
  const label = textSpan("history-entry-label", "");
  label.append(textSpan("history-chevron", "›"), `${timeLabel(oldest.savedAt!)} – ${timeLabel(newest.savedAt!)}`);
  const detail = textSpan("history-entry-detail", "");
  appendDetail(detail, `${versions.length} versions`, changeSummary(merged));
  row.append(label, detail);
  appendPreview(row, merged);
  row.addEventListener("click", () => {
    if (expanded) open.expanded.delete(versions[0]);
    else open.expanded.add(versions[0]);
    if (versions.includes(open.selected)) renderList();
    else select(versions[0]);
  });
  return row;
}

/** Draws the chosen entry like the note, marking changes since the entry before it. */
function renderText(): void {
  if (!session) return;
  const entry = session.entries[session.selected];
  const showChanges = ($("history-show-changes") as HTMLInputElement).checked;
  $("history-title").textContent = entry.savedAt === null ? "Current version" : `${dayLabel(entry.savedAt)}, ${timeLabel(entry.savedAt)}`;
  ($("history-restore") as HTMLButtonElement).disabled = entry.savedAt === null;

  session.merged = showChanges ? entry.merged : null;
  session.currentHunk = 0;
  const state = diffState(session.merged?.doc ?? entry.text);
  diffView ??= new EditorView({ parent: $("history-text") });
  diffView.setState(state);
  if (session.merged) showDiff(diffView, session.merged, 0);
  renderChangeNav();
  scrollToHunk();
}

/** Moves to the next (`step` 1) or previous (-1) change, wrapping around. */
function stepChange(step: number): void {
  const merged = session?.merged;
  if (!session || !merged || !diffView || merged.hunkStarts.length === 0) return;
  const hunks = merged.hunkStarts.length;
  session.currentHunk = (session.currentHunk + step + hunks) % hunks;
  showDiff(diffView, merged, session.currentHunk);
  renderChangeNav();
  scrollToHunk();
}

function renderChangeNav(): void {
  if (!session) return;
  const hunks = session.merged?.hunkStarts.length ?? 0;
  $("history-nav").hidden = hunks === 0;
  $("history-change-count").textContent = `${session.currentHunk + 1} of ${hunks} ${hunks === 1 ? "change" : "changes"}`;
}

function scrollToHunk(): void {
  const start = session?.merged?.hunkStarts[session.currentHunk];
  if (start === undefined || !diffView) return;
  diffView.dispatch({ effects: EditorView.scrollIntoView(start, { y: "center" }) });
}

/** Replaces the note's text with the chosen version, keeping what it replaces as a version. */
async function restoreSelected(): Promise<void> {
  if (!session || current !== session.path) return;
  const { savedAt, text } = session.entries[session.selected];
  if (savedAt === null) return;
  try {
    await save();
    await api.keepVersion(session.path);
    closeHistory();
    // An ordinary edit: ⌘Z takes it back, and it saves like typing does.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    setStatus(`Restored the version from ${dayLabel(savedAt)}, ${timeLabel(savedAt)}`, "success");
  } catch (error) {
    reportError(error);
  }
}

/**
 * Adds a preview of what changed under a row: the first few changed lines,
 * with Markdown symbols left out (for display only), and how many more.
 */
function appendPreview(row: HTMLElement, merged: MergedChanges | null): void {
  if (!merged) return;
  const lines = changedLines(merged)
    .map((line) => line.replace(/^\s*(?:[-+*>]|#+|\d+\.)\s+/, "").replace(/[*_`]/g, "").trim())
    .filter(Boolean);
  for (const line of lines.slice(0, PREVIEW_LINES)) row.append(textSpan("history-entry-preview", line));
  if (PREVIEW_LINES < lines.length) row.append(textSpan("history-entry-preview more", `+${lines.length - PREVIEW_LINES} more`));
}

/** Returns the lines a change touched, in order (blank ones too). */
function changedLines({ doc, marks }: MergedChanges): string[] {
  const starts = [...new Set(marks.map((mark) => doc.lastIndexOf("\n", mark.from - 1) + 1))];
  return starts.map((start) => {
    const end = doc.indexOf("\n", start);
    return doc.slice(start, end === -1 ? undefined : end);
  });
}

/** Fills a row's detail line: `lead` (a time ago, a count), then the change summary, with a dot between. */
function appendDetail(detail: HTMLElement, lead: string | null, summary: (Node | string)[]): void {
  if (lead) detail.append(lead);
  if (lead && summary.length) detail.append(" · ");
  detail.append(...summary);
}

/**
 * Summarizes changes in words, GitHub style: a green "+12", a red "−3",
 * "words", and a bar of five squares; or, when no words changed, how many
 * lines did ("4 lines changed"), "No changes", or nothing for the oldest version.
 */
function changeSummary(merged: MergedChanges | null): (Node | string)[] {
  if (!merged) return [];
  const { added, removed } = merged.words;
  if (added === 0 && removed === 0) {
    const lines = changedLines(merged).length;
    if (lines === 0) return ["No changes"];
    return [`${lines} ${lines === 1 ? "line" : "lines"} changed`];
  }
  const summary: (Node | string)[] = [];
  if (added) summary.push(textSpan("history-added", `+${added}`), " ");
  if (removed) summary.push(textSpan("history-removed", `−${removed}`), " ");
  summary.push(added + removed === 1 ? "word" : "words", changeBar(added, removed));
  return summary;
}

/** Returns five squares, green and red in proportion; fewer filled for small changes, as on GitHub. */
function changeBar(added: number, removed: number): HTMLElement {
  const total = added + removed;
  const filled = Math.min(BAR_SQUARES, total);
  const green = Math.round((filled * added) / total);
  const bar = textSpan("history-squares", "");
  for (let i = 0; i < BAR_SQUARES; i++) {
    const kind = i < green ? "added" : i < filled ? "removed" : "neutral";
    bar.append(textSpan(`history-square ${kind}`, ""));
  }
  return bar;
}

/** Says why there's nothing to list yet, and when there will be. */
function emptyState(): HTMLElement {
  const item = listItem("history-empty", "");
  item.innerHTML = `<svg class="empty-icon" viewBox="0 0 48 48" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 24a16 16 0 1 0 4.7-11.3"/><path d="M7.5 7.5v6.5H14"/><path d="M24 15.5V24l5.5 4"/></svg>`;
  item.append(
    textSpan("history-empty-title", "No earlier versions yet"),
    textSpan("history-empty-hint", "As you edit, a version is kept at most every 10 minutes. Come back here to compare or restore one."),
  );
  return item;
}

function listItem(className: string, text: string): HTMLLIElement {
  const item = document.createElement("li");
  item.className = className;
  item.textContent = text;
  return item;
}

function textSpan(className: string, text: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

/** Formats a day as "Today", "Yesterday" or "Nov 29". */
function dayLabel(ms: number): string {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ms)) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function timeLabel(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Formats how long ago `ms` was: "just now", "12 min ago", "3 h ago", "5 days ago". */
function ago(ms: number): string {
  const elapsed = Date.now() - ms;
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}
