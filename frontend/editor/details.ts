// State for `<details>` toggles: which are open, and where a block starts and ends.

import { Annotation, EditorSelection, EditorState, type Line, type SelectionRange, StateEffect, StateField } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";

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

/** Start of the `<summary>` line of the toggle whose body holds `pos`, or null. */
export function enclosingSummary(state: EditorState, pos: number): number | null {
  const doc = state.doc;
  const here = doc.lineAt(pos).number;
  for (let n = here - 1, depth = 0; n >= 1 && n > here - 400; n--) {
    const text = doc.line(n).text;
    if (/^\s*<\/details>/i.test(text)) depth++;
    else if (/<summary>.*<\/summary>/i.test(text)) {
      const opener = /<details\b/i.test(text) || (n > 1 && /^\s*<details\b/i.test(doc.line(n - 1).text));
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

const CLOSING = /^\s*<\/details>\s*$/i;

/** Start of the line holding the `<details>` that opens the toggle titled on `line`, or null. */
function openerOf(state: EditorState, line: Line, m: RegExpExecArray): number | null {
  if (/<details\b/i.test(line.text.slice(0, m.index))) return line.from;
  if (line.number > 1 && /^\s*<details\b/i.test(state.doc.line(line.number - 1).text)) return state.doc.line(line.number - 1).from;
  return null;
}

/**
 * Where a range must reach, from a toggle's title, to cover all of the toggle
 * the user sees: the end of its last body line with text when open, past the
 * title's line when the open body is blank, and past `</details>` when closed.
 */
function visibleEnd(state: EditorState, title: Line, end: number, isOpen: boolean): number {
  if (!isOpen) return end;
  const doc = state.doc;
  for (let n = doc.lineAt(end).number - 1; n > title.number; n--) {
    const line = doc.line(n);
    if (line.text.trim()) return line.to;
  }
  return title.to + 1;
}

/** The innermost toggle holding `pos`, from its `<details>` line start to its `</details>` line end, or null. */
function toggleAt(state: EditorState, pos: number): { from: number; to: number } | null {
  const doc = state.doc;
  const line = doc.lineAt(pos);
  let opener: number | null = null;
  if (/^\s*<details\b[^>]*>\s*$/i.test(line.text)) opener = line.from;
  else {
    const m = /<summary>(.*?)<\/summary>/i.exec(line.text);
    const own = m ? openerOf(state, line, m) : null;
    if (own !== null) opener = own;
    else {
      const summary = enclosingSummary(state, pos);
      if (summary !== null) {
        const title = doc.lineAt(summary);
        const tm = /<summary>(.*?)<\/summary>/i.exec(title.text);
        opener = tm ? openerOf(state, title, tm) : null;
      }
    }
  }
  if (opener === null) return null;
  const end = detailsEnd(state, opener);
  return end === null || pos > end ? null : { from: opener, to: end };
}

/** Only markdown marks (`**`, `_`, `~~`, a backtick): hidden while not editing, so no visible width. */
const onlyMarks = (text: string) => /^[*_~`]*$/.test(text);

/** Grows a range that covers all of a toggle the user can see to the hidden tags around it. */
function wholeToggles(state: EditorState, range: SelectionRange): SelectionRange {
  const doc = state.doc;
  let { from, to } = range;
  let whole = false;
  const opened = state.field(openDetails, false);
  // Starts at the title: the hidden `<details>` line above goes too, when the
  // range reaches the toggle's last visible line (its body's end when open).
  const first = doc.lineAt(from);
  const m = /<summary>(.*?)<\/summary>/i.exec(first.text);
  if (m && from <= first.from + m.index + "<summary>".length + m[1].length && onlyMarks(doc.sliceString(first.from + m.index + "<summary>".length, from))) {
    const opener = openerOf(state, first, m);
    const end = opener === null ? null : detailsEnd(state, opener);
    if (opener !== null && end !== null) {
      if (to >= visibleEnd(state, first, end, opened?.has(first.from) ?? false)) {
        from = opener;
        whole = true;
        to = Math.max(to, end);
      } else if (to > first.to && !doc.sliceString(first.to, to).trim()) {
        // Title plus some blank lines under it: just the title.
        to = first.from + m.index + "<summary>".length + m[1].length;
      }
    }
  }
  // Ends on a toggle's last body line: its hidden `</details>` goes too, when
  // its `<details>` is in the range.
  const last = doc.lineAt(to);
  let next = last.number + 1;
  while (to === last.to && next <= doc.lines && !doc.line(next).text.trim()) next++;
  if (to === last.to && next <= doc.lines && CLOSING.test(doc.line(next).text)) {
    const summary = enclosingSummary(state, to);
    if (summary !== null) {
      const title = doc.lineAt(summary);
      const tm = /<summary>(.*?)<\/summary>/i.exec(title.text);
      const opener = tm ? openerOf(state, title, tm) : null;
      if (opener !== null && opener >= from) {
        to = doc.line(next).to;
        whole = true;
      }
    }
  }
  // From above to a toggle's title: stopping at or before the title's start
  // (none of it picked) ends before the toggle, so a delete leaves it whole. A
  // closed toggle whose title is all picked goes whole, its body out of sight.
  // Anything else stays exact, and repairToggles fixes the tags on delete.
  const t = whole ? null : toggleAt(state, to);
  if (t && from < t.from) {
    const line = doc.lineAt(to);
    const tm = /<summary>(.*?)<\/summary>/i.exec(line.text);
    if (line.from === t.from && !tm) to = Math.max(from, t.from - 1);
    else if (tm && openerOf(state, line, tm) === t.from) {
      const titleFrom = line.from + tm.index + "<summary>".length;
      const titleTo = titleFrom + tm[1].length;
      if (to <= titleFrom || onlyMarks(doc.sliceString(titleFrom, to))) to = Math.max(from, t.from - 1);
      else if ((to >= titleTo || onlyMarks(doc.sliceString(to, titleTo))) && !opened?.has(line.from)) {
        to = t.to;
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

/** Marks this file's own structural edits, which repairToggles leaves alone. */
const ownEdit = Annotation.define<boolean>();

/** The toggle around the one starting at `from`, or null. */
function parentToggle(state: EditorState, from: number): { from: number; to: number } | null {
  const summary = enclosingSummary(state, from);
  if (summary === null) return null;
  const title = state.doc.lineAt(summary);
  const m = /<summary>(.*?)<\/summary>/i.exec(title.text);
  const opener = m ? openerOf(state, title, m) : null;
  const end = opener === null ? null : detailsEnd(state, opener);
  return opener === null || end === null ? null : { from: opener, to: end };
}

/**
 * Keeps toggles whole when a delete (or typing over a selection) takes part
 * of one, as a selection follows the mouse exactly. A toggle whose start went
 * loses its leftover tags and becomes plain text; one whose end went gets its
 * `</details>` back after the joined line; a title whose `</summary>` went
 * gets it back, the rest of the joined line starting the body.
 */
export const repairToggles = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(ownEdit)) return tr;
  if (!tr.isUserEvent("input") && !tr.isUserEvent("delete") && !tr.isUserEvent("move")) return tr;
  const state = tr.startState;
  const doc = state.doc;
  const dels: { from: number; to: number }[] = [];
  const ins: { from: number; insert: string }[] = [];
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === toA) return;
    // Toggles the range enters from above: drop what's left of their tags.
    for (let t = toggleAt(state, toA); t && t.from >= fromA && toA < t.to; t = parentToggle(state, t.from)) {
      const open = doc.lineAt(t.from);
      const same = /<summary>(.*?)<\/summary>/i.exec(open.text);
      const line = same ? open : doc.line(open.number + 1);
      const m = same ?? /<summary>(.*?)<\/summary>/i.exec(line.text);
      if (!m) continue;
      const sOpen = line.from + m.index;
      const sClose = sOpen + "<summary>".length + m[1].length;
      const close = doc.lineAt(t.to);
      for (const [a, b] of [
        [t.from, same ? sOpen : line.from],
        [sOpen, sOpen + "<summary>".length],
        [sClose, sClose + "</summary>".length],
        [close.from - 1, close.to],
      ]) {
        if (b > toA) dels.push({ from: Math.max(a, toA), to: b });
      }
    }
    // A title cut into: its `</summary>` goes back. Toggles the range leaves
    // through their end: their `</details>` goes back after the joined line.
    const at = tr.changes.mapPos(toA, 1);
    const lineEnd = tr.newDoc.lineAt(at).to;
    const inner = toggleAt(state, fromA);
    if (inner) {
      const line = doc.lineAt(fromA);
      const m = /<summary>(.*?)<\/summary>/i.exec(line.text);
      const titleFrom = m ? line.from + m.index + "<summary>".length : -1;
      if (m && openerOf(state, line, m) === inner.from && fromA >= titleFrom && toA > titleFrom + m[1].length) {
        ins.push({ from: at, insert: "</summary>\n" });
      }
    }
    for (let t = inner; t && t.from < fromA && toA > doc.lineAt(t.to).from; t = parentToggle(state, t.from)) {
      ins.push({ from: lineEnd, insert: "\n</details>" });
    }
  });
  if (!dels.length && !ins.length) return tr;
  const changes = [
    ...dels.map((d) => ({ from: tr.changes.mapPos(d.from, 1), to: tr.changes.mapPos(d.to, -1) })).filter((d) => d.from < d.to),
    ...ins,
  ];
  return [tr, { changes, sequential: true }];
});

/**
 * Narrows a selection to the text the user can see around a toggle title, so
 * a command that wraps it (bold, a link) wraps the title, not the hidden
 * `<summary>` tags. A selection that ends at a line start (a whole line picked)
 * stops at the end of the line before instead.
 */
export function visibleRange(state: EditorState, from: number, to: number): { from: number; to: number } {
  const doc = state.doc;
  if (to > from && to === doc.lineAt(to).from) to--;
  // A whole toggle selected (see wholeToggleSelection) formats as its title.
  const open = doc.lineAt(from);
  if (/^\s*<details\b[^>]*>\s*$/i.test(open.text) && open.number < doc.lines) {
    const title = doc.line(open.number + 1);
    const m = /<summary>(.*?)<\/summary>/i.exec(title.text);
    const end = m ? detailsEnd(state, open.from) : null;
    if (m && end !== null && to >= end) return { from: title.from + m.index + 9, to: title.from + m.index + 9 + m[1].length };
  }
  return clampToTitle(state, from, to);
}

/** Moves either end of a range that sits on a toggle title's line onto the title text. */
function clampToTitle(state: EditorState, from: number, to: number): { from: number; to: number } {
  const doc = state.doc;
  const title = (pos: number) => {
    const line = doc.lineAt(pos);
    const m = /<summary>(.*?)<\/summary>/i.exec(line.text);
    if (!m) return null;
    const start = line.from + m.index + "<summary>".length;
    return { start, end: start + m[1].length };
  };
  const a = title(from);
  if (a) from = Math.min(Math.max(from, a.start), a.end);
  const b = title(to);
  if (b) to = Math.min(Math.max(to, b.start), b.end);
  return { from, to: Math.max(from, to) };
}

/**
 * Backspace at the start of a toggle's title turns it into plain text, as in
 * Notion: the `<details>`, `<summary>` and `</details>` tags go, and the title
 * and body stay as ordinary lines. False when `head` isn't at a title's start.
 */
function unwrapToggle(view: EditorView, line: Line, head: number): boolean {
  const doc = view.state.doc;
  const m = /<summary>(.*?)<\/summary>/i.exec(line.text);
  if (!m) return false;
  const titleFrom = line.from + m.index + "<summary>".length;
  if (head !== titleFrom) return false;
  let openFrom: number;
  if (/<details\b/i.test(line.text.slice(0, m.index))) openFrom = line.from;
  else if (line.number > 1 && /^\s*<details\b/i.test(doc.line(line.number - 1).text)) openFrom = doc.line(line.number - 1).from;
  else return false;
  const changes = [
    { from: openFrom, to: titleFrom },
    { from: titleFrom + m[1].length, to: line.to },
  ];
  const end = detailsEnd(view.state, openFrom);
  if (end !== null) changes.push({ from: doc.lineAt(end).from - 1, to: end });
  view.dispatch({ changes, selection: EditorSelection.cursor(openFrom), scrollIntoView: true, annotations: ownEdit.of(true), userEvent: "delete" });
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
  const summary = enclosingSummary(state, close.from);
  if (summary === null) return null;
  const title = doc.lineAt(summary);
  const isOpen = state.field(openDetails, false)?.has(summary) ?? false;
  if (isOpen) {
    for (let n = close.number - 1; n > title.number; n--) {
      const line = doc.line(n);
      if (!line.text.trim()) continue;
      return CLOSING.test(line.text) ? null : line.to;
    }
  }
  const m = /<summary>(.*?)<\/summary>/i.exec(title.text);
  return m ? title.from + m.index + "<summary>".length + m[1].length : null;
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
  const summary = enclosingSummary(state, head);
  if (summary === null) return false;
  const title = doc.lineAt(summary);
  const m = /<summary>(.*?)<\/summary>/i.exec(title.text);
  const opener = m ? openerOf(state, title, m) : null;
  const end = opener === null ? null : detailsEnd(state, opener);
  if (end === null) return false;
  const close = doc.lineAt(end);
  for (let n = line.number + 1; n < close.number; n++) if (doc.line(n).text.trim()) return false;
  const onlyLine = line.number === title.number + 1 && close.number === line.number + 1;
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
 * Backspace never eats a toggle's hidden `</details>` line, which would break
 * the toggle and show the raw tag. From the start of the line right after it,
 * Backspace joins that line onto the toggle's end (see `toggleEnd`), or just
 * deletes it when it is blank; from inside the tag, it moves to the toggle's end.
 * Delete at the end of a toggle's last line does nothing.
 */
export const detailsKeymap = keymap.of([
  {
    key: "Enter",
    run: (view: EditorView) => {
      const sel = view.state.selection.main;
      if (!sel.empty) return false;
      if (exitToggle(view, sel.head)) return true;
      const doc = view.state.doc;
      const line = doc.lineAt(sel.head);
      const m = /<summary>(.*?)<\/summary>/i.exec(line.text);
      if (!m) return false;
      const titleFrom = line.from + m.index + "<summary>".length;
      const titleTo = titleFrom + m[1].length;
      if (sel.head < titleFrom || sel.head > titleTo) return false;
      // Notion's toggle: Enter in the title starts the body when open, or a
      // new line after the toggle when closed. Text after the cursor moves with it.
      const rest = doc.sliceString(sel.head, titleTo);
      const opener = /<details\b/i.test(line.text.slice(0, m.index)) ? line.from : line.number > 1 ? doc.line(line.number - 1).from : line.from;
      const end = detailsEnd(view.state, opener);
      const isOpen = end === null || (view.state.field(openDetails, false)?.has(line.from) ?? false);
      const at = isOpen ? line.to : end;
      view.dispatch({
        changes: [
          { from: sel.head, to: titleTo },
          { from: at, insert: `\n${rest}` },
        ],
        // Both changes are in old positions; the deletion before `at` shifts it back.
        selection: EditorSelection.cursor(at - rest.length + 1),
        scrollIntoView: true,
        annotations: ownEdit.of(true),
        userEvent: "input",
      });
      return true;
    },
  },
  {
    key: "Backspace",
    run: (view: EditorView) => {
      const sel = view.state.selection.main;
      if (!sel.empty) return false;
      const doc = view.state.doc;
      const line = doc.lineAt(sel.head);
      if (unwrapToggle(view, line, sel.head)) return true;
      if (CLOSING.test(line.text) && sel.head > line.from && line.number > 1) {
        const to = toggleEnd(view.state, line);
        view.dispatch({ selection: EditorSelection.cursor(to ?? doc.line(line.number - 1).to), scrollIntoView: true });
        return true;
      }
      if (sel.head !== line.from || line.number === 1) return false;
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
    },
  },
  {
    key: "Delete",
    run: (view: EditorView) => {
      const sel = view.state.selection.main;
      if (!sel.empty) return false;
      const doc = view.state.doc;
      const line = doc.lineAt(sel.head);
      return sel.head === line.to && line.number < doc.lines && CLOSING.test(doc.line(line.number + 1).text);
    },
  },
]);
