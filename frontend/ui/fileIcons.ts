// File-type icons shared by the tree and the breadcrumbs. They draw in
// currentColor; each type gets its color from CSS (.icon-note, .icon-pdf, …).

const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"';
const PAGE =
  '<path d="M5 1.75h4.25l3.25 3.25v7.75a1.75 1.75 0 0 1-1.75 1.75h-5.75a1.75 1.75 0 0 1-1.75-1.75v-9.25a1.75 1.75 0 0 1 1.75-1.75z"/>';
const FOLD = '<path d="M9.25 1.75v2.5a.75.75 0 0 0 .75.75h2.5"/>';

const svg = (size: number, body: string) =>
  `<svg viewBox="0 0 16 16" width="${size}" height="${size}" ${STROKE}>${body}</svg>`;

/** A markdown note: page, folded corner, lines of text. */
export const noteIcon = (size = 16) => svg(size, `${PAGE}${FOLD}<path d="M6 8.5h4M6 11h2.75"/>`);

/** An image: picture frame with a sun and hills. */
export const imageIcon = (size = 16) =>
  svg(
    size,
    '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><circle cx="5.75" cy="6.5" r="1.1"/><path d="M2 12l3.6-3.4a1 1 0 0 1 1.4 0L9.5 11l1.4-1.3a1 1 0 0 1 1.4 0L14 11.5"/>',
  );

/** A PDF: page with a solid "PDF" band across it. */
export const pdfIcon = (size = 16) =>
  svg(
    size,
    `${PAGE}${FOLD}<rect x="1.5" y="8.25" width="10" height="4.75" rx="1.1" fill="currentColor" stroke="none"/><text x="6.5" y="11.85" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="3.9" font-weight="800" stroke="none" style="fill: var(--bg-pane, #fff)" letter-spacing=".1">PDF</text>`,
  );

/** Any other file: a blank page. */
export const fileIcon = (size = 16) => svg(size, PAGE);

export const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp)$/i;

/** The icon and its CSS class for a file name. */
export function iconFor(name: string, size = 16): { html: string; cls: string } {
  if (/\.md$/i.test(name)) return { html: noteIcon(size), cls: "icon-note" };
  if (/\.pdf$/i.test(name)) return { html: pdfIcon(size), cls: "icon-pdf" };
  if (IMAGE_EXT.test(name)) return { html: imageIcon(size), cls: "icon-image" };
  return { html: fileIcon(size), cls: "icon-file" };
}

// Solid folder: a darker back with its tab, and a lighter front panel.
export const FOLDER_ICON = `<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" opacity=".6" d="M1.5 4.6A2 2 0 0 1 3.5 2.6h2.4c.4 0 .8.16 1.1.44l1 .96h4.5a2 2 0 0 1 2 2V11.5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2z"/><rect x="1.5" y="5.4" width="13" height="8.1" rx="2.2" fill="currentColor"/></svg>`;
// The same folder open: back panel unchanged, front panel tilted open.
export const FOLDER_OPEN_ICON = `<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" opacity=".6" d="M1.5 4.6A2 2 0 0 1 3.5 2.6h2.4c.4 0 .8.16 1.1.44l1 .96h4.5a2 2 0 0 1 2 2V7H5.2a2 2 0 0 0-1.9 1.4L1.5 13.2z"/><path fill="currentColor" d="M3.9 8.1A1.6 1.6 0 0 1 5.4 7h9.3a1 1 0 0 1 .95 1.3l-1.5 4.1a1.6 1.6 0 0 1-1.5 1.1H2.6a1 1 0 0 1-.95-1.3z"/></svg>`;

/** Folder colors, muted to sit with the olive accent; each folder keeps one, picked from a hash of its path. */
const FOLDER_COLORS = ["#8a8f5c", "#c0714f", "#5f7fa3", "#c9a44a", "#6f9a72", "#b97a8c", "#4f8f8a", "#9a8f7d"];

export function folderColor(path: string): string {
  let h = 0;
  for (const ch of path) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FOLDER_COLORS[h % FOLDER_COLORS.length];
}
