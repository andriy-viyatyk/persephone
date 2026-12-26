# 04 Renderer core

## Summary

**Verdict: Good for documents, Mixed at the edges. Clearly better than the first round.**

All High bugs of the first round are gone, and they are gone by design, not by patches. I walked the stories of the brief
through the new code. Typing during a save, an external change (clean, dirty, or during a save), restart with a draft,
an old-form draft, lock, unlock and change password, a failed save, a move to another window, quit, and navigation with
edits all end correctly.

What is good:

- `SourceSync` + `document-state.ts`: one queue per document, no dialog in the queue, and one rule for "is this still
  current". It is dense (505 lines) but has one job, and its comments say why.
- `EditorDraftStore`: small, correct, one answer to "where is unsaved text stored".
- `WatchedDataFile` and `durable-file.ts`: read, merge pending changes, write. The unreadable-file rule holds everywhere I
  looked.
- `PageLeave` (67 lines) and `PageTransfer`: the hand-over rules have one owner each and can be read alone.
- i18n code, state primitives, traits, scheduling: nothing to report.

The three biggest problems:

1. **After Save As, Back opens the old file under the new name, and the next Ctrl+S overwrites the old file** (B1). The
   source of a document is still stored in three places, and only two are kept in step (CORE2-1).
2. **An archive entry is still not saved safely.** Two entries saved close together lose one edit, on disk and in the tab
   (B2, reproduced with JSZip). The archive is modelled as a transform, so the per-archive queue is bypassed (CORE2-2).
3. **A file that cannot be read opens as an empty page without a word** (B4), and there is no Retry.

## Coverage

- **Read in full:** `editors/content-host/*`, `editor-factory.ts`, `restore-failed/`, `base/TextHostEditorModel`,
  `host-transfer`, `content-host-slot`, `editor-switch`, `editor-switch-strategies`; all of `api/pages/` (`IPageHost` and
  `SecondaryViewsModel` only skimmed); `api/`: `app`, `app-startup`, `fs`, `data-files`, `data-file-report`,
  `watched-data-file`, `editor-cache`, `editor-draft-store`, `archive-service`, `file-watcher`, `path-watch`, `recent`,
  `git`, `library-service`, `copy-files`, `node-fetch`, `proxy-tunnel`, `proc`, `languages`, `creatable-items`,
  `autoload-service`, `clipboard`, `clipboard-history`, `ui-preferences`, `ts-project-*`; `api/settings/*`, `api/setup/*`
  except the language definitions, `api/events/*`, `api/internal/*`, `api/window/*` except `window-screen`,
  `api/theme/custom-theme-storage`, `themes`, `theme-service`, `theme-edit`, `api/mneme/mneme-connection`,
  `mneme-client`; `content/`: pipe, all providers, both transformers, resolvers, parsers, open handler, open actions,
  `rebuild-pipe`, `source-watch`, `link-utils`, `link-payload`, `scheme-registry`, `pipe-resource-server`, and the file,
  archive and Mneme trees, `TransferRun`, `copy-pipe-content`; `core/state/*`, `core/traits/*`, `core/utils/*` except
  `monaco-languages` and `image-raster`; `i18n/*`; `shared/i18n/` main files; `durable-file`, `serial-queue`,
  `disposable-store`, `http-redirect`, `link-data`, `utils`.
- **Skimmed or read in part:** `EditorModel`, `registry.ts`, `ProxyTreeProvider`, `builtin-schemes`, `renderer.ts`,
  `core-bootstrap`, `app-service-registry`, `mneme-status`, `window-recording`, `shared/persistence.ts`.
- **Not opened:** `window-screen.ts`, `theme-preview-colors`, `default-themes`, the Monaco language definitions, `TreeTransfer`,
  `board-tree-watches`, `accepted-tree-provider-tracker`, `RateMeter`, `shared/i18n/` audit, pseudo and hash helpers, and
  most `shared/` files that belong to other areas (channels, capabilities, board, catalog).
- **Callers read outside the area:** `main/windows/window-close.ts`, `open-windows.ts` (part), `path-watch-service.ts`
  (part), `mneme/src/mcp/server.rs` (part), `rehypeMarkdownOverrides.ts`, `markdown-nav.ts`, `monaco-project-intellisense.ts`,
  the `documents` UI tests, and the JSZip, iconv and MCP client libraries.
- Nothing was run in the app. B2 and the codec step of B3 were checked with a small Node script.

## Fixes of the first round

CORE-B1, B2, B3, B4, B5, B6, B7, B8, B11, B12, B13, B14, B15, B16, B17, B18, B19, B20, B21, NAV-B1 and NAV-B2 hold: I
followed the new code for each and found no remaining path.

| Old id | Verdict | Note |
|---|---|---|
| CORE-B9 | Holds for navigation | `PageLeave` is correct. The same gap in the "rebuild" and folder editor switches is known (backlog, "Follow-ups from EPIC-263"). |
| CORE-B10 | Partly | `canEncode` asks before characters are lost, but it answers "yes" for UTF-8. A file that was *read* with loss is not noticed: B3. |
| Small item "ZIP queue bypass" | Open | Never fixed, and its effect is worse than noted: B2. |

Known and not repeated here (backlog): a reload decodes with the remembered encoding; a crash while a ZIP is written damages
all entries; quitting after a failed draft write; a case-only tab rename is refused; the Log view loses the last 300 ms on a
move.

## Bugs

### CORE2-B1: After Save As, Back shows the old file under the new name, and Save overwrites the old file
- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older (page history, EPIC-178)
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:130-135`; `src/renderer/api/pages/PageHistory.ts:79-90,149-158`;
  `src/renderer/content/rebuild-pipe.ts:90`; `src/renderer/editors/editor-factory.ts:126-133`; for renames
  `src/renderer/content/source-watch.ts:39-48`
- **Trigger -> result:** Open `a.txt` from the Explorer. Save As `b.txt`, because `a.txt` must stay as it is. Click another
  file in the Explorer (same tab), then press Back. The tab says `b.txt` but shows the text of `a.txt`. Edit and press
  Ctrl+S: the edit is written into `a.txt`, without a question. The tab still says `b.txt`, and `b.txt` never gets the edit.
- **Why it happens:** opening a file stores its link, with a `pipeDescriptor` for `a.txt`, in `state.sourceLink`
  (`open-request.ts:35-37,56-67`). Save As sets the new pipe, `filePath` and `title`, but not `sourceLink`. When the page
  leaves the editor, `PageHistory.capture` stores `filePath: b.txt` together with that old link. Back calls
  `pipeFromPersistedSource(entry.sourceLink, entry.filePath)`, which prefers `sourceLink.pipeDescriptor`, and passes the
  `a.txt` pipe with the path `b.txt`. `SourceSync` then compares with `a.txt`, finds no conflict, and writes there.
  Rename has the milder form: `movedSource` updates `url` and `filePath` of the link but not its `pipeDescriptor` and
  `href`. Back after a rename reads the old path and shows an empty page marked as deleted.
  `doc/architecture/content-pipeline.md:204` says that `sourceLink` "does not affect page content or I/O". That is not true.
- **Fix:** now: Save As drops `sourceLink` (or replaces it with one built from the new pipe), and `movedSource` rewrites
  `href` and `pipeDescriptor` from the new pipe. As a guard, `replay` ignores a `pipeDescriptor` whose logical path is not
  `entry.filePath`; this also protects entries already stored in sessions. Cause: CORE2-1.

### CORE2-B2: Saving two entries of one archive close together loses one edit, also from the open tab
- **Severity:** Medium (needs two saves within one archive rewrite, but text is lost)
  - **Status:** CONFIRMED (JSZip step reproduced: with 20 MB in the archive each save takes 3.4 s, and the first edit is gone)
  - **Origin:** older; the task document of US-2460 noted "one write can drop the other", the backlog does not have it
- **Where:** `src/renderer/content/transformers/ArchiveTransformer.ts:39-52`; `src/renderer/content/ContentPipe.ts:185-229`;
  `src/renderer/content/providers/FileProvider.ts:41-50`; compare `src/renderer/api/archive-service.ts:232-239`
- **Trigger -> result:** Edit `a.xml` and `b.xml` of one `.docx` or `.zip` in two tabs. Ctrl+S in the first, switch tab,
  Ctrl+S in the second before the first save ends. Both tabs show "saved". The archive has only the second edit. About
  300 ms later the first tab reloads the archive's old entry, so its edit disappears from the editor too. A script that
  saves two entries with `Promise.all`, or `app.fs.write("x.zip!…")` during a save, does the same.
- **Why it happens:** each save reads the whole archive, builds a new one and writes it. `SourceSync.queue` is per document.
  `archiveService` has a queue per archive, but `ArchiveTransformer.write` does not use it. After the second write the
  first tab sees a new stamp and has no edits (`accept` ran), so `handleSourceChanged` applies the old entry and clears the
  draft.
- **Fix:** read, rebuild and write inside `archiveService`'s queue (CORE2-2). Normalize the queue key: `enqueue` uses the raw
  path, so `C:\x.zip` and `c:/x.zip` are two queues today.

### CORE2-B3: Editing a large file that is not UTF-8 destroys every non-ASCII character in it
- **Severity:** Medium (large files only, but the loss covers the whole file and cannot be undone)
  - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/core/utils/text-encoding.ts:107-110,202-204`; `src/renderer/editors/content-host/SourceSync.ts:309-313`
- **Trigger -> result:** Open a 25 MB log, CSV or SQL dump in Windows-1251 or 1252. Change one line and save. Every Cyrillic
  or accented letter of the file is now `EF BF BD` (`�`) on disk. The user sees `�` in the text before saving, but in a
  mostly English file it is easy to miss. A file below the limit that grows past it is hit as well: from 20 MB on, the known
  encoding (`sourceEncoding`) is ignored too.
- **Why it happens:** above 20 MB `decodeBuffer` returns `buffer.toString("utf-8")` before it looks at the `encoding`
  argument, and never checks for replacement characters. On save, `canEncode` returns `true` for any UTF-8 encoding, so the
  "characters are lost" question of CORE-B10 does not run.
- **Fix:** for large buffers honor the given encoding first; else decode strictly as UTF-8, and on failure detect on a sample
  (the first and last megabyte). Keep one flag "this text does not reproduce its bytes" from the read, and let the existing
  encoding question use it before a save (CORE2-4).

### CORE2-B4: A file that cannot be read opens as an empty page, with no message and no Retry
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:305-317`; `src/renderer/content/source-recovery.ts:10`;
  `src/renderer/api/pages/PagesLifecycleModel.ts:354-366`; `src/renderer/content/providers/FileProvider.ts:60-71,82-84`
- **Trigger -> result:** Open a file that another program holds exclusively, one without read permission, or a log over about
  512 MB (Node cannot make the string). A normal, unmodified, *empty* page opens. Nothing says that reading failed. An agent
  that reads `page.content` gets `""`. A save is refused with a question, so the file itself is safe.
  Second case: a mapped drive or VPN share is not ready when Persephone restores its tabs. Those tabs are empty and struck
  through, and they stay so when the drive appears. Clicking the file again only shows the same empty tab.
- **Why it happens:** the comment in `readSource` says "the error is reported by `source`", but `reportProviderError` reports
  only missing board providers. Everything else is swallowed, `restore()` succeeds, and `PageRestore` (which has an error
  view with Retry) never sees a failure. For the second case, main refuses to watch a missing file whose folder is missing
  too (`path-watch-service.ts:687-688`). `FileProvider.watch` ignores an `ended` that arrives before the first batch. So
  nothing reads again, and `openFile` returns the existing page without checking that it ever loaded.
- **Fix:** CORE2-3. At least: let the first load reject for every error except "missing", so the existing error view with
  Retry appears; and when `openFile` finds a page whose source was never read, load it again.

### CORE2-B5: Renaming an archive entry from its tab leaves the tab pointing at a path that does not exist
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:161-187`; `src/renderer/content/source-watch.ts:38,51`;
  `src/renderer/content/ContentPipe.ts:40-46`
- **Trigger -> result:** Open `x.zip!old.txt`, right-click the tab, Rename, `new.txt`. The entry is renamed in the archive. The
  tab is now named `new.txt!old.txt` and its path is `x.zip!new.txt!old.txt`. The document became read-only: Ctrl+S opens
  Save As. After a restart the page is empty.
- **Why it happens:** `renameFile` passes the *logical* path (`x.zip!new.txt`) to `applyRenamedPath`, which expects the path of
  the *source file* (`x.zip`), as the watcher gives it. `movedSource` appends the old entry name to it.
- **Fix:** in `renameFile`, build the pipe for the new logical path (`resolveUrlToPipeDescriptor(newPath)`), keep the `decrypt`
  stage and the encoding, and hand it over. The unused `movedPipe` parameter of `applyRenamedPath` was made for this and has
  no caller today.

### CORE2-B6: `file://` links to a network share do not open: every relative link in Markdown on a share is dead
- **Severity:** Medium   - **Status:** CONFIRMED (URL step checked with Node)   - **Origin:** older
- **Where:** `src/renderer/content/link-utils.ts:21-30,54-59`; `src/renderer/content/parsers.ts:17-26`; the links come from
  `src/renderer/core/utils/path-utils.ts:57-60`
- **Trigger -> result:** Open `\\server\share\docs\index.md` in Preview and click a relative link. The result is a warning
  "invalid file path" for `server/share/docs/page.md`. "Open in New Tab" and a pasted `file://server/...` URL do the same.
- **Why it happens:** `pathToFileURL` turns the UNC path into `file://server/share/...`. `normalizeFileUrl` cuts `file://` off by
  hand and returns `server/share/...`, which is not a plausible path. Main uses `fileURLToPath` for the same job
  (`launch-operand.ts:8`).
- **Fix:** use `url.fileURLToPath` in `normalizeFileUrl` (fall back to today's code for the odd forms such as
  `file://C:/...`), so both directions use the same Node pair.

### CORE2-B7: Text that never pauses is never written to its draft
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/api/editor-draft-store.ts:68-72,142-149`; `src/renderer/api/pages/PagesPersistenceModel.ts:137`;
  `src/shared/utils.ts:55-88`
- **Trigger -> result:** An agent or script appends to a Log view or text page more often than every 0.5 s for minutes. If the
  app then crashes or the power fails, everything since the start of the stream is gone, not only the last second. Fast
  typing has the same limit, but people pause.
- **Why it happens:** both timers (1000 ms for the draft, 500 ms for the window state) start again at each change and have no
  maximum wait.
- **Fix:** a maximum wait of about 10 s in `schedule()`: arm the timer for `min(delay, firstDirtyAt + max - now)`.
- **Related, for area 01:** no code in `src/main` handles `query-session-end` or `session-end`, and Electron does not emit
  `before-quit` when Windows shuts down. So a Windows shutdown skips the save handshake. Text is safe up to the last draft
  (about 1 s); a running archive write is cut off.

### CORE2-B8: One large file stops the loading of a whole TypeScript project
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older (2026-12-11)
- **Where:** `src/renderer/api/ts-project-files.ts:92-100,106-110`
- **Trigger -> result:** A project with `resolveJsonModule` has one JSON file over 512 KB, or one generated `.d.ts` over 1 MB.
  All files that come after it in folder order are not registered, so imports from them have no types. The message says the
  project is too big, although it is small.
- **Why it happens:** the per-file size limit sets the same `truncated` flag as the total limits, and every later call returns
  when that flag is set. The constant's comment says "largest source file loaded", so skipping was meant.
- **Fix:** skip the file, remember it in a separate `skipped` list, and stop only at the count and total-size limits.

### CORE2-B9: A pasted cURL command with an option that takes a value opens the wrong address
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/core/utils/curl-parser.ts:59-92`
- **Trigger -> result:** `curl -u user:pass https://host/x` or `curl -o out.json https://host/x`: the parser takes `user:pass`
  or `out.json` as the URL. With several `-d` options only the last is sent; curl joins them with `&`.
- **Why it happens:** an unknown option is skipped, but its value is not, and the first free token becomes the URL.
- **Fix:** a small list of curl options that take a value; prefer a token that looks like a URL; join `-d` values with `&`; map
  `-u` to a Basic `Authorization` header.

## Refactorings

### CORE2-1: One place that changes the source of a text document
- **Priority:** P1   - **Effort:** S
- **Where:** `TextFileIOModel.ts:60-69,116-139,177-212`; `source-watch.ts:33-56`; `open-request.ts:56-67`; `PageHistory.ts:79-90,149`
- **Problem:** "Where does this document come from" is stored as the pipe, `state.filePath`, and `sourceLink` (which itself
  holds `href`, `url`, `filePath` and `pipeDescriptor`). Save As, the tab rename, the watcher move and the open flow each
  update a different part. B1 and B5 are both results of this. `applyRenamedPath` also spells the link update a second time
  (`:193-203`) for a case that has no caller.
- **Refactor:** `TextFileIOModel.setSource({ pipe, link? })`: the only writer of pipe, `filePath`, `title` and `sourceLink` after
  construction. `filePath` is always `pipe.logicalPath`; without a new link the old one is rebased on the new pipe (page
  origin fields such as `sourceId` and `title` stay, `href`, `url` and `pipeDescriptor` follow the pipe). Save As, rename
  and move call it. `PageHistory` then stores the pipe descriptor of the document, not that of the link. `ImageEditor` uses
  the same rebase function through `movedSource`. Delete the `movedPipe` parameter and the dead branch.
- **Payoff:** B1 and B5 go away and cannot come back with the next source change. Correct `content-pipeline.md:204`.
- **Risk / contracts:** `sourceLink.sourceId` decides panel survival (Archive, Links, Git Tree): keep it. Old history entries
  keep a wrong descriptor, so the guard in B1's fix stays.

### CORE2-2: An archive entry is a source, not a transform
- **Priority:** P2   - **Effort:** M
- **Where:** `transformers/ArchiveTransformer.ts`, `ContentPipe.ts:40-46,185-255`, `archive-service.ts`, `link-utils.ts:168-174`,
  `TextFileIOModel.ts:46-53`
- **Problem:** `ArchiveTransformer.read()` ignores its input and reads the archive again by path, so every read loads the
  archive twice. `write()` repeats `archiveService.writeFile` outside its queue. The path is stored twice (provider and
  transformer), which needs `cloneForMovedSource`, `logicalPathFor` and a special case in `ContentPipe`. The lazy, memoized
  `readOriginal` machinery (45 lines) has one user: this class.
- **Refactor:** `ArchiveEntryProvider(archivePath, entryPath)`, type `archive-entry`: `readBinary` and `writeBinary` call
  `archiveService` (one queue per archive, normalized key); `stat` and `watch` are those of the archive file.
  `archiveService` gets one private `rewrite(archivePath, change)` used by its five write methods. It can first keep a
  complete copy in the cache folder until the in-place write is done. That also solves the known "crash damages all
  entries" item without changing the identity of the user's file.
- **Payoff:** B2 goes away. Archive reads cost half. `ContentPipe` loses its archive knowledge.
- **Risk / contracts:** saved descriptors hold `{ type: "file" }` plus a transformer `archive`: `createPipeFromDescriptor` must
  map the old pair. `io.d.ts` documents `ITransformer.write(data, readOriginal)` for scripts, so the parameter must keep
  working for them.

### CORE2-3: A failed load is a state of the document, not an empty text
- **Priority:** P2   - **Effort:** S
- **Where:** `TextFileIOModel.ts:267-318`, `SourceSync.ts:79,122-157`, `PageRestore.ts`, `PagesLifecycleModel.ts:354-383`
- **Problem:** `SourceSync` knows `readFailed`, but keeps it to itself. The user, agents, `openFile` and the boards see `""`.
- **Refactor:** `SourceSync` publishes `loadError` (message, missing or not). A first load that fails rejects `restore()`, so the
  existing `PageLoadingShellView` shows the error and Retry. A restored tab shows the same view instead of the text. Reopening
  a page with a `loadError` retries. `BoardContentEditorModel` and `BoardSettingsStore` read this field instead of
  `io.providerError`, which knows only missing providers.
- **Payoff:** B4 goes away, and "unreadable is not empty" (guardrail 15) also holds for user files.
- **Risk / contracts:** Mneme pages are restored before the connection is up and load when it connects: "not connected" must
  stay a waiting state, not an error.

### CORE2-4: Decoding says whether it was exact
- **Priority:** P3   - **Effort:** S
- **Where:** `text-encoding.ts`, `SourceSync.ts:309-313,484-504`
- **Problem:** loss is checked on write only, and only for legacy codecs. A wrong decode (large file, remembered encoding after
  a conversion, broken multi-byte text) is saved without a check.
- **Refactor:** `DecodedText` gets `exact: boolean` (no replacement character that is not in the bytes). `SourceSync` keeps it with
  the baseline; the save question of kind `encoding` covers both cases. The known backlog item "a reload decodes with the
  remembered encoding" is fixed in the same place: try strict UTF-8 before a remembered legacy codec.
- **Payoff:** one rule for "this save changes characters you did not touch". **Risk:** a real `U+FFFD` in a file must not ask.

### CORE2-5: "Session only" is applied where a page's editor is created
- **Priority:** P2   - **Effort:** S
- **Where:** `PagesLifecycleModel.ts:199,213,260,302,397,410,484`, `PageNavigator.ts:134`, `image-pages.ts:32`,
  `board-page-router.ts:190-191`
- **Problem:** the privacy rule "mark the id in memory before the first write" is written by hand at ten call sites, in the right
  order each time. A new way to create a page that forgets it writes private text to disk (`PageModel.attach` marks it too,
  but only after the first write may have run).
- **Refactor:** the constructing functions of `editor-factory.ts` take `{ sessionOnly }` and mark the id themselves. Add one
  `newTextPageEditor({ title, language, editor, content, sessionOnly })` for `addEmptyPage`, `addEditorPage`, `openLinks`,
  `requireTextPage` and the two fallback pages of `PageNavigator`, which repeat the same six lines.
- **Payoff:** a privacy rule with one owner; `PagesLifecycleModel` shrinks. **Risk:** `requireTextPage` passes `false` on purpose.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| CORE-1, 2, 3 | Done | `EditorDraftStore`, `SourceSync`, `TextFileEncryptionModel.transition` |
| CORE-4 | Done | No cycle. `TextFileActionsModel` (44 lines, two methods) can still be folded into `TextFileModel`. |
| CORE-5 | Done | `recentFiles.txt` stays outside on purpose; a failed write there is an unhandled rejection. |
| CORE-6 | Done | `openToolset()` still sits in the link codec file. |
| CORE-7 | Half done | The redirect rule moved to `shared/http-redirect.ts`. `doFetch` is still 250 lines; extracting `openBodyStream` is worth it only with the next change there (P3). |
| CORE-8 | Done | `PageTransfer`. Three empty section headings remain in `PagesLifecycleModel.ts:107-109,541,554`. |
| CORE-9 | Open | P3, still correct: four files of 9 to 27 lines to follow one provider call. |
| CORE-10 | Done | Good result. |

## Small items

- `PagesPersistenceModel.saveState`: a failed write of the session file is only an unhandled rejection. Every other data file
  tells the user (`reportSaveFailed`).
- `file-write-session.ts:63` renames without the retry that `durable-file.renameWithRetry` has, so a virus scanner can fail a
  tree copy.
- `ScriptPanelModel` does not cancel its 300 ms timer on dispose: a script typed just before the page closes is written after
  the page's cache files were deleted, and stays there.
- `resolveMnemeLink` (`path-utils.ts:135`) decodes before it looks for `#`, so `a%23b.md` is cut. The local branch was fixed.
- `proxy-tunnel.ts:163`: an IPv6 address with an IPv4 tail (`::ffff:1.2.3.4`) is sent to the proxy with zeros for the tail.
- `TextFileIOModel.ts:46`: the legacy branch still splits at the first `!`; use `isArchivePath` / `parseArchivePath`.
- `buildEditor` in `PageNavigator` (file not found) and the reveal path leave `options.pipe` undisposed (harmless today).
- `HttpProvider.toDescriptor` still writes cookies and tokens of a pasted cURL command into the session file in plain text.
- Closing a window for good still leaves the cache files of its unmodified pages (script panels).
- Header text of `appSettings.json` is still broken ("the agent can call / Start with a bare call"), `settings-file.ts:27-28`.
- Comments: `PageModel.ts:200` is a line of question marks; `PageModel.ts:65` says popover sizes are fractions (they are
  pixels); `RendererEventsService.ts:21` describes a finished change; `EditorModel.ts:244-246,330-346` document removed members;
  `TextFileModel.ts:41` and `persistence.ts:87` say `openFiles.txt`; `pages-architecture.md:102` names `eMovePageIn`.
- `git.ts`: twenty methods repeat the same guard and catch; the wrong "ok" answers are fixed.
- Dead: `core/utils/debounce.ts`, `api/events/index.ts`, `listRegisteredSchemes`, `WikiReindexResult`; `format-bytes.ts` is a
  one-line re-export.
