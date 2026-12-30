// Version history, in the style of Google Docs: the note's versions listed by
// day on the right, bursts of edits grouped into sessions, and the chosen
// version in the middle, rendered like the note, with what changed since the
// version before it marked word by word and a control to step through changes.

import { EditorView } from "@codemirror/view";
import { api } from "../api";
import { diffNotes, diffState, type MergedChanges, mergeChanges, showDiff } from "../editor/diffMarks";
import { $ } from "../util";
import { reportError, setStatus } from "./header";
import { onPaneChange, showEditor } from "./mainPane";
import { current, save, view } from "./session";

/** An entry in the list: a kept version, or the note as it is now (`savedAt` null). */
interface Entry {
  savedAt: number | null;
  text: string;
  /** How it differs from the entry before it; null for the oldest version. */
  merged: MergedChanges | null;
}

/** Versions kept close together, newest first, by their entry indices. */
type Burst = number[];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Versions less than this far apart belong to one burst of edits. */
const BURST_GAP = 30 * MINUTE;
/** Squares in a change bar, as on GitHub. */
const BAR_SQUARES = 5;
/** Changed lines previewed under each entry in the list. */
const PREVIEW_LINES = 3;

/** The history of one note, open in the pane: its entries newest first, and what is shown. */
class OpenHistory {
  private readonly bursts: Burst[];
  private selected = 0;
  /** Bursts opened in the list, by their newest entry. */
  private readonly expanded = new Set<number>();
  /** The changes marked in the text, or null when they're hidden. */
  private merged: MergedChanges | null = null;
  private hunk = 0;
  private diffView: EditorView | null = null;

  constructor(
    readonly path: string,
    private readonly entries: Entry[],
  ) {
    this.bursts = groupBursts(entries);
  }

  /** Reads the note's versions; the first entry is `text`, the note as it is now. */
  static async load(path: string, text: string): Promise<OpenHistory> {
    const versions = await api.versions(path);
    const texts = [text, ...(await Promise.all(versions.map((v) => api.version(path, v.savedAt))))];
    const savedAts = [null, ...versions.map((v) => v.savedAt)];
    const entries = texts.map((text, i) => ({
      savedAt: savedAts[i],
      text,
      merged: i + 1 < texts.length ? mergeChanges(diffNotes(texts[i + 1], text)) : null,
    }));
    return new OpenHistory(path, entries);
  }

  /** Removes the text it drew, or the next note's would be drawn below it. */
  destroy(): void {
    this.diffView?.destroy();
    this.diffView = null;
  }

  /** Shows entry `index`; out of range does nothing. */
  select(index: number): void {
    if (index < 0 || this.entries.length <= index) return;
    this.selected = index;
    const burst = this.bursts.find((versions) => versions.includes(index));
    if (burst && 1 < burst.length) this.expanded.add(burst[0]);
    this.renderList();
    this.renderText();
  }

  /** Steps through the versions (`step` 1 is older). */
  step(step: number): void {
    this.select(this.selected + step);
  }

  /** Moves to the next (`step` 1) or previous (-1) change, wrapping around. */
  stepChange(step: number): void {
    const hunks = this.merged?.hunkStarts.length ?? 0;
    if (!this.merged || !this.diffView || hunks === 0) return;
    this.hunk = (this.hunk + step + hunks) % hunks;
    showDiff(this.diffView, this.merged, this.hunk);
    this.renderChangeNav();
  }

  /** The chosen version, or null when it's the note as it is now. */
  chosen(): { savedAt: number; text: string } | null {
    const { savedAt, text } = this.entries[this.selected];
    return savedAt === null ? null : { savedAt, text };
  }

  /** Draws the chosen entry like the note, marking changes since the entry before it. */
  renderText(): void {
    const entry = this.entries[this.selected];
    const showChanges = ($("history-show-changes") as HTMLInputElement).checked;
    $("history-title").textContent = entry.savedAt === null ? "Current version" : stamp(entry.savedAt);
    ($("history-restore") as HTMLButtonElement).disabled = entry.savedAt === null;
    this.merged = showChanges ? entry.merged : null;
    this.hunk = 0;
    this.diffView ??= new EditorView({ parent: $("history-text") });
    this.diffView.setState(diffState(this.merged?.doc ?? entry.text));
    if (this.merged) showDiff(this.diffView, this.merged, 0);
    this.renderChangeNav();
  }

  /** Draws the list: the current version, then bursts under day headings. */
  private renderList(): void {
    const rows: HTMLElement[] = [this.entryRow(0, "Current version", false)];
    let lastDay = "";
    for (const versions of this.bursts) {
      const newest = this.entries[versions[0]];
      const day = dayLabel(newest.savedAt!);
      if (day !== lastDay) {
        rows.push(listItem("history-day", day));
        lastDay = day;
      }
      if (versions.length === 1) {
        rows.push(this.entryRow(versions[0], timeLabel(newest.savedAt!), false));
        continue;
      }
      rows.push(this.burstRow(versions));
      if (this.expanded.has(versions[0])) {
        for (const index of versions) rows.push(this.entryRow(index, timeLabel(this.entries[index].savedAt!), true));
      }
    }
    if (this.bursts.length === 0) rows.push(emptyState());
    const list = $("history-entries");
    list.replaceChildren(...rows);
    list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }

  /** A row for one entry: its time, how long ago, and how much it changed. */
  private entryRow(index: number, label: string, nested: boolean): HTMLElement {
    const entry = this.entries[index];
    const row = listItem(`history-entry${nested ? " nested" : ""}${index === this.selected ? " selected" : ""}`, "");
    const detail = textSpan("history-entry-detail", "");
    appendDetail(detail, entry.savedAt === null ? null : ago(entry.savedAt), changeSummary(entry.merged));
    row.append(textSpan("history-entry-label", label), detail);
    appendPreview(row, entry.merged);
    row.addEventListener("click", () => this.select(index));
    return row;
  }

  /** A row for a burst of versions, opening to list them; its change is the burst's whole. */
  private burstRow(versions: Burst): HTMLElement {
    const newest = this.entries[versions[0]];
    const oldest = this.entries[versions.at(-1)!];
    const before = this.entries[versions.at(-1)! + 1];
    const merged = before ? mergeChanges(diffNotes(before.text, newest.text)) : null;
    const expanded = this.expanded.has(versions[0]);

    const row = listItem(`history-entry history-session${expanded ? " expanded" : ""}`, "");
    const label = textSpan("history-entry-label", "");
    label.append(textSpan("history-chevron", "›"), `${timeLabel(oldest.savedAt!)} – ${timeLabel(newest.savedAt!)}`);
    const detail = textSpan("history-entry-detail", "");
    appendDetail(detail, `${versions.length} versions`, changeSummary(merged));
    row.append(label, detail);
    appendPreview(row, merged);
    row.addEventListener("click", () => {
      if (expanded) this.expanded.delete(versions[0]);
      else this.expanded.add(versions[0]);
      if (versions.includes(this.selected)) this.renderList();
      else this.select(versions[0]);
    });
    return row;
  }

  /** Shows "2 of 5 changes" and scrolls to the change shown. */
  private renderChangeNav(): void {
    const hunks = this.merged?.hunkStarts.length ?? 0;
    $("history-nav").hidden = hunks === 0;
    $("history-change-count").textContent = `${this.hunk + 1} of ${hunks} ${hunks === 1 ? "change" : "changes"}`;
    const start = this.merged?.hunkStarts[this.hunk];
    if (start !== undefined) this.diffView?.dispatch({ effects: EditorView.scrollIntoView(start, { y: "center" }) });
  }
}

let open: OpenHistory | null = null;

export function setUpHistory(): void {
  onPaneChange(hideHistory);
  $("history-button").addEventListener("click", () => void toggleHistory());
  $("history-close").addEventListener("click", closeHistory);
  $("history-show-changes").addEventListener("change", () => open?.renderText());
  $("history-restore").addEventListener("click", () => void restoreChosen());
  $("history-prev-change").addEventListener("click", () => open?.stepChange(-1));
  $("history-next-change").addEventListener("click", () => open?.stepChange(1));
}

/** Opens the open note's version history, or closes it if it's showing. */
async function toggleHistory(): Promise<void> {
  if (open) return closeHistory();
  const path = current;
  if (!path) return;
  try {
    await save();
    const loaded = await OpenHistory.load(path, view.state.doc.toString());
    // Another note was opened meanwhile, or a second click opened this one's history.
    if (current !== path || open) return;
    open = loaded;
    $("editor-row").hidden = true;
    $("history-view").hidden = false;
    $("history-button").classList.add("active");
    document.addEventListener("keydown", onKey);
    open.select(0);
  } catch (error) {
    reportError(error);
  }
}

/** Closes the history and shows the note again. */
function closeHistory(): void {
  if (!open) return;
  hideHistory();
  showEditor();
  view.focus();
}

/** Hides the history without touching the editor, as when another note opens. */
function hideHistory(): void {
  open?.destroy();
  open = null;
  $("history-view").hidden = true;
  $("history-button").classList.remove("active");
  document.removeEventListener("keydown", onKey);
}

function onKey(e: KeyboardEvent): void {
  if (!open) return;
  if (e.key === "Escape") return closeHistory();
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const step = e.key === "ArrowDown" ? 1 : -1;
  // ⌥↑/⌥↓ step through the changes; ↑/↓ through the versions.
  if (e.altKey) open.stepChange(step);
  else open.step(step);
}

/** Replaces the note's text with the chosen version, keeping what it replaces as a version. */
async function restoreChosen(): Promise<void> {
  const chosen = open?.chosen();
  if (!open || !chosen || current !== open.path) return;
  try {
    await save();
    await api.keepVersion(open.path);
    closeHistory();
    // An ordinary edit: ⌘Z takes it back, and it saves like typing does.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: chosen.text }, filter: false });
    setStatus(`Restored the version from ${stamp(chosen.savedAt)}`, "success");
  } catch (error) {
    reportError(error);
  }
}

/** Groups the kept versions (all but the current one) into bursts of edits. */
function groupBursts(entries: Entry[]): Burst[] {
  const bursts: Burst[] = [];
  for (let i = 1; i < entries.length; i++) {
    const last = bursts.at(-1);
    if (last && entries[last.at(-1)!].savedAt! - entries[i].savedAt! < BURST_GAP) last.push(i);
    else bursts.push([i]);
  }
  return bursts;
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

/** Formats a moment as "Today, 14:05". */
const stamp = (ms: number) => `${dayLabel(ms)}, ${timeLabel(ms)}`;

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
