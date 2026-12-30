// The outline panel: the open note's headings as a table of contents on the
// right, as in Obsidian and Typora. Click one to jump to it; the heading
// you're reading is highlighted as you scroll.

import { syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { TAPE_TEXT } from "../editor/tape";

interface Heading {
  level: number;
  text: string;
  from: number;
}

/** A heading's text without its `#`s or inline markup. */
function clean(text: string): string {
  return text
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/\s+#+\s*$/, "")
    // Tape stays covered here too.
    .replace(TAPE_TEXT, "▇▇▇")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .trim();
}

function headings(view: EditorView): Heading[] {
  const out: Heading[] = [];
  const doc = view.state.doc;
  syntaxTree(view.state).iterate({
    enter(node) {
      const atx = /^ATXHeading(\d)$/.exec(node.name);
      const setext = /^SetextHeading(\d)$/.exec(node.name);
      if (!atx && !setext) return;
      const line = doc.lineAt(node.from);
      const text = clean(line.text);
      if (text) out.push({ level: Number((atx ?? setext)![1]), text, from: line.from });
      return false;
    },
  });
  return out;
}

export function createOutline(view: EditorView, panel: HTMLElement) {
  let items: { heading: Heading; el: HTMLElement }[] = [];
  let timer: number | undefined;

  /** Marks the last heading above the top of the view as the current one. */
  const highlight = () => {
    if (panel.hidden || !items.length) return;
    const top = view.scrollDOM.scrollTop + 80;
    let current = items[0];
    for (const item of items) {
      if (view.lineBlockAt(item.heading.from).top <= top) current = item;
      else break;
    }
    for (const item of items) item.el.classList.toggle("current", item === current);
  };

  const render = () => {
    if (panel.hidden) return;
    const list = headings(view);
    panel.replaceChildren();
    const title = document.createElement("div");
    title.className = "outline-title";
    title.textContent = "Outline";
    panel.append(title);
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "outline-empty";
      empty.textContent = "No headings";
      panel.append(empty);
      items = [];
      return;
    }
    // Indent relative to the shallowest heading, so a note of only ##s isn't pushed in.
    const base = Math.min(...list.map((h) => h.level));
    items = list.map((heading) => {
      const el = document.createElement("button");
      el.className = "outline-item";
      el.style.paddingLeft = `${12 + (heading.level - base) * 14}px`;
      el.textContent = heading.text;
      el.title = heading.text;
      el.addEventListener("click", () => {
        view.dispatch({
          selection: { anchor: heading.from },
          effects: EditorView.scrollIntoView(heading.from, { y: "start", yMargin: 24 }),
        });
        view.focus();
      });
      panel.append(el);
      return { heading, el };
    });
    highlight();
  };

  view.scrollDOM.addEventListener("scroll", () => requestAnimationFrame(highlight), { passive: true });

  return {
    /** Rebuild now (a different note opened, or the panel was shown). */
    refresh: render,
    /** Rebuild soon (after typing), at most every 250ms. */
    schedule() {
      window.clearTimeout(timer);
      timer = window.setTimeout(render, 250);
    },
  };
}
