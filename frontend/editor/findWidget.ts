// A find/replace widget in the style of VS Code's: it floats in the editor's
// top-right corner, with inline toggles, a match count, and a replace row
// behind a chevron. It drives @codemirror/search's query and commands.

import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorState, Extension } from "@codemirror/state";
import { type Command, EditorView, keymap, type Panel, type ViewUpdate } from "@codemirror/view";

/** Counting stops here, so a one-letter query in a huge note stays cheap. */
const MAX_COUNT = 9999;

const svg = (body: string) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">${body}</svg>`;
const ICONS = {
  chevron: svg('<path d="M6 4l4 4-4 4V4z"/>'),
  up: svg('<path d="M8 4l4.5 4.5-.7.7L8.5 5.9V13h-1V5.9L4.2 9.2l-.7-.7L8 4z"/>'),
  down: svg('<path d="M8 12l-4.5-4.5.7-.7 3.3 3.3V3h1v7.1l3.3-3.3.7.7L8 12z"/>'),
  close: svg('<path d="M8 8.7l3.6 3.6.7-.7L8.7 8l3.6-3.6-.7-.7L8 7.3 4.4 3.7l-.7.7L7.3 8l-3.6 3.6.7.7L8 8.7z"/>'),
  replace: svg('<path d="M3.2 2.6l-.7.7 2 2H2v1h2.5l-2 2 .7.7L6.4 5.9 3.2 2.6zM8 9h6v1H8V9zm0 3h6v1H8v-1zm3-9h3v4h-3V3zm1 1v2h1V4h-1z"/>'),
  replaceAll: svg('<path d="M11.6 2.6l-.7.7 2 2H9v1h3.9l-2 2 .7.7 3.2-3.1-3.2-3.3zM2 9h6v1H2V9zm0 3h6v1H2v-1zm0-9h4v4H2V3zm1 1v2h2V4H3z"/>'),
};

/** Set by the open-with-replace command, read when the panel is built. */
let openWithReplace = false;

function button(icon: string, title: string, onClick: () => void, cls = "find-button"): HTMLButtonElement {
  const el = document.createElement("button");
  el.className = cls;
  el.title = title;
  el.innerHTML = icon;
  el.addEventListener("mousedown", (e) => e.preventDefault());
  el.addEventListener("click", onClick);
  return el;
}

function toggle(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const el = button(label, title, onClick, "find-toggle");
  el.setAttribute("aria-pressed", "false");
  return el;
}

function count(state: EditorState, query: SearchQuery): { total: number; current: number } {
  if (!query.valid) return { total: 0, current: 0 };
  const { from, to } = state.selection.main;
  const cursor = query.getCursor(state);
  let total = 0;
  let current = 0;
  for (let next = cursor.next(); !next.done && total < MAX_COUNT; next = cursor.next()) {
    total++;
    if (next.value.from === from && next.value.to === to) current = total;
  }
  return { total, current };
}

class FindPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  private readonly find: HTMLInputElement;
  private readonly replace: HTMLInputElement;
  private readonly caseToggle: HTMLButtonElement;
  private readonly wordToggle: HTMLButtonElement;
  private readonly regexToggle: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly replaceRow: HTMLElement;
  private readonly expander: HTMLButtonElement;
  private query: SearchQuery;

  constructor(private readonly view: EditorView) {
    this.query = getSearchQuery(view.state);

    this.find = this.input("Find", this.query.search);
    this.find.setAttribute("main-field", "true");
    this.replace = this.input("Replace", this.query.replace);
    this.caseToggle = toggle("Aa", "Match Case (Alt+C)", () => this.flip("caseSensitive"));
    this.wordToggle = toggle('<span class="find-word">ab</span>', "Match Whole Word (Alt+W)", () => this.flip("wholeWord"));
    this.regexToggle = toggle(".*", "Use Regular Expression (Alt+R)", () => this.flip("regexp"));
    this.status = document.createElement("span");
    this.status.className = "find-status";

    const findField = document.createElement("div");
    findField.className = "find-field";
    findField.append(this.find, this.caseToggle, this.wordToggle, this.regexToggle);
    const findRow = document.createElement("div");
    findRow.className = "find-row";
    findRow.append(
      findField,
      this.status,
      button(ICONS.up, "Previous Match (Shift+Enter)", () => findPrevious(view)),
      button(ICONS.down, "Next Match (Enter)", () => findNext(view)),
      button(ICONS.close, "Close (Escape)", () => closeSearchPanel(view)),
    );

    const replaceField = document.createElement("div");
    replaceField.className = "find-field";
    replaceField.append(this.replace);
    this.replaceRow = document.createElement("div");
    this.replaceRow.className = "find-row";
    this.replaceRow.append(
      replaceField,
      button(ICONS.replace, "Replace (Enter)", () => replaceNext(view)),
      button(ICONS.replaceAll, "Replace All (Ctrl/⌘ Enter)", () => replaceAll(view)),
    );

    this.expander = button(ICONS.chevron, "Toggle Replace", () => this.showReplace(!this.expander.classList.contains("open")), "find-expander");
    const rows = document.createElement("div");
    rows.className = "find-rows";
    rows.append(findRow, this.replaceRow);

    this.dom = document.createElement("div");
    this.dom.className = "find-widget";
    this.dom.append(this.expander, rows);

    this.showReplace(openWithReplace || this.query.replace !== "");
    openWithReplace = false;
    this.find.addEventListener("keydown", (e) => this.onKey(e, false));
    this.replace.addEventListener("keydown", (e) => this.onKey(e, true));
    this.sync();
  }

  private input(placeholder: string, value: string): HTMLInputElement {
    const el = document.createElement("input");
    el.placeholder = placeholder;
    el.value = value;
    el.spellcheck = false;
    el.autocomplete = "off";
    el.addEventListener("input", () => this.commit());
    return el;
  }

  private showReplace(show: boolean): void {
    this.replaceRow.hidden = !show;
    this.expander.classList.toggle("open", show);
    if (show) this.replace.focus();
  }

  private flip(option: "caseSensitive" | "wholeWord" | "regexp"): void {
    const change: Partial<Record<typeof option, boolean>> = {};
    change[option] = !this.query[option];
    this.commit(change);
  }

  private commit(change: Partial<Record<"caseSensitive" | "wholeWord" | "regexp", boolean>> = {}): void {
    const query = new SearchQuery({
      search: this.find.value,
      replace: this.replace.value,
      caseSensitive: change.caseSensitive ?? this.query.caseSensitive,
      wholeWord: change.wholeWord ?? this.query.wholeWord,
      regexp: change.regexp ?? this.query.regexp,
    });
    if (!query.eq(this.query)) {
      this.query = query;
      this.view.dispatch({ effects: setSearchQuery.of(query) });
    }
  }

  private onKey(e: KeyboardEvent, inReplace: boolean): void {
    const mod = e.metaKey || e.ctrlKey;
    let handled = true;
    if (e.key === "Escape") closeSearchPanel(this.view);
    else if (e.key === "Enter" && inReplace && mod) replaceAll(this.view);
    else if (e.key === "Enter" && inReplace) replaceNext(this.view);
    else if (e.key === "Enter" && e.shiftKey) findPrevious(this.view);
    else if (e.key === "Enter") findNext(this.view);
    else if (e.altKey && e.code === "KeyC") this.flip("caseSensitive");
    else if (e.altKey && e.code === "KeyW") this.flip("wholeWord");
    else if (e.altKey && e.code === "KeyR") this.flip("regexp");
    else handled = false;
    if (handled) e.preventDefault();
  }

  /** Reflects the current query (it can change from outside, e.g. Mod-F on a selection). */
  private sync(): void {
    const q = this.query;
    if (this.find.value !== q.search) this.find.value = q.search;
    if (this.replace.value !== q.replace) this.replace.value = q.replace;
    this.caseToggle.setAttribute("aria-pressed", String(q.caseSensitive));
    this.wordToggle.setAttribute("aria-pressed", String(q.wholeWord));
    this.regexToggle.setAttribute("aria-pressed", String(q.regexp));
    const invalid = q.search !== "" && !q.valid;
    this.dom.classList.toggle("invalid", invalid);
    if (!q.search) {
      this.status.textContent = "";
      this.dom.classList.remove("empty");
      return;
    }
    const { total, current } = count(this.view.state, q);
    const more = total >= MAX_COUNT ? "+" : "";
    this.status.textContent = invalid ? "Invalid" : total === 0 ? "No results" : `${current || "?"} of ${total}${more}`;
    this.dom.classList.toggle("empty", total === 0);
  }

  update(update: ViewUpdate): void {
    const query = getSearchQuery(update.state);
    const changed = !query.eq(this.query);
    if (changed) this.query = query;
    if (changed || update.docChanged || update.selectionSet) this.sync();
  }

  mount(): void {
    this.find.select();
  }
}

const openReplace: Command = (view) => {
  openWithReplace = true;
  return openSearchPanel(view);
};

export function findWidget(): Extension {
  return [
    search({ top: true, createPanel: (view) => new FindPanel(view) }),
    keymap.of([{ key: "Mod-Alt-f", run: openReplace, preventDefault: true }]),
    EditorView.theme({
      // The panel floats over the text instead of pushing it down.
      ".cm-panels.cm-panels-top": {
        position: "absolute",
        top: "10px",
        right: "18px",
        left: "auto",
        border: "none",
        background: "transparent",
        zIndex: "5",
      },
    }),
  ];
}
