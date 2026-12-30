// The overlay used by the quick switcher and full-text search.

export interface PaletteItem {
  label: string;
  detail?: string;
  /** Extra line under the label, e.g. a search hit's text. */
  excerpt?: string;
}

export interface PaletteSource<T extends PaletteItem> {
  placeholder: string;
  /** Wait this long after typing before calling `items`. */
  debounceMs?: number;
  items(query: string): T[] | Promise<T[]>;
  pick(item: T, query: string): void;
}

const root = document.getElementById("palette")!;
const input = document.getElementById("palette-input") as HTMLInputElement;
const list = document.getElementById("palette-list")!;

/** Closes the palette that's open, if any. */
let close: (() => void) | null = null;

/** Opens the overlay over what `source` offers, with `initial` typed in. */
export function openPalette<T extends PaletteItem>(source: PaletteSource<T>, initial = ""): void {
  close?.();
  let items: T[] = [];
  let selected = 0;
  let timer: number | undefined;
  let generation = 0;

  const render = () => {
    list.replaceChildren(
      ...items.map((item, i) => {
        const li = document.createElement("li");
        li.className = i === selected ? "selected" : "";
        const label = document.createElement("div");
        label.className = "palette-label";
        label.textContent = item.label;
        if (item.detail) {
          const detail = document.createElement("span");
          detail.className = "palette-detail";
          detail.textContent = item.detail;
          label.append(detail);
        }
        li.append(label);
        if (item.excerpt) {
          const excerpt = document.createElement("div");
          excerpt.className = "palette-excerpt";
          excerpt.textContent = item.excerpt;
          li.append(excerpt);
        }
        li.addEventListener("mousedown", (e) => {
          e.preventDefault();
          choose(i);
        });
        return li;
      }),
    );
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };

  const refresh = async () => {
    const mine = ++generation;
    const next = await source.items(input.value);
    if (mine !== generation) return;
    items = next;
    selected = 0;
    render();
  };

  const choose = (i: number) => {
    const item = items[i];
    const query = input.value;
    if (!item) return;
    done();
    source.pick(item, query);
  };

  const onInput = () => {
    window.clearTimeout(timer);
    if (source.debounceMs) timer = window.setTimeout(refresh, source.debounceMs);
    else refresh();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      selected = Math.min(selected + 1, items.length - 1);
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      selected = Math.max(selected - 1, 0);
    } else if (e.key === "Enter") {
      choose(selected);
    } else if (e.key === "Escape") {
      done();
    } else {
      return;
    }
    e.preventDefault();
    render();
  };

  const onBackdrop = (e: MouseEvent) => {
    if (e.target === root) done();
  };

  const done = () => {
    window.clearTimeout(timer);
    generation++;
    input.removeEventListener("input", onInput);
    input.removeEventListener("keydown", onKey);
    root.removeEventListener("mousedown", onBackdrop);
    root.hidden = true;
    close = null;
  };

  close = done;
  input.placeholder = source.placeholder;
  input.value = initial;
  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onKey);
  root.addEventListener("mousedown", onBackdrop);
  root.hidden = false;
  input.focus();
  input.select();
  refresh();
}

/**
 * Subsequence match, like most fuzzy finders. Higher is better; -1 means no
 * match. Consecutive letters and letters after a separator score extra.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  let score = 0;
  let at = 0;
  let streak = 0;
  for (const c of q) {
    if (c === " ") continue;
    const found = s.indexOf(c, at);
    if (found < 0) return -1;
    streak = found === at ? streak + 1 : 0;
    const boundary = found === 0 || "/-_ .".includes(s[found - 1]);
    score += 1 + streak * 2 + (boundary ? 3 : 0);
    at = found + 1;
  }
  return score - s.length * 0.01;
}
