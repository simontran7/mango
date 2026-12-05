// Markdown syntax beyond GFM: $math$, $$display math$$, and one-line <details> tags.
// They become real nodes in the lezer tree, so the live preview handles
// them like any other construct.

import type { MarkdownConfig } from "@lezer/markdown";
import { tags as t } from "@lezer/highlight";

const DOLLAR = 36;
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

/**
 * `<details>` and `</details>` lines each parse as a one-line HTMLBlock, and a
 * `<summary>…</summary>` line as a DetailsSummary. CommonMark runs an HTML block on until a blank line, so
 * without this a list right under `</summary>` would be swallowed as raw HTML.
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
 * A `- ` under a line of text starts a bullet right away, as in Obsidian.
 * CommonMark lets only a non-empty item interrupt a paragraph, so the bullet
 * would show only after its first word.
 */
export const EmptyBulletBreaks: MarkdownConfig = {
  parseBlock: [
    {
      name: "EmptyBulletBreak",
      parse: () => false,
      endLeaf: (_cx, line) => /^[-*+][ \t]+$/.test(line.text.slice(line.pos)),
    },
  ],
};
