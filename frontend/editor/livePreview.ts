// Obsidian-style live preview. The document stays plain markdown; this only
// decorates it (see drawing.ts for what each construct draws).
//
// Decorations come in two layers. Block widgets (tables, math, diagrams,
// figures) and toggles change line heights and can span line breaks, so a
// state field draws them over the whole document; its walk skips paragraph
// text, so it stays cheap. Everything else (hidden marks, links, bullets,
// line styles) is drawn by a view plugin over the viewport alone.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { openDetails, toggleDetails } from "./details";
import { draw, type Span } from "./drawing";
import { filesChanged } from "./knownFiles";
import { peeledTape } from "./tape";

/** Holds reveals still while a mouse button is down, so text doesn't shift under a drag. */
const setDragging = StateEffect.define<boolean>();

/** The block layer: its decorations, and what the inline layer must not draw over. */
class BlockLayer {
  constructor(
    readonly decorations: DecorationSet,
    /** Block widgets and closed toggle bodies. */
    readonly covered: readonly Span[],
    readonly collapsed: readonly Span[],
    /** Block constructs whose drawing depends on the selection. */
    readonly spans: readonly Span[],
    readonly dragging: boolean,
  ) {}

  static build(state: EditorState, dragging = false): BlockLayer {
    const { blocks, collapsed, spans } = draw(state, "block", { from: 0, to: state.doc.length });
    const inClosed = (r: Range<Decoration>) => collapsed.some((c) => r.from >= c.from && r.to <= c.to && !(r.from === c.from && r.to === c.to));
    const kept = blocks.filter((r) => !inClosed(r));
    const covered = kept.filter((r) => r.value.spec.block).map(({ from, to }) => ({ from, to }));
    return new BlockLayer(Decoration.set(kept, true), covered, collapsed, spans, dragging);
  }

  update(tr: Transaction): BlockLayer {
    const drag = tr.effects.find((e) => e.is(setDragging))?.value;
    const dragging = drag ?? this.dragging;
    const reparsed = syntaxTree(tr.state) !== syntaxTree(tr.startState);
    const released = drag === false && this.dragging;
    const redrawn = tr.effects.some((e) => e.is(toggleDetails) || e.is(filesChanged));
    if (tr.docChanged || reparsed || tr.reconfigured || released || redrawn) {
      return BlockLayer.build(tr.state, dragging);
    }
    // A selection that moves without touching a table, math, a figure or a
    // toggle (before or after) changes nothing here.
    if (tr.selection && !dragging) {
      const touched = [...tr.startState.selection.ranges, ...tr.state.selection.ranges].some((r) =>
        this.spans.some((s) => r.from <= s.to && r.to >= s.from),
      );
      if (touched) return BlockLayer.build(tr.state, dragging);
    }
    return drag === undefined ? this : new BlockLayer(this.decorations, this.covered, this.collapsed, this.spans, dragging);
  }
}

/** Exported for tests. */
export const blockLayer = StateField.define<BlockLayer>({
  create: (state) => {
    // A note just opened draws whole if it parses quickly; parseAhead finishes the rest.
    ensureSyntaxTree(state, state.doc.length, 50);
    return BlockLayer.build(state);
  },
  update: (layer, tr) => layer.update(tr),
  provide: (field) => EditorView.decorations.from(field, (layer) => layer.decorations),
});

/** The inline layer, drawn over the viewport. */
const inlineLayer = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      const layer = update.state.field(blockLayer);
      const drag = update.transactions.flatMap((tr) => tr.effects).find((e) => e.is(setDragging));
      const selectionOnly = update.selectionSet && !update.docChanged && !update.viewportChanged;
      if (selectionOnly && layer.dragging && !drag) return;
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        drag ||
        layer !== update.startState.field(blockLayer) ||
        update.state.field(peeledTape, false) !== update.startState.field(peeledTape, false) ||
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = this.build(update.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const state = view.state;
      const layer = state.field(blockLayer);
      const { marks, inlineReplaces } = draw(state, "inline", view.viewport);
      // Inline replacements inside a block that's drawn as a widget would overlap it.
      const covered = (r: Range<Decoration>) => layer.covered.some((b) => r.from >= b.from && r.to <= b.to);
      // Nothing inside a closed toggle draws, except the toggle itself.
      const inClosed = (r: Range<Decoration>) => layer.collapsed.some((c) => r.from >= c.from && r.to <= c.to);
      return Decoration.set([...marks, ...inlineReplaces.filter((r) => !covered(r))].filter((r) => !inClosed(r)), true);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      mousedown(event, view) {
        if (event.button !== 0) return;
        view.dispatch({ effects: setDragging.of(true) });
        // A release outside the window may never arrive; leaving it counts too.
        const up = () => {
          window.removeEventListener("mouseup", up);
          window.removeEventListener("blur", up);
          view.dispatch({ effects: setDragging.of(false) });
        };
        window.addEventListener("mouseup", up);
        window.addEventListener("blur", up);
      },
    },
  },
);

/** Above this size, parsing the whole document ahead would cost more than it gives. */
const PARSE_AHEAD_LIMIT = 500_000;

/** Runs `work` when the page is idle; WebKit (the macOS webview) has no requestIdleCallback, so a short timer there. */
const whenIdle = (work: () => void): (() => void) => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(work, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(work, 50);
  return () => clearTimeout(id);
};

/**
 * Parses the rest of the document in idle time, a few milliseconds at a time,
 * so tables and toggles far below the viewport draw (and have their height)
 * before they're scrolled to. The editor itself parses only near the viewport.
 */
const parseAhead = ViewPlugin.fromClass(
  class {
    private cancel: (() => void) | null = null;
    constructor(private readonly view: EditorView) {
      this.schedule();
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.schedule();
    }
    schedule() {
      if (this.cancel || PARSE_AHEAD_LIMIT < this.view.state.doc.length) return;
      this.cancel = whenIdle(() => this.work());
    }
    work() {
      this.cancel = null;
      const state = this.view.state;
      if (ensureSyntaxTree(state, state.doc.length, 5)) {
        // Takes in the finished tree (see LanguageState.apply).
        if (syntaxTree(state).length < state.doc.length) this.view.dispatch({});
      } else {
        this.schedule();
      }
    }
    destroy() {
      this.cancel?.();
    }
  },
);

export const livePreview: Extension = [openDetails, blockLayer, inlineLayer, parseAhead];
