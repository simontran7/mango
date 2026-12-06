// Obsidian-style live preview. The document stays plain markdown; this only
// decorates it. One rule drives everything: a construct shows rendered unless
// the selection touches it, and then it shows its source.
//
// Decorations come in two layers. Block widgets (tables, math, diagrams,
// figures) and toggles change line heights and can span line breaks, so a
// state field draws them over the whole document; its walk skips paragraph
// text, so it stays cheap. Everything else (hidden marks, links, bullets,
// line styles) is drawn by a view plugin over the viewport alone.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, type SelectionRange, StateEffect, StateField, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import {
  BulletWidget,
  bulletIndentEm,
  bulletPrefixEm,
  bulletCenterEm,
  CHECKBOX_EM,
  ListIndentWidget,
  CalloutLabelWidget,
  CheckboxWidget,
  CodeLangWidget,
  HrWidget,
  ImageWidget,
  MathWidget,
  MermaidWidget,
  TableWidget,
  ParenWidget,
  PdfEmbedWidget,
  ToggleWidget,
} from "./widgets";
import { detailsEnd, openDetails, type Title, titleOn, toggleDetails } from "./details";
import { filesChanged, isBrokenLink } from "./knownFiles";
import { readingFacet } from "./reading";
import { htmlAttr, notePath } from "./widgets/base";

const CALLOUT = /^(\s*>\s?)\[!(\w+)\][+-]?/;
/**
 * GitHub's alert kinds, drawn as tinted callouts with an icon. Any other kind
 * (definition, proposition, example, remark…) is a LaTeX-style box titled
 * with its name, as on the old site; see .cm-env for the colors.
 */
const ALERTS = new Set(["note", "tip", "important", "warning", "caution"]);

/** "**Cache line** (CL) is…" names a definition "Cache line", like the old site did. */
function definedTerm(body: string): string {
  const term = /\*\*([^*]+)\*\*/.exec(body)?.[1].replace(/\s*\([^)]*\)\s*$/, "").trim() ?? "";
  return term.charAt(0).toUpperCase() + term.slice(1);
}
const hidden = Decoration.replace({});
const hiddenLines = Decoration.replace({ block: true });

const IMG_TAG = /^\s*<img\b[^>]*>\s*$/i;

/**
 * Indent guides for a list line at nesting `level`: a faint vertical line under
 * each ancestor's bullet, drawn as background layers so wrapped lines continue it.
 */
function listGuides(level: number): string[] {
  if (level < 2) return [];
  const depths = Array.from({ length: level - 1 }, (_, i) => i);
  const layer = "linear-gradient(var(--list-guide), var(--list-guide))";
  // Inside a toggle's body the toggle's own guide stays as the first layer, and
  // the list's guides shift right with the body's indent (see editor.css).
  return [
    `background-image: var(--toggle-guide, none), ${depths.map(() => layer).join(", ")}`,
    // Each 1px guide is centered under its bullet, so it starts half a pixel left of the middle.
    `background-position: var(--toggle-guide-at, 0 0), ${depths.map((d) => `calc(6px + var(--toggle-indent, 0em) + ${bulletCenterEm(d + 1)}em - 0.5px) 0`).join(", ")}`,
    `background-size: 1px 100%, ${depths.map(() => "1px 100%").join(", ")}`,
    "background-repeat: no-repeat",
  ];
}

/**
 * A line inside `depth` open toggles: indented one step per toggle, with a
 * guide under each toggle's chevron. The vars are read by editor.css and by
 * list lines' own padding and guides (see listGuides).
 */
const toggleBodies: Decoration[] = [];
function toggleBody(depth: number): Decoration {
  if (!toggleBodies[depth]) {
    const levels = Array.from({ length: depth }, (_, k) => k);
    const style = [
      `--toggle-indent: ${depth}em`,
      `--toggle-guide: ${levels.map(() => "linear-gradient(var(--list-guide), var(--list-guide))").join(", ")}`,
      // Under the open chevron's middle: rotated about its box's center, shifted left 0.21em.
      `--toggle-guide-at: ${levels.map((k) => `calc(6px + ${k}em + 0.29em - 0.5px) 0`).join(", ")}`,
    ].join("; ");
    toggleBodies[depth] = Decoration.line({ class: "cm-details-body", attributes: { style } });
  }
  return toggleBodies[depth];
}

/** A span of the document. */
interface Span {
  from: number;
  to: number;
}

/** What one walk of the syntax tree draws. */
interface Drawn {
  /** Line styles and marks (inline layer). */
  marks: Range<Decoration>[];
  /** Hidden marks and inline widgets (inline layer). */
  inlineReplaces: Range<Decoration>[];
  /** Block widgets, and everything toggles draw (block layer). */
  blocks: Range<Decoration>[];
  /** Closed toggles' bodies, where nothing else draws. */
  collapsed: Span[];
  /** Block constructs whose drawing depends on the selection. */
  spans: Span[];
}

/** Paragraphs only matter to the block layer when they hold a figure or a PDF. */
const BLOCK_IN_PARAGRAPH = /<img\b|\.pdf\b/i;

/**
 * Walks the syntax tree over `region` and returns what the `layer` draws;
 * the other layer's decorations are left out.
 */
function walk(state: EditorState, layer: "block" | "inline", region: Span): Drawn {
  const doc = state.doc;
  const tree = syntaxTree(state);
  const ranges = state.selection.ranges;
  const blockLayer = layer === "block";

  const marks: Range<Decoration>[] = [];
  /** The callout being walked, so block widgets inside it keep its box styling. */
  let box: { to: number; cls: string } | null = null;
  const inlineReplaces: Range<Decoration>[] = [];
  const blocks: Range<Decoration>[] = [];
  /** Closed `<details>` blocks; everything else drawn inside them is dropped. */
  const collapsed: Span[] = [];
  const spans: Span[] = [];
  /** Notes a block construct the selection can change the drawing of. */
  const span = (from: number, to: number) => spans.push({ from: lineStart(from), to: lineEnd(to) });
  const opened = state.field(openDetails, false) ?? new Set<number>();

  const reading = state.facet(readingFacet);
  // Only a cursor or a one-line selection shows the source under it: a drag
  // across lines revealing `**` or `#` would shift the text under the mouse.
  const oneLine = (r: SelectionRange) => r.empty || doc.lineAt(r.from).number === doc.lineAt(r.to).number;
  const touches = (from: number, to: number) => !reading && ranges.some((r) => oneLine(r) && r.from <= to && r.to >= from);
  const lineStart = (pos: number) => doc.lineAt(pos).from;
  const lineEnd = (pos: number) => doc.lineAt(pos).to;
  const touchesLines = (from: number, to: number) => touches(lineStart(from), lineEnd(to));
  const text = (from: number, to: number) => doc.sliceString(from, to);
  /** `pos`, or one past it when a space follows (a marker's trailing space). */
  const afterSpace = (pos: number) => (text(pos, pos + 1) === " " ? pos + 1 : pos);
  /** True with the cursor inside a list line's marker, from..end (not just after it). */
  // A cursor at a marker shows its source; a selection only when it lies inside
  // the marker, so dragging across a list doesn't turn its bullets into dashes.
  const markerRevealed = (from: number, end: number) =>
    !reading && ranges.some((r) => (r.empty ? r.from < end && r.to >= from : r.from >= from && r.to <= end));

  const mark = (from: number, to: number, spec: Parameters<typeof Decoration.mark>[0]) => {
    if (from < to) marks.push(Decoration.mark(spec).range(from, to));
  };
  const hide = (from: number, to: number) => {
    if (from < to) inlineReplaces.push(hidden.range(from, to));
  };
  const replace = (from: number, to: number, widget: Decoration) => inlineReplaces.push(widget.range(from, to));
  const block = (from: number, to: number, widget: Decoration) =>
    blocks.push(widget.range(lineStart(from), lineEnd(to)));
  /** Classes a block widget at from..to needs to sit inside the enclosing callout's box. */
  const boxClass = (from: number, to: number) => {
    if (!box || from > box.to) return "";
    return lineEnd(to) === lineEnd(box.to) ? `${box.cls} cm-box-last` : box.cls;
  };
  const lineClass = (from: number, to: number, cls: string | ((n: number, first: number, last: number) => string), into = marks) => {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let n = first; n <= last; n++) {
      const name = typeof cls === "string" ? cls : cls(n, first, last);
      if (name) into.push(Decoration.line({ class: name }).range(doc.line(n).from));
    }
  };
  /** Hides child marks (and one following space, for prefixes like `# `). */
  const hideChildren = (node: SyntaxNode, name: string, eatSpace = false) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.name !== name) continue;
      const end = eatSpace && text(c.to, c.to + 1) === " " ? c.to + 1 : c.to;
      hide(c.from, end);
    }
  };

  /**
   * A `<details>` block as a Notion-style toggle. The `<details>` line hides,
   * `<summary>` becomes the chevron and the title stays real, editable text.
   * Closed, the body hides; open, it sits indented under the title.
   */
  /** How many open toggles each body line sits in, by line start. */
  const bodyDepth = new Map<number, number>();
  const details = (from: number) => {
    const open = doc.lineAt(from);
    let title: Title | null = null;
    for (let n = open.number; n <= Math.min(doc.lines, open.number + 2) && !title; n++) title = titleOn(doc.line(n));
    if (!title) return;
    const line = title.line;
    const end = detailsEnd(state, from);
    const endLine = end === null ? null : doc.lineAt(end);
    const bodyFirst = line.number + 1;
    const bodyLast = endLine ? endLine.number - 1 : doc.lines;
    // A cursor inside a closed body (a search hit, say) opens it.
    const bodyTouched = bodyFirst <= bodyLast && touchesLines(doc.line(bodyFirst).from, doc.line(bodyLast).to);
    const isOpen = opened.has(line.from) || endLine === null || bodyTouched;

    // The chevron stands in for everything from `<details>` to the title, the
    // line break included, so the toggle's first position is drawn where the
    // chevron is (a selection over the whole toggle starts there, not on a
    // hidden line with no place on screen).
    span(open.from, endLine?.to ?? doc.length);
    blocks.push(Decoration.replace({ widget: new ToggleWidget(isOpen) }).range(open.from, title.from));
    if (title.to < line.to) blocks.push(hidden.range(title.to, line.to));
    // The visual line starts at `<details>`, so its line decoration goes there.
    lineClass(open.from, open.from, "cm-summary-line", blocks);

    if (!endLine) return;
    if (isOpen) {
      for (let n = bodyFirst; n <= bodyLast; n++) {
        const at = doc.line(n).from;
        bodyDepth.set(at, (bodyDepth.get(at) ?? 0) + 1);
      }
      block(endLine.from, endLine.to, hiddenLines);
    } else {
      const hideFrom = doc.line(bodyFirst).from;
      collapsed.push({ from: hideFrom, to: endLine.to });
      block(hideFrom, endLine.to, hiddenLines);
    }
  };

  tree.iterate({
    from: region.from,
    to: region.to,
    enter(ref) {
      const { name, from, to } = ref;
      if (blockLayer && (name === "Paragraph" ? !BLOCK_IN_PARAGRAPH.test(text(from, to)) : /^(ATX|Setext)Heading/.test(name))) return false;
      const node = ref.node;
      const heading = /^ATXHeading(\d)$/.exec(name);
      if (heading) {
        lineClass(from, from, `cm-heading cm-h${heading[1]}`);
        if (!touchesLines(from, to)) hideChildren(node, "HeaderMark", true);
        return;
      }
      switch (name) {
        case "SetextHeading1":
        case "SetextHeading2":
          lineClass(from, from, `cm-heading cm-h${name.slice(-1)}`);
          return;

        case "Emphasis":
        case "StrongEmphasis":
        case "Strikethrough":
        case "InlineCode": {
          const cls = { Emphasis: "cm-em", StrongEmphasis: "cm-strong", Strikethrough: "cm-strike", InlineCode: "cm-inline-code" }[name];
          // No spellcheck squiggles under code.
          mark(from, to, name === "InlineCode" ? { class: cls, attributes: { spellcheck: "false" } } : { class: cls });
          if (!touches(from, to)) {
            hideChildren(node, name === "InlineCode" ? "CodeMark" : name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark");
          }
          return;
        }

        case "Link": {
          const linkMarks = node.getChildren("LinkMark");
          const url = node.getChild("URL");
          if (!url || linkMarks.length < 2 || touches(from, to)) {
            mark(from, to, { class: "cm-link-source" });
            return;
          }
          const [open, close] = linkMarks;
          const href = text(url.from, url.to);
          hide(from, open.to);
          hide(close.from, to);
          // A link to a file the folder doesn't have shows in red.
          const broken = isBrokenLink(href, state.facet(notePath));
          mark(open.to, close.from, {
            class: broken ? "cm-link cm-link-broken" : "cm-link",
            attributes: broken ? { "data-href": href, title: `No file at ${href}` } : { "data-href": href },
          });
          return;
        }

        case "URL":
          if (node.parent?.name !== "Link" && node.parent?.name !== "Image") {
            mark(from, to, { class: "cm-link cm-url", attributes: { "data-href": text(from, to) } });
          }
          return;

        case "Image": {
          const url = node.getChild("URL");
          const target = url ? text(url.from, url.to) : "";
          if (/\.pdf(#.*)?$/i.test(target)) {
            // A PDF on its own line embeds as a viewer; anywhere else it stays source.
            const line = doc.lineAt(from);
            const alone = text(line.from, line.to).trim() === text(from, to);
            span(from, to);
            if (alone && !touchesLines(from, to)) {
              block(from, to, Decoration.replace({ widget: new PdfEmbedWidget(target), block: true }));
            }
            return false;
          }
          if (url && !touches(from, to)) {
            const alt = text(from + 2, node.getChildren("LinkMark")[1]?.from ?? from + 2);
            replace(from, to, Decoration.replace({ widget: new ImageWidget(text(url.from, url.to), alt) }));
          }
          return false;
        }

        case "InlineMath":
          if (touches(from, to)) mark(from, to, { class: "cm-math-source" });
          else replace(from, to, Decoration.replace({ widget: new MathWidget(text(from + 1, to - 1), false) }));
          return false;

        case "BlockMath": {
          const mathMarks = node.getChildren("MathMark");
          const open = mathMarks[0];
          const close = mathMarks.length > 1 ? mathMarks[mathMarks.length - 1] : null;
          span(from, to);
          if (touchesLines(from, to) || !close) {
            lineClass(from, to, "cm-math-source-block");
          } else {
            const tex = text(open.to, close.from).replace(/^\s*>\s?/gm, "");
            block(from, to, Decoration.replace({ widget: new MathWidget(tex, true, boxClass(from, to)), block: true }));
          }
          return false;
        }

        case "FencedCode": {
          const info = node.getChild("CodeInfo");
          const lang = info ? text(info.from, info.to).trim() : "";
          const code = node.getChild("CodeText");
          const fences = node.getChildren("CodeMark");
          const closed = fences.length > 1;
          const editing = touchesLines(from, to);
          if (lang === "mermaid") span(from, to);
          if (lang === "mermaid" && code && closed && !editing) {
            const source = text(code.from, code.to).replace(/^\s*>\s?/gm, "");
            block(from, to, Decoration.replace({ widget: new MermaidWidget(source, boxClass(from, to)), block: true }));
            return false;
          }
          for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
            marks.push(Decoration.line({ attributes: { spellcheck: "false" } }).range(doc.line(n).from));
          }
          lineClass(from, to, (n, first, last) =>
            `cm-codeblock${n === first ? " cm-code-first" : ""}${n === first && editing ? " cm-code-fence-source" : ""}${n === last && closed ? " cm-code-last" : ""}`,
          );
          if (!editing) {
            // The opening fence becomes a language pill; the closing fence an empty bottom edge.
            const first = doc.lineAt(from);
            replace(fences[0].from, first.to, Decoration.replace({ widget: new CodeLangWidget(lang) }));
            if (closed) hide(fences[fences.length - 1].from, lineEnd(to));
          }
          // Quote markers of code lines inside a callout.
          for (const mark of node.getChildren("QuoteMark")) {
            const line = doc.lineAt(mark.from);
            if (!touches(line.from, line.to)) hide(mark.from, text(mark.to, mark.to + 1) === " " ? mark.to + 1 : mark.to);
          }
          return false;
        }

        case "Table": {
          const source = text(lineStart(from), lineEnd(to));
          // Outside callouts a table stays drawn and is typed into cell by cell;
          // its source shows only with the cursor inside it (from search, say).
          const editable = !reading && !/^\s*>/.test(source);
          const inside = (pos: number) => pos > lineStart(from) && pos < lineEnd(to);
          const showSource = editable ? ranges.some((r) => inside(r.anchor) || inside(r.head)) : touchesLines(from, to);
          span(from, to);
          if (!showSource) {
            block(from, to, Decoration.replace({ widget: new TableWidget(source, boxClass(from, to), editable), block: true }));
            return false;
          }
          lineClass(from, to, "cm-table-source");
          return;
        }

        case "HorizontalRule":
          if (!touchesLines(from, to)) replace(from, to, Decoration.replace({ widget: new HrWidget() }));
          return false;

        case "Blockquote": {
          if (node.parent?.name === "Blockquote") return;
          const first = doc.lineAt(from);
          const callout = CALLOUT.exec(first.text);
          if (!callout) {
            lineClass(from, to, "cm-quote");
            return;
          }
          const kind = callout[2].toLowerCase();
          const env = !ALERTS.has(kind);
          const cls = env ? `cm-env cm-env-${kind}` : `cm-callout cm-callout-${kind}`;
          box = { to, cls };
          lineClass(from, to, (n, f, l) =>
            `${cls}${n === f ? " cm-box-title" : ""}${n === f + 1 ? " cm-box-first" : ""}${n === l ? " cm-box-last" : ""}`,
          );
          if (!touches(first.from, first.to)) {
            const at = first.from + callout[1].length;
            let end = first.from + callout[0].length;
            const title = first.text.slice(callout[0].length).trim();
            if (title && text(end, end + 1) === " ") end++;
            const term = env && !title && kind === "definition" ? definedTerm(text(first.to, to)) : "";
            replace(at, end, Decoration.replace({ widget: new CalloutLabelWidget(kind, env, title !== "", term) }));
            if (env && title) {
              // Parentheses as widgets around the whole title, not CSS on its text:
              // math in the title is its own widget and would split the text's span.
              const titleEnd = first.from + first.text.trimEnd().length;
              inlineReplaces.push(Decoration.widget({ widget: new ParenWidget("("), side: 1 }).range(end));
              inlineReplaces.push(Decoration.widget({ widget: new ParenWidget(")"), side: 1 }).range(titleEnd));
            }
          }
          return;
        }

        case "QuoteMark": {
          const line = doc.lineAt(from);
          if (!touches(line.from, line.to)) hide(from, text(to, to + 1) === " " ? to + 1 : to);
          return;
        }

        case "ListMark": {
          const line = doc.lineAt(from);
          const parent = node.parent?.parent?.name;
          const taskMarker = node.nextSibling?.name === "Task" ? node.nextSibling.firstChild : null;
          if (parent === "OrderedList") mark(from, to, { class: "cm-list-number" });
          let level = 0;
          // Depth counts numbered lists too, so a "-" under "1." indents.
          for (let n: SyntaxNode | null = node; n; n = n.parent) if (n.name === "BulletList" || n.name === "OrderedList") level++;
          // Inside a callout the line starts with `> `; no indent or guides there.
          const plain = /^[ \t]*$/.test(text(line.from, from));
          const style = plain ? listGuides(level) : [];
          const lineStyle = () => {
            if (style.length) marks.push(Decoration.line({ attributes: { style: style.join("; ") } }).range(line.from));
          };
          const end = afterSpace(to);
          const isTask = taskMarker?.name === "TaskMarker";
          // Bullets and checkboxes stay drawn while typing on their line, so the
          // text doesn't shift; the source shows only with the cursor in the marker.
          // A top-level numbered line hangs its wrapped text under its first word.
          // Digits are 1ch wide in most fonts; the "." and space add about 0.6em.
          if (parent === "OrderedList" && !isTask && plain && level === 1 && from === line.from) {
            const hang = `(${to - from - 1}ch + 0.6em)`;
            style.push(`padding-left: calc(6px + var(--toggle-indent, 0em) + ${hang})`, `text-indent: calc(-1 * ${hang})`);
          }
          if ((parent !== "BulletList" && !isTask) || markerRevealed(line.from, isTask ? afterSpace(taskMarker.to) : end)) {
            lineStyle();
            return;
          }
          if (!plain) {
            if (isTask) hide(from, end);
            else replace(from, end, Decoration.replace({ widget: new BulletWidget(1) }));
            return;
          }
          // Replace indent, marker and space with one fixed-width prefix, and hang
          // wrapped lines under the first word, as beamer's itemize does.
          const em = isTask ? bulletIndentEm(level) + CHECKBOX_EM : bulletPrefixEm(level);
          const widget = isTask ? new ListIndentWidget(bulletIndentEm(level)) : new BulletWidget(level);
          replace(line.from, end, Decoration.replace({ widget }));
          // --toggle-indent: extra indent inside an open toggle's body (see editor.css).
          style.push(`padding-left: calc(6px + var(--toggle-indent, 0em) + ${em}em)`, `text-indent: -${em}em`);
          lineStyle();
          return;
        }

        case "HTMLBlock": {
          const html = text(from, to);
          if (/^\s*<details\b/i.test(html)) {
            if (blockLayer) details(from);
            return false;
          }
          // Summary and closing lines are drawn by the <details> line above.
          // A summary on its own line is a DetailsSummary; its title's inline
          // marks (bold, links) are drawn by the cases for them.
          if (/^\s*(<summary>|<\/details>)/i.test(html)) return false;
          if (IMG_TAG.test(html)) span(from, to);
          if (touchesLines(from, to)) return false;
          if (IMG_TAG.test(html)) {
            const alt = htmlAttr(html, "alt");
            block(from, to, Decoration.replace({ widget: new ImageWidget(htmlAttr(html, "src"), alt, alt, htmlAttr(html, "width")), block: true }));
          }
          return false;
        }

        // Comments stay visible (dimmed by the highlighter) while editing, and
        // hide in reading mode, as rendered markdown hides them.
        case "CommentBlock":
          if (reading) block(from, to, hiddenLines);
          return false;
        case "Comment":
          if (reading) hide(from, to);
          return false;

        case "HTMLTag": {
          const html = text(from, to);
          if (!/^<img\b/i.test(html)) return false;
          const parent = node.parent;
          const alone = parent?.name === "Paragraph" && text(parent.from, parent.to).trim() === html.trim();
          const alt = htmlAttr(html, "alt");
          if (alone) span(from, to);
          if (alone && !touchesLines(from, to)) {
            // An image on its own line is a figure, captioned with its alt text.
            block(from, to, Decoration.replace({ widget: new ImageWidget(htmlAttr(html, "src"), alt, alt, htmlAttr(html, "width")), block: true }));
          } else if (!alone && !touches(from, to)) {
            replace(from, to, Decoration.replace({ widget: new ImageWidget(htmlAttr(html, "src"), alt, "", htmlAttr(html, "width")) }));
          }
          return false;
        }

        case "TaskMarker": {
          const checked = /x/i.test(text(from, to));
          if (checked) {
            lineClass(from, from, "cm-task-done");
            // One strike under the item's text (not the checkbox or the space after it).
            // Added before the text's own marks, so it wraps them and draws one line.
            const start = text(to, to + 1) === " " ? to + 1 : to;
            mark(start, lineEnd(from), { class: "cm-task-text" });
          }
          if (!markerRevealed(lineStart(from), afterSpace(to))) replace(from, to, Decoration.replace({ widget: new CheckboxWidget(checked) }));
          return;
        }
      }
    },
  });

  for (const [at, depth] of bodyDepth) blocks.push(toggleBody(depth).range(at));
  return { marks, inlineReplaces, blocks, collapsed, spans };
}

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
    const { blocks, collapsed, spans } = walk(state, "block", { from: 0, to: state.doc.length });
    const inClosed = (r: Range<Decoration>) => collapsed.some((c) => r.from >= c.from && r.to <= c.to && !(r.from === c.from && r.to === c.to));
    const kept = blocks.filter((r) => !inClosed(r));
    const covered = kept.filter((r) => r.value.spec.block).map(({ from, to }) => ({ from, to }));
    return new BlockLayer(Decoration.set(kept, true), covered, collapsed, spans, dragging);
  }

  update(tr: Transaction): BlockLayer {
    const drag = tr.effects.find((e) => e.is(setDragging))?.value;
    const dragging = drag ?? this.dragging;
    const reparsed = syntaxTree(tr.state) !== syntaxTree(tr.startState);
    if (tr.docChanged || reparsed || tr.reconfigured || (drag === false && this.dragging) || tr.effects.some((e) => e.is(toggleDetails) || e.is(filesChanged))) {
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
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        this.decorations = this.build(update.view);
      }
    }
    build(view: EditorView): DecorationSet {
      const state = view.state;
      const layer = state.field(blockLayer);
      const { marks, inlineReplaces } = walk(state, "inline", view.viewport);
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
