// Small widgets that stand in for markdown syntax: toggle chevrons, callout
// labels, code block headers, bullets, rules and checkboxes.

import { syntaxTree } from "@codemirror/language";
import { EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { enclosingSummary, toggleDetails } from "../details";
import { CALLOUT_ICONS } from "../icons";
import { unquote } from "../../util";
import { SourceWidget } from "./base";

/**
 * Stands in for `<summary>`: the chevron of a Notion-style toggle. Clicking it
 * opens or closes the block; the title after it is ordinary text.
 */
export class ToggleWidget extends WidgetType {
  constructor(readonly open: boolean) {
    super();
  }

  eq(other: ToggleWidget): boolean {
    return other.open === this.open;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = `cm-summary-chevron${this.open ? " open" : ""}`;
    dom.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M4.5 2.5l8 5.5-8 5.5z"/></svg>`;
    dom.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      // The chevron starts at `<details>`; the toggle is keyed by its `<summary>` line.
      const doc = view.state.doc;
      const at = doc.lineAt(view.posAtDOM(dom));
      const line = /<summary>/i.test(at.text) || at.number === doc.lines ? at : doc.line(at.number + 1);
      // Closing with the cursor inside: lift it to the title, or it would land
      // in hidden text and the next move would reopen the toggle.
      const head = view.state.selection.main.head;
      const lift = this.open && head > line.to && enclosingSummary(view.state, head) === line.from;
      view.dispatch({ effects: toggleDetails.of(line.from), ...(lift ? { selection: { anchor: line.to } } : {}) });
    });
    return dom;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Replaces `[!kind]` on a callout's first line. GitHub kinds get the alert
 * icon, plus the kind's name when no title follows. Definition-style boxes
 * read "Definition", "Definition (Term)" from the first bold term, or wrap
 * a written title in parentheses (see `.cm-env-name`).
 */
export class CalloutLabelWidget extends SourceWidget {
  constructor(
    readonly kind: string,
    readonly env: boolean,
    readonly hasTitle: boolean,
    readonly term: string,
  ) {
    super();
  }

  eq(other: CalloutLabelWidget): boolean {
    return (
      other.kind === this.kind && other.env === this.env && other.hasTitle === this.hasTitle && other.term === this.term
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-callout-label";
    if (this.env) {
      dom.textContent = this.term ? `${capitalize(this.kind)} (${this.term})` : capitalize(this.kind);
    } else {
      dom.innerHTML = CALLOUT_ICONS[this.kind] ?? CALLOUT_ICONS.note;
      if (!this.hasTitle) dom.append(capitalize(this.kind));
    }
    return this.revealOnClick(dom, view);
  }
}

/** A parenthesis around a titled box's written title: "Proposition (…)". */
export class ParenWidget extends WidgetType {
  constructor(readonly text: "(" | ")") {
    super();
  }

  eq(other: ParenWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-env-paren";
    dom.textContent = this.text;
    return dom;
  }
}

/** Replaces a code block's opening fence with its language. */
export class CodeLangWidget extends SourceWidget {
  constructor(readonly lang: string) {
    super();
  }

  eq(other: CodeLangWidget): boolean {
    return other.lang === this.lang;
  }

  toDOM(view: EditorView): HTMLElement {
    const head = document.createElement("span");
    head.className = "cm-code-head";
    const dom = document.createElement("span");
    dom.className = "cm-code-lang";
    dom.textContent = this.lang;
    const copy = document.createElement("span");
    copy.className = "cm-code-copy";
    copy.innerHTML = COPY_ICON;
    copy.title = "Copy code";
    copy.setAttribute("aria-label", "Copy code");
    copy.addEventListener("mousedown", (e) => {
      // Copying mustn't open the block's source, as a click on the pill does.
      e.preventDefault();
      e.stopPropagation();
      if (e.button !== 0) return;
      const code = codeAt(view, view.posAtDOM(head));
      if (code === null) return;
      // As on the old field-notes site: the icon turns into a checkmark for 2s.
      void navigator.clipboard.writeText(code).then(() => {
        copy.innerHTML = CHECK_ICON;
        window.setTimeout(() => (copy.innerHTML = COPY_ICON), 2000);
      });
    });
    head.append(this.revealOnClick(dom, view), copy);
    return head;
  }
}

// The old field-notes site's icons (Feather's clipboard and check).
const COPY_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path></svg>`;
const CHECK_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

/** The code inside the fenced block that starts at `pos`, quote markers stripped. */
function codeAt(view: EditorView, pos: number): string | null {
  for (let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name !== "FencedCode") continue;
    const text = node.getChild("CodeText");
    if (!text) return "";
    const code = view.state.sliceDoc(text.from, text.to);
    return node.parent?.name === "Blockquote" ? unquote(code) : code;
  }
  return null;
}

/** Indent before a list marker at nesting `level`, in em. */
export const bulletIndentEm = (level: number) => (level - 1) * 1.5;
/** Width of a bullet's prefix (indent + bullet + gap) at nesting `level`, in em. */
export const bulletPrefixEm = (level: number) => bulletIndentEm(level) + 1;
/** The bullet dot's diameter, in em of its own size. */
const BULLET_DOT_EM = 0.4;
/** The dot's middle from the bullet's left edge, in em of its own size. */
const BULLET_CENTER_EM = 0.32;
/** Nested bullets are drawn smaller. */
const NESTED_BULLET_SCALE = 0.9;
const bulletScale = (level: number) => (level === 1 ? 1 : NESTED_BULLET_SCALE);
/** Middle of the bullet at nesting `level` from the line's text edge, in em; indent guides drop from here. */
export const bulletCenterEm = (level: number) => bulletIndentEm(level) + BULLET_CENTER_EM * bulletScale(level);
/** A task checkbox's width with its margins (see .cm-task), in em. */
export const CHECKBOX_EM = 1.4;

/** A task line's indent: blank space where its `- ` and leading spaces were. */
export class ListIndentWidget extends WidgetType {
  constructor(readonly em: number) {
    super();
  }

  eq(other: ListIndentWidget): boolean {
    return other.em === this.em;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-list-indent";
    dom.style.width = `${this.em}em`;
    return dom;
  }
}

/** A covered strip with a hint: the hint on the tape, in place of the answer. */
export class TapeHintWidget extends WidgetType {
  constructor(
    readonly hint: string,
    /** Where the strip starts, for the click that peels it (see tape.ts). */
    readonly from: number,
  ) {
    super();
  }

  eq(other: TapeHintWidget): boolean {
    return other.hint === this.hint && other.from === this.from;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-tape cm-tape-hint";
    dom.dataset.tape = String(this.from);
    dom.textContent = this.hint;
    return dom;
  }

  /** The editor handles clicks, so that one while editing puts the cursor at the strip and shows its source. */
  ignoreEvent(): boolean {
    return false;
  }
}

/**
 * A list bullet as beamer's [circle] item draws it: a dot the size of the math
 * `$\bullet$` glyph, in the structure color; smaller for nested items. It's a
 * drawn circle, not a glyph, so its middle is exact whatever the font, and
 * indent guides can sit under it. The widget replaces the whole prefix
 * (indent, `-` and space), so text starts exactly `bulletPrefixEm` in.
 */
export class BulletWidget extends WidgetType {
  constructor(readonly level: number) {
    super();
  }

  eq(other: BulletWidget): boolean {
    return other.level === this.level;
  }

  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-bullet";
    dom.style.width = `${bulletPrefixEm(this.level)}em`;
    dom.style.paddingLeft = `${bulletIndentEm(this.level)}em`;
    const dot = document.createElement("span");
    dot.className = "cm-bullet-dot";
    dot.style.fontSize = `${bulletScale(this.level)}em`;
    dot.style.width = dot.style.height = `${BULLET_DOT_EM}em`;
    dot.style.marginLeft = `${BULLET_CENTER_EM - BULLET_DOT_EM / 2}em`;
    dom.append(dot);
    return dom;
  }

  /** The editor places the cursor for a click on it, as anywhere left of the text (see edgeClicks.ts). */
  ignoreEvent(): boolean {
    return false;
  }
}

export class HrWidget extends SourceWidget {
  eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-hr";
    return this.revealOnClick(dom, view);
  }
}

/** A task's `[ ]`. Clicking toggles it in the source. */
export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-task";
    box.checked = this.checked;
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      const at = view.posAtDOM(box);
      view.dispatch({ changes: { from: at + 1, to: at + 2, insert: this.checked ? " " : "x" } });
    });
    return box;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
