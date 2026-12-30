// Shades a drawn block (a table, an image, display math) that a selection starts
// or ends with. The editor's own shading covers only the blocks between a
// selection's first and last lines, so a table selected whole looked left out.

import { BlockType, type BlockInfo, type EditorView, layer, RectangleMarker } from "@codemirror/view";
import type { SelectionRange } from "@codemirror/state";

/** Returns the drawn blocks at the edges of `range` that lie whole inside it. */
function edgeBlocks(view: EditorView, { from, to }: SelectionRange): BlockInfo[] {
  const found = new Map<number, BlockInfo>();
  for (const pos of [from, to]) {
    const line = view.lineBlockAt(pos);
    for (const block of Array.isArray(line.type) ? line.type : [line]) {
      if (block.type === BlockType.WidgetRange && from <= block.from && block.to <= to) found.set(block.from, block);
    }
  }
  return [...found.values()];
}

/** Returns a marker over `block`, as wide as the editor's own shading. */
function shade(view: EditorView, block: BlockInfo): RectangleMarker {
  const content = view.contentDOM.getBoundingClientRect();
  const scroller = view.scrollDOM.getBoundingClientRect();
  const line = view.contentDOM.querySelector(".cm-line");
  const style = line && getComputedStyle(line);
  const left = content.left + (style ? parseInt(style.paddingLeft) + Math.min(0, parseInt(style.textIndent)) : 0);
  const right = content.right - (style ? parseInt(style.paddingRight) : 0);
  const top = view.documentTop + block.top - scroller.top + view.scrollDOM.scrollTop;
  return new RectangleMarker("cm-selectionBackground", left - scroller.left + view.scrollDOM.scrollLeft, top, right - left, block.height);
}

export const blockSelection = layer({
  above: false,
  class: "cm-selectionLayer",
  markers: (view) =>
    view.state.selection.ranges
      .filter((range) => !range.empty)
      .flatMap((range) => edgeBlocks(view, range))
      .map((block) => shade(view, block)),
  update: (update) => update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged,
});
