// Obsidian-style live preview. The document stays plain markdown; this
// field only decorates it. One rule drives everything: a construct shows
// rendered unless the selection touches it, and then it shows its source.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { Compartment, EditorState, Facet, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import {
  BulletWidget,
  bulletPrefixEm,
  CalloutLabelWidget,
  CheckboxWidget,
  CodeLangWidget,
  HrWidget,
  ImageWidget,
  MathWidget,
  MermaidWidget,
  TableWidget,
  PdfEmbedWidget,
  TikzWidget,
  ToggleWidget,
  toggleDetails,
} from "./widgets";

/** Reading mode: everything renders, whatever the selection, and the note is read-only. */
const readingFacet = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });
export const readingMode = new Compartment();
export const readingExtension = (on: boolean) =>
  on ? [readingFacet.of(true), EditorState.readOnly.of(true), EditorView.editable.of(false)] : [];

/** Tells the field to rebuild, e.g. after notes appear and links resolve differently. */
export const refreshPreview = StateEffect.define<null>();

export { toggleDetails };

/**
 * Line starts of the `<details>` blocks the user opened; the rest show closed,
 * as a Notion toggle does. Positions follow edits.
 */
const openDetails = StateField.define<ReadonlySet<number>>({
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
function detailsEnd(state: EditorState, from: number): number | null {
  const doc = state.doc;
  let depth = 1;
  for (let n = doc.lineAt(from).number + 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (/^\s*<details\b/i.test(line.text)) depth++;
    else if (/^\s*<\/details>/i.test(line.text) && --depth === 0) return line.to;
  }
  return null;
}

const CALLOUT = /^(\s*>\s?)\[!(\w+)\][+-]?/;
/** Callout kinds drawn as LaTeX-style boxes with a title bar, as on the old site. */
const ENVIRONMENTS = new Set(["definition"]);

/** "**Cache line** (CL) is…" names a definition "Cache line", like the old site did. */
function definedTerm(body: string): string {
  const term = /\*\*([^*]+)\*\*/.exec(body)?.[1].replace(/\s*\([^)]*\)\s*$/, "").trim() ?? "";
  return term.charAt(0).toUpperCase() + term.slice(1);
}
const hidden = Decoration.replace({});
const hiddenLines = Decoration.replace({ block: true });

/** An attribute's value in an HTML tag, entities left as written. */
const attr = (tag: string, name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined) ?? "";
const IMG_TAG = /^\s*<img\b[^>]*>\s*$/i;

function build(state: EditorState): DecorationSet {
  const doc = state.doc;
  const tree = ensureSyntaxTree(state, doc.length, 100) ?? syntaxTree(state);
  const ranges = state.selection.ranges;

  const marks: Range<Decoration>[] = [];
  /** The callout being walked, so block widgets inside it keep its box styling. */
  let box: { to: number; cls: string } | null = null;
  const inlineReplaces: Range<Decoration>[] = [];
  const blocks: Range<Decoration>[] = [];
  /** Closed `<details>` blocks; everything else drawn inside them is dropped. */
  const collapsed: { from: number; to: number }[] = [];
  const opened = state.field(openDetails, false) ?? new Set<number>();

  const reading = state.facet(readingFacet);
  const touches = (from: number, to: number) => !reading && ranges.some((r) => r.from <= to && r.to >= from);
  const lineStart = (pos: number) => doc.lineAt(pos).from;
  const lineEnd = (pos: number) => doc.lineAt(pos).to;
  const touchesLines = (from: number, to: number) => touches(lineStart(from), lineEnd(to));
  const text = (from: number, to: number) => doc.sliceString(from, to);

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
  const lineClass = (from: number, to: number, cls: string | ((n: number, first: number, last: number) => string)) => {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let n = first; n <= last; n++) {
      const name = typeof cls === "string" ? cls : cls(n, first, last);
      if (name) marks.push(Decoration.line({ class: name }).range(doc.line(n).from));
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
  const details = (from: number) => {
    const open = doc.lineAt(from);
    let sum: { line: ReturnType<typeof doc.line>; m: RegExpExecArray } | null = null;
    for (let n = open.number; n <= Math.min(doc.lines, open.number + 2) && !sum; n++) {
      const line = doc.line(n);
      const m = /<summary>(.*?)<\/summary>/i.exec(line.text);
      if (m) sum = { line, m };
    }
    if (!sum) return;
    const { line, m } = sum;
    const end = detailsEnd(state, from);
    const endLine = end === null ? null : doc.lineAt(end);
    const bodyFirst = line.number + 1;
    const bodyLast = endLine ? endLine.number - 1 : doc.lines;
    // A cursor inside a closed body (a search hit, say) opens it.
    const bodyTouched = bodyFirst <= bodyLast && touchesLines(doc.line(bodyFirst).from, doc.line(bodyLast).to);
    const isOpen = opened.has(line.from) || endLine === null || bodyTouched;

    if (line.number > open.number) block(open.from, doc.line(line.number - 1).to, hiddenLines);
    const tagFrom = line.number > open.number ? line.from + m.index : open.from;
    const titleFrom = line.from + m.index + "<summary>".length;
    const titleTo = titleFrom + m[1].length;
    replace(tagFrom, titleFrom, Decoration.replace({ widget: new ToggleWidget(isOpen) }));
    hide(titleTo, line.to);
    lineClass(line.from, line.from, "cm-summary-line");

    if (!endLine) return;
    if (isOpen) {
      if (bodyFirst <= bodyLast) lineClass(doc.line(bodyFirst).from, doc.line(bodyLast).from, "cm-details-body");
      block(endLine.from, endLine.to, hiddenLines);
    } else {
      const hideFrom = doc.line(bodyFirst).from;
      collapsed.push({ from: hideFrom, to: endLine.to });
      block(hideFrom, endLine.to, hiddenLines);
    }
  };

  tree.iterate({
    enter(ref) {
      const { name, from, to } = ref;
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
          hide(from, open.to);
          hide(close.from, to);
          mark(open.to, close.from, { class: "cm-link", attributes: { "data-href": text(url.from, url.to) } });
          return;
        }

        case "URL":
          if (node.parent?.name !== "Link" && node.parent?.name !== "Image") {
            mark(from, to, { class: "cm-link", attributes: { "data-href": text(from, to) } });
          }
          return;

        case "Image": {
          const url = node.getChild("URL");
          const target = url ? text(url.from, url.to) : "";
          if (/\.pdf(#.*)?$/i.test(target)) {
            // A PDF on its own line embeds as a viewer; anywhere else it stays source.
            const line = doc.lineAt(from);
            const alone = text(line.from, line.to).trim() === text(from, to);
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
          if (lang === "tikz" && code && closed && !editing) {
            // Ends with a newline like comrak's code literal, so cache names match the old site's.
            const source = `${text(code.from, code.to).replace(/^\s*>\s?/gm, "")}\n`;
            block(from, to, Decoration.replace({ widget: new TikzWidget(source, boxClass(from, to)), block: true }));
            return false;
          }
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

        case "Table":
          if (!touchesLines(from, to)) {
            const source = text(lineStart(from), lineEnd(to));
            block(from, to, Decoration.replace({ widget: new TableWidget(source, boxClass(from, to)), block: true }));
            return false;
          }
          lineClass(from, to, "cm-table-source");
          return;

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
          const env = ENVIRONMENTS.has(kind);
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
            if (env && title) mark(end, first.to, { class: "cm-env-name" });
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
          const task = node.nextSibling?.name === "Task";
          const bullet = node.parent?.parent?.name === "BulletList";
          if (node.parent?.parent?.name === "OrderedList") mark(from, to, { class: "cm-list-number" });
          if (touches(line.from, line.to)) return;
          if (task) hide(from, text(to, to + 1) === " " ? to + 1 : to);
          else if (bullet) {
            let level = 0;
            // Depth counts numbered lists too, so a "-" under "1." indents.
            for (let n: SyntaxNode | null = node; n; n = n.parent) if (n.name === "BulletList" || n.name === "OrderedList") level++;
            const indent = text(line.from, from);
            const end = text(to, to + 1) === " " ? to + 1 : to;
            if (/^[ \t]*$/.test(indent)) {
              // Replace indent, marker and space with one fixed-width bullet, and hang
              // wrapped lines under the first word, as beamer's itemize does.
              const em = bulletPrefixEm(level);
              replace(line.from, end, Decoration.replace({ widget: new BulletWidget(level) }));
              marks.push(
                Decoration.line({ attributes: { style: `padding-left: calc(6px + ${em}em); text-indent: -${em}em` } }).range(line.from),
              );
            } else {
              // Inside a callout the line starts with `> `; keep it simple there.
              replace(from, end, Decoration.replace({ widget: new BulletWidget(1) }));
            }
          }
          return;
        }

        case "HTMLBlock": {
          const html = text(from, to);
          if (/^\s*<details\b/i.test(html)) {
            details(from);
            return false;
          }
          // Summary and closing lines are drawn by the <details> line above.
          if (/^\s*(<summary>|<\/details>)/i.test(html)) return false;
          if (touchesLines(from, to)) return false;
          if (IMG_TAG.test(html)) {
            const alt = attr(html, "alt");
            block(from, to, Decoration.replace({ widget: new ImageWidget(attr(html, "src"), alt, alt, attr(html, "width")), block: true }));
          }
          return false;
        }

        case "HTMLTag": {
          const html = text(from, to);
          if (!/^<img\b/i.test(html)) return false;
          const parent = node.parent;
          const alone = parent?.name === "Paragraph" && text(parent.from, parent.to).trim() === html.trim();
          const alt = attr(html, "alt");
          if (alone && !touchesLines(from, to)) {
            // An image on its own line is a figure, captioned with its alt text.
            block(from, to, Decoration.replace({ widget: new ImageWidget(attr(html, "src"), alt, alt, attr(html, "width")), block: true }));
          } else if (!alone && !touches(from, to)) {
            replace(from, to, Decoration.replace({ widget: new ImageWidget(attr(html, "src"), alt, "", attr(html, "width")) }));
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
          if (!touches(from, to)) replace(from, to, Decoration.replace({ widget: new CheckboxWidget(checked) }));
          return;
        }
      }
    },
  });

  // Inline replacements inside a block that's drawn as a widget would overlap it.
  const covered = (r: Range<Decoration>) => blocks.some((b) => r.from >= b.from && r.to <= b.to);
  // Nothing inside a closed toggle draws, except the toggle itself.
  const inClosed = (r: Range<Decoration>) => collapsed.some((c) => r.from >= c.from && r.to <= c.to && !(r.from === c.from && r.to === c.to));
  return Decoration.set(
    [...marks, ...blocks, ...inlineReplaces.filter((r) => !covered(r))].filter((r) => !inClosed(r)),
    true,
  );
}

export const livePreview = StateField.define<DecorationSet>({
  create: build,
  update(decorations, tr) {
    const reparsed = syntaxTree(tr.state) !== syntaxTree(tr.startState);
    if (tr.docChanged || tr.selection || reparsed || tr.reconfigured || tr.effects.some((e) => e.is(refreshPreview) || e.is(toggleDetails))) {
      return build(tr.state);
    }
    return decorations;
  },
  provide: (field) => [openDetails, EditorView.decorations.from(field)],
});
