// Line icons on a 16-unit grid, drawn in the color of the text around them.

/** Returns an icon with the shapes `body`, `size` px wide, its lines `stroke` units thick. */
export const lineIcon = (body: string, size = 16, stroke = 1.2) =>
  `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
