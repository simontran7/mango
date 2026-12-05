// The two searches: ⌘P jumps to a note by name (or creates one), ⌘⇧F
// searches the text of every note.

import { api, type NoteMeta } from "../api";
import { fuzzyScore, openPalette, type PaletteItem } from "../ui/palette";
import { bare, stem } from "../util";
import { createNote, current, notes, openNote, recent, view } from "./session";

const LIMIT = 100;

type NoteItem = PaletteItem & { path?: string; create?: string };

export function quickSwitcher(): void {
  const item = (n: NoteMeta): NoteItem => ({
    label: bare(n.path),
    detail: n.title !== stem(n.path) ? n.title : undefined,
    path: n.path,
  });
  openPalette<NoteItem>({
    placeholder: "Open or create a note…",
    items(query) {
      const q = query.trim();
      if (!q) {
        // Most recently opened first.
        const latest = [...new Set([...recent].reverse())];
        const rank = (p: string) => (latest.includes(p) ? latest.indexOf(p) : latest.length);
        return notes
          .filter((n) => n.path !== current)
          .sort((a, b) => rank(a.path) - rank(b.path))
          .slice(0, LIMIT)
          .map(item);
      }
      const items = notes
        .map((n) => ({ n, score: Math.max(fuzzyScore(q, bare(n.path)), fuzzyScore(q, n.title)) }))
        .filter((s) => s.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, LIMIT)
        .map((s) => item(s.n));
      if (!notes.some((n) => bare(n.path).toLowerCase() === q.toLowerCase())) {
        items.push({ label: `Create “${q}”`, create: q });
      }
      return items;
    },
    async pick(picked) {
      const path = picked.create ? await createNote(picked.create) : picked.path;
      if (path) await openNote(path);
    },
  });
}

type HitItem = PaletteItem & { path: string; line: number };

/** Starts with the selected text, when it's on one line. */
export function folderSearch(): void {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  openPalette<HitItem>(
    {
      placeholder: "Search across notes",
      debounceMs: 120,
      async items(query) {
        if (!query.trim()) return [];
        try {
          const hits = await api.search(query);
          return hits.map((h) => ({
            label: h.title || bare(h.path),
            detail: `${bare(h.path)}:${h.line}`,
            excerpt: h.text,
            path: h.path,
            line: h.line,
          }));
        } catch (error) {
          return [{ label: String(error), path: "", line: 0 }];
        }
      },
      pick(hit) {
        if (hit.path) void openNote(hit.path, hit.line);
      },
    },
    selected.includes("\n") ? "" : selected,
  );
}
