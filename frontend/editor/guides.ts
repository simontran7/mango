// The faint vertical guides of nested lists and open toggles: background
// layers on each line, so that wrapped lines continue them.

import { Decoration } from "@codemirror/view";
import { bulletCenterEm } from "./widgets";

const GUIDE = "linear-gradient(var(--list-guide), var(--list-guide))";

/** Where a line's text starts: the editor's own padding, and the indent of the open toggles around it. */
export const TEXT_EDGE = "6px + var(--toggle-indent, 0em)";

/** Returns the styles of a list line at nesting `level`: a guide under each ancestor's bullet. */
export function listGuides(level: number): string[] {
  if (level < 2) return [];
  const depths = Array.from({ length: level - 1 }, (_, i) => i);
  // Inside a toggle's body the toggle's own guide stays as the first layer, and
  // the list's guides shift right with the body's indent (see editor.css).
  return [
    `background-image: var(--toggle-guide, none), ${depths.map(() => GUIDE).join(", ")}`,
    // Each 1px guide is centered under its bullet, so it starts half a pixel left of the middle.
    `background-position: var(--toggle-guide-at, 0 0), ${depths.map((d) => `calc(${TEXT_EDGE} + ${bulletCenterEm(d + 1)}em - 0.5px) 0`).join(", ")}`,
    `background-size: 1px 100%, ${depths.map(() => "1px 100%").join(", ")}`,
    "background-repeat: no-repeat",
  ];
}

const toggleBodies: Decoration[] = [];

/**
 * Returns the decoration of a line inside `depth` open toggles: indented one
 * step per toggle, with a guide under each toggle's chevron. The vars are read
 * by editor.css and by list lines' own padding and guides (see listGuides).
 */
export function toggleBody(depth: number): Decoration {
  if (!toggleBodies[depth]) {
    const levels = Array.from({ length: depth }, (_, k) => k);
    const style = [
      `--toggle-indent: ${depth}em`,
      `--toggle-guide: ${levels.map(() => GUIDE).join(", ")}`,
      // Under the open chevron's middle: rotated about its box's center, shifted left 0.21em.
      `--toggle-guide-at: ${levels.map((k) => `calc(6px + ${k}em + 0.29em - 0.5px) 0`).join(", ")}`,
    ].join("; ");
    toggleBodies[depth] = Decoration.line({ class: "cm-details-body", attributes: { style } });
  }
  return toggleBodies[depth];
}
