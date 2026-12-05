// The note header: breadcrumbs for the open file, and a status message.

import { iconFor } from "../ui/fileIcons";
import { $ } from "../util";

const FOLDER = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.75 4.5a1.75 1.75 0 0 1 1.75-1.75h2.4l1.6 1.6h5a1.75 1.75 0 0 1 1.75 1.75v5.65a1.75 1.75 0 0 1-1.75 1.75H3.5a1.75 1.75 0 0 1-1.75-1.75z"/></svg>`;
const SEPARATOR = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>`;

/** Shows `path` as folder crumbs ending in the file; notes come without ".md". */
export function setBreadcrumbs(path: string): void {
  const parts = path ? path.split("/") : [];
  $("note-path").replaceChildren(
    ...parts.flatMap((part, i) => {
      const last = i === parts.length - 1;
      const crumb = document.createElement("span");
      crumb.className = last ? "crumb current" : "crumb";
      if (last) {
        const file = iconFor(/\.[^./]+$/.test(part) ? part : `${part}.md`, 16);
        crumb.innerHTML = file.html;
        crumb.classList.add(file.cls);
      } else crumb.innerHTML = FOLDER;
      crumb.append(part);
      if (last) return [crumb];
      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.innerHTML = SEPARATOR;
      return [crumb, sep];
    }),
  );
  $("note-path").title = path;
}

const TOAST_MS = 3500;
let toastTimer = 0;

export type StatusKind = "info" | "success" | "warning" | "error";

const svg = (body: string) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const TOAST_ICONS: Record<StatusKind, string> = {
  info: svg(`<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v3.75"/><path d="M8 5h.01"/>`),
  success: svg(`<circle cx="8" cy="8" r="6.25"/><path d="M5.5 8.25l1.75 1.75 3.25-3.5"/>`),
  warning: svg(`<path d="M7.1 2.6a1 1 0 0 1 1.8 0l5.2 9.6a1 1 0 0 1-.9 1.5H2.8a1 1 0 0 1-.9-1.5z"/><path d="M8 6.5v3"/><path d="M8 11.5h.01"/>`),
  error: svg(`<circle cx="8" cy="8" r="6.25"/><path d="M6 6l4 4M10 6l-4 4"/>`),
};

/** A button in the toast, like "Undo". */
export interface ToastAction {
  label: string;
  run: () => void;
}

/**
 * Shows `text` in a toast at the bottom of the window, briefly unless
 * `sticky`, with buttons for `actions`; "" hides it.
 */
export function setStatus(text: string, kind: StatusKind = "info", actions: ToastAction | ToastAction[] = [], sticky = false): void {
  const buttons = Array.isArray(actions) ? actions : [actions];
  const toast = $("toast");
  window.clearTimeout(toastTimer);
  if (!text) {
    toast.classList.remove("visible");
    return;
  }
  const icon = document.createElement("span");
  icon.className = "toast-icon";
  icon.innerHTML = TOAST_ICONS[kind];
  const label = document.createElement("span");
  label.textContent = text;
  toast.replaceChildren(icon, label);
  for (const action of buttons) {
    const button = document.createElement("button");
    button.className = "toast-action";
    button.textContent = action.label;
    button.addEventListener("click", () => {
      setStatus("");
      action.run();
    });
    toast.append(button);
  }
  toast.dataset.kind = kind;
  toast.classList.add("visible");
  // Leave time to reach for a button.
  if (!sticky) toastTimer = window.setTimeout(() => toast.classList.remove("visible"), buttons.length ? TOAST_MS * 2 : TOAST_MS);
}

/** Marks the open note as having unsaved edits (a dot after its name). */
export function setEdited(edited: boolean): void {
  $("note-path").classList.toggle("edited", edited);
}

/** Shows an error from the backend in a toast. */
export const reportError = (error: unknown) => setStatus(String(error), "error");
