// A whole note drawn for printing, as reading mode shows it: every toggle open,
// and its tape peeled or not. The editor on screen draws only the part of a
// note in view, so this draws the note again, all of it, in an editor of its
// own that shows only on paper (see styles/print.css).

import { forceParsing, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { EditorView } from "@codemirror/view";
import { Toggle, toggleDetails } from "./details";
import { NO_HOOKS } from "./hooks";
import { createState } from "./setup";
import { peelAll } from "./tape";

const PARSE_MS = 5000;
const LOAD_MS = 10_000;
const FENCE = /^[ \t>]*(?:```+|~~~+)[ \t]*([^\s`]+)/gm;

export class PrintSheet {
  private readonly host = document.createElement("div");
  private readonly view: EditorView;

  private constructor(text: string, path: string) {
    this.host.id = "print-sheet";
    document.body.append(this.host);
    this.view = new EditorView({ parent: this.host, state: createState(text, path, NO_HOOKS, true) });
  }

  /** Draws the note `text` at `path`, and waits for its images, diagrams and fonts. */
  static async draw(text: string, path: string, answers: boolean): Promise<PrintSheet> {
    await loadLanguages(text);
    const sheet = new PrintSheet(text, path);
    try {
      sheet.drawAll(answers);
      await sheet.loaded();
      return sheet;
    } catch (error) {
      sheet.destroy();
      throw error;
    }
  }

  destroy(): void {
    this.view.destroy();
    this.host.remove();
  }

  private drawAll(answers: boolean): void {
    const { view } = this;
    const { doc } = view.state;
    if (!forceParsing(view, doc.length, PARSE_MS)) throw new Error("this note is too long to export");
    const effects = [];
    for (let n = 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (Toggle.titledOn(view.state, line)) effects.push(toggleDetails.of(line.from));
    }
    view.dispatch({ effects });
    if (answers) peelAll(view);
    // What the editor sets itself when the browser prints, but only for a
    // moment: it draws the whole note rather than the part in view.
    (view as unknown as { viewState: { printing: boolean } }).viewState.printing = true;
    (view as unknown as { measure(): void }).measure();
    if (view.viewport.from !== 0 || view.viewport.to !== doc.length) throw new Error("can't draw the whole note");
  }

  /** Waits until every image, diagram and font is in; one that takes too long is left as it is. */
  private async loaded(): Promise<void> {
    const waiting = () =>
      document.fonts.status === "loading" ||
      [...this.host.querySelectorAll<HTMLImageElement>(".cm-image img")].some((img) => !img.getAttribute("src") || !img.complete) ||
      [...this.host.querySelectorAll(".cm-mermaid-stage")].some((stage) => !stage.firstElementChild);
    const giveUp = Date.now() + LOAD_MS;
    while (waiting() && Date.now() < giveUp) await new Promise((done) => window.setTimeout(done, 50));
  }
}

/** Loads the languages of the note's code blocks, which would otherwise be colored only later. */
async function loadLanguages(text: string): Promise<void> {
  const names = new Set([...text.matchAll(FENCE)].map(([, name]) => name));
  await Promise.allSettled([...names].map((name) => LanguageDescription.matchLanguageName(languages, name)?.load()));
}
