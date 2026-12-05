// Changes between two versions of a note, shown as raw text the way GitHub's
// source diff shows them: the newer text with the removed text kept in place,
// additions in green, removals in red and struck through, and blank lines
// added or removed tinted whole.

import { type Change, diffArrays, diffLines } from "diff";
import { EditorState, type Extension, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

/** A run of added or removed text in the merged document. */
interface Mark {
  from: number;
  to: number;
  added: boolean;
  /** Which change (hunk) it belongs to. */
  hunk: number;
  /** A blank line added or removed: the whole empty line is tinted. */
  blank: boolean;
}

/** Two versions merged into one document, with what to mark in it. */
export interface MergedChanges {
  doc: string;
  marks: Mark[];
  /** Where each change starts, in document order. */
  hunkStarts: number[];
  /** Words added and removed: runs with a letter or a digit. */
  words: { added: number; removed: number };
}

/** What a diff view shows: its marks, and which change is current. */
interface DiffState {
  marks: Mark[];
  current: number;
}

const decorationsFor = {
  text: {
    added: Decoration.mark({ class: "cm-diff-added" }),
    removed: Decoration.mark({ class: "cm-diff-removed" }),
    addedCurrent: Decoration.mark({ class: "cm-diff-added cm-diff-current" }),
    removedCurrent: Decoration.mark({ class: "cm-diff-removed cm-diff-current" }),
  },
  blank: {
    added: Decoration.line({ class: "cm-diff-blank-added" }),
    removed: Decoration.line({ class: "cm-diff-blank-removed" }),
    addedCurrent: Decoration.line({ class: "cm-diff-blank-added cm-diff-current" }),
    removedCurrent: Decoration.line({ class: "cm-diff-blank-removed cm-diff-current" }),
  },
};

/** Shows `marks`, with those of change `current` emphasized. */
const setDiff = StateEffect.define<DiffState>();

const diffField = StateField.define<DiffState>({
  create: () => ({ marks: [], current: -1 }),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setDiff)) return effect.value;
    return value;
  },
  provide: (field) => EditorView.decorations.compute([field], (state) => decorations(state.field(field))),
});

/** Creates the read-only state of a diff view showing `doc` as plain text. */
export function diffState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping, diffField] satisfies Extension[],
  });
}

/**
 * Compares two versions of a note the way GitHub does: line by line; then,
 * in each run of changed lines (through blank lines between them), old lines
 * are paired with new ones that share many of their words and compared word
 * by word, and the rest are removed or added whole.
 */
export function diffNotes(before: string, after: string): Change[] {
  const lines = diffLines(before, after);
  const changes: Change[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!isChange(lines[i])) {
      changes.push(lines[i]);
      i++;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && (isChange(lines[end]) || (isBlank(lines[end]) && lines[end + 1] && isChange(lines[end + 1])))) end++;
    const run = lines.slice(i, end);
    if (run.some((part) => part.added) && run.some((part) => part.removed)) {
      const oldText = run.filter((part) => !part.added).map((part) => part.value).join("");
      const newText = run.filter((part) => !part.removed).map((part) => part.value).join("");
      changes.push(...diffRun(oldText, newText));
    } else {
      changes.push(...run);
    }
    i = end;
  }
  return joinRuns(changes);
}

/**
 * Merges the parts of a diff into one document, the removed text kept in
 * place. Each line of a change is marked whole, spaces included; a blank line
 * added or removed is marked as a line; removed spaces alone are dropped.
 */
export function mergeChanges(changes: Change[]): MergedChanges {
  let doc = "";
  const marks: Mark[] = [];
  const hunkStarts: number[] = [];
  const words = { added: 0, removed: 0 };
  let inHunk = false;
  for (const part of changes) {
    if (!isChange(part)) {
      // Changes with only whitespace between them are one change.
      if (!isBlank(part)) inHunk = false;
      doc += part.value;
      continue;
    }
    const partMarks = markPart(doc, part);
    // Removed spaces with no blank line in them show nothing: leave them out.
    if (part.removed && partMarks.length === 0) continue;
    words[part.added ? "added" : "removed"] += countWords(part.value);
    // Whitespace with nothing to mark (trailing spaces) never starts a change.
    if (partMarks.length && !inHunk) {
      hunkStarts.push(doc.length);
      inHunk = true;
    }
    for (const mark of partMarks) marks.push({ ...mark, hunk: hunkStarts.length - 1 });
    doc += part.value;
  }
  return { doc, marks, hunkStarts, words };
}

/** Marks the changes in the view's document, emphasizing change `current`. */
export function showDiff(view: EditorView, { marks }: MergedChanges, current: number): void {
  view.dispatch({ effects: setDiff.of({ marks, current }) });
}

/**
 * Compares a run of changed lines: each old line is paired with the next new
 * line like it and compared word by word; new lines skipped over are added,
 * and old lines with no match are removed, whole.
 */
function diffRun(before: string, after: string): Change[] {
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  const changes: Change[] = [];
  let next = 0;
  for (const oldLine of oldLines) {
    const match = newLines.findIndex((newLine, i) => next <= i && similar(oldLine, newLine));
    if (match === -1) {
      changes.push(changePart(oldLine, "removed"));
      continue;
    }
    for (; next < match; next++) changes.push(changePart(newLines[next], "added"));
    changes.push(...diffWords(oldLine, newLines[match]));
    next = match + 1;
  }
  for (; next < newLines.length; next++) changes.push(changePart(newLines[next], "added"));
  return changes;
}

/**
 * Compares two lines word by word, a word being a run without spaces, so
 * "word" becoming "**word**" reads as one word replaced, not stars added.
 */
function diffWords(before: string, after: string): Change[] {
  const tokens = (text: string) => text.split(/(\s+)/).filter(Boolean);
  return diffArrays(tokens(before), tokens(after)).map((part) => ({ ...part, value: part.value.join("") }));
}

/** Whether two lines are versions of one line: the same text, or 40% of their words shared. */
function similar(a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true;
  const words = (line: string) => new Set(line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const wordsA = words(a);
  const wordsB = words(b);
  if (wordsA.size === 0 || wordsB.size === 0) return false;
  const shared = [...wordsA].filter((word) => wordsB.has(word)).length;
  return 0.4 <= shared / (wordsA.size + wordsB.size - shared);
}

/** Marks a changed part appended after `doc`: each line of text in it whole, and each blank line in it. */
function markPart(doc: string, part: Change): Omit<Mark, "hunk">[] {
  const marks: Omit<Mark, "hunk">[] = [];
  const added = !!part.added;
  const segments = part.value.split("\n");
  let offset = doc.length;
  segments.forEach((segment, i) => {
    const startsLine = 0 < i || doc === "" || doc.endsWith("\n");
    const endsLine = i < segments.length - 1;
    if (segment.trim()) marks.push({ from: offset, to: offset + segment.length, added, blank: false });
    else if (startsLine && endsLine) marks.push({ from: offset, to: offset, added, blank: true });
    offset += segment.length + 1;
  });
  return marks;
}

function decorations({ marks, current }: DiffState): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const mark of marks) {
    const set = mark.blank ? decorationsFor.blank : decorationsFor.text;
    const kind = mark.added ? "added" : "removed";
    builder.add(mark.from, mark.to, mark.hunk === current ? set[`${kind}Current`] : set[kind]);
  }
  return builder.finish();
}

/** Joins neighbouring parts of the same kind, so a removed run of lines is one change. */
function joinRuns(changes: Change[]): Change[] {
  const joined: Change[] = [];
  for (const part of changes) {
    const last = joined.at(-1);
    if (last && !!last.added === !!part.added && !!last.removed === !!part.removed) joined[joined.length - 1] = { ...last, value: last.value + part.value };
    else joined.push(part);
  }
  return joined;
}

/** Splits text into lines, each keeping its line break. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function changePart(value: string, kind: "added" | "removed"): Change {
  return { value, count: 1, added: kind === "added", removed: kind === "removed" };
}

/** Counts the words in `text`: runs with a letter or a digit. */
function countWords(text: string): number {
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

function isChange(part: Change): boolean {
  return !!(part.added || part.removed);
}

function isBlank(part: Change): boolean {
  return part.value.trim() === "";
}
