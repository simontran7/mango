// Headings as in Bear: the `#`s stay hidden, and a small icon with the level in
// the left margin marks the heading the cursor is on. Clicking it changes the
// level. The icon is a ::before of the heading's line (drawn by livePreview.ts
// and editor.css), so it adds nothing to the text the cursor moves through.

import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type Extension, type SelectionRange } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { openMenu } from "../ui/contextMenu";

/** A heading's `#`s, after any indentation, with the space that follows. */
const HEADING = /^( {0,3})(#{1,6}) /;

/** How far a label reaches left of a centered h1's text, and the gap between them, in px (see editor.css). */
const LABEL_REACH = 30;
const LABEL_GAP = 4;

/** A heading that is a line of its own, not one inside a callout or quote. */
export class Heading {
  private constructor(
    /** Start of the heading's line. */
    readonly from: number,
    /** Start of the `#`s. */
    readonly marks: number,
    /** Start of the text, after the `#`s and their space. */
    readonly text: number,
  ) {}

  /** Returns the heading on the line at `pos`, or null. */
  static at(state: EditorState, pos: number): Heading | null {
    const line = state.doc.lineAt(pos);
    const match = HEADING.exec(line.text);
    if (!match) return null;
    const marks = line.from + match[1].length;
    // The tree tells a heading from a `# comment` in code.
    if (syntaxTree(state).resolveInner(marks, 1).name !== "HeaderMark") return null;
    return new Heading(line.from, marks, line.from + match[0].length);
  }

  /** Returns the heading whose text starts at the cursor, or null. */
  static atCursor(state: EditorState): Heading | null {
    const { main, ranges } = state.selection;
    if (ranges.length > 1 || !main.empty) return null;
    const heading = Heading.at(state, main.head);
    return heading?.text === main.head ? heading : null;
  }

  /** Makes it level 1 to 6, or plain text with 0. */
  setLevel(view: EditorView, level: number): void {
    if (view.state.readOnly) return;
    const insert = level ? `${"#".repeat(level)} ` : "";
    view.dispatch({ changes: { from: this.marks, to: this.text, insert }, userEvent: "input" });
  }
}

/** Returns whether a click at `x` on a heading's `line` is on its label. */
function onLabel(view: EditorView, line: HTMLElement, x: number): boolean {
  if (!line.classList.contains("cm-h1")) return x < line.getBoundingClientRect().left;
  // An h1 is centered, with its label in the line, just before the text.
  const heading = Heading.at(view.state, view.posAtDOM(line));
  const text = heading && view.coordsAtPos(heading.text, 1);
  return !!text && x > text.left - LABEL_REACH && x < text.left - LABEL_GAP;
}

const labelMenu = EditorView.domEventHandlers({
  mousedown(event, view) {
    // A click on a ::before lands on the element itself.
    const line = event.target;
    if (event.button !== 0 || !(line instanceof HTMLElement) || !line.classList.contains("cm-heading-label")) return false;
    if (!onLabel(view, line, event.clientX)) return false;
    const pos = view.posAtDOM(line);
    const item = (label: string, level: number) => ({
      label,
      run: () => {
        Heading.at(view.state, pos)?.setLevel(view, level);
        view.focus();
      },
    });
    openMenu(event, [...[1, 2, 3, 4, 5, 6].map((level) => item(`Heading ${level}`, level)), item("Plain text", 0)]);
    return true;
  },
});

/**
 * Keeps the cursor out of the hidden `# `: one landing before or in it goes to
 * the start of the text. Only an edit may leave it between the `#`s and the
 * space (typing a second `#`, say), where they show.
 */
const cursorPastMarks = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr;
  const { ranges, mainIndex } = tr.newSelection;
  const moved = ranges.map((range) => {
    const heading = range.empty ? Heading.at(tr.state, range.head) : null;
    if (!heading || range.head >= heading.text || (tr.docChanged && range.head > heading.from)) return range;
    return EditorSelection.cursor(heading.text);
  });
  if (moved.every((range, i) => range === ranges[i])) return tr;
  return [tr, { selection: EditorSelection.create(moved, mainIndex), sequential: true }];
});

/** Runs `run` when the cursor is at the start of a heading's text. */
const atTextStart = (run: (view: EditorView, heading: Heading) => void) => (view: EditorView): boolean => {
  const heading = Heading.atCursor(view.state);
  if (heading) run(view, heading);
  return heading !== null;
};

/** Moves left from before the hidden marks, as `move` does; else `cursorPastMarks` would hold the cursor in place. */
const leftwards = (move: (view: EditorView, from: SelectionRange) => SelectionRange) =>
  atTextStart((view, { from }) => {
    if (from > 0) view.dispatch({ selection: move(view, EditorSelection.cursor(from)), scrollIntoView: true, userEvent: "select" });
  });
const charLeft = leftwards((view, from) => view.moveByChar(from, false));
const wordLeft = leftwards((view, from) => view.moveByGroup(from, false));

/** Enter before a heading's text adds a line above, rather than leave the `# ` behind on its own. */
function insertLineAbove(view: EditorView): boolean {
  const heading = Heading.atCursor(view.state);
  if (!heading || view.state.readOnly || heading.text === view.state.doc.lineAt(heading.text).to) return false;
  view.dispatch({ changes: { from: heading.from, insert: view.state.lineBreak }, scrollIntoView: true, userEvent: "input" });
  return true;
}

/** Backspace before a heading's text, in a callout too, makes it plain text: the hidden `# ` goes whole. */
function removeMarks(view: EditorView): boolean {
  const { main, ranges } = view.state.selection;
  if (view.state.readOnly || ranges.length > 1 || !main.empty) return false;
  const before = view.state.sliceDoc(view.state.doc.lineAt(main.head).from, main.head);
  const from = main.head - (/#{1,6} $/.exec(before)?.[0].length ?? 0);
  const node = syntaxTree(view.state).resolveInner(from, 1);
  if (from === main.head || node.name !== "HeaderMark" || node.from !== from || node.parent?.from !== from) return false;
  view.dispatch({ changes: { from, to: main.head }, userEvent: "delete.backward" });
  return true;
}

const headingKeys = keymap.of([
  { key: "ArrowLeft", run: charLeft },
  { mac: "Ctrl-b", run: charLeft },
  { key: "Mod-ArrowLeft", mac: "Alt-ArrowLeft", run: wordLeft },
  { key: "Enter", run: insertLineAbove },
  { key: "Backspace", run: removeMarks },
]);

export const headings: Extension = [labelMenu, cursorPastMarks, headingKeys];
