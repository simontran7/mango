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
