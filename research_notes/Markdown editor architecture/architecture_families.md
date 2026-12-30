# Markdown editor architecture families and their trade-offs

Research date: 2026-12-05. Scope: source-first (decorations over plain text), document-model WYSIWYG that serializes to markdown, and block editors. The reader is building a Tauri + TypeScript + CodeMirror 6 notes app with Obsidian-style live preview. Budget limits meant about 16 searches/fetches; gaps are listed explicitly.

## 1. Source-first editors (decorations over plain text): how they work and where they break

### Takeaway
Source-first editors keep the markdown string as the only document. They parse it (in CM6, via the Lezer markdown tree) and lay view-only decorations on top: replace decorations hide markup, mark/line decorations style it, and syntax is revealed when the selection touches an element. Because the document is never re-serialized, fidelity is byte-exact by construction. The recognized costs are layout shift and cursor jumps when syntax reveals, awkward handling of constructs that are naturally 2D (tables), and an upstream maintainer view that full WYSIWYG on CodeMirror means "fighting the library."

### Cited Findings
- Common CM6 live-preview pattern: a view plugin walks the syntax tree, hides markup with replace decorations, styles with mark and line decorations. Inline markup is revealed when the selection touches it, block markers on the cursor line, everything rendered on blur. ([schist issue #249](https://github.com/MorrisMorrison/schist/issues/249); [atomic-editor](https://github.com/kenforthewin/atomic-editor); [codemirror-live-markdown design doc](https://github.com/blueberrycongee/codemirror-live-markdown/blob/main/CODEMIRROR_LIVE_PREVIEW_DESIGN.md)). These are third-party projects, 2025-2026, not Obsidian's own code.
- Stated rationale in one such editor: every decoration is view-only, so copy, save, and round-trip through other markdown tools are byte-identical to a plain textarea. ([atomic-editor](https://github.com/kenforthewin/atomic-editor))
- In Obsidian plugins, decorations are gated on the `editorLivePreviewField` state field so Source mode shows raw text and decorations rebuild on mode switch. ([obsidian-src-mode-decorator](https://github.com/Remyanscar/obsidian-src-mode-decorator); [material-icons-obsidian PR #1](https://github.com/meiorz/material-icons-obsidian/pull/1))
- Obsidian rewrote its editor in v0.13 (around late 2021) "to be more robust and more future-proof", kept the CM5 legacy editor as an option, and removed it in v1.5 (post dated 2023-11-02). The post gives no rationale about Live Preview, mobile or IME. ([Obsidian: Goodbye legacy editor](https://obsidian.md/blog/goodbye-legacy-editor/)). Licat's June 2022 guide covers the CM6 v0.19 to v6.0 API move for plugins. ([Obsidian CM6 migration guide](https://obsidian.md/blog/codemirror-6-migration-guide))
- Obsidian's help describes Live Preview as showing formatted text inline while hiding most Markdown syntax; syntax is revealed by moving the cursor into it. ([Obsidian Help: Views and editing mode](https://obsidian.md/help/edit-and-read))
- Known limit, cursor jumps and line shifts: users report that when Live Preview toggles syntax on and off, lines shift and the cursor jumps, making continuous typing hard; the forum workaround is Source mode. ([Obsidian Forum: hide markdown syntax in Live Preview](https://forum.obsidian.md/t/to-hide-markdown-syntax-in-live-preview-so-it-doesn-t-show-formatting-markers/109155)). Related feature requests: reveal syntax only on modifier+click ([forum](https://forum.obsidian.md/t/reveal-syntax-in-live-preview-mode-with-key-click/75734)), fully WYSIWYG mode ([forum, page 9](https://forum.obsidian.md/t/fully-visual-editor-mode-wysiwyg-wyswyg/41517?page=9)), disabling the heading "#" reveal animation ([forum](https://forum.obsidian.md/t/how-to-disable-the-animation-when-move-the-cursor-to-topic/78101)).
- Known limit, selection/cursor positions at hidden boundaries: snippet tabstops inside `**` land past the delimiters in Live Preview ([motions issue #198](https://github.com/saberzero1/motions/issues/198)); a track-changes plugin reports the line "suddenly gets much longer and wraps" when the cursor touches a change ([obsidian-track-changes #62](https://github.com/philphilphil/obsidian-track-changes/issues/62)).
- Known limit, embeds/widgets: `![[...]]` embeds are replaced by widgets in Live Preview with no built-in setting to keep the source visible. ([forum](https://forum.obsidian.md/t/how-can-i-stop-embeds-from-being-hidden-in-live-preview/111709))
- Marijn Haverbeke (2020-05-02) on WYSIWYG markdown inside CodeMirror: "Different line heights should not be a problem", but "You'll have to do a lot of custom scripting to apply styles to your elements and expand/collapse them at the right moment" and "something like tables is probably not going to work". Asked whether ProseMirror would be better than hacking CodeMirror (2020-05-03): "Probably. It'll definitely involve less fighting against the library." ([discuss.codemirror.net #2403](https://discuss.codemirror.net/t/implementing-wysiwyg-markdown-editor-in-codemirror/2403)). Note: this predates CM6's mature decoration/widget API and Obsidian's shipping proof; flag as older.
- In the same thread, the HyperMD (CM5) approach was described as "basically a WYSIWYG editor in CodeMirror", and its tables "will not be expanded back to Markdown when edited, but rather created after the header has been entered." ([same thread](https://discuss.codemirror.net/t/implementing-wysiwyg-markdown-editor-in-codemirror/2403))
- SilverBullet: TypeScript client built on CodeMirror 6 (Preact for extra UI). Live preview hides formatting codes; Alt/Option-click reveals underlying syntax. ([SilverBullet README](https://github.com/silverbulletmd/silverbullet/blob/main/README.md)). A third-party code summary says tables render as a TableViewWidget only when the cursor is outside the table range, and Lua widgets are cached (WidgetCache) to prevent layout shift. ([DeepWiki summary](https://deepwiki.com/silverbulletmd/silverbullet/2.3-docker-deployment), unverified against source)
- Zettlr: a discussion says Zettlr lacked Obsidian-style live preview; a maintainer-side comment says the goal is "not a fully WYSIWYG" but a lightly pre-rendered editing style. ([Zettlr discussion #2719](https://github.com/Zettlr/Zettlr/discussions/2719))

### Inferences
- Two mitigations recur: reveal only on explicit gesture (SilverBullet Alt-click, Obsidian request) and render complex blocks (tables, embeds) as whole-block widgets swapped for raw source when the cursor enters. The SilverBullet table approach is the source-first answer to Marijn's "tables probably won't work": do not edit the rendered table in place, swap to source.
- Cursor-jump complaints are inherent to "reveal on touch" when revealed text changes line width or wraps. Reducing it means keeping revealed markers zero-width-ish (dimmed but always present) or revealing only the touched token rather than the whole line.

### Gaps
- No primary Obsidian developer statement found on why Live Preview stays source-based. The rationale is inferred from product behavior and third-party re-implementations.
- HyperMD's current status and Ink (ink-mde) internals were not checked this session.
- No source found on IME/mobile behavior specifically for live-preview decorations (e.g., Android Gboard composition across replace decorations).

## 2. Document-model / WYSIWYG editors that serialize to markdown

### Takeaway
These editors parse markdown into a tree (ProseMirror nodes, Lexical nodes, Muya blocks, mdast) and serialize back on save. Round-trip is lossy by design: no tested serializer was byte-identical on any real file in a 2026 benchmark. Losses cluster around list markers and numbering, table padding, hard-break style, line endings, BOM, frontmatter, reference-style links/images, raw HTML and unknown syntax. Undo runs on the tree's transaction history, not on text.

### Cited Findings
- Benchmark (Node 26, default configs, 6-file corpus, no-op load+save): changed lines ranged remark 11.2-88.7%, prosemirror-markdown 7.1-100%, Milkdown 11.2-88.7%, Tiptap 10.2-100%. Byte-identical files: 0/6 for every serializer; CM6 naive save 4/6 (it normalized CRLF to LF); CM6 with patch-on-save 6/6. ([markdown-roundtrip-benchmark](https://github.com/Katta041/markdown-roundtrip-benchmark)). Caveat: the repo promotes its own patch-on-save approach, author identity unknown, run date not stated; treat numbers as indicative.
- Benchmark per-engine losses: all serializers renumbered `1. 1. 1.` lists and changed `+`/`-` markers. remark kept frontmatter, footnotes, `<details>`, HTML comments, but escaped GitHub alerts and lost BOM/final newline. prosemirror-markdown default schema has no table node, so tables became a paragraph of pipes; it escaped footnotes and task checkboxes and broke frontmatter and `$$` math. Milkdown 7.22 dropped a reference-style image (null-title error) and turned the opening `---` of frontmatter into `***`. Tiptap 3.31 replaced images with alt text, removed `<details>`, `<dl>`, HTML comments, `<kbd>`, `<mark>`, `<sup>`, turned frontmatter into a `## title:` heading and double-escaped `&nbsp;`. ([same benchmark](https://github.com/Katta041/markdown-roundtrip-benchmark))
- prosemirror-markdown: schema "corresponds to the document schema used by CommonMark" (doc, paragraph, blockquote, horizontal_rule, heading, code_block, ordered/bullet list, list_item, text, image, hard_break; marks em, strong, link, code). Parser uses markdown-it, default handles CommonMark "without inline HTML". README makes no losslessness claim. Repo now archived/moved. ([prosemirror-markdown](https://github.com/ProseMirror/prosemirror-markdown))
- Milkdown: PR #2560 added a list marker attribute so `-`/`+` survive; before it, every bullet list serialized as `*`. ([Milkdown PR #2560](https://github.com/Milkdown/milkdown/pull/2560))
- Tiptap `@tiptap/markdown`: edge whitespace inside marks broke formatting on reload (fixed PR #8800, v3 backport #8804) ([PR #8800](https://github.com/ueberdosis/tiptap/pull/8800)); "Hi. there" parsed as an ordered list with the word deleted, lists starting at 0 renumbered ([issue #8395](https://github.com/ueberdosis/tiptap/issues/8395)); phantom empty paragraphs inside list items causing indentation drift ([PR #8356](https://github.com/ueberdosis/tiptap/pull/8356)); escaped `\#` and `1\.` lose their backslash on reopen ([tui-milkdown-vscode #100](https://github.com/hoangvantuan/tui-milkdown-vscode/issues/100)).
- Lexical: markdown import/export is driven by "transformers"; `shouldPreserveNewLines` option exists because line breaks were dropped on import ([lexical-markdown docs](https://lexical.dev/docs/packages/lexical-markdown); [issue #6138](https://github.com/facebook/lexical/issues/6138)). Code blocks convert even with an empty transformer list (0.12.5) ([issue #5424](https://github.com/facebook/lexical/issues/5424)). The newer `@lexical/mdast` package is documented as lossy for tables: cell block content exported as line-separated text ([Lexical mdast docs](https://lexical.dev/docs/serialization/markdown-mdast)).
- Mark Text (Muya): stores an internal block structure, so open and save re-serialize; Muya's `setMarkdown()` fires a change event with re-serialized content, causing a false "unsaved" state, silent reformatting, git diff pollution, and cursor/viewport jumps from shifted offsets. Constructs altered: forced blank lines after headings/lists/code, tight lists turned loose, duplicated code fences, list style, ordered numbering, setext headings, footnote position, table cell styling. Issue opened 2026-07-30 (v0.17.1 and 0.19.1), closed as duplicate of #2189; workaround PRs #4075/#4146 judged band-aids; proposed real fix is non-destructive parsing that preserves source until explicit "Format Document". ([marktext #5043](https://github.com/marktext/marktext/issues/5043); [#2189](https://github.com/marktext/marktext/issues/2189); [#4233](https://github.com/marktext/marktext/issues/4233))
- A Typora-compatible project lists the same class of save-time change (list markers, blank lines, escaping, table alignment) and adopts a byte-identical round-trip test. ([makora #40](https://github.com/shepelt/makora/issues/40))
- Marijn (2020) recommended ProseMirror over CodeMirror for a true WYSIWYG markdown editor because of less fighting the library; one participant cited NodeViews for math and code blocks. ([discuss.codemirror.net #2403](https://discuss.codemirror.net/t/implementing-wysiwyg-markdown-editor-in-codemirror/2403))

### Inferences
- Tree editors fit a "markdown is an export format" product. For "the file on disk is the truth, edited also by git and other tools", every no-op open risks a diff, and every unknown construct (custom syntax, HTML blocks, `<details>`) depends on the schema having a node for it.
- The only mitigation seen at scale is patch-on-save (diff the tree's output and write only changed regions) or non-destructive parsing. Both are reimplementations of what a source editor gets for free.
- Undo in ProseMirror/Lexical/Muya operates on tree steps, so a single "undo" may revert a structural transform (e.g., list toggle) rather than characters; I found no source quantifying user-visible differences.

### Gaps
- Typora internals (proprietary) and Bear's Panda editor were not documented in any primary source found. No evidence found either way of Typora reformatting on save.
- Undo implementation details per editor (prosemirror-history step mapping, Lexical history plugin) were not fetched this session.
- Performance on large documents for tree editors: only the benchmark mentions 1/5/20 MB timings, and the fetch did not return those numbers.

## 3. Block editors (Notion, Logseq, Outline, AFFiNE/BlockSuite, Anytype)

### Takeaway
Block editors store a tree or graph of blocks with IDs and properties, usually in a database or CRDT. Markdown is an import/export adapter that the vendors themselves describe as lossy. Toggles become `<details>` HTML or lose their collapsible wrapper; rich tables become CSV or flattened text. Logseq, the most prominent file-backed block editor, moved to a SQLite database version because the file model could not deliver reliable sync, undo, IDs and performance.

### Cited Findings
- Logseq (tienson, 2024-04-29): real-time collaboration on Markdown files is "extremely challenging"; listed problems: data loss with Logseq sync across multiple clients, poor performance with large graphs, creating a block rewrites the whole file, renames rewrite every referencing file, unreliable undo, file-based structured data "lacking features like persistent IDs, timestamps, and more"; it is "unacceptable that Logseq still loses data." "Exporting to markdown will be improved a lot with the database version." ([Logseq forum announcement](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744))
- Logseq status 2026 (secondary sources, dates disagree): DB version stores the graph in SQLite, still labelled beta (2.0.x); it can write a markdown copy but editing that copy does not change the graph; OG file version remains for markdown users; DB importer is not fully lossless. ([listlis](https://listlis.com/blog/logseq-og-vs-database/); [logseq.org guide](https://www.logseq.org/guide/logseq-db/); [Kompozy](https://kompozy.io/news/logseq-2-0-db-version-beta)). Flag: one source dates the split 2026-04-24, another the first public DB beta 2026-07-13.
- BlockSuite (AFFiNE): adapters convert a Snapshot to Markdown/HTML/plain text and "can lose data" because the target format may not support every structure, unlike transformers (lossless snapshot). `MarkdownAdapter` exposes `fromBlock`/`toBlock`. ([BlockSuite transformer and adapter guide](https://docs.affine.pro/blocksuite-wip/store/transformer-and-adapter)). Block props stored in a Yjs Y.Map by default. ([BlockSuite reactive guide](https://docs.affine.pro/blocksuite-wip/store/block-reactive)). An AFFiNE issue notes Yjs-to-markdown exists but not markdown-to-Yjs for its MCP tooling. ([AFFiNE #14161](https://github.com/toeverything/AFFiNE/issues/14161))
- Notion export: callouts export as HTML because Markdown has no equivalent ([Notion help: Export your content](https://www.notion.com/help/export-your-content)); databases export as CSV plus one markdown file per row; toggles export as `<details>/<summary>` HTML that many renderers do not support, or lose the collapsible wrapper; complex table cells flatten; colors and synced-block links are lost ([unmarkdown blog](https://unmarkdown.com/blog/notion-export-broken); [OpenKnowledge migration guide](https://open-knowledge-docs.preview.inkeep.com/docs/migrate/notion)). Secondary sources except the help page.
- Notion has a separate "Notion-flavored Markdown" format in its developer docs, distinct from UI export. ([Notion developers](https://developers.notion.com/guides/data-apis/notion-flavored-markdown.md))

### Inferences
- Block editors solve toggles and tables by making them first-class nodes, then pay at the markdown boundary. A markdown-first app that wants toggles must pick a textual encoding (HTML `<details>`, a custom fence, or indentation-based list folding) and accept that other tools render it differently.
- Logseq's list of file-model pains maps directly onto risks for a files-first app with sync: concurrent writers, whole-file rewrites, and no stable block IDs.

### Gaps
- Outline (ProseMirror + markdown serializer) and Anytype internals were not fetched. Outline publishes `@getoutline/y-prosemirror`, suggesting a Yjs/ProseMirror stack ([npm](https://npmjs.com/package/@getoutline/y-prosemirror)), but its markdown fidelity is undocumented here.

## 4. Cross-family comparison: fidelity, undo, cursor, performance, extensibility, CRDT, accessibility/IME

### Takeaway
Source-first wins on fidelity, git friendliness, and plain-text CRDT simplicity. Tree editors win on true WYSIWYG, structured editing of tables/embeds, and node-level extensibility. Block editors win on structure, IDs and collaboration but abandon markdown as the source of truth.

### Cited Findings
- Fidelity: CM6 save byte-identical on LF files, with CRLF normalized unless line endings are handled; serializers 0/6 byte-identical. ([benchmark](https://github.com/Katta041/markdown-roundtrip-benchmark))
- CRDT: y-codemirror.next binds a plain Y.Text to CM6; y-prosemirror maps a Y.XmlFragment to ProseMirror state, with marks via Y.Text rich-text attributes. ([Yjs editor bindings](https://docs.yjs.dev/ecosystem/editor-bindings); [y-codemirror.next](https://github.com/yjs/y-codemirror.next); [y-prosemirror](https://github.com/yjs/y-prosemirror)). Sharing one doc across editors via markdown is an open question on the Yjs forum, since each rich-text binding creates its own XML types. ([discuss.yjs.dev #1785](https://discuss.yjs.dev/t/about-sync-ing-same-text-with-different-text-editor/1785)). Liveblocks lists CodeMirror via y-codemirror.next. ([Liveblocks text editing](https://liveblocks.io/docs/products/sync/text-editing))
- Block editors on CRDT: BlockSuite stores block props in Yjs ([BlockSuite](https://docs.affine.pro/blocksuite-wip/store/block-reactive)); Logseq cites collaboration as a driver of the DB move ([Logseq forum](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744)).
- Cursor/selection: source-first has reveal-induced jumps ([Obsidian forum](https://forum.obsidian.md/t/to-hide-markdown-syntax-in-live-preview-so-it-doesn-t-show-formatting-markers/109155)); tree editors that re-serialize on open have offset shifts and viewport jumps ([marktext #5043](https://github.com/marktext/marktext/issues/5043)).
- Undo: Logseq calls file-model undo unreliable ([Logseq forum](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744)).

### Inferences
- For a single-user local app with file sync (git), plain-text CRDT is optional; the decisive property is that external edits and git merges operate on the same text the editor holds, which only source-first guarantees.
- Extensibility in CM6 is via extensions (state fields, view plugins, decorations); in ProseMirror via schema nodes and NodeViews. Unknown syntax in CM6 degrades to visible raw text; in a schema editor it is escaped, dropped, or must be modelled.

### Gaps
- No primary source found comparing large-document performance across families (CM6 viewport rendering vs ProseMirror full-DOM). Commonly asserted, not verified this session.
- No source found on screen-reader behavior of replace decorations, or on Android IME composition issues in CM6 live preview vs contenteditable tree editors. This matters for an Android-targeted app and should be tested directly.

## 5. What the authors say

### Takeaway
The clearest primary statements are Marijn's (WYSIWYG markdown fights CodeMirror, tables are hard, ProseMirror suits structured WYSIWYG) and Logseq's tienson (files cannot support reliable sync, undo and IDs). Obsidian has published no design rationale for source-based Live Preview that I could find; Mark Text maintainers and reporters acknowledge Muya's re-serialization as the root of reformatting.

### Cited Findings
- Marijn, 2020: quotes in section 1. ([discuss.codemirror.net #2403](https://discuss.codemirror.net/t/implementing-wysiwyg-markdown-editor-in-codemirror/2403))
- Obsidian, 2023: v0.13 rewrite "more robust and more future-proof"; legacy removed in v1.5. ([Obsidian blog](https://obsidian.md/blog/goodbye-legacy-editor/))
- Logseq, 2024: quotes in section 3. ([Logseq forum](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744))
- Mark Text, 2026: root cause and proposed non-destructive parsing in section 2. ([marktext #5043](https://github.com/marktext/marktext/issues/5043))
- BlockSuite docs: markdown adapters "can lose data". ([BlockSuite guide](https://docs.affine.pro/blocksuite-wip/store/transformer-and-adapter))

### Inferences
- Obsidian's proof-by-shipping (CM6 live preview at large scale since 2021, legacy removed 2023) is stronger evidence than Marijn's 2020 caution, which predates it. But Marijn's table warning still holds: Obsidian, SilverBullet and HyperMD all handle tables as widgets or special cases.

### Gaps
- No Marijn post found specifically on CM6 live-preview markdown after 2021. A secondary source claims he released a new editor ("Wordgard") in 2026; unverified, not included as fact ([dsebastien.net](https://www.dsebastien.net/prosemirror/)).
- No Typora developer statement on fidelity found.

## 6. Best fit for a local-files, markdown-as-truth app, and failure modes of mixing families

### Takeaway
Source-first on CM6 is the family that matches "plain markdown on disk is the source of truth": it is the only one that is byte-faithful by construction, merges cleanly with git and external edits, and maps to a plain-text CRDT if ever needed. What it gives up is true WYSIWYG for 2D structures and some cursor stability. The recognized failure modes come from mixing: editable rendered widgets inside a source editor, and HTML or custom syntax whose rendering differs across tools.

### Cited Findings
- Byte-identical round-trip: only CM6 achieved it (6/6 with line-ending-aware save). ([benchmark](https://github.com/Katta041/markdown-roundtrip-benchmark))
- Tables in a source editor: Marijn says "something like tables is probably not going to work" as in-place WYSIWYG; HyperMD only builds tables from header input and does not expand them back to markdown on edit. ([discuss.codemirror.net #2403](https://discuss.codemirror.net/t/implementing-wysiwyg-markdown-editor-in-codemirror/2403)). SilverBullet renders the table widget only when the cursor is outside the table. ([DeepWiki summary](https://deepwiki.com/silverbulletmd/silverbullet/2.3-docker-deployment), unverified)
- Serializers re-pad tables on every save, so any "edit rendered table then serialize the table" path inherits table-padding diffs. ([benchmark](https://github.com/Katta041/markdown-roundtrip-benchmark))
- Raw HTML `<details>` toggles: Notion exports toggles as `<details>/<summary>` that many markdown renderers do not support ([unmarkdown](https://unmarkdown.com/blog/notion-export-broken)); Tiptap's markdown path removed `<details>` entirely while remark and Milkdown kept it ([benchmark](https://github.com/Katta041/markdown-roundtrip-benchmark)); prosemirror-markdown's default parser has no inline HTML ([prosemirror-markdown](https://github.com/ProseMirror/prosemirror-markdown)).
- Reformat-on-open causes false dirty state, git noise and cursor jumps (Mark Text). ([marktext #5043](https://github.com/marktext/marktext/issues/5043))
- File-backed block structure caused data loss under multi-client sync and whole-file rewrites (Logseq). ([Logseq forum](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744))

### Inferences
- For the target app (CM6, Obsidian-style), the architecture is sound if these rules hold: the CM6 doc string is the only state; widgets render but write back only through minimal text changes to the exact source range (never re-serialize a whole table or file); and save preserves line endings, BOM and the final newline.
- Editable rendered tables inside CM6: the safe pattern is "widget when cursor is outside, raw source when inside" (SilverBullet-style), or a widget whose edits dispatch precise cell-range text changes. Regenerating the whole table markdown from widget state reintroduces the serializer failure modes (padding, alignment, escaping) inside a source editor.
- `<details>` toggles in markdown: the HTML block is opaque to CommonMark, so markdown inside it may not render in other tools unless blank lines separate it, and other editors (Tiptap) may drop it. An app-defined toggle syntax has the same portability issue. Either way, document the choice and keep the raw text authoritative.
- Mixing in a ProseMirror/Milkdown island for one construct (e.g., tables) means two undo histories and two selection models; I found no source documenting this, so it is an inference about risk.

### Gaps
- No primary source found that tests `<details>` inside Obsidian/SilverBullet live preview specifically.
- No source found on accessibility of widget-heavy CM6 documents, or Android IME behavior near replace decorations; both should be tested on device given the Android-only plan.
