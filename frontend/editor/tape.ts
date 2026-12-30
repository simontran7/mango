// Tape for active recall: `{{c1::text}}` or `{{c1::text::hint}}`, as in Anki, is
// covered in the note until you click it. Strips with the same number in a
// paragraph or list peel together; plain `{{text}}` peels by itself. Which
// strips are peeled is never saved, and switching notes or modes covers them
// all again.
//
// New tape is always numbered, so that it can be copied into Anki: ⌘⇧C tapes the
// selection with the next number and ⌘⌥⇧C with the last one again (either
// removes the tape there), and typing `{{` fills in the next number.

import { syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type SelectionRange, StateEffect, StateField } from "@codemirror/state";
import { type EditorView, keymap, ViewPlugin } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { visibleRange } from "./details";
import { readingFacet } from "./reading";

/** Tape in plain text, for places that show a note's text without its tree. */
export const TAPE_TEXT = /\{\{.+?\}\}(?!\})/g;

/** A strip of tape in the document, from its `Tape` node. */
export class Tape {
  /** Its two ends: `{{` or `{{c1::`, and `}}` or `::hint}}`. */
  readonly marks: readonly SyntaxNode[];
  /** Its number, as in `{{c1::text}}`, or null. */
  readonly number: number | null;
  /** What to show on the tape; empty when it has no hint. */
  readonly hint: string;

  constructor(
    state: EditorState,
    private readonly node: SyntaxNode,
  ) {
    this.marks = node.getChildren("TapeMark");
    const [open, close] = this.marks.map(({ from, to }) => state.sliceDoc(from, to));
    const number = /\d+/.exec(open);
    this.number = number && Number(number[0]);
    this.hint = close.slice(2, -2).trim();
  }

  /** Returns the strips in the whole paragraph or list that the line at `pos` is in. */
  static inBlock(state: EditorState, pos: number): Tape[] {
    const strips: Tape[] = [];
    const line = state.doc.lineAt(pos);
    let block = syntaxTree(state).resolveInner(line.from + line.text.search(/\S|$/), 1);
    while (block.parent?.parent) block = block.parent;
    // On an empty line, `block` is the document itself.
    if (!block.parent) return strips;
    block.cursor().iterate((ref) => {
      if (ref.name === "Tape") strips.push(new Tape(state, ref.node));
    });
    return strips;
  }

  /** Returns the innermost strip holding all of `range`, or null. */
  static around(state: EditorState, range: { from: number; to: number }): Tape | null {
    for (const side of [1, -1] as const) {
      for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(range.from, side); node; node = node.parent) {
        if (node.name === "Tape" && node.from <= range.from && node.to >= range.to) return new Tape(state, node);
      }
    }
    return null;
  }

  get from(): number {
    return this.node.from;
  }

  /** Returns the strips that peel with this one, itself included. */
  group(state: EditorState): Tape[] {
    if (this.number === null) return [this];
    return Tape.inBlock(state, this.from).filter((strip) => strip.number === this.number);
  }

  /** Removes the tape and keeps its text. */
  remove(view: EditorView): void {
    view.dispatch({ changes: this.marks.map(({ from, to }) => ({ from, to })), userEvent: "delete" });
  }
}

/** Returns the highest number on tape in the block at `pos`, or 0. */
const lastNumber = (state: EditorState, pos: number) => Math.max(0, ...Tape.inBlock(state, pos).map((strip) => strip.number ?? 0));

/** Returns whether `text` can be numbered: after a number, its `::` would start a hint. */
const canNumber = (text: string) => !text.includes("::");

/** Removes the tape the cursor or selection is in, or else tapes the selection with the number `pick` makes of the last one. */
const toggleTape = (pick: (last: number) => number) => (view: EditorView): boolean => {
  const { state } = view;
  if (state.readOnly) return false;
  const { main } = state.selection;
  const { from, to } = visibleRange(state, main.from, main.to);
  const strip = Tape.around(state, { from, to });
  if (strip) {
    strip.remove(view);
    return true;
  }
  const open = canNumber(state.sliceDoc(from, to)) ? `{{c${pick(lastNumber(state, from))}::` : "{{";
  view.dispatch({
    changes: [{ from, insert: open }, { from: to, insert: "}}" }],
    selection: { anchor: from + open.length, head: to + open.length },
    userEvent: "input",
  });
  return true;
};

/** Returns where the tape just typed at `range` lacks a number, or null. */
function missingNumber(state: EditorState, range: SelectionRange): number | null {
  const { from, to } = range;
  // `{{` typed: its `}}` is there already, around the cursor or the selected text.
  if (state.sliceDoc(from - 2, from) === "{{" && state.sliceDoc(to, to + 2) === "}}") {
    const inMath = (state.sliceDoc(state.doc.lineAt(from).from, from).split("$").length - 1) % 2 === 1;
    const node = syntaxTree(state).resolveInner(from, -1).name;
    return !inMath && !/Code|Math/.test(node) && canNumber(state.sliceDoc(from, to)) ? from : null;
  }
  // `}}` typed, after text that was there before.
  const strip = range.empty && state.sliceDoc(from - 2, from) === "}}" ? Tape.around(state, range) : null;
  if (!strip || strip.number !== null) return null;
  const [open, close] = strip.marks;
  return close.to === from && canNumber(state.sliceDoc(open.to, close.from)) ? open.to : null;
}

/** Numbers tape as it's typed. */
const numberTyped = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input.type")) return tr;
  let braces = false;
  tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    braces ||= /^[{}]+$/.test(inserted.toString());
  });
  if (!braces) return tr;
  const { main } = tr.state.selection;
  const at = missingNumber(tr.state, main);
  if (at === null) return tr;
  const number = `c${lastNumber(tr.state, at) + 1}::`;
  const selection = { anchor: main.anchor + number.length, head: main.head + number.length };
  // Replaces the last `{` rather than insert after it, which would leave the
  // bracket pairing's own mark behind, and typing `}}` would then add a pair.
  return [tr, { changes: { from: at - 1, to: at, insert: `{${number}` }, selection, sequential: true }];
});

/** Peels the strips starting at `starts`, or covers them again. */
const setPeeled = StateEffect.define<{ starts: number[]; peeled: boolean }>({
  map: ({ starts, peeled }, changes) => ({ starts: starts.map((pos) => changes.mapPos(pos, 1)), peeled }),
});
const coverAll = StateEffect.define<null>();

const NONE: ReadonlySet<number> = new Set();

/** Where each peeled strip starts. */
export const peeledTape = StateField.define<ReadonlySet<number>>({
  create: () => NONE,
  update(peeled, tr) {
    if (tr.reconfigured) return NONE;
    if (tr.docChanged && peeled.size) peeled = new Set([...peeled].map((pos) => tr.changes.mapPos(pos, 1)));
    for (const effect of tr.effects) {
      if (effect.is(coverAll)) peeled = NONE;
      if (effect.is(setPeeled)) {
        const next = new Set(peeled);
        for (const start of effect.value.starts) {
          if (effect.value.peeled) next.add(start);
          else next.delete(start);
        }
        peeled = next;
      }
    }
    return peeled;
  },
});

/** Peels every strip in the note, as far as it's parsed. */
export function peelAll(view: EditorView): void {
  const starts: number[] = [];
  syntaxTree(view.state).iterate({ enter: (node) => void (node.name === "Tape" && starts.push(node.from)) });
  view.dispatch({ effects: setPeeled.of({ starts, peeled: true }) });
}

/** Covers every peeled strip in the note. */
export function coverTape(view: EditorView): void {
  view.dispatch({ effects: coverAll.of(null) });
}

/** How far the pointer can move between press and release in a click, in px. */
const CLICK_SLOP = 4;

/**
 * In reading mode a click peels or covers a strip, with those of its number;
 * while editing, the click puts the cursor in it, which shows its source.
 * Listens on the DOM itself because the editor ignores clicks on widgets, such
 * as math in a strip.
 */
const peelOnClick = ViewPlugin.define((view) => {
  /** Returns the strip a click peels, or null; a link in a peeled one opens instead. */
  const stripUnder = ({ target }: MouseEvent) => {
    if (!view.state.facet(readingFacet) || !(target instanceof Element) || target.closest("[data-href]")) return null;
    return target.closest<HTMLElement>("[data-tape]");
  };
  let pressed = { x: 0, y: 0 };
  const onMouseDown = (event: MouseEvent) => {
    pressed = { x: event.clientX, y: event.clientY };
    if (event.detail < 2 || !stripUnder(event)) return;
    // Quick clicks each peel or cover, rather than select a word as a double click does.
    event.preventDefault();
    event.stopPropagation();
  };
  const onClick = (event: MouseEvent) => {
    const strip = stripUnder(event);
    if (!strip) return;
    const moved = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_SLOP;
    // A drag that selected text isn't a click.
    if (moved && window.getSelection()?.isCollapsed === false) return;
    const { state } = view;
    const from = Number(strip.dataset.tape);
    const group = Tape.inBlock(state, from).find((tape) => tape.from === from)?.group(state) ?? [];
    view.dispatch({ effects: setPeeled.of({ starts: group.map((tape) => tape.from), peeled: !state.field(peeledTape).has(from) }) });
  };
  const listening = new AbortController();
  const { signal } = listening;
  // Capturing, to come before the editor's own handler.
  view.contentDOM.addEventListener("mousedown", onMouseDown, { capture: true, signal });
  view.contentDOM.addEventListener("click", onClick, { signal });
  return { destroy: () => listening.abort() };
});

const tapeKeys = keymap.of([
  { key: "Mod-Shift-c", run: toggleTape((last) => last + 1) },
  { key: "Mod-Alt-Shift-c", run: toggleTape((last) => Math.max(1, last)) },
]);

export const tape: Extension = [peeledTape, numberTyped, peelOnClick, tapeKeys];
