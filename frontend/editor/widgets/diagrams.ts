// Diagrams drawn from ```mermaid code blocks (Mermaid, loaded on first use),
// with pan and zoom.

import type { EditorView } from "@codemirror/view";
import { escapeHtml, SourceWidget } from "./base";

type Mermaid = typeof import("mermaid").default;
let mermaidLib: Promise<Mermaid> | null = null;
let mermaidId = 0;

/** Loads Mermaid on first use, themed from the app's CSS colors (light or dark). */
function loadMermaid(): Promise<Mermaid> {
  mermaidLib ??= import("mermaid").then(({ default: mermaid }) => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: v("--font-ui"),
      themeVariables: {
        darkMode: dark,
        background: v("--bg"),
        primaryColor: v("--accent-soft") || "#eef0e3",
        primaryBorderColor: v("--accent"),
        primaryTextColor: v("--text"),
        lineColor: v("--muted"),
        secondaryColor: v("--bg-pane"),
        tertiaryColor: v("--bg-raised"),
        fontSize: "14px",
      },
    });
    return mermaid;
  });
  return mermaidLib;
}

/** A ```mermaid block drawn as its diagram (flowcharts, sequence, timelines…). */
export class MermaidWidget extends SourceWidget {
  constructor(
    readonly code: string,
    readonly cls = "",
  ) {
    super();
  }

  eq(other: MermaidWidget): boolean {
    return other.code === this.code && other.cls === this.cls;
  }

  get estimatedHeight(): number {
    return 240;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-mermaid ${this.cls}`;
    const stage = document.createElement("div");
    stage.className = "cm-mermaid-stage";
    stage.textContent = "Drawing diagram…";
    dom.append(stage);
    void loadMermaid()
      .then((mermaid) => mermaid.render(`mermaid-${++mermaidId}`, this.code))
      .then(({ svg }) => {
        stage.innerHTML = svg;
        addPanZoom(dom, stage, view);
        view.requestMeasure();
      })
      .catch((error: unknown) => {
        stage.innerHTML = `<div class="cm-widget-error">Can't draw this diagram: ${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
        view.requestMeasure();
      });
    // A click (not a drag) opens the source, as other widgets do.
    dom.addEventListener("mouseup", (e) => {
      if (e.button !== 0 || dom.dataset.dragged === "1" || (e.target as HTMLElement).closest(".cm-mermaid-controls")) return;
      view.dispatch({ selection: { anchor: view.posAtDOM(dom) } });
      view.focus();
    });
    return dom;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const ZOOM_ICONS = {
  in: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9M8 3.5v9"/></svg>`,
  out: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9"/></svg>`,
  reset: `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.78"/><path d="M2.5 2.75v2.5H5"/></svg>`,
};

/**
 * Pan and zoom for a diagram, as GitHub and VS Code's Mermaid preview offer:
 * hover for +, − and reset; pinch or ⌘-scroll to zoom toward the pointer;
 * drag to move it around. The view never shrinks below the diagram's size.
 */
function addPanZoom(dom: HTMLElement, stage: HTMLElement, view: EditorView): void {
  let scale = 1;
  let x = 0;
  let y = 0;
  const apply = () => {
    stage.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    dom.classList.toggle("zoomed", scale !== 1 || x !== 0 || y !== 0);
  };
  /** Zooms by `factor`, keeping the point (cx, cy) in the box under the pointer. */
  const zoom = (factor: number, cx = dom.clientWidth / 2, cy = dom.clientHeight / 2) => {
    const next = Math.min(Math.max(scale * factor, 0.5), 6);
    const k = next / scale;
    x = cx - (cx - x) * k;
    y = cy - (cy - y) * k;
    scale = next;
    apply();
  };
  // Fix the box's height to the diagram's, so zooming happens inside it.
  dom.style.height = `${stage.getBoundingClientRect().height + 2}px`;
  stage.style.transformOrigin = "0 0";

  const controls = document.createElement("div");
  controls.className = "cm-mermaid-controls";
  const button = (icon: string, title: string, run: () => void) => {
    const b = document.createElement("button");
    b.innerHTML = icon;
    b.title = title;
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      run();
    });
    controls.append(b);
  };
  button(ZOOM_ICONS.out, "Zoom out", () => zoom(1 / 1.25));
  button(ZOOM_ICONS.in, "Zoom in", () => zoom(1.25));
  button(ZOOM_ICONS.reset, "Reset", () => {
    scale = 1;
    x = 0;
    y = 0;
    apply();
  });
  dom.append(controls);

  // Pinch (reported as ctrl+wheel) or ⌘+scroll zooms; plain scrolling still scrolls the note.
  dom.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const box = dom.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.01), e.clientX - box.left, e.clientY - box.top);
    },
    { passive: false },
  );

  dom.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".cm-mermaid-controls")) return;
    e.preventDefault();
    dom.dataset.dragged = "";
    const start = { mx: e.clientX, my: e.clientY, x, y };
    const move = (m: MouseEvent) => {
      const dx = m.clientX - start.mx;
      const dy = m.clientY - start.my;
      if (Math.abs(dx) + Math.abs(dy) > 3) {
        dom.dataset.dragged = "1";
        dom.classList.add("dragging");
      }
      x = start.x + dx;
      y = start.y + dy;
      apply();
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      dom.classList.remove("dragging");
      // Let this mouseup's click handler see the drag, then forget it.
      window.setTimeout(() => (dom.dataset.dragged = ""), 0);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  view.requestMeasure();
}
