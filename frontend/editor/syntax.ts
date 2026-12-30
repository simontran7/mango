// Markdown syntax beyond GFM: $math$, $$display math$$, {{tape}}, and one-line <details> tags.
// They become real nodes in the lezer tree, so the live preview handles
// them like any other construct.

import type { MarkdownConfig } from "@lezer/markdown";
import { tags as t } from "@lezer/highlight";

const DOLLAR = 36;
const OPEN_BRACE = 123;
const CLOSE_BRACE = 125;
const COLON = 58;
const BACKSLASH = 92;
const NEWLINE = 10;

const isSpace = (c: number) => c === 32 || c === 9 || c === NEWLINE;
const isDigit = (c: number) => c >= 48 && c <= 57;

/**
 * Pandoc's rule: `$x$` opens on a non-space and closes on a non-space that
 * isn't followed by a digit, so prices like "$5 and $10" stay text.
 */
export const MathSyntax: MarkdownConfig = {
  defineNodes: [
    { name: "InlineMath", style: t.special(t.content) },
    { name: "BlockMath", block: true },
    { name: "MathMark", style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: "InlineMath",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== DOLLAR || cx.char(pos + 1) === DOLLAR) return -1;
        const start = pos + 1;
        if (start >= cx.end || isSpace(cx.char(start))) return -1;
        for (let i = start; i < cx.end; i++) {
          const c = cx.char(i);
          if (c === BACKSLASH) {
            i++;
          } else if (c === DOLLAR) {
            if (isSpace(cx.char(i - 1)) || isDigit(cx.char(i + 1))) return -1;
            return cx.addElement(
              cx.elt("InlineMath", pos, i + 1, [cx.elt("MathMark", pos, start), cx.elt("MathMark", i, i + 1)]),
            );
          }
        }
        return -1;
      },
    },
  ],
  parseBlock: [
    {
      name: "BlockMath",
      before: "FencedCode",
      // `$$` can start right under a paragraph line, without a blank line between.
      endLeaf: (_cx, line) => line.text.startsWith("$$", line.pos),
      parse(cx, line) {
        if (!line.text.startsWith("$$", line.pos)) return false;
        const start = cx.lineStart + line.pos;
        const open = cx.elt("MathMark", start, start + 2);
        const rest = line.text.slice(line.pos + 2);
        const same = rest.indexOf("$$");
        if (same >= 0) {
          // $$ x $$ on one line.
          const close = start + 2 + same;
          cx.addElement(cx.elt("BlockMath", start, close + 2, [open, cx.elt("MathMark", close, close + 2)]));
          cx.nextLine();
          return true;
        }
        const marks = [open];
        let end = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          const at = line.text.indexOf("$$", line.pos);
          if (at >= 0) {
            const close = cx.lineStart + at;
            marks.push(cx.elt("MathMark", close, close + 2));
            end = close + 2;
            cx.nextLine();
            break;
          }
          end = cx.lineStart + line.text.length;
        }
        cx.addElement(cx.elt("BlockMath", start, end, marks));
        return true;
      },
    },
  ],
};

const TapeDelimiter = { resolve: "Tape", mark: "TapeMark" };

/** The start of a strip, with its number when it has one; never of an empty strip. */
const TAPE_OPEN = /^\{\{(?!\}\}|c\d+::(?:\}\}|::))(?:c\d+::)?/;
/** The end of a numbered strip that has a hint. */
const TAPE_HINT = /^::[^{}:]+\}\}/;

/** Returns whether the innermost strip still open at the end of `text` is numbered. */
function inNumberedTape(text: string): boolean {
  const open: boolean[] = [];
  for (const [mark, number] of text.matchAll(/\{\{(c\d+::)?|\}\}/g)) {
    if (mark === "}}") open.pop();
    else open.push(number !== undefined);
  }
  return open.at(-1) ?? false;
}

/**
 * `{{text}}` is tape (see tape.ts), and so are Anki's `{{c1::text}}` and
 * `{{c1::text::hint}}`; the number and the hint are part of the marks. In a run
 * of three or more braces the outermost two are the marks, so `{{a {b}}}`
 * covers `a {b}`.
 */
export const TapeSyntax: MarkdownConfig = {
  defineNodes: [{ name: "Tape" }, { name: "TapeMark", style: t.processingInstruction }],
  parseInline: [
    {
      name: "Tape",
      after: "Emphasis",
      parse(cx, next, pos) {
        if ((next !== OPEN_BRACE && next !== CLOSE_BRACE && next !== COLON) || cx.char(pos + 1) !== next) return -1;
        if (next === OPEN_BRACE) {
          const open = TAPE_OPEN.exec(cx.slice(pos, cx.end));
          return open ? cx.addDelimiter(TapeDelimiter, pos, pos + open[0].length, true, false) : -1;
        }
        if (next === COLON) {
          // Only a numbered strip has a hint: `{{std::vector}}` covers it all.
          const hint = TAPE_HINT.exec(cx.slice(pos, cx.end));
          if (!hint || !inNumberedTape(cx.slice(cx.offset, pos))) return -1;
          return cx.addDelimiter(TapeDelimiter, pos, pos + hint[0].length, false, true);
        }
        // Not the inner braces of a longer closing run.
        if (cx.char(pos + 2) === CLOSE_BRACE) return -1;
        return cx.addDelimiter(TapeDelimiter, pos, pos + 2, false, true);
      },
    },
  ],
};

/**
 * `<details>` and `</details>` lines each parse as a one-line HTMLBlock, and a
 * `<summary>…</summary>` line as a DetailsSummary. CommonMark runs an HTML
 * block on until a blank line, so without this a list right under `</summary>`
 * would be swallowed as raw HTML.
 */
const DETAILS_LINE = /^\s*(<details\b[^>]*>|<summary>.*<\/summary>|<\/details>)\s*$/i;

/** A `<summary>` on its own line; its title parses as inline markdown, so it can be bold. */
const SUMMARY_LINE = /^(\s*<summary>)(.*)<\/summary>\s*$/i;

export const DetailsSyntax: MarkdownConfig = {
  defineNodes: [{ name: "DetailsSummary", block: true }],
  parseBlock: [
    {
      name: "DetailsLine",
      before: "HTMLBlock",
      parse(cx, line) {
        if (!DETAILS_LINE.test(line.text)) return false;
        const start = cx.lineStart;
        const summary = SUMMARY_LINE.exec(line.text);
        if (summary) {
          const titleFrom = start + summary[1].length;
          const titleTo = titleFrom + summary[2].length;
          cx.addElement(
            cx.elt("DetailsSummary", start, start + line.text.length, [
              cx.elt("HTMLTag", start + summary[1].indexOf("<"), titleFrom),
              ...cx.parser.parseInline(summary[2], titleFrom),
              cx.elt("HTMLTag", titleTo, titleTo + "</summary>".length),
            ]),
          );
          cx.nextLine();
          return true;
        }
        cx.addElement(cx.elt("HTMLBlock", start, start + line.text.length));
        cx.nextLine();
        return true;
      },
    },
  ],
};

/**
 * Only `#` makes a heading. A `-` or `=` line under text (a setext heading)
 * would turn the line above into a heading while typing a bullet under it.
 */
export const NoSetextHeadings: MarkdownConfig = { remove: ["SetextHeading"] };

/**
 * Only fences make a code block. Text indented by four spaces is code in
 * CommonMark, which turned a nested bullet into source when something
 * unindented above it (an image, say) had ended its list.
 */
export const NoIndentedCode: MarkdownConfig = { remove: ["IndentedCode"] };

/**
 * An empty item under a line of text or a table starts a list right away, as in
 * Obsidian. CommonMark lets only a non-empty item interrupt a paragraph, so the
 * bullet would show only after its first word, and be a table's row until then.
 * A numbered list must start at 1 there, as in CommonMark.
 */
export const EmptyBulletBreaks: MarkdownConfig = {
  parseBlock: [
    {
      name: "EmptyBulletBreak",
      parse: () => false,
      endLeaf: (_cx, line) => /^(?:[-*+]|1[.)])[ \t]*$/.test(line.text.slice(line.pos)),
    },
  ],
};

/** The start of a list item that may end a block above it: a bullet, or a number, which must be 1 outside a list. */
const LIST_START = /^(?:[-*+]|1[.)])(?:[ \t]|$)/;
const NEXT_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
/** Text whose second line is a table's `---` row. */
const TABLE_TEXT = /^[^\n]*\n[>\s]*\|?(?:\s*:?-+:?\s*\|)+(?:\s*:?-+:?\s*)?(?:\n|$)/;

/**
 * A list item indented by four spaces or more ends the table or the list item
 * above it, as a less indented one does. The parser takes such a line as more
 * of the block above without asking any `endLeaf`, so the item became a table
 * row (and Enter in the table padded a whole column to the item's length), and
 * the next item at its depth became part of its text.
 */
export const IndentedItemBreaks: MarkdownConfig = {
  parseBlock: [
    {
      name: "IndentedItemBreak",
      before: "Table",
      leaf: () => ({
        nextLine(cx, line, leaf) {
          if (line.indent < line.baseIndent + 4) return false;
          const inItem = cx.parentType().name === "ListItem";
          if (!(inItem ? NEXT_ITEM : LIST_START).test(line.text.slice(line.pos))) return false;
          if (!inItem && !TABLE_TEXT.test(leaf.content)) return false;
          // Close the block above, as its own parser would; this line then starts a new one.
          if (leaf.parsers.some((parser) => parser !== this && parser.finish(cx, leaf))) return true;
          if (!inItem) return false;
          const { start, content } = leaf;
          cx.addLeafElement(leaf, cx.elt("Paragraph", start, start + content.length, cx.parser.parseInline(content, start)));
          return true;
        },
        finish: () => false,
      }),
    },
  ],
};
