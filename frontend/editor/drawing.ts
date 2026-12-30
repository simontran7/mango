// What the live preview draws for each markdown construct. One rule drives
// everything: a construct shows rendered unless the selection touches it, and
// then it shows its source. See livePreview.ts for how the drawings are used.

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range, SelectionRange, Text } from "@codemirror/state";
import { Decoration, type WidgetType } from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import { unquote } from "../util";
import { detailsEnd, openDetails, type Title, titleOn } from "./details";
import { listGuides, TEXT_EDGE, toggleBody } from "./guides";
import { Heading } from "./headings";
import { isBrokenLink } from "./knownFiles";
import { readingFacet } from "./reading";
import { peeledTape, Tape, TAPE_TEXT } from "./tape";
import {
  bulletIndentEm,
  bulletPrefixEm,
  BulletWidget,
  CalloutLabelWidget,
  CHECKBOX_EM,
  CheckboxWidget,
  CodeLangWidget,
  HrWidget,
  ImageWidget,
  ListIndentWidget,
  MathWidget,
  MermaidWidget,
  notePath,
  ParenWidget,
  PdfEmbedWidget,
  TableWidget,
  TapeHintWidget,
  ToggleWidget,
} from "./widgets";

/** A span of the document. */
export interface Span {
  from: number;
  to: number;
}

/** What one walk of the syntax tree draws. */
export interface Drawn {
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

/** The two layers decorations come in; see livePreview.ts. */
export type Layer = "block" | "inline";

/** Returned for a node whose children draw nothing of their own. */
const SKIP_CHILDREN = false;
type Descend = typeof SKIP_CHILDREN | void;

const CALLOUT = /^(\s*>\s?)\[!(\w+)\][+-]?/;
/**
 * GitHub's alert kinds, drawn as tinted callouts with an icon. Any other kind
 * (definition, proposition, example, remark…) is a LaTeX-style box titled
 * with its name, as on the old site; see .cm-env for the colors.
 */
const ALERTS = new Set(["note", "tip", "important", "warning", "caution"]);

const IMG_TAG = /^\s*<img\b[^>]*>\s*$/i;
/** Paragraphs only matter to the block layer when they hold an image or a PDF. */
const BLOCK_IN_PARAGRAPH = /<img\b|!\[/i;

const hidden = Decoration.replace({});
const hiddenLines = Decoration.replace({ block: true });

/** Inline styles by node: the class of the text, and the marks around it, which hide. */
const INLINE_STYLES: Record<string, { cls: string; marks: string }> = {
  Emphasis: { cls: "cm-em", marks: "EmphasisMark" },
  StrongEmphasis: { cls: "cm-strong", marks: "EmphasisMark" },
  Strikethrough: { cls: "cm-strike", marks: "StrikethroughMark" },
  InlineCode: { cls: "cm-inline-code", marks: "CodeMark" },
};

/**
 * Walks the syntax tree over `region` and returns what the `layer` draws;
 * the other layer's decorations are to be ignored.
 */
export function draw(state: EditorState, layer: Layer, region: Span): Drawn {
  const drawing = new Drawing(state, layer);
  syntaxTree(state).iterate({ ...region, enter: (ref) => drawing.enter(ref) });
  drawing.indentToggleBodies();
  return drawing;
}

/** "**Cache line** (CL) is…" names a definition "Cache line", like the old site did. */
function definedTerm(body: string): string {
  // A term under tape is the answer, so the title must not name it.
  const untaped = body.replace(TAPE_TEXT, "");
  const term = /\*\*([^*]+)\*\*/.exec(untaped)?.[1].replace(/\s*\([^)]*\)\s*$/, "").trim() ?? "";
  return term.charAt(0).toUpperCase() + term.slice(1);
}

/** Collects the decorations of the nodes it enters, in document order. */
class Drawing implements Drawn {
  readonly marks: Range<Decoration>[] = [];
  readonly inlineReplaces: Range<Decoration>[] = [];
  readonly blocks: Range<Decoration>[] = [];
  readonly collapsed: Span[] = [];
  readonly spans: Span[] = [];

  private readonly doc: Text;
  private readonly ranges: readonly SelectionRange[];
  private readonly reading: boolean;
  /** The callout being walked, so block widgets inside it keep its box styling. */
  private box: { to: number; cls: string } | null = null;
  /** How many open toggles each body line sits in, by line start. */
  private readonly bodyDepth = new Map<number, number>();

  constructor(
    private readonly state: EditorState,
    private readonly layer: Layer,
  ) {
    this.doc = state.doc;
    this.ranges = state.selection.ranges;
    this.reading = state.facet(readingFacet);
  }

  /** Draws the node; false when its children draw nothing. */
  enter(ref: SyntaxNodeRef): Descend {
    const { name, from, to } = ref;
    if (this.layer === "block" && !this.mayHoldBlocks(ref)) return SKIP_CHILDREN;
    const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
    if (heading) return this.heading(ref.node, heading[2], heading[1] === "ATX");
    if (name in INLINE_STYLES) return this.styledText(ref.node);
    switch (name) {
      case "Tape":
        return this.tape(ref.node);
      case "Link":
        return this.link(ref.node);
      case "URL":
        return this.bareUrl(ref.node);
      case "Image":
        return this.image(ref.node);
      case "InlineMath":
        return this.inlineMath(from, to);
      case "BlockMath":
        return this.blockMath(ref.node);
      case "FencedCode":
        return this.fencedCode(ref.node);
      case "Table":
        return this.table(from, to);
      case "HorizontalRule":
        if (!this.touchesLines(from, to)) this.replace(from, to, new HrWidget());
        return SKIP_CHILDREN;
      case "Blockquote":
        return this.blockquote(ref.node);
      case "QuoteMark":
        return this.quoteMark(from, to);
      case "ListMark":
        return this.listMark(ref.node);
      case "TaskMarker":
        return this.taskMarker(from, to);
      case "HTMLBlock":
        return this.htmlBlock(from, to);
      case "HTMLTag":
        return this.htmlTag(ref.node);
      // Comments stay visible (dimmed by the highlighter) while editing, and
      // hide in reading mode, as rendered markdown hides them.
      case "CommentBlock":
        if (this.reading) this.block(from, to, hiddenLines);
        return SKIP_CHILDREN;
      case "Comment":
        if (this.reading) this.hide(from, to);
        return SKIP_CHILDREN;
    }
  }

  /** Indents the lines inside open toggles, once all toggles are drawn. */
  indentToggleBodies(): void {
    for (const [at, depth] of this.bodyDepth) this.blocks.push(toggleBody(depth).range(at));
  }

  // Constructs, each drawn from its node.

  private heading(node: SyntaxNode, level: string, atx: boolean): void {
    const { from, to } = node;
    this.lineClass(from, from, `cm-heading cm-h${level}`);
    if (!atx) return;
    if (this.touchesLines(from, to) && Heading.at(this.state, from)) {
      this.marks.push(Decoration.line({ class: "cm-heading-label", attributes: { "data-level": level } }).range(this.lineStart(from)));
    }
    // The `# ` stays hidden while typing in the heading, as bullets stay drawn;
    // it shows before its space is typed. The cursor stays out of it (see headings.ts).
    for (const mark of node.getChildren("HeaderMark")) {
      const end = this.afterSpace(mark.to);
      const shown =
        mark.from === from
          ? this.markerRevealed(from, end) || (end === mark.to && this.touchesLines(from, to))
          : this.touches(mark.from, mark.to);
      if (shown) this.mark(mark.from, mark.to, { class: "cm-heading-mark" });
      else this.hide(mark.from, end);
    }
  }

  /** Bold, italic, struck-through text and inline code. */
  private styledText(node: SyntaxNode): void {
    const { name, from, to } = node;
    const { cls, marks } = INLINE_STYLES[name];
    // No spellcheck squiggles under code.
    this.mark(from, to, name === "InlineCode" ? { class: cls, attributes: { spellcheck: "false" } } : { class: cls });
    if (!this.touches(from, to)) this.hideChildren(node, marks);
  }

  private tape(node: SyntaxNode): Descend {
    const { from, to } = node;
    // While editing, a strip at the cursor shows its whole source; only reading mode peels it.
    if (this.touches(from, to)) return this.mark(from, to, { class: "cm-tape-source" });
    const { hint } = new Tape(this.state, node);
    const covered = !this.state.field(peeledTape, false)?.has(from);
    if (covered && hint) {
      this.replace(from, to, new TapeHintWidget(hint, from));
      return SKIP_CHILDREN;
    }
    this.mark(from, to, { class: covered ? "cm-tape" : "cm-tape-peeled", attributes: { "data-tape": String(from) } });
    this.hideChildren(node, "TapeMark");
  }

  private link(node: SyntaxNode): void {
    const { from, to } = node;
    const [open, close] = node.getChildren("LinkMark");
    // The target, after the `]`: link text that is a URL is a URL node too.
    const url = node.getChildren("URL").find((u) => u.from >= (close?.to ?? to));
    // Such text has no spaces to wrap at, so it breaks anywhere, as bare URLs do.
    const wrap = close && /^https?:\/\/\S+$/i.test(this.text(open.to, close.from)) ? " cm-url" : "";
    if (!url || !close || this.touches(from, to)) {
      this.mark(from, to, { class: `cm-link-source${wrap}` });
      return;
    }
    const href = this.text(url.from, url.to);
    this.hide(from, open.to);
    this.hide(close.from, to);
    // A link to a file the folder doesn't have shows faded.
    const broken = isBrokenLink(href, this.state.facet(notePath));
    this.mark(open.to, close.from, {
      class: `cm-link${broken ? " cm-link-broken" : ""}${wrap}`,
      attributes: broken ? { "data-href": href, title: `No file at ${href}` } : { "data-href": href },
    });
  }

  private bareUrl({ from, to, parent }: SyntaxNode): void {
    if (parent?.name === "Link" || parent?.name === "Image") return;
    this.mark(from, to, { class: "cm-link cm-url", attributes: { "data-href": this.text(from, to) } });
  }

  private image(node: SyntaxNode): Descend {
    const { from, to } = node;
    const url = node.getChild("URL");
    if (!url) return SKIP_CHILDREN;
    const target = this.text(url.from, url.to);
    const alone = this.text(this.lineStart(from), this.lineEnd(from)).trim() === this.text(from, to);
    if (/\.pdf(#.*)?$/i.test(target)) {
      // Only a PDF on its own line embeds as a viewer; elsewhere it stays source.
      if (alone) this.figure(from, to, new PdfEmbedWidget(target));
      return SKIP_CHILDREN;
    }
    const alt = this.text(from + 2, node.getChildren("LinkMark")[1]?.from ?? from + 2);
    this.picture(from, to, new ImageWidget(target, alt, "", alone));
    return SKIP_CHILDREN;
  }

  private inlineMath(from: number, to: number): Descend {
    if (this.touches(from, to)) this.mark(from, to, { class: "cm-math-source" });
    else this.replace(from, to, new MathWidget(this.text(from + 1, to - 1), false));
    return SKIP_CHILDREN;
  }

  private blockMath(node: SyntaxNode): Descend {
    const { from, to } = node;
    const [open, ...rest] = node.getChildren("MathMark");
    const close = rest.at(-1);
    this.span(from, to);
    if (this.touchesLines(from, to) || !close) this.lineClass(from, to, "cm-math-source-block");
    else this.blockWidget(from, to, new MathWidget(unquote(this.text(open.to, close.from)), true, this.boxClass(from, to)));
    return SKIP_CHILDREN;
  }

  private fencedCode(node: SyntaxNode): Descend {
    const { from, to } = node;
    const info = node.getChild("CodeInfo");
    const lang = info ? this.text(info.from, info.to).trim() : "";
    const code = node.getChild("CodeText");
    const fences = node.getChildren("CodeMark");
    const closed = fences.length > 1;
    const editing = this.touchesLines(from, to);
    if (lang === "mermaid") {
      this.span(from, to);
      if (code && closed && !editing) {
        this.blockWidget(from, to, new MermaidWidget(unquote(this.text(code.from, code.to)), this.boxClass(from, to)));
        return SKIP_CHILDREN;
      }
    }
    for (let n = this.doc.lineAt(from).number; n <= this.doc.lineAt(to).number; n++) {
      this.marks.push(Decoration.line({ attributes: { spellcheck: "false" } }).range(this.doc.line(n).from));
    }
    this.lineClass(from, to, (n, first, last) =>
      [
        "cm-codeblock",
        n === first && "cm-code-first",
        n === first && editing && "cm-code-fence-source",
        n === last && closed && "cm-code-last",
      ]
        .filter(Boolean)
        .join(" "),
    );
    if (!editing) {
      // The opening fence becomes a language pill; the closing fence an empty bottom edge.
      this.replace(fences[0].from, this.lineEnd(from), new CodeLangWidget(lang));
      if (closed) this.hide(fences[fences.length - 1].from, this.lineEnd(to));
    }
    // Quote markers of code lines inside a callout.
    for (const mark of node.getChildren("QuoteMark")) this.quoteMark(mark.from, mark.to);
    return SKIP_CHILDREN;
  }

  private table(from: number, to: number): Descend {
    const start = this.lineStart(from);
    const end = this.lineEnd(to);
    const source = this.text(start, end);
    // Outside callouts a table stays drawn and is typed into cell by cell;
    // its source shows only with the cursor inside it (from search, say).
    const editable = !this.reading && !/^\s*>/.test(source);
    const inside = (pos: number) => pos > start && pos < end;
    const showSource = editable ? this.ranges.some((r) => inside(r.anchor) || inside(r.head)) : this.touchesLines(from, to);
    this.span(from, to);
    if (showSource) return this.lineClass(from, to, "cm-table-source");
    this.blockWidget(from, to, new TableWidget(source, this.boxClass(from, to), editable));
    return SKIP_CHILDREN;
  }

  /** A quote, or the box of a callout: `> [!kind] title`. */
  private blockquote({ from, to, parent }: SyntaxNode): void {
    if (parent?.name === "Blockquote") return;
    const first = this.doc.lineAt(from);
    const callout = CALLOUT.exec(first.text);
    if (!callout) return this.lineClass(from, to, "cm-quote");
    const kind = callout[2].toLowerCase();
    const env = !ALERTS.has(kind);
    const cls = env ? `cm-env cm-env-${kind}` : `cm-callout cm-callout-${kind}`;
    this.box = { to, cls };
    this.lineClass(from, to, (n, title, last) =>
      [cls, n === title && "cm-box-title", n === title + 1 && "cm-box-first", n === last && "cm-box-last"].filter(Boolean).join(" "),
    );
    if (this.touches(first.from, first.to)) return;

    const title = first.text.slice(callout[0].length).trim();
    const markerEnd = first.from + callout[0].length;
    const end = title ? this.afterSpace(markerEnd) : markerEnd;
    const term = env && !title && kind === "definition" ? definedTerm(this.text(first.to, to)) : "";
    this.replace(first.from + callout[1].length, end, new CalloutLabelWidget(kind, env, title !== "", term));
    if (env && title) {
      // Parentheses as widgets around the whole title, not CSS on its text:
      // math in the title is its own widget and would split the text's span.
      const titleEnd = first.from + first.text.trimEnd().length;
      this.inlineReplaces.push(Decoration.widget({ widget: new ParenWidget("("), side: 1 }).range(end));
      this.inlineReplaces.push(Decoration.widget({ widget: new ParenWidget(")"), side: 1 }).range(titleEnd));
    }
  }

  private quoteMark(from: number, to: number): void {
    if (!this.touchesLines(from, from)) this.hide(from, this.afterSpace(to));
  }

  private listMark(node: SyntaxNode): void {
    const { from, to } = node;
    const line = this.doc.lineAt(from);
    const list = node.parent?.parent?.name;
    const task = node.nextSibling?.name === "Task" ? node.nextSibling.firstChild : null;
    const taskMarker = task?.name === "TaskMarker" ? task : null;
    if (list === "OrderedList") this.mark(from, to, { class: "cm-list-number" });

    // Inside a callout the line starts with `> `; no indent or guides there.
    const plain = /^[ \t]*$/.test(this.text(line.from, from));
    const level = this.listLevel(node, plain);
    const style = plain ? listGuides(level) : [];
    const styleLine = () => {
      if (style.length) this.marks.push(Decoration.line({ attributes: { style: style.join("; ") } }).range(line.from));
    };
    // A top-level numbered line hangs its wrapped text under its first word.
    // Digits are 1ch wide in most fonts; the "." and space add about 0.6em.
    if (list === "OrderedList" && !taskMarker && plain && level === 1 && from === line.from) {
      const hang = `(${to - from - 1}ch + 0.6em)`;
      style.push(`padding-left: calc(${TEXT_EDGE} + ${hang})`, `text-indent: calc(-1 * ${hang})`);
    }

    // Bullets and checkboxes stay drawn while typing on their line, so the
    // text doesn't shift; the source shows only with the cursor in the marker.
    const end = this.afterSpace(to);
    const isDrawn = list === "BulletList" || taskMarker !== null;
    if (!isDrawn || this.markerRevealed(line.from, taskMarker ? this.afterSpace(taskMarker.to) : end)) return styleLine();
    if (!plain) {
      if (taskMarker) this.hide(from, end);
      else this.replace(from, end, new BulletWidget(1));
      return;
    }
    // Replace indent, marker and space with one fixed-width prefix, and hang
    // wrapped lines under the first word, as beamer's itemize does.
    const em = taskMarker ? bulletIndentEm(level) + CHECKBOX_EM : bulletPrefixEm(level);
    this.replace(line.from, end, taskMarker ? new ListIndentWidget(bulletIndentEm(level)) : new BulletWidget(level));
    style.push(`padding-left: calc(${TEXT_EDGE} + ${em}em)`, `text-indent: -${em}em`);
    styleLine();
  }

  /** Returns how deep a list marker is nested; numbered lists count too, so a "-" under "1." indents. */
  private listLevel(mark: SyntaxNode, plain: boolean): number {
    let level = 0;
    /** The marker of the outermost item this one is in (or is). */
    let outer = mark;
    for (let node: SyntaxNode | null = mark; node; node = node.parent) {
      if (node.name === "BulletList" || node.name === "OrderedList") level++;
      else if (node.name === "ListItem") outer = node.getChild("ListMark") ?? outer;
    }
    if (!plain) return level;
    // A list cut off from its parent (by an unindented image, say) keeps its
    // place: four spaces or a tab before its outermost item count as a level.
    const indent = this.text(this.lineStart(outer.from), outer.from).replace(/\t/g, "    ");
    return level + Math.floor(indent.length / 4);
  }

  private taskMarker(from: number, to: number): void {
    const checked = /x/i.test(this.text(from, to));
    if (checked) {
      this.lineClass(from, from, "cm-task-done");
      // One strike under the item's text (not the checkbox or the spaces after it).
      // Added before the text's own marks, so it wraps them and draws one line.
      const lineEnd = this.lineEnd(from);
      const start = to + /^\s*/.exec(this.text(to, lineEnd))![0].length;
      this.mark(start, lineEnd, { class: "cm-task-text" });
    }
    if (!this.markerRevealed(this.lineStart(from), this.afterSpace(to))) this.replace(from, to, new CheckboxWidget(checked));
  }

  private htmlBlock(from: number, to: number): Descend {
    const html = this.text(from, to);
    // The toggle draws its summary and closing lines too. A summary on its own
    // line is a DetailsSummary; its title's inline marks (bold, links) are
    // drawn as anywhere else.
    if (/^\s*<details\b/i.test(html)) {
      if (this.layer === "block") this.details(from);
    } else if (IMG_TAG.test(html)) {
      this.figure(from, to, ImageWidget.fromTag(html, true));
    }
    return SKIP_CHILDREN;
  }

  private htmlTag({ from, to, parent }: SyntaxNode): Descend {
    const html = this.text(from, to);
    if (/^<img\b/i.test(html)) {
      const alone = parent?.name === "Paragraph" && this.text(parent.from, parent.to).trim() === html.trim();
      this.picture(from, to, ImageWidget.fromTag(html, alone));
    }
    return SKIP_CHILDREN;
  }

  /**
   * A `<details>` block as a Notion-style toggle. The `<details>` line hides,
   * `<summary>` becomes the chevron and the title stays real, editable text.
   * Closed, the body hides; open, it sits indented under the title.
   */
  private details(from: number): void {
    const { doc, blocks } = this;
    const open = doc.lineAt(from);
    let title: Title | null = null;
    for (let n = open.number; n <= Math.min(doc.lines, open.number + 2) && !title; n++) title = titleOn(doc.line(n));
    if (!title) return;
    const line = title.line;
    const end = detailsEnd(this.state, from);
    const endLine = end === null ? null : doc.lineAt(end);
    const bodyFirst = line.number + 1;
    const bodyLast = endLine ? endLine.number - 1 : doc.lines;
    // A cursor inside a closed body (a search hit, say) opens it.
    const bodyTouched = bodyFirst <= bodyLast && this.touches(doc.line(bodyFirst).from, doc.line(bodyLast).to);
    const isOpen = this.state.field(openDetails, false)?.has(line.from) || endLine === null || bodyTouched;

    // The chevron stands in for everything from `<details>` to the title, the
    // line break included, so the toggle's first position is drawn where the
    // chevron is (a selection over the whole toggle starts there, not on a
    // hidden line with no place on screen).
    this.span(open.from, endLine?.to ?? doc.length);
    blocks.push(Decoration.replace({ widget: new ToggleWidget(isOpen) }).range(open.from, title.from));
    if (title.to < line.to) blocks.push(hidden.range(title.to, line.to));
    // The visual line starts at `<details>`, so its line decoration goes there.
    blocks.push(Decoration.line({ class: "cm-summary-line" }).range(open.from));

    if (!endLine) return;
    if (isOpen) {
      for (let n = bodyFirst; n <= bodyLast; n++) {
        const at = doc.line(n).from;
        this.bodyDepth.set(at, (this.bodyDepth.get(at) ?? 0) + 1);
      }
      this.block(endLine.from, endLine.to, hiddenLines);
    } else {
      const hideFrom = doc.line(bodyFirst).from;
      this.collapsed.push({ from: hideFrom, to: endLine.to });
      this.block(hideFrom, endLine.to, hiddenLines);
    }
  }

  // Shapes several constructs share.

  /** An image or PDF on its own line, drawn as a block until the cursor is on the line. */
  private figure(from: number, to: number, widget: WidgetType): void {
    this.span(from, to);
    if (!this.touchesLines(from, to)) this.blockWidget(from, to, widget);
  }

  /** An image: a figure on its own line, else drawn within the text. */
  private picture(from: number, to: number, widget: ImageWidget): void {
    if (widget.figure) this.figure(from, to, widget);
    else if (!this.touches(from, to)) this.replace(from, to, widget);
  }

  /** Returns the classes a block widget at from..to needs to sit inside the enclosing callout's box. */
  private boxClass(from: number, to: number): string {
    if (!this.box || from > this.box.to) return "";
    return this.lineEnd(to) === this.lineEnd(this.box.to) ? `${this.box.cls} cm-box-last` : this.box.cls;
  }

  // Decorations.

  private mark(from: number, to: number, spec: Parameters<typeof Decoration.mark>[0]): void {
    if (from < to) this.marks.push(Decoration.mark(spec).range(from, to));
  }

  private hide(from: number, to: number): void {
    if (from < to) this.inlineReplaces.push(hidden.range(from, to));
  }

  private hideChildren(node: SyntaxNode, name: string): void {
    for (const child of node.getChildren(name)) this.hide(child.from, child.to);
  }

  private replace(from: number, to: number, widget: WidgetType): void {
    this.inlineReplaces.push(Decoration.replace({ widget }).range(from, to));
  }

  /** Decorates the whole lines of from..to in the block layer. */
  private block(from: number, to: number, decoration: Decoration): void {
    this.blocks.push(decoration.range(this.lineStart(from), this.lineEnd(to)));
  }

  private blockWidget(from: number, to: number, widget: WidgetType): void {
    this.block(from, to, Decoration.replace({ widget, block: true }));
  }

  /** Adds a class to every line of from..to: `cls`, or what it returns for each line number. */
  private lineClass(from: number, to: number, cls: string | ((n: number, first: number, last: number) => string)): void {
    const first = this.doc.lineAt(from).number;
    const last = this.doc.lineAt(to).number;
    for (let n = first; n <= last; n++) {
      const name = typeof cls === "string" ? cls : cls(n, first, last);
      this.marks.push(Decoration.line({ class: name }).range(this.doc.line(n).from));
    }
  }

  /** Notes a block construct the selection can change the drawing of. */
  private span(from: number, to: number): void {
    this.spans.push({ from: this.lineStart(from), to: this.lineEnd(to) });
  }

  // The document and the selection.

  /** Returns whether the block layer may draw something in the node. */
  private mayHoldBlocks({ name, from, to }: SyntaxNodeRef): boolean {
    if (name === "Paragraph") return BLOCK_IN_PARAGRAPH.test(this.text(from, to));
    return !/^(ATX|Setext)Heading/.test(name);
  }

  private text(from: number, to: number): string {
    return this.doc.sliceString(from, to);
  }

  private lineStart(pos: number): number {
    return this.doc.lineAt(pos).from;
  }

  private lineEnd(pos: number): number {
    return this.doc.lineAt(pos).to;
  }

  /** Returns `pos`, or one past it when a space follows (a marker's trailing space). */
  private afterSpace(pos: number): number {
    return this.text(pos, pos + 1) === " " ? pos + 1 : pos;
  }

  /**
   * Returns whether the selection shows the source of from..to. Only a cursor
   * or a one-line selection does: a drag across lines revealing `**` or `#`
   * would shift the text under the mouse.
   */
  private touches(from: number, to: number): boolean {
    const oneLine = (r: SelectionRange) => r.empty || this.lineStart(r.from) === this.lineStart(r.to);
    return !this.reading && this.ranges.some((r) => r.from <= to && r.to >= from && oneLine(r));
  }

  private touchesLines(from: number, to: number): boolean {
    return this.touches(this.lineStart(from), this.lineEnd(to));
  }

  /**
   * Returns whether a line's marker, from..end, shows its source: with a cursor
   * in it (not just after it), or a selection inside it, so that dragging
   * across a list doesn't turn its bullets into dashes.
   */
  private markerRevealed(from: number, end: number): boolean {
    return !this.reading && this.ranges.some((r) => (r.empty ? r.from < end && r.to >= from : r.from >= from && r.to <= end));
  }
}
