// A click before a line's first letter, or past its last, puts the cursor at the
// line's own start or end, outside hidden marks there. The editor alone puts it
// next to the letter: inside the `**` of a line that ends in bold text, so that
// Enter would split the bold over two lines. The left half of the first letter
// counts as before it, as in any text. Clicks between shown marks are left alone.

import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension, type SelectionRange } from "@codemirror/state";
import { EditorView, type MouseSelectionStyle } from "@codemirror/view";
import { PREFIX, visibleText } from "./wholeMarks";

type Point = { x: number; y: number };

/** An end of a line's text that has marks: where it is, and the text's own end inside them. */
interface Edge {
  outside: number;
  inside: number;
}

/** Returns the edge at `pos`, the start (`side` 1) or end (-1) of a line's text, or null without marks there. */
function edgeOf(state: EditorState, pos: number, side: 1 | -1): Edge | null {
  let inside = pos;
  for (let found = true; found; ) {
    found = false;
    for (let node = syntaxTree(state).resolveInner(inside, side); node.parent; node = node.parent) {
      const text = (side > 0 ? node.from : node.to) === inside ? visibleText(node) : null;
      if (!text) continue;
      inside = side > 0 ? text.from : text.to;
      found = true;
      break;
    }
  }
  return inside === pos ? null : { outside: pos, inside };
}

/** Returns the edge of its line that a point is beyond, or null. */
function edgeAt(view: EditorView, point: Point): Edge | null {
  const { state } = view;
  const pos = view.posAtCoords(point, false);
  const line = state.doc.lineAt(pos);
  // A wrapped line's edges are on its first and last rows.
  const onRow = (at: { top: number; bottom: number } | null) => at !== null && at.top <= point.y && point.y <= at.bottom;

  const start = edgeOf(state, line.from + (PREFIX.exec(line.text)?.[0].length ?? 0), 1);
  const first = start && view.coordsAtPos(start.outside, 1);
  if (start && first && onRow(first)) {
    const letter = view.coordsAtPos(start.inside, 1);
    const hidden = letter !== null && letter.left - first.left < 1;
    if (point.x < first.left || (hidden && start.outside <= pos && pos <= start.inside)) return start;
  }
  const end = edgeOf(state, line.to, -1);
  const last = end && view.coordsAtPos(end.outside, -1);
  return end && last && onRow(last) && last.right < point.x ? end : null;
}

/** Returns the selection of a drag from `edge` to `point`, never with the marks of just one side. */
function dragged(view: EditorView, edge: Edge, point: Point): SelectionRange {
  const { outside, inside } = edge;
  const over = edgeAt(view, point);
  if (over) return EditorSelection.range(outside, over.outside);
  const head = view.posAtCoords(point, false);
  // Towards the text, start inside the marks; wholeMarks adds them once all of it is taken.
  const inwards = outside < inside ? inside < head : head < inside;
  if (inwards) return EditorSelection.range(inside, head);
  const between = Math.min(outside, inside) <= head && head <= Math.max(outside, inside);
  return EditorSelection.range(outside, between ? outside : head);
}

/** Puts the cursor outside `edge`, or selects from it as the mouse drags. */
function selectFrom(view: EditorView, edge: Edge, pressed: MouseEvent): MouseSelectionStyle {
  return {
    get(event) {
      const moved = event.clientX !== pressed.clientX || event.clientY !== pressed.clientY;
      const range = moved ? dragged(view, edge, { x: event.clientX, y: event.clientY }) : EditorSelection.cursor(edge.outside);
      return EditorSelection.create([range]);
    },
    update(update) {
      edge = { outside: update.changes.mapPos(edge.outside), inside: update.changes.mapPos(edge.inside) };
    },
  };
}

export const edgeClicks: Extension = EditorView.mouseSelectionStyle.of((view, event) => {
  if (event.button !== 0 || event.detail !== 1 || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return null;
  const edge = edgeAt(view, { x: event.clientX, y: event.clientY });
  return edge && selectFrom(view, edge, event);
});
