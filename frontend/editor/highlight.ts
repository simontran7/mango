// Syntax colors for code blocks and markdown marks, from the theme's CSS variables.

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

const style = HighlightStyle.define([
  { tag: t.processingInstruction, color: "var(--muted)" },
  { tag: [t.link, t.url], color: "var(--accent)" },
  { tag: t.monospace, fontFamily: "var(--font-mono)" },
  { tag: t.keyword, color: "var(--hl-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--hl-string)" },
  { tag: t.number, color: "var(--hl-number)" },
  { tag: [t.bool, t.atom, t.constant(t.variableName), t.special(t.variableName)], color: "var(--hl-constant)", fontStyle: "italic" },
  { tag: t.comment, color: "var(--hl-comment)", fontStyle: "italic" },
  { tag: [t.meta, t.annotation], color: "var(--hl-meta)" },
  { tag: t.propertyName, color: "var(--hl-constant)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--hl-function)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--hl-type)" },
  { tag: [t.operator, t.punctuation], color: "var(--hl-punct)" },
  { tag: t.macroName, color: "var(--hl-keyword)" },
]);

export const highlight = syntaxHighlighting(style);
