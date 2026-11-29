// A small right-click menu, shared by the file tree and the editor.

export interface MenuItem {
  label: string;
  /** Drawn in the caution color, for destructive actions. */
  danger?: boolean;
  run(): void;
}

let menu: HTMLElement | null = null;

export function closeMenu(): void {
  menu?.remove();
  menu = null;
}

/** Opens a menu at the pointer of `e` (a contextmenu event). */
export function openMenu(e: MouseEvent, items: MenuItem[]): void {
  e.preventDefault();
  e.stopPropagation();
  closeMenu();
  menu = document.createElement("div");
  menu.className = "context-menu";
  for (const item of items) {
    const button = document.createElement("button");
    button.className = item.danger ? "context-item danger" : "context-item";
    button.textContent = item.label;
    button.addEventListener("click", () => {
      closeMenu();
      item.run();
    });
    menu.append(button);
  }
  document.body.append(menu);
  // Keep the menu inside the window.
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(e.clientX, window.innerWidth - width - 4)}px`;
  menu.style.top = `${Math.min(e.clientY, window.innerHeight - height - 4)}px`;
}

document.addEventListener("mousedown", (e) => {
  if (menu && !menu.contains(e.target as Node)) closeMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMenu();
});
window.addEventListener("blur", closeMenu);
