// `<details>` toggles, edited like Notion's: which are open, where each one's
// tags and title sit, and the keys and edits that keep the hidden tags whole.
//
// The hidden tags are atomic, so the cursor steps over them, and protected by
// a change filter, so a delete that takes part of a toggle leaves its tags.
// Structural edits (unwrap, leave, join) are explicit commands.

import {
  Annotation,
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  type Line,
  Prec,
  RangeSet,
  RangeValue,
  type SelectionRange,
  StateEffect,
  StateField,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, type KeyBinding, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { PREFIX } from "./wholeMarks";

/** Opens or closes the `<details>` block whose `<summary>` line starts at this position. */
export const toggleDetails = StateEffect.define<number>();

/**
 * Line starts of the `<details>` blocks the user opened; the rest show closed,
 * as a Notion toggle does. Positions follow edits.
 */
export const openDetails = StateField.define<ReadonlySet<number>>({
  create: () => new Set(),
  update(open, tr) {
    let next = open;
    if (tr.docChanged && open.size) next = new Set([...open].map((p) => tr.changes.mapPos(p)));
    for (const e of tr.effects) {
      if (!e.is(toggleDetails)) continue;
      const set = new Set(next);
      if (set.has(e.value)) set.delete(e.value);
      else set.add(e.value);
      next = set;
    }
    // A cursor that enters a toggle's body keeps it open, so it doesn't fold
    // away under you when you move back to the title.
    if (tr.selection) {
      const summary = enclosingSummary(tr.state, tr.state.selection.main.head);
      if (summary !== null && !next.has(summary)) next = new Set(next).add(summary);
    }
    return next;
  },
});

const SUMMARY = /<summary>(.*?)<\/summary>/i;
const OPENER_LINE = /^\s*<details\b[^>]*>\s*$/i;
const CLOSING = /^\s*<\/details>\s*$/i;

/** Where the title sits on a `<summary>…</summary>` line. */
export interface Title {
  line: Line;
  /** Start of the `<summary>` tag. */
  tag: number;
  /** The title text, between the tags. */
  from: number;
  to: number;
}

/** Returns the title on `line`, or null when it has no `<summary>…</summary>`. */
export function titleOn(line: Line): Title | null {
  const m = SUMMARY.exec(line.text);
  if (!m) return null;
  const tag = line.from + m.index;
  const from = tag + "<summary>".length;
  return { line, tag, from, to: from + m[1].length };
}

/**
 * A toggle in the document: a `<details>` line (or a `<details>` before the
 * `<summary>` on one line), its title, and its `</details>` line.
 */
export class Toggle {
  private constructor(
    /** Start of the line holding `<details>`. */
    readonly from: number,
    readonly title: Title,
    /** End of the line holding the matching `</details>`, or null when there is none. */
    readonly end: number | null,
  ) {}

  /** Returns the toggle titled on `line`, or null. */
  static titledOn(state: EditorState, line: Line): Toggle | null {
    const title = titleOn(line);
    if (!title) return null;
    const doc = state.doc;
    let from: number;
    if (/^\s*<details\b/i.test(line.text.slice(0, title.tag - line.from))) from = line.from;
    else if (line.number > 1 && /^\s*<details\b/i.test(doc.line(line.number - 1).text)) from = doc.line(line.number - 1).from;
    else return null;
    return new Toggle(from, title, detailsEnd(state, from));
  }

  /** Returns the toggle whose `<details>` line or title holds `pos`, or null. */
  static taggedAt(state: EditorState, pos: number): Toggle | null {
    const doc = state.doc;
    const line = doc.lineAt(pos);
    if (OPENER_LINE.test(line.text)) {
      const toggle = line.number < doc.lines ? Toggle.titledOn(state, doc.line(line.number + 1)) : null;
      return toggle?.from === line.from ? toggle : null;
    }
    return Toggle.titledOn(state, line);
  }

  /** Returns the toggle whose body holds `pos`, or null. */
  static around(state: EditorState, pos: number): Toggle | null {
    const summary = enclosingSummary(state, pos);
    return summary === null ? null : Toggle.titledOn(state, state.doc.lineAt(summary));
  }

  /** Returns the innermost whole toggle holding `pos`, tags included, or null. */
  static at(state: EditorState, pos: number): Toggle | null {
    const toggle = Toggle.taggedAt(state, pos) ?? Toggle.around(state, pos);
    return toggle?.end == null || pos > toggle.end ? null : toggle;
  }

  /** Returns whether the toggle shows its body. */
  isOpen(state: EditorState): boolean {
    return state.field(openDetails, false)?.has(this.title.line.from) ?? false;
  }

  /** Returns the whole toggle around this one, or null. */
  parent(state: EditorState): Toggle | null {
    const parent = Toggle.around(state, this.from);
    return parent?.end == null ? null : parent;
  }
}

/** Start of the `<summary>` line of the toggle whose body holds `pos`, or null. */
export function enclosingSummary(state: EditorState, pos: number): number | null {
  const doc = state.doc;
  const here = doc.lineAt(pos).number;
  for (let n = here - 1, depth = 0; n >= 1 && n > here - 400; n--) {
    const text = doc.line(n).text;
    if (/^\s*<\/details>/i.test(text)) depth++;
    else if (/<summary>.*<\/summary>/i.test(text)) {
      const opener = /^\s*<details\b/i.test(text) || (n > 1 && /^\s*<details\b/i.test(doc.line(n - 1).text));
      if (!opener) continue;
      if (depth === 0) return doc.line(n).from;
      depth--;
    }
  }
  return null;
}

/** End of the line holding the `</details>` that closes a block opened before `from`, or null. */
export function detailsEnd(state: EditorState, from: number): number | null {
  const doc = state.doc;
  let depth = 1;
  for (let n = doc.lineAt(from).number + 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (/^\s*<details\b/i.test(line.text)) depth++;
    else if (/^\s*<\/details>/i.test(line.text) && --depth === 0) return line.to;
  }
  return null;
}

/** Marks this file's own structural edits, which `keepTags` leaves alone. */
const ownEdit = Annotation.define<boolean>();

/** Only markdown marks (`**`, `_`, `~~`, a backtick): hidden while not editing, so no visible width. */
const onlyMarks = (text: string) => /^[*_~`]*$/.test(text);

/**
 * Where a range must reach, from a toggle's title, to cover all of the toggle
 * the user sees: the end of its last body line with text when open, past the
 * title's line when the open body is blank, and past `</details>` when closed.
 */
function visibleEnd(state: EditorState, toggle: Toggle, end: number): number {
  if (!toggle.isOpen(state)) return end;
  const doc = state.doc;
  const title = toggle.title.line;
  for (let n = doc.lineAt(end).number - 1; n > title.number; n--) {
    const line = doc.line(n);
    if (line.text.trim()) return line.to;
  }
  return title.to + 1;
}

/** Grows a range that covers all of a toggle the user can see to the hidden tags around it. */
function wholeToggles(state: EditorState, range: SelectionRange): SelectionRange {
  const doc = state.doc;
  let { from, to } = range;
  let whole = false;
  // Starts at the title: the hidden `<details>` line above goes too, when the
  // range reaches the toggle's last visible line (its body's end when open).
  const first = Toggle.titledOn(state, doc.lineAt(from));
  if (first?.end != null && from <= first.title.to && onlyMarks(doc.sliceString(first.title.from, from))) {
    if (to >= visibleEnd(state, first, first.end)) {
      from = first.from;
      whole = true;
      to = Math.max(to, first.end);
    } else if (to > first.title.line.to && !doc.sliceString(first.title.line.to, to).trim()) {
      // Title plus some blank lines under it: just the title.
      to = first.title.to;
    }
  }
  // Ends on a toggle's last body line: its hidden `</details>` goes too, when
  // its `<details>` is in the range.
  const last = doc.lineAt(to);
  let next = last.number + 1;
  while (to === last.to && next <= doc.lines && !doc.line(next).text.trim()) next++;
  if (to === last.to && next <= doc.lines && CLOSING.test(doc.line(next).text)) {
    const around = Toggle.around(state, to);
    if (around && around.from >= from) {
      to = doc.line(next).to;
      whole = true;
    }
  }
  // From above to a toggle's title: stopping at or before the title's start
  // (none of it picked) ends before the toggle, so a delete leaves it whole. A
  // closed toggle whose title is all picked goes whole, its body out of sight.
  // Anything else stays exact, and `keepTags` keeps the tags on delete.
  const t = whole ? null : Toggle.at(state, to);
  if (t?.end != null && from < t.from) {
    const line = doc.lineAt(to);
    const title = titleOn(line);
    if (line.from === t.from && !title) to = Math.max(from, t.from - 1);
    else if (title && t.title.line.from === line.from) {
      if (to <= title.from || onlyMarks(doc.sliceString(title.from, to))) to = Math.max(from, t.from - 1);
      else if ((to >= title.to || onlyMarks(doc.sliceString(to, title.to))) && !t.isOpen(state)) {
        to = t.end;
        whole = true;
      }
    }
  }
  // Ending on the hidden `</details>` line gives the drawn selection nowhere to
  // end; the next line's start does, and takes the line break with the block.
  if (whole && to < doc.length && to === doc.lineAt(to).to && CLOSING.test(doc.lineAt(to).text)) to++;
  // Otherwise ends on a title line stay on its visible text, so a cut or a
  // delete never takes one `<summary>` tag and leaves the other behind.
  if (!whole) ({ from, to } = clampToTitle(state, from, to));
  if (from === range.from && to === range.to) return range;
  return range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
}

/**
 * A selection over a whole toggle takes its hidden `<details>` and
 * `</details>` lines too, so copying, cutting or deleting it moves the whole
 * block instead of leaving the tags behind.
 */
export const wholeToggleSelection = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || tr.selection.ranges.every((r) => r.empty)) return tr;
  const state = tr.startState;
  const ranges = tr.selection.ranges.map((r) => (r.empty ? r : wholeToggles(state, r)));
  if (ranges.every((r, i) => r === tr.selection!.ranges[i])) return tr;
  return [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }];
});

/** The toggles with a title line between `from` and `to`. */
function togglesIn(state: EditorState, from: number, to: number): Toggle[] {
  const doc = state.doc;
  const out: Toggle[] = [];
  for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) {
    const toggle = Toggle.titledOn(state, doc.line(n));
    if (toggle) out.push(toggle);
  }
  return out;
}

/**
 * Where a toggle's hidden text sits, each range with the line break that joins
 * it to the text the user sees: the `<details>` line and `<summary>` tag
 * before the title, the `</summary>` tag after it, and the `</details>` line
 * (when closed, the whole body with it). `edges` widens the first range back
 * over the line break before `<details>`, which only a delete can take.
 */
function hiddenRanges(state: EditorState, toggle: Toggle, edges: boolean): [number, number][] {
  const doc = state.doc;
  const { from, title } = toggle;
  const after = (pos: number) => Math.min(pos + 1, doc.length);
  const opener: [number, number] = [edges ? Math.max(0, from - 1) : from, title.from];
  if (toggle.end === null) return [opener, [title.to, title.line.to]];
  const close = doc.lineAt(toggle.end);
  if (!toggle.isOpen(state) && !edges) return [opener, [title.to, after(close.to)]];
  return [opener, [title.to, after(title.line.to)], [close.from - 1, after(close.to)]];
}

class Hidden extends RangeValue {}
const hidden = new Hidden();

/** The hidden toggle text between `from` and `to`, for `EditorView.atomicRanges`. */
export function atomicTags(state: EditorState, from: number, to: number): RangeSet<Hidden> {
  const ranges = togglesIn(state, from, to)
    .flatMap((t) => hiddenRanges(state, t, false))
    .filter(([a, b]) => a < b)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return RangeSet.of(ranges.map(([a, b]) => hidden.range(a, b)), true);
}

/** Keeps the hidden tags of the toggles on screen atomic, so the cursor steps over them. */
const atomicTagsPlugin = ViewPlugin.fromClass(
  class {
    ranges: RangeSet<Hidden>;
    constructor(view: EditorView) {
      this.ranges = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.transactions.some((tr) => tr.effects.length)) {
        this.ranges = this.build(update.view);
      }
    }
    build(view: EditorView) {
      const { from, to } = view.viewport;
      // A toggle that starts above the viewport still has its title found:
      // titles are at most two lines below `<details>`.
      return atomicTags(view.state, view.state.doc.lineAt(from).from, to);
    }
  },
  { provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.ranges ?? RangeSet.empty) },
);

/**
 * Returns the ranges a change must leave alone so no toggle loses part of its
 * tags: the hidden text of every toggle a deletion takes part of. A deletion
 * over a whole toggle (tags included) takes it, as cutting it should.
 */
export function protectedTags(state: EditorState, deletions: [number, number][]): number[] {
  const out: [number, number][] = [];
  const seen = new Set<number>();
  for (const [fromA, toA] of deletions) {
    for (const pos of [fromA, toA]) {
      for (let t = Toggle.at(state, pos); t?.end != null; t = t.parent(state)) {
        if (seen.has(t.from)) continue;
        seen.add(t.from);
        if (fromA <= t.from && t.end <= toA) continue;
        out.push(...hiddenRanges(state, t, true));
      }
    }
  }
  // The change filter reads them in document order.
  return out.sort((a, b) => a[0] - b[0]).flat();
}

/**
 * Typing, deleting, pasting and dragging leave toggles' hidden tags whole.
 * Undo, redo, file reloads and this file's own commands pass untouched.
 */
const keepTags = EditorState.changeFilter.of((tr) => {
  if (tr.annotation(ownEdit) || !(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return true;
  const deletions: [number, number][] = [];
  // A title is one line, so a line break can't go into one. Enter splits it
  // instead, and a paste or drop is split the same way by `pasteIntoToggle`.
  const splits = tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop");
  let breaksTitle = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (fromA < toA) deletions.push([fromA, toA]);
    if (inserted.lines > 1 && !splits) {
      const title = Toggle.taggedAt(tr.startState, fromA)?.title;
      if (title && title.from <= fromA && fromA <= title.to) breaksTitle = true;
    }
  });
  if (breaksTitle) return false;
  if (!deletions.length) return true;
  const ranges = protectedTags(tr.startState, deletions);
  return ranges.length ? ranges : true;
});

/**
 * Narrows a selection to the text the user can see around a toggle title, so
 * a command that wraps it (bold, a link) wraps the title, not the hidden
 * `<summary>` tags. A selection that ends at a line start (a whole line picked)
 * stops at the end of the line before instead, and one that starts in a line's
 * hidden prefix (indent and bullet, `## `, `> `) starts at its text.
 */
export function visibleRange(state: EditorState, from: number, to: number): { from: number; to: number } {
  const doc = state.doc;
  if (to > from && to === doc.lineAt(to).from) to--;
  // A whole toggle selected (see wholeToggleSelection) formats as its title.
  const open = doc.lineAt(from);
  const toggle = OPENER_LINE.test(open.text) ? Toggle.taggedAt(state, from) : null;
  if (toggle?.end != null && to >= toggle.end) return { from: toggle.title.from, to: toggle.title.to };
  from = Math.max(from, open.from + (PREFIX.exec(open.text)?.[0].length ?? 0));
  return clampToTitle(state, from, Math.max(from, to));
}

/** Moves either end of a range that sits on a toggle title's line onto the title text. */
function clampToTitle(state: EditorState, from: number, to: number): { from: number; to: number } {
  const clamp = (pos: number) => {
    const title = titleOn(state.doc.lineAt(pos));
    return title ? Math.min(Math.max(pos, title.from), title.to) : pos;
  };
  from = clamp(from);
  return { from, to: Math.max(from, clamp(to)) };
}

/**
 * Backspace at the start of a toggle's title turns it into plain text, as in
 * Notion: the `<details>`, `<summary>` and `</details>` tags go, and the title
 * and body stay as ordinary lines. False when `head` isn't at a title's start.
 */
function unwrapToggle(view: EditorView, line: Line, head: number): boolean {
  const toggle = Toggle.titledOn(view.state, line);
  if (!toggle || head !== toggle.title.from) return false;
  const changes = [
    { from: toggle.from, to: toggle.title.from },
    { from: toggle.title.to, to: line.to },
  ];
  if (toggle.end !== null) changes.push({ from: view.state.doc.lineAt(toggle.end).from - 1, to: toggle.end });
  view.dispatch({ changes, selection: EditorSelection.cursor(toggle.from), scrollIntoView: true, annotations: ownEdit.of(true), userEvent: "delete" });
  return true;
}

/**
 * Where Backspace from below lands in the toggle that `close` (its `</details>`
 * line) ends: the end of its last non-blank body line, or the end of its title
 * when the body is empty or the toggle is closed, as in Notion. Null when that
 * line is a nested toggle's end or no title is found.
 */
function toggleEnd(state: EditorState, close: Line): number | null {
  const doc = state.doc;
  const toggle = Toggle.around(state, close.from);
  if (!toggle) return null;
  if (toggle.isOpen(state)) {
    for (let n = close.number - 1; n > toggle.title.line.number; n--) {
      const line = doc.line(n);
      if (!line.text.trim()) continue;
      return CLOSING.test(line.text) ? null : line.to;
    }
  }
  return toggle.title.to;
}

/**
 * Enter on a blank line with only blank lines below it in a toggle's body
 * leaves the toggle, as in Notion: the line moves to just after `</details>`,
 * cursor on it. The body's only line stays, so the toggle keeps a body.
 * False when `head` isn't on such a line.
 */
function exitToggle(view: EditorView, head: number): boolean {
  const state = view.state;
  const doc = state.doc;
  const line = doc.lineAt(head);
  if (line.text.trim()) return false;
  const toggle = Toggle.around(state, head);
  if (toggle?.end == null) return false;
  const end = toggle.end;
  const close = doc.lineAt(end);
  for (let n = line.number + 1; n < close.number; n++) if (doc.line(n).text.trim()) return false;
  const onlyLine = line.number === toggle.title.line.number + 1 && close.number === line.number + 1;
  const changes = state.changes([...(onlyLine ? [] : [{ from: line.from - 1, to: line.to }]), { from: end, insert: "\n" }]);
  view.dispatch({
    changes,
    selection: EditorSelection.cursor(changes.mapPos(end, 1)),
    scrollIntoView: true,
    annotations: ownEdit.of(true),
    userEvent: "input",
  });
  return true;
}

/**
 * Enter in a toggle's title starts its body when open, or a new line after the
 * toggle when closed, as in Notion; the text after the cursor moves with it.
 * A cursor in the hidden tags before the title counts as at its start.
 * False when `head` isn't in a title.
 */
function splitTitle(view: EditorView, head: number): boolean {
  const toggle = Toggle.taggedAt(view.state, head);
  if (!toggle || head > toggle.title.to) return false;
  const { line, from, to } = toggle.title;
  head = Math.max(head, from);
  const rest = view.state.doc.sliceString(head, to);
  const at = toggle.end === null || toggle.isOpen(view.state) ? line.to : toggle.end;
  view.dispatch({
    changes: [
      { from: head, to },
      { from: at, insert: `\n${rest}` },
    ],
    // Both changes are in old positions; the deletion before `at` shifts it back.
    selection: EditorSelection.cursor(at - rest.length + 1),
    scrollIntoView: true,
    annotations: ownEdit.of(true),
    userEvent: "input",
  });
  return true;
}

/**
 * Backspace never eats a toggle's hidden `</details>` line, which would break
 * the toggle and show the raw tag. From the start of the line right after it,
 * Backspace joins that line onto the toggle's end (see `toggleEnd`), or just
 * deletes it when it is blank; from inside the tag, it moves to the toggle's end.
 */
function backspace(view: EditorView, head: number): boolean {
  const doc = view.state.doc;
  // At a toggle's start (drawn where its title starts), it acts as at the title.
  const at = Toggle.taggedAt(view.state, head);
  if (at && head === at.from) return unwrapToggle(view, at.title.line, at.title.from);
  const line = doc.lineAt(head);
  if (unwrapToggle(view, line, head)) return true;
  if (CLOSING.test(line.text) && head > line.from && line.number > 1) {
    const to = toggleEnd(view.state, line);
    view.dispatch({ selection: EditorSelection.cursor(to ?? doc.line(line.number - 1).to), scrollIntoView: true });
    return true;
  }
  if (head !== line.from || line.number === 1) return false;
  const close = doc.line(line.number - 1);
  if (!CLOSING.test(close.text) || close.number === 1) return false;
  const to = toggleEnd(view.state, close);
  if (to === null) {
    view.dispatch({ selection: EditorSelection.cursor(doc.line(close.number - 1).to), scrollIntoView: true });
    return true;
  }
  view.dispatch({
    changes: [
      { from: to, insert: line.text },
      { from: close.to, to: line.to },
    ],
    selection: EditorSelection.cursor(to),
    scrollIntoView: true,
    annotations: ownEdit.of(true),
    userEvent: "delete",
  });
  return true;
}

/** Runs `command` on the cursor; false (left to the editor) for a selection. */
const atCursor =
  (command: (view: EditorView, head: number) => boolean) =>
  (view: EditorView): boolean => {
    const sel = view.state.selection.main;
    return sel.empty && command(view, sel.head);
  };

/** Exported for tests. */
export const detailsBindings: KeyBinding[] = [
  { key: "Enter", run: atCursor((view, head) => exitToggle(view, head) || splitTitle(view, head)) },
  { key: "Backspace", run: atCursor(backspace) },
  {
    // Delete at the end of a toggle's last line does nothing.
    key: "Delete",
    run: atCursor((view, head) => {
      const doc = view.state.doc;
      const line = doc.lineAt(head);
      return head === line.to && line.number < doc.lines && CLOSING.test(doc.line(line.number + 1).text);
    }),
  },
];

/**
 * Returns where typing `text` over `from`..`to` goes instead, when that is at a
 * toggle's start (the cursor sits there after Home on its title): onto the
 * title's start, so nothing lands before `<details>`. Null to type as usual.
 */
export function redirectTyping(state: EditorState, from: number, to: number, text: string): TransactionSpec | null {
  if (from !== to) return null;
  const toggle = Toggle.taggedAt(state, from);
  if (!toggle || from !== toggle.from || from === toggle.title.from) return null;
  const at = toggle.title.from;
  return { changes: { from: at, insert: text }, selection: EditorSelection.cursor(at + text.length), userEvent: "input.type" };
}

/**
 * Places a paste or drop at a toggle's start or in its title. At the start it
 * goes where typing would (see `redirectTyping`), or before the toggle when it
 * is whole lines; lines pasted at the title's start go before it too. Lines
 * pasted into a title split it as Enter does (see `splitTitle`): the first line
 * joins the title, the rest start the body (or follow a closed toggle), and the
 * title's text after the paste ends them.
 */
const pasteIntoToggle = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop"))) return tr;
  const state = tr.startState;
  const changes: ChangeSpec[] = [];
  let cursor: { at: number; back: number } | null = null;
  let moved = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const text = inserted.toString();
    const toggle = Toggle.taggedAt(state, fromA);
    // Home on a title puts the cursor at the title's start, which counts as the toggle's start.
    const atStart = toggle && fromA === toA && (fromA === toggle.from || (fromA === toggle.title.from && text.includes("\n")));
    if (toggle && atStart && !text.endsWith("\n")) {
      moved = true;
      if (!text.includes("\n")) {
        changes.push({ from: toggle.title.from, insert: text });
        cursor = { at: toggle.title.from, back: 0 };
      } else {
        changes.push({ from: toggle.from, insert: `${text}\n` });
        cursor = { at: toggle.from, back: 1 };
      }
      return;
    }
    const title = toggle?.title;
    if (toggle && title && inserted.lines > 1 && title.from <= fromA && toA <= title.to) {
      moved = true;
      const first = inserted.line(1);
      const tail = state.doc.sliceString(toA, title.to);
      const at = toggle.end === null || toggle.isOpen(state) ? title.line.to : toggle.end;
      changes.push({ from: fromA, to: title.to, insert: first.text }, { from: at, insert: `\n${inserted.sliceString(first.to + 1)}${tail}` });
      cursor = { at, back: tail.length };
      return;
    }
    changes.push({ from: fromA, to: toA, insert: inserted });
  });
  if (!moved || !cursor) return tr;
  const set = state.changes(changes);
  const { at, back } = cursor as { at: number; back: number };
  return {
    changes: set,
    selection: EditorSelection.cursor(set.mapPos(at, 1) - back),
    scrollIntoView: true,
    annotations: ownEdit.of(true),
    userEvent: "input.paste",
  };
});

/**
 * Returns where block markup (a pasted image, say) put at `pos` goes, so it
 * never lands inside a toggle's tags: above the toggle from its start, at the
 * body's start from its title, or after it when it is closed.
 */
export function blockPosition(state: EditorState, pos: number): number {
  const toggle = Toggle.taggedAt(state, pos);
  if (!toggle || pos > toggle.title.to) return pos;
  if (pos <= toggle.title.from) return toggle.from;
  const after = toggle.end === null || toggle.isOpen(state) ? toggle.title.line.to : toggle.end;
  return Math.min(after + 1, state.doc.length);
}

const typing = EditorView.inputHandler.of((view, from, to, text) => {
  const spec = redirectTyping(view.state, from, to, text);
  if (spec) view.dispatch(spec);
  return spec !== null;
});

/** The filters that keep toggles whole, without the keys and view parts; for tests. */
export const toggleFilters: Extension = [wholeToggleSelection, keepTags, pasteIntoToggle];

/**
 * Everything toggles need in the editor. The keys come before the markdown
 * keymap (Enter continuing a list, say); outside a toggle they pass.
 */

export const toggles: Extension = [Prec.highest(keymap.of(detailsBindings)), toggleFilters, atomicTagsPlugin, typing];
