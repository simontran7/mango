# Storage backend for a local-file Markdown notes app (Tauri/Rust)

Research date: 2026-12-05. Sources fetched on that date unless noted. Context: the app scans the whole folder into an in-memory index on open and after every move/undo, watches with `notify` and filters its own writes by content hash, saves via temp+rename, rewrites relative links in all notes after a move, keeps history outside the folder (content-addressed objects plus per-note JSONL, at most one version per 10 minutes, max 30), searches with grep-searcher/ignore on every query, and trashes deletes to the OS Trash with undo.

## Indexing: full rescans vs incremental updates, and persisting the index

### Takeaway
Every mature file-backed app keeps a per-file metadata cache plus a derived link graph, updates it per file on change events, and (for Obsidian, SilverBullet, Zettlr) persists it between launches so startup only reconciles changed files. Logseq concluded that files-as-truth was a dead end for its block model and moved to a SQLite-canonical "DB version", which is a warning about how far a file-based index can be pushed, not a reason to abandon files for a plain notes app.

### Cited Findings
- Obsidian's `MetadataCache` exposes `resolvedLinks` (source path mapped to destination paths and link counts) and `unresolvedLinks` (unknown destinations with counts), plus `getFileCache(file)` per file. [Obsidian API: MetadataCache](https://docs.obsidian.md/Reference/TypeScript+API/MetadataCache)
- Obsidian's `changed` event "fires when a file has been indexed and its updated cache is available" and is explicitly "not called when a file is renamed for performance reasons"; rename must be handled via the vault `rename` event. So renames do not trigger re-parsing. [Obsidian API: MetadataCache](https://docs.obsidian.md/Reference/TypeScript+API/MetadataCache)
- Obsidian's `deleted` event provides "a best-effort previous version of the cached metadata", which "could be null in case the file was not successfully cached previously". `resolve` fires per file after link resolution; `resolved` fires once all files are resolved and again after each later modification. Indexing (parse) and resolution (link targets) are separate phases. [Obsidian API: MetadataCache](https://docs.obsidian.md/Reference/TypeScript+API/MetadataCache)
- Obsidian help says the metadata cache is kept in sync with vault files, "but it is possible for the data to get out of sync", and offers a rebuild button under Settings > Files and links. The cache lives in IndexedDB; users report deleting the IndexedDB folder forces a full reindex on next start. [Obsidian help: How Obsidian stores data](https://obsidian.md/help/data-storage); [forum: reindexes entire vault on startup](https://forum.obsidian.md/t/reindexes-entire-vault-every-time-on-obsidian-startup/95724)
- Forum reports show the persisted-index approach has failure modes: large mobile vaults with slow loads because IndexedDB transactions were not flushed, startups stuck at "Loading cache", and a rebuild button that did nothing. [forum: IndexedDB not flushed on mobile](https://forum.obsidian.md/t/unpractical-vault-load-time-for-large-vaults-on-mobile-indexeddb-transactions-are-not-flushed-to-disk/88470/7); [forum: stuck at loading cache](https://forum.obsidian.md/t/starting-obsidian-stalls-at-loading-vault-loading-cache/108457); [forum: stuck index, rebuild inert](https://forum.obsidian.md/t/stuck-index-cache-bases-unaware-of-new-notes-outline-heading-link-suggestions-empty-rebuild-cache-button-inert/108785?page=2)
- A forum report found a ~280 ms renderer stall every ~2 seconds in a large vault caused by `getAllPropertyInfos()`, showing that recomputing aggregates over the whole index on a timer does not scale. [forum: getAllPropertyInfos stall](https://forum.obsidian.md/t/performance-280-ms-renderer-stall-every-2-seconds-in-large-vault-caused-by-getallpropertyinfos/117693)
- Obsidian's Vault API separates `cachedRead` ("Use this if you only want to display the content to the user") from `read` ("Use this if you intend to modify the file content afterwards"), i.e. it keeps a content cache for display reads. [Obsidian API: Vault](https://docs.obsidian.md/Reference/TypeScript+API/Vault)
- SilverBullet: "Objects are stored in your browser's IndexedDB, implemented as a thin abstraction layer on top of API/datastore", objects "are always attached to a particular page", and "When you launch a fresh client for the first time, the object index will be built from scratch" (seconds to minutes depending on space size). Queries go through `index.objects(...)` with wrappers such as `index.pages()` and `index.tasks()`. [SilverBullet: Object Index](https://silverbullet.md/Object%20Index); [SilverBullet: API/index](https://silverbullet.md/API/index)
- Zettlr's file manager sits on a custom file system abstraction layer (FSAL), fully rewritten in 1.7. A forum thread references an `fsal.sqlite` cache file, suggesting a persistent on-disk cache; internals are not documented. [Zettlr docs: Workspaces](https://docs.zettlr.com/en/concepts/workspaces); [Zettlr 1.7 release](https://www.zettlr.com/post/zettlr-170-released); [Zettlr forum: files missing from tree](https://forum.zettlr.com/d/107-solved-files-exist-on-disk-but-not-shown-in-tree)
- Logseq (post by tienson, 2024-04-29) lists the problems with Markdown files as truth: "Creating a new block requires rewriting the entire Markdown file", "Renaming a page updates all files that reference it", weak structured data (no stable IDs or timestamps), "Data loss when using Logseq sync with multiple clients", "Poor performance with large graphs", and "Unreliable undo functionality". [Logseq: Why the database version](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744)
- Both Logseq versions run an in-memory database; in the MD version files are canonical, in the DB version SQLite is canonical with Markdown export. Git merge does not work on the SQL file, so Git users must stay on the file version. [Logseq forum: DB-Markdown bidirectional](https://discuss.logseq.com/t/is-there-still-a-bi-directional-approach-of-db-markdown-or-only-export-to-markdown-remains/26051); [Logseq DB unofficial FAQ](https://logseq.io/page/e87c7359-51f7-44fe-87b3-4a0cd9f2dee3/695feeec-88be-4c5b-8bf2-572513c2f730)
- A third-party Obsidian plugin ("extended metadata cache") persists its indexes in IndexedDB so "subsequent startups load the cached indexes instantly and only reconcile changed files". This is a plugin's design, not Obsidian internals. [obsidian-extended-metadatacache: IndexedDB persistence](https://saberzero1.github.io/obsidian-extended-metadatacache/architecture/indexeddb-persistence)

### Inferences
- The current "rescan everything after every move/undo" is the main scaling hazard. The pattern used elsewhere is: index per file keyed by path, update one entry on create/modify, re-key on rename (no re-parse), drop on delete, and keep a derived backlink map (`target -> {source: count}`) updated from the changed file's outgoing links only.
- Persisting the index (for example a small SQLite file or serialized snapshot in the app data dir keyed by path + mtime + size, or content hash) turns startup into a stat walk plus reparse of changed files. Treat the persisted index as a disposable cache with a version number and a "rebuild index" command, since Obsidian users hit drift and stuck caches.
- Separate "parse" from "resolve links" as Obsidian does, because a new or renamed file can change how other files' links resolve without those files changing.
- Avoid periodic whole-index aggregate recomputation; compute aggregates incrementally or on demand.

### Gaps
- Obsidian does not document the IndexedDB schema or exactly how it reconciles on startup (mtime vs hash). Not found.
- Zettlr FSAL internals (cache keys, invalidation, watcher use) are undocumented outside source; I did not read the source.
- Foam, Dendron and Joplin indexing were not researched in depth within the tool budget. Joplin is a different model (SQLite canonical, files only for sync/export), so it is a weaker analogue.

## File watching: platform behavior, debouncing, rename detection, own-write detection, conflicts

### Takeaway
`notify` events are lossy and platform-specific; treat them as hints that trigger a stat/hash reconcile of the affected path, not as a reliable change log. Use `notify-debouncer-full` for rename stitching and dedup, watch the folder recursively (FSEvents) rather than individual files, and keep a periodic or on-focus reconcile as a backstop.

### Cited Findings
- notify version 9.0.0 (docs.rs). Known problems: NFS and other network mounts "may not emit any events"; WSL2 changes from Windows to `/mnt/c` may not produce inotify events (use `PollWatcher`, default 30 s); `/proc`/`/sys` need `PollWatcher` with `compare_contents`. [notify docs](https://docs.rs/notify/latest/notify/)
- macOS FSEvents: some events are hard to observe for files you do not own; combined stream roots are capped at `floor(soft RLIMIT_NOFILE / 12)` (21 at a soft limit of 256), exceeding it returns `ErrorKind::MaxFilesWatch`; adding paths one at a time rebuilds the stream, so batch with `Watcher::update_paths`; `std::fs::copy` on APFS can emit metadata events on the source path (filter `MODIFY_META`). [notify docs](https://docs.rs/notify/latest/notify/)
- Linux inotify: "Bad File Descriptor" or "No space left on device" usually means the watch limit; recursive watches count every file and folder; raise `fs.inotify.max_user_watches` / `max_user_instances` or use `PollWatcher`. Linux notifications "are not fully reliable for very large trees". [notify docs](https://docs.rs/notify/latest/notify/)
- Editors save differently (truncate vs replace); with inotify, replacing a file can stop notifications for later saves, so watch the parent directory and filter by path. Under inotify and kqueue a watch on a renamed/moved/deleted item usually ends; Windows may emit no event for a directory rename. kqueue keeps one fd per watched item. [notify docs](https://docs.rs/notify/latest/notify/)
- notify-debouncer-full 0.8.0: "Matches `Rename` `From`/`To` events and merges rename chains", updates paths of queued events after renames, emits renames before events that reuse the source path, optionally tracks file system IDs to stitch renames ("macOS FS Events, Windows"), does not emit duplicate creates or `Modify` after `Create`, emits one `Remove` for a deleted directory on inotify, and emits `Remove` for the source if a renamed file is deleted or replaced before delivery. Notify's known problems still apply. [notify-debouncer-full docs](https://docs.rs/notify-debouncer-full/latest/notify_debouncer_full/)
- VS Code's dirty-buffer conflict UX: when saving a file whose disk content changed since load, VS Code fails the save with "The content of the file is newer. Please compare your version with the file contents or overwrite the content of the file with your changes." and offers Compare (diff view) or Overwrite. Theia was reported for silently overwriting in the same scenario. [VS Code issue #52228](https://www.github.com/Microsoft/vscode/issues/52228); [Theia issue #7036](https://www.goodfirstissue.org/eclipse-theia/theia/issues/7036); [Zowe Explorer wiki: File Save Flow](https://github-redirect.dependabot.com/zowe/zowe-explorer-vscode/wiki/File-Save-Flow)
- JetBrains has a documented "File cache conflict" dialog for the same situation (in-memory changes vs external disk changes). [JetBrains: File cache conflict](https://www.jetbrains.com/help/idea/file-cache-conflict.html.md)

### Inferences
- Own-write detection by content hash (current approach) is more robust than mtime or ignore windows, because it survives coalesced events, slow FSEvents delivery, and filesystems with coarse mtime. Keep it, but compare against a per-path "last known disk hash" (what the app last read or wrote) rather than only "last written", so an external change that restores identical content is also a no-op.
- On any event, re-stat and re-hash the path; if the hash equals last known, ignore; if the buffer is clean, reload silently; if the buffer is dirty, do not auto-merge: mark the note as conflicted and offer Compare/Keep mine/Take disk, as VS Code does. Also re-check at save time (hash of disk vs last known) since events can be missed.
- Because events can be dropped (large trees, network folders, sleep/wake), add a reconcile pass on window focus or app resume that stat-walks and diffs against the index.
- Atomic saves by other editors (and the app itself) show up as create/rename/remove sequences; the debouncer's rename stitching plus per-path reconcile covers this. Sync tools (iCloud, Dropbox, Syncthing, git checkout) generate bursts and temp files; ignore known temp patterns (for example Syncthing `.syncthing.*.tmp`, Dropbox/iCloud conflict copies) in the indexer.

### Gaps
- No primary source found on Obsidian's exact behavior when a file open in an editor with unsaved changes is modified externally.
- I did not find primary docs listing iCloud/Dropbox/Syncthing temp-file naming patterns; the patterns named above are from general knowledge and should be verified.
- VS Code's exact conflict check (mtime/etag vs content) is not documented in what I found.

## Atomic saves

### Takeaway
Temp file in the same directory, write, fsync file, rename over target, fsync directory is the standard recipe, but it is not fully crash-safe everywhere and it loses metadata (permissions, xattrs, hardlinks, symlinks) unless handled. `tempfile::NamedTempFile::persist` gives the atomic replace but does no fsync.

### Cited Findings
- `tempfile` 3.27.0: `persist` "will atomically replace" an existing target; "neither the file contents nor the containing directory are synchronized, so the update may not yet have reached the disk when `persist` returns"; "Temporary files cannot be persisted across filesystems"; `persist_noclobber` fails if the target exists and "will generally be atomic on Windows and modern Linux filesystems" but may leave a second hard link after a crash. If the process exits before the destructor runs, the temp file is not deleted. [tempfile NamedTempFile docs](https://docs.rs/tempfile/latest/tempfile/struct.NamedTempFile.html)
- Dan Luu (circa 2015, "Files are hard"): "POSIX says that rename is atomic, but this only applies to normal operation, not to crashes"; the temp+rename approach has poor performance, unclear hardlink handling, and loses metadata unless filesystem-specific ioctls are used; on OS X `fsync` does not flush to disk and needs `fcntl(F_FULLFSYNC)`; the OSDI '14 study found crash-consistency issues "with most of the applications tested" including LevelDB, HDFS, ZooKeeper and git; btrfs exposes more bugs because it reorders directory operations. [Dan Luu: Files are hard](https://danluu.com/file-consistency/)

### Inferences
- Create the temp file in the same directory as the target (same filesystem, and same iCloud/Dropbox container), then `sync_all` the temp file before `persist`, and fsync the parent directory after (on Unix). On macOS consider `F_FULLFSYNC` only if durability across power loss matters; it is slow.
- Copy the original file's permissions onto the temp file before rename; otherwise a 0600 temp file replaces a 0644 note. Extended attributes (macOS tags, quarantine, iCloud metadata) and hardlinks are lost by rename; if a target is a symlink, resolve it and write to the real path, or the symlink gets replaced by a regular file.
- For a notes app, the bigger real risk is losing an edit to a conflicting external change, not power-loss durability; the hash-at-save check above matters more than fsync.
- On Windows, a target opened by another process (antivirus, sync client) can make the replace fail; retry with short backoff and surface an error rather than falling back to a non-atomic overwrite.

### Gaps
- Did not fetch primary sources on Windows `ReplaceFileW` vs `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` semantics, the `atomicwrites` crate, or iCloud placeholder (`.icloud` dataless file) behavior with rename. These need checking.

## Link updating on rename

### Takeaway
Obsidian updates links on rename by consulting its resolved-links graph to find which files link to the renamed file, and rewrites only those. The current "rewrite relative links in all notes" approach should become "look up backlinks in the index, rewrite those files, and also rewrite the moved file's own relative outgoing links".

### Cited Findings
- `FileManager.renameFile`: "Rename or move a file safely, and update all links to it depending on the user's preferences." `Vault.rename`: "Rename or move a file. To ensure links are automatically renamed, use FileManager.renameFile() instead." [Obsidian API: FileManager](https://docs.obsidian.md/Reference/TypeScript+API/FileManager); [Obsidian API: Vault](https://docs.obsidian.md/Reference/TypeScript+API/Vault)
- `resolvedLinks` maps every source file to the files it links to with counts, which is the data a rename needs to find backlinks without scanning. `fileToLinktext` "uses the filename if the name is unique, and the full path if not". [Obsidian API: MetadataCache](https://docs.obsidian.md/Reference/TypeScript+API/MetadataCache)
- The setting is Settings > Files & Links > "Automatically update internal links"; when off, Obsidian prompts instead. Changes made while it was off are not applied retroactively. External `obsidian://` URLs are not rewritten. [Obsidian help: Internal links](https://obsidian.md/help/links); [forum: broken links automation](https://forum.obsidian.md/t/broken-links-how-to-automate-updates-across-the-vault/83283.md)
- Reported edge cases: a plugin author says that after a move "only the links to this file will be automatically updated, and the links to other files in this file will not be updated" (relative links inside the moved file break); image links reportedly are not updated when image files are moved; renaming aliases or headings does not update links to them; users report link updates failing on iOS. [Update relative links plugin](https://community.obsidian.md/plugins/update-relative-links); [Image link updater plugin](https://community.obsidian.md/plugins/image-link-updater); [forum: aliases](https://forum.obsidian.md/t/automatically-update-links-when-aliases-are-renamed/9323.md); [forum: iPad links not updating](https://forum.obsidian.md/t/internal-links-not-updating-after-renaming-files-on-ipad-no-sync-no-plugins/101595)
- Logseq cites "Renaming a page updates all files that reference it" as one cost of files-as-truth. [Logseq: Why the database version](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744)

### Inferences
- Keep a backlink map in the index (including asset references, not only note links). On move: (1) rewrite links in files that point at the moved path, (2) rewrite relative links inside the moved file itself (Obsidian's known gap), (3) handle folder moves as a batch of path changes in one pass. Treat the whole operation as one undo unit.
- Rename-triggered rewrites of other files should go through the same own-write tracking so the watcher does not treat them as external edits, and should check each file's dirty buffer first.
- Renames done outside the app (Finder, git) arrive as watcher events; Obsidian only updates links for renames done inside the app (inferred from the plugin "External rename handler" existing). [External rename handler plugin](https://community.obsidian.md/plugins/external-rename-handler)

### Gaps
- Obsidian's exact rewrite algorithm (regex vs AST, handling of links in code blocks, escaping of spaces as `%20` in Markdown links) is not documented.

## Version history

### Takeaway
Obsidian and VS Code both store full-content snapshots outside the vault/workspace, rate-limited and capped. The app's design (outside the folder, rate-limited, capped, content-addressed) matches the field; the main differences are retention policy (time-based in Obsidian, count-based in VS Code) and merge windows.

### Cited Findings
- Obsidian File recovery: snapshots saved "a minimum of 5 minutes from each other" by default; retained 7 days by default (both configurable); stored in global settings "outside of the vault"; snapshots record the absolute path, so moving the vault can orphan them; device-specific, not synced; only `.md` and `.canvas` restorable; "not a complete backup solution". The page is inconsistent on whether snapshots are full content or only changed files. [Obsidian help: File recovery](https://obsidian.md/help/plugins/file-recovery)
- VS Code Local History (added in 1.66, March 2022): an entry per save, each containing "the full contents of the file"; `workbench.localHistory.maxFileEntries` default 50, `maxFileSize` default 256 KB, `mergeWindow` default 10 s (changes within the window go into the last entry), `exclude` globs; stored in the local user data folder (IndexedDB when no file system, e.g. web). Some entries carry semantic labels such as refactorings. [VS Code 1.66 release notes](https://code.visualstudio.com/updates/v1_66)
- Logseq cites "Unreliable undo functionality" with files as truth. [Logseq: Why the database version](https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744)

### Inferences
- Keying history by absolute path (Obsidian) breaks when the vault or note moves. Key history by a stable note ID or record renames in the per-note log so history follows moves; the app's own move handling is a natural place to do this.
- Content-addressed objects deduplicate identical versions and make pruning safe via reference counting or mark-and-sweep over the logs. Add a size cap (VS Code skips files over 256 KB) so large pasted content does not bloat storage.
- Consider also snapshotting on external change and before destructive operations (bulk link rewrite, restore), labeled like VS Code's semantic entries, so a bad rewrite is recoverable.
- A hybrid policy (keep every snapshot for a day, then thin to one per day up to N days) is a common alternative to a hard count of 30, which can be exhausted in an afternoon at 10-minute spacing.

### Gaps
- Joplin revision service defaults (interval, retention) not fetched; general knowledge suggests a time-based retention setting, but unverified.
- Did not research git-backed history approaches (e.g. Obsidian Git plugin) within budget.

## Search

### Takeaway
Grep-on-every-query is what simple apps and SilverBullet's old basic search did; apps with search as a core feature keep a persistent full-text index (Joplin: SQLite FTS4 with BM25; SilverBullet's recommended Silversearch: MiniSearch). For a Rust backend the two practical options are SQLite FTS5 (one file, transactional with a persisted metadata index) or tantivy (Lucene-like, separate index).

### Cited Findings
- Joplin uses SQLite FTS4; "the content of all the notes is indexed in real time"; results ranked with BM25 (term frequency and proximity); a non-FTS custom mode is used for Chinese, Japanese, Korean and Thai because FTS lacks word boundaries there, and it "can get slow on larger note collections"; prefix wildcard only at word end under FTS. [Joplin help: Search](https://www.joplinapp.org/help/apps/search)
- SilverBullet full-text search is not in core; Silversearch (recommended) and basic-search ("previously built into SilverBullet") are installable libraries. Silversearch is a port of Obsidian's Omnisearch built on MiniSearch, and its author called the old built-in search weak. [SilverBullet: Full Text Search](https://silverbullet.md/Full%20Text%20Search); [SilverBullet community: Silversearch](https://community.silverbullet.md/t/silversearch-fulltext-search-for-silverbullet/2528)
- SQLite FTS5 has been bundled since 3.9.0 (2015-10-14) and is widely used for built-in search in desktop and mobile apps. [SQLite FTS5](https://sqlite.org/fts5.html); [Simon Willison: full-text search tag](https://simonwillison.net/tags/full-text-search/)
- tantivy is an MIT Rust library implementing Lucene-style search with incremental indexing; documents are immutable, so an edit is delete plus reindex. Turso built its FTS on tantivy citing FTS5 "caveats and shortcomings" (vendor view). [tantivy README](https://docs.rs/crate/tantivy/0.18.0/source/README.md); [Turso: Beyond FTS5](https://turso.tech/blog/beyond-fts5)

### Inferences
- On-demand ripgrep-style scanning is fine while the folder fits in the OS page cache and queries are not run per keystroke; grep-searcher over a few thousand small notes is typically tens of milliseconds warm. It degrades with large PDFs or attachments in the walk (the user's memory notes big PDFs in the vault), cold caches on startup, network/cloud folders with dataless placeholders (reading them can trigger downloads), and search-as-you-type.
- Cheap wins before an index: restrict the walk to `.md`, use the in-memory index's file list instead of re-walking, cancel stale queries, and debounce input.
- If adding an index, SQLite FTS5 pairs naturally with persisting the metadata index in the same SQLite file, updated from the same per-file change pipeline. FTS5's default tokenizer has the same CJK limitation Joplin hit; the `trigram` tokenizer is an option.

### Gaps
- No primary benchmark found for the note count or folder size at which on-demand scanning becomes too slow; the numbers above are inference.
- Obsidian's and Zettlr's search internals are not documented in sources found.

## Tauri-specific: commands, state, events, asset protocol, path security

### Takeaway
A `std::sync::Mutex` in managed state is the documented default; the asset protocol scope must be narrowed to the open folder, and every path from the frontend must be validated as inside the folder on the Rust side.

### Cited Findings
- Tauri state guide (updated 2026-11-25): quotes Tokio that "it is ok and often preferred to use the ordinary Mutex from the standard library in asynchronous code"; an async mutex is needed only to hold the lock across `.await`. `Arc` is not needed for managed state; for threads, move a cloned `AppHandle` and call `state()`. A wrong `State` type is not caught at compile time (runtime "state not managed" error), and `Manager::state()` with an unmanaged type panics; use a type alias to avoid double-wrapping. [Tauri: State management](https://v2.tauri.app/develop/state-management/)
- Asset protocol: `convertFileSrc` only builds the URL; access is governed by `app.security.assetProtocol` scope, with deny overriding allow. A broad `/**/*` scope lets any script in the webview read any file the process can read. Runtime-chosen folders need `tauri-plugin-persisted-scope` with `protocol-asset` to persist. On Windows, WebView2 serves assets from `https://asset.localhost`, so always use `convertFileSrc`. [Tauri: Asset protocol scope](https://v2.tauri.app/security/asset-protocol/); [Snyk: Tauri footguns](https://snyk.io/articles/5-common-security-misconfigurations)
- A path traversal bug in the asset protocol was fixed in March 2022 (commit 34a402f, PR #3774); tauri 2.11.0 validates with `SafePathBuf` then `scope.is_allowed`, returning 403 otherwise. [Tauri commit 34a402f](https://www.github.com/tauri-apps/tauri/commit/34a402f9b559af377b276d73b800e5e8b7dacbb1); [tauri 2.11.0 protocol/asset.rs](https://docs.rs/crate/tauri/2.11.0/source/src/protocol/asset.rs)

### Inferences
- Do not hold the state mutex during file I/O, ripgrep walks, or link rewrites; clone what is needed, release, do I/O, then re-lock to apply results. Long operations (search, rescans) belong in `spawn_blocking` with results sent back, and stale searches should be cancellable.
- The watcher thread and commands both mutate the index; an actor (a single task owning the index, fed by a channel from commands and the debouncer) avoids lock-ordering bugs and gives a natural place to serialize own-write bookkeeping. A Mutex is fine if critical sections stay short.
- Push index and external-change updates to the frontend with Tauri events (per-path diffs, not full trees) instead of having the frontend re-fetch the whole index.
- Commands should take vault-relative paths, join them onto the root, canonicalize, and reject anything not under the canonical root (handles `..`, absolute paths, and symlinks pointing outside). Set the asset scope to the open folder at runtime and revoke it on folder close.

### Gaps
- Did not fetch Tauri's event/channel docs (`Emitter::emit`, `tauri::ipc::Channel`) for streaming search results; worth checking for large result sets.
