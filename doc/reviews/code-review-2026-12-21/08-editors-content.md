> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 08 Editor framework, board editor and content editors

## Summary

**Health: Mixed.** The framework is good. The write-back paths of the content editors are not.

What is good: `ContentHostSlot`, the matcher/`QUERY_RULES` table, `EditorCatalog` sources and the switch-strategy
registry landed as planned, and each has one job. The board frame split (`BoardFrameSession` / `BoardFrameEndpoint` /
router / bridges) is clear: one liveness owner, one pending table, a generation check on every message. Both shared
Monaco hosts have explicit model ownership and correct disposal. Mermaid rendering, `BoardContentResources`,
`BoardFrameChrome` and the project IntelliSense all handle stale async results correctly.

The 3 biggest problems:

1. **The Grid can delete user data.** Remembered column settings act as a filter on the data, so a CSV can lose columns
   on the next edit (EDC-B1). Column rename, duplicate headers and a view remount can also lose data (B3, B4, B5).
2. **An editor switch is not a transaction.** The host leaves the old editor before the new one has parsed it. If the
   new editor throws, the page is left without its document (EDC-B2). The same flow also runs every editor's initial
   load twice.
3. **Rules that depend on an identity or a policy are captured or spelled in the wrong place.** Board page state uses an
   id captured at construction (B6). The "web Markdown" image policy covers one of three ways to load an image (B8).

How this was checked: code reading, plus two small node scripts (csv-parse behavior; a re-statement of the grid column
logic). Nothing was run in the app. `CONFIRMED` means the full path was traced in code.

## Coverage

- **Read in full:** `base/`: EditorModel, TextHostEditorModel, content-host-slot, editorRegistry, editor-catalog, all
  editor-switch*, editor-matchers, editor-traits, editor-ids, PageToolbarView, TextChromeView, TextEditorPageView,
  TextPageKeymap, tree-provider-host, view-port. `shared/`: both Monaco hosts, monaco-project-intellisense,
  source-context, image-actions, editor-menu-items, link-open-menu. `register-*.ts`, `types.ts`. All of `grid/`,
  `markdown/`, `image/`, `mermaid/`, `svg/`, `compare/`, `restore-failed/`. `monaco/` except the translate segmentation
  and dialog view. `board/`: BoardEditorModel, BoardContentEditorModel, BoardEditorView, BoardWebview, index, switch
  strategies, the frame session, endpoint, router and composition, content/chrome bridges, and all `model/` classes
  except BoardAiVisionChannel.
- **Read outside the area, to trace bugs:** `content-host/TextFileModel`, `TextFileIOModel`, `editor-factory`,
  `PageContentView`, `RenderEditorView`, `AsyncEditorView`, `PageModel.setMainEditor`, `DataGridView`,
  `save-window-state`.
- **Skimmed:** `archive/`, EditorStatusBarView, ImageActionsToolbarView, ColorizedCodeView, monaco-project-diagnostics,
  BoardSecondaryView, BoardsPanelDiscovery, BoardsPanelEditorModel, settings/fetch bridges.
- **Not opened:** BoardToolbar, BoardToolbarControls, board-chrome-protocol, BoardStatusBarItems, BoardsSecondaryView,
  BoardsTreeView, BoardTargetModel, BoardAiVisionChannel, board shortcut/identity/window-icon files, the secondary-views
  folder, PageHistoryButtonsView. The board runtime was reviewed in 2026-12 (`refactoring-2026-12/03-board-runtime.md`).

## Bugs

### EDC-B1: Grid hides columns that are not in the remembered column settings; the next CSV edit deletes them
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/grid/GridEditor.ts:111-125` (`buildColumns`), `:473` (every column set becomes a
  setting), `:476-499` (`initEmptyPage`), `:438-440`; write-back `grid/formats/csv-codec.ts:55-57`
- **Trigger -> result:** Three realistic triggers:
  1. Open a comma CSV directly in the Grid (`x.grid.csv`, "Open with > Grid (CSV)", a link with target `grid-csv`). Only
     column `a` is shown.
  2. New Grid (CSV) page -> Text -> paste a table -> Grid. Only column `a` is shown.
  3. Open a CSV with header `a,b` in the Grid, switch to Text, add column `c`, switch back. `c` is not shown.

  In all three, editing any cell rewrites the CSV with the shown columns only. Ctrl+S then loses the others on disk.
- **Why it happens:** `buildColumns` maps over the **settings** and drops everything the settings do not name. The
  comment only considers the opposite case (a setting without data). `createEditorFromContentHost`
  (`editor-factory.ts:37-38`) runs the initial-load hook on the still empty host, so `initEmptyPage` stores the
  placeholder column `a` as a "remembered" setting. When the file content arrives, the detected `a,b,c` are filtered to
  `[a]`. Headerless CSV columns are also named `a, b, c`, so the placeholder always matches. `rowsToCsvText(rows,
  columns)` writes only `columns`. A `;`-delimited file escapes trigger 1, because delimiter detection forces a column
  reset. JSON shows the same hiding (when a key matches) but does not lose data, because the JSON codec writes whole
  rows.
- **Why tests miss it:** the UI test helper opens the file as text first and then switches (`pilot-helpers.mjs`,
  `open`).
- **Fix:** append detected columns that the settings do not know, after the remembered ones. Do not record settings from
  `initEmptyPage`. See EDC-1.

### EDC-B2: A failed editor switch leaves the page without its document
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/base/editor-switch-strategies.ts:50-54`, `base/content-host-slot.ts:140-146`,
  `board/editor-switch-strategies.ts:60-70`; one concrete thrower: `grid/utils/grid-utils.ts:78` (`Object.keys(row)`)
- **Trigger -> result:** A JSON page with unsaved edits holds an array with a `null` element, for example `[{"a":1},
  null]`. The user clicks Grid. A toast "Failed to switch editor" appears, and the old editor now has no host. The
  editor goes blank on the next page sync, Ctrl+S does nothing, closing the page does not ask to save, and the session
  file stores the page without its host. The unsaved text is lost.
- **Why it happens:** `transferFrom` calls `extractContentHost()` first, then `adoptHost()` and `onAttached()`.
  `GridEditor.onHostAttached` -> `reparseRows` -> `detectColumns` throws `TypeError` on `null`. Nobody gives the host
  back. `EditorModel.modified` falls back to editor state, `ContentHostSlot.confirmRelease` returns `true` without a
  host, and `descriptor()` returns `undefined`. The comment at `PageToolbarView.ts:296-299` ("the old editor is still
  installed and usable, so there is nothing to roll back") states the broken assumption.
- **Fix:** make the transfer a transaction (EDC-2): on any throw before `setMainEditor`, extract the host from the new
  editor, `oldEditor.adoptHost(host)` again, dispose the new editor, rethrow. Also make `detectColumns` skip non-object
  rows (the log-view grid output uses the same function).

### EDC-B3: Edit Columns loses data when keys are swapped or shifted
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/grid/components/ColumnsOptions.ts:212-241`
- **Trigger -> result:** In Edit Columns rename `a`->`b` and `b`->`a` in one Apply. Row `{a:1, b:2}` becomes `{a:1}`:
  the values of `b` are gone and `a` did not move. Rename `a`->`b`, `b`->`c`: the row becomes `{c:1}`, and the values of
  `b` are gone. The result is written to the file.
- **Why it happens:** renames are applied one after another on the same object, so a later rename reads the value an
  earlier one wrote. `validate()` only checks that the final keys are unique, so a swap passes. (Node check of the same
  loop: swap gives `{a:1}`, shift gives `{c:1}`.)
- **Fix:** build the new row from the **old** row in one pass, in column order: `for (const [key, value] of
  Object.entries(row)) next[renames.get(key) ?? key] = value`, skipping deleted keys. This also keeps the JSON key
  order, which today moves a renamed key to the end.

### EDC-B4: Rows added or deleted in the Grid come back wrong after Compare mode
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/grid/GridEditor.ts:225-229` (`setGrid(null)`), `:242-244` (`liveRows`), `:183`;
  `grid/GridBodyView.ts:211-213`; `src/renderer/ui/app/PageContentView.ts:92-94`
- **Trigger -> result:** Group a Grid page with another text page. Add rows (or delete rows) in the Grid. Enter Compare,
  then leave it. The Grid shows the rows as they were before (added rows missing, deleted rows back). The file content
  is still right, but the next cell edit writes the old row set, so the added rows are lost.
- **Why it happens:** av-grid replaces its row array on add and delete, so `GridEditor._rows` is only a seed. Compare
  mode disposes both editor views (`clearContent()`) while the models live on. `setGrid(null)` clears the port without
  taking the rows back. The new view starts from the stale `_rows`. The model's own write is echo-guarded, so nothing
  re-parses. A page in the loading or retry state clears its view the same way.
- **Fix:** in `setGrid(null)`, copy `gridPort.get()?.getRows()` into `_rows` before clearing the port.

### EDC-B5: CSV with a header row: duplicate header names and extra fields are dropped on edit
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/renderer/core/utils/csv-utils.ts:28-34`, `grid/formats/csv-codec.ts:35-39`,
  `grid/utils/grid-utils.ts:63-67`
- **Trigger -> result:** A CSV with header `a,a,b` (or two empty header cells, common in exports), or a data row with
  more fields than the header. Turn on "First row is a header", edit one cell, save. The first `a` column, or the extra
  fields, are gone from the file. There is no warning.
- **Why it happens:** `csv-parse` with `columns: true` builds objects keyed by header name, so the last duplicate wins,
  and `relax_column_count` ignores extra fields. (Node check: `a,a,b / 1,2,3` -> `{a:"2", b:"3"}`; `a,b / 1,2,3` ->
  `{a:"1", b:"2"}`.)
- **Fix:** always parse to `string[][]`, then build unique column keys in the codec (`a`, `a (2)`, and letters for
  columns past the header), keep the original header text in `Column.name`, and write names back from there. This also
  removes the second parse in `firstCsvRecord`.

### EDC-B6: `persephone.pageState` of a content-host board is lost on restart, and its files stay in the cache
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/board/BoardEditorModel.ts:226-229`, `board/model/BoardPageStateStore.ts:41-51`,
  `base/content-host-slot.ts:104-108,141-143`
- **Trigger -> result:** Open a file in a board with `editorKind: "content-host"`. The board stores data with
  `pageState.set()`. Restart Persephone. `pageState.get()` returns `undefined`. After the page is closed, the `<old
  id>_board-state-…` files stay in the cache folder. The guide promises that this state persists with the page and
  suggests it for drafts (`assets/guides/boards/bridge-state.md:74-92`).
- **Why it happens:** `editorId: this.id` is read in the constructor. Adopting a content host then replaces the editor
  id with the host id, both on a fresh open (`board/index.ts:123-126`) and on a switch. The descriptor persists the new
  id, so the restored model looks under a different name, and `deleteCacheFiles(editor.id)` never matches the old files.
  This is a regression from EPIC-146: the code before it used the live `this.id`.
- **Fix:** pass `editorId: () => this.id`, as `ImageAnnotationStore` already does (its comment explains this exact
  reason).

### EDC-B7: One image that cannot be decoded blocks the final session save, and such pages no longer open
- **Severity:** Medium   - **Status:** CONFIRMED (regression from US-2435)
- **Where:** `src/renderer/editors/image/ImageEditor.ts:231-237` (restore), `:261-274` (`saveState`);
  `src/renderer/api/internal/save-window-state.ts:13-14`
- **Trigger -> result:**
  - A page shows an image that cannot be decoded (0-byte or half-written PNG). On quit, `saveState()` rejects, so
    `Promise.all` rejects and `pages.persistence.saveState()` is skipped. The log says "Failed to save pages on quit".
    Quit goes on while other pages may still be writing, so their last second of edits can be lost. A language change
    never reloads the window, because its reload is after the same call.
  - "Open image in new tab" for a URL that returns 404: `openImageInNewTab` rejects before `addPage`, and nothing
    happens. An HTTP image page restored offline becomes a "restore failed" page. Before US-2435 both showed the viewer.
- **Why it happens:** annotation support awaits `getImageDimensions(url)`, which rejects on a load error, inside
  `restore()` and `saveState()`. Annotations are optional, but their failure is fatal.
- **Fix:** treat unknown dimensions as "no annotations": catch in one `loadAnnotationDimensions()` helper, return
  without marks, and in `saveState()` never load the image (there is nothing to flush when dimensions are unknown).
  Separately, `saveWindowStateForShutdown` should use `Promise.allSettled` and always write the window state.

### EDC-B8: Web Markdown can still make the app window load `file:` / UNC resources
- **Severity:** Medium (privacy)   - **Status:** CONFIRMED for the filter gap; the SMB connection itself was not run
- **Where:** `src/renderer/editors/markdown/markdown-sanitize.ts:77-104` (`style` allowed on every tag,
  `picture`/`source` from the default schema), `markdown/hast-dom.ts:114-119` (checks only `href`, `src`, `xlink:href`),
  `markdown/rehypeMarkdownOverrides.ts:123-129` (rewrites only `img src`)
- **Trigger -> result:** A Markdown document opened from a URL contains `<div
  style="background-image:url(file://host/share/x.png)">` or `<picture><source srcset="file://host/share/x.png"><img
  src="https://…"></picture>`. The host window requests that path. US-2142 closed exactly this for `<img src>`, because
  such a request leaves from the real address outside Tor or a proxy.
- **Why it happens:** the policy "a web document may load only web images" lives in one `img` branch. Two other ways to
  load an image pass the sanitizer. There is also no `img-src` in the page CSP. Markdown from an MCP server resource
  (`mcp-inspector/ResourceContentView.ts:87`) has no `filePath`, so it is treated as a local document, and even its
  plain `<img src="file://…">` is allowed.
- **Fix:** see EDC-7: one origin policy (`local` / `untrusted`) passed by the caller, applied to `src`, `srcset` and
  `url()` in `style`.

### EDC-B9: Markdown breaks links and images that contain percent-escapes
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/markdown/rehypeMarkdownOverrides.ts:11-18,78-84`; `core/utils/path-utils.ts:17-31`
- **Trigger -> result:** `[search](https://host/find?q=C%23)` opens `https://host/find?q=C#`.
  `[doc](https://host/repo?path=%2Fa%26b)` opens `?path=/a&b`. An image with a signed URL (`%2B`, `%2F` in the
  signature) gets a wrong signature and does not load. "Copy link" copies the broken URL too.
- **Why it happens:** `rewriteLinkProperty` runs `decodeURIComponent` on every `href` and `src` before it looks at the
  scheme, and `resolveRelatedLink` returns absolute URLs unchanged. The web-document branch already has the comment
  "Raw, not decoded: the URL parser keeps the document's own percent-escapes intact". The rule was fixed there only.
- **Fix:** return early for values with a scheme (keep them raw). Decode only relative and local paths.

### EDC-B10: Compare mode marks a file as modified when it only changed on disk
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/compare/CompareEditor.ts:111-116,184-189`;
  `shared/MonacoDiffEditorHostView.ts:147-150`
- **Trigger -> result:** Compare two unmodified files. Another program changes the right file. The diff updates, and the
  page becomes "modified". Later disk changes are no longer loaded (the reload is skipped for a modified page), closing
  asks to save, and saving overwrites the newer file with older text. A right file with mixed line endings becomes
  modified in the same way on any later title or path change.
- **Why it happens:** `applyRightProjection` calls `modifiedModel.setValue()` directly. The diff host only suppresses
  its change listener inside its own `setDiffValues()`. So the listener treats the external sync as typing and calls
  `changeContent(value, true)`.
- **Fix:** sync through `diffHost.setDiffValues()`, as File Diff and the commit diff panel do. See EDC-9.

### EDC-B11: Script and agent calls can overwrite a file the Grid could not read
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/grid/GridEditor.ts:412-421,668-730,816-819`;
  `src/renderer/scripting/api-wrapper/GridEditorFacade.ts:234-257`
- **Trigger -> result:** The Grid page shows "content is encrypted" or a JSON parse error. A script or agent calls
  `page.editor.addRows()`, `addColumns()` + an edit, or `deleteColumns([...])`. The whole text is replaced with `[{}]`
  or `[]`, and the page becomes modified.
- **Why it happens:** in the error state the rows are emptied, but only the view hides the grid. The mutators still
  queue a serialize, and `onDataChanged` writes without looking at `state.error`.
- **Fix:** one guard in the model: mutators throw a clear error while `state.error` is set, and `onDataChanged` refuses
  to write.

### EDC-B12: Editing one cell can change the rest of a JSON file
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `grid/formats/json-codec.ts:9,14-16`, `GridEditor.ts:427-434`, `grid/formats/jsonl-codec.ts:14-18,28`
- **Trigger -> result:**
  - A file holding one JSON object, `{"a":1}`, opens as one row. After any edit the file is an **array**, `[{"a":2}]`,
    and programs that read it as an object break. The guide says a single object "is also accepted" and does not mention
    this.
  - Integers above 2^53 anywhere in the file are rounded: `12345678901234567890` is written back as
    `12345678901234567000`. 64-bit ids in columns the user never touched are damaged.
  - JSONL lines that are plain values (`5`) are written back as `{"value":5}`.
- **Why it happens:** the codec returns only rows. It does not remember the root shape, and it parses numbers as
  doubles.
- **Fix:** the parse result carries what is needed to write back (`rootShape: "array" | "object"`, wrapped lines). For
  unsafe integers, detect them during parse and open the grid read-only with a message, or keep the source text of such
  numbers.

### EDC-B13: Text typed while a changed file is being re-read is lost
- **Severity:** Medium   - **Status:** CONFIRMED (in `content-host/`, next to this area)
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:344,349,362-370`
- **Trigger -> result:** An open, unmodified file changes on disk (slow share, HTTP source, large file). The user types
  while the re-read is running. The disk text replaces the typed text. The page stays "modified", so it now hides that
  the typing is gone.
- **Why it happens:** `modified` is read once before `await stat()` and `await readText()`. The state update after the
  awaits does not check it again.
- **Fix:** after the read, check that the page is still unmodified and that `this.model.pipe === pipe`; otherwise drop
  the result.

### EDC-B14: One failed autosave turns autosave off for that page
- **Severity:** Medium   - **Status:** CONFIRMED (in `content-host/`)
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:384-418`
- **Trigger -> result:** The cache write fails once (disk full, file locked by a scanner). From then on the page never
  autosaves again, even when the disk is fine. A crash loses everything typed after the failure.
- **Why it happens:** `isSavingModifications` is set to `true` and reset only on the last line. If the fallback
  `appFs.saveCacheFile` throws, it stays `true`, and the debounce gate `() => !this.isSavingModifications` keeps
  re-scheduling forever. `modificationSaved` also stays `true` although nothing was saved.
- **Fix:** `try/finally` around the write, and set `modificationSaved = false` again on failure.

### EDC-B15: Headings in Cyrillic and other non-Latin scripts have no anchors
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/markdown/rehypeHeadingIds.ts:27-34,71-72`, `markdown/MarkdownBlockView.ts:103-118`
- **Trigger -> result:** A document with `## Встановлення` and a table of contents link `[…](#встановлення)`. Clicking
  the link does nothing. Accented letters are dropped as well (`Résumé` -> `rsum`), so ids differ from GitHub's.
- **Why it happens:** the slug keeps only `\w`, which is ASCII. A fully non-Latin heading gives an empty slug, so no id
  is set, and the tolerant lookup gives up on an empty slug.
- **Fix:** `/[^\p{L}\p{M}\p{N}_\s-]/gu`.

### EDC-B16: Ctrl+F in Markdown and Ctrl+Z in image drawing do not work with a non-Latin keyboard layout
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/markdown/MarkdownBodyView.ts:147`, `image/ImageAnnotationInteraction.ts:14`
- **Trigger -> result:** With a Ukrainian layout, Ctrl+F in the Markdown preview does not open the find bar, and Ctrl+Z
  while drawing does not undo. With Caps Lock on, Markdown Ctrl+F fails on any layout.
- **Why it happens:** they compare `event.key` with a Latin letter. The rest of the app uses `event.code`
  (`TextPageKeymap.ts`, `shared/keymap.ts` `matchesShortcut`).
- **Fix:** add `find` and `undo` to `shared/keymap.ts` and use `matchesShortcut`. The same mistake is outside this area:
  `browser/BrowserShortcutTable.ts:32-57`, `components/tree-provider/TreeProviderView.ts:558`,
  `CategoryViewModel.ts:393`, `uikit/Tree/TreeKeyboardHandler.ts:60`.

### EDC-B17: Drawing on an image that appeared later lands in the wrong place
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/image/ImageView.ts:78-85`, `ImageEditor.ts:193,237-239`,
  `ImageAnnotationView.ts:82-89`
- **Trigger -> result:** Open an image whose file is missing, then create the file. The image appears, but the overlay
  still has size 0×0, so marks get wrong coordinates and are saved and exported that way.
- **Why it happens:** the dimensions are plain fields set after the URL. The view re-reads them only when `filePath` or
  `url` changes, which happens before the dimensions are known.
- **Fix:** keep the image size in `ImageAnnotationModel` state (EDC-10).

## Refactorings

### EDC-1: Give remembered grid columns an owner that cannot remove data
- **Priority:** P1   - **Effort:** S   - **Where:** `grid/GridEditor.ts:44-125,196-204,350,454-474,547-553`
- **Problem:** "what the file has" and "what the user prefers" are mixed. The preference list decides which columns
  exist, and the CSV writer then trusts that list. Settings are written from four places, including the empty-page
  placeholder.
- **Refactor:** `grid/GridColumnSettings.ts` owns `GridColumnSetting`, `toColumnSetting`, `remember(columns)` and
  `apply(detected)`. `apply` returns **all** detected columns: remembered ones first in the remembered order, then new
  ones. `GridEditor` calls `remember` only from user actions (`onColumnsChange`), never from a parse.
- **Payoff:** removes B1 and its whole class. A fresh agent has one place to add a new per-column setting.
- **Risk / contracts:** the persisted shape in `editorSettings["grid-*"].columns` must not change.

### EDC-2: Make the host transfer one transaction with one attach
- **Priority:** P1   - **Effort:** M   - **Where:** `base/editor-switch-strategies.ts:44-55`,
  `board/editor-switch-strategies.ts:60-70`, `base/content-host-slot.ts:132-165`, `editor-factory.ts:33-39`
- **Problem:** (a) no rollback (B2). (b) `switchFrom()` attaches and runs the load hook, then `restore()` adopts and
  runs it again, because `ContentHostSlot.restore` does not know the host is already attached. Every switch parses a
  Grid, Link or Log document twice and renders a Mermaid diagram twice. A direct open does it a third time on an empty
  host, which is what triggers B1. (c) The board strategy repeats the same create / switchFrom / sourceLink / restore /
  setMainEditor sequence.
- **Refactor:** one `transferHostInto(page, oldEditor, next, sourceLink?)` next to the strategies; both strategies call
  it. It owns the rollback. In `ContentHostSlot`, record whether the current host is attached: `restore()` returns early
  for a host that is attached and restored. `createEditorFromContentHost` bootstraps only a restored host, or one that
  already has content.
- **Payoff:** removes B2, halves the switch cost for large files, and the empty-content bootstrap disappears.
- **Risk / contracts:** hook order in `doc/standards/editor-guide.md:153-178`. `addEditorPage` / `openLinks` pass a host
  with content synchronously and must still get their hook.

### EDC-3: Let the grid codec describe how to write back
- **Priority:** P1   - **Effort:** M   - **Where:** `grid/formats/*`, `core/utils/csv-utils.ts`,
  `GridEditor.ts:412-445,791-819`
- **Problem:** the codec returns rows, and the model guesses the rest. Root shape, header text, extra fields, line
  endings (a CRLF CSV becomes LF) and number precision are lost with no place to keep them (B5, B12). All three codecs
  are typed with `CsvCodecOptions`.
- **Refactor:** `parse()` returns a `GridDocument { rows, columns, error?, readOnlyReason?, serialize(rows, columns) }`.
  Each format keeps its own write-back facts in the closure. `GridEditor` has one `canWrite` gate used by
  `onDataChanged`, by the mutators and by the view's `editable` flag.
- **Payoff:** removes B5, B11 and B12. A new table format touches one file.
- **Risk / contracts:** column keys are visible to scripts (`columns`, `editCell`). Keep today's keys for files without
  duplicate headers.

### EDC-4: Delete the "same view, different model" code from the editor views
- **Priority:** P2   - **Effort:** M   - **Where:** `monaco/MonacoBodyView.ts:107-128`,
  `MonacoEditorView.ts:52-57,163-168`, `grid/GridBodyView.ts:180-209,270-285`,
  `GridEditorView.ts:41-50,141-147,251-262`, `markdown/MarkdownBodyView.ts:259-312`,
  `MarkdownEditorView.ts:49-55,138-141`, `mermaid/MermaidEditorView.ts:102-108,150-160`, `svg/SvgBodyView.ts:61-96`,
  `image/ImageToolbarView.ts:54-64`, `base/TextChromeView.ts:217-224`
- **Problem:** the shell never gives an editor view a second model. `RenderEditorView.ts:26-35` builds a new view when
  the editor id changes, `AsyncEditorView.ts:49-59` when the editor type changes, and `TextEditorPageView.ts:45-47` and
  `ImageView.ts:90` throw on a different model. The bodies still carry about 200 lines for this case, and the lines are
  already inconsistent: `GridEditorView.onUpdate` forgets the search box, `MarkdownEditorView.onUpdate` forgets body and
  toolbar.
- **Refactor:** state the rule once in `EditorModule` ("a view gets one model for life"), make model fields `readonly`,
  and replace the manual `stateSubscription` fields with `this.bind()`. The two standalone `MarkdownBodyView` users keep
  one model too.
- **Payoff:** shorter views that a fresh agent can copy; one bug class less.
- **Risk / contracts:** a body must still handle "host became null". After EDC-2 this only happens on the disposed side
  of a switch.

### EDC-5: Adding a content editor: make the registry complete and correct the guide
- **Priority:** P2   - **Effort:** S (guide) + M (registry)   - **Where:** `doc/standards/editor-guide.md`, files below
- **Problem:** see the table. Most steps are justified. Some lists nobody would find.

| # | Place that must change | In the guide? |
|---|---|---|
| 1 | `editors/<name>/` index, model, view, body | Yes |
| 2 | `api/types/common.d.ts` `EditorView` union **and** `src/shared/editor-ids.ts` constant | Yes, but it says the constants are "derived"; they are hand-written |
| 3 | `editors/register-editors.ts` row | Yes, but shows `name:`; the field is `nameKey` |
| 4 | `shared/i18n/en/*` name message, and every language pack at completion | No |
| 5 | `base/editor-matchers.ts` | Yes, but says `content` has a tier; it returns a boolean and the tier is fixed at 60 |
| 6 | Facade: class, `types/<name>-editor.d.ts`, `index.d.ts` | Yes |
| 7 | Facade registration in `api-wrapper/register-editor-facades.ts` | Wrong: says "factory map in `PageWrapper.ts`" |
| 8 | `api/types/page.d.ts` `IFacadeEditorId` and `IEditorFacade` unions | No |
| 9 | `shared/platform-capabilities.ts` when the editor serves `content.view` | No |
| 10 | `api/creatable-items.ts` for the "+" menu, `settings-schema.ts:18` default pins | No |
| 11 | `link-editor/EditLinkDialogView.ts:40-53` hand-written target list (misses Mermaid, Log View, JSONL grid, env vars) | No |
| 12 | Guide pages: own page, `editors/index.md`, `agents/pages.md` tables, `page-editor-facades.md` | Partly |

  So a full content editor needs about 12 places in 15-18 files; the guide names 7 and is wrong in 4. Also wrong in the
  guide: the non-text example implements `getDescriptor(): HostDescriptor` and a `type` state field, neither of which
  the framework reads (persistence calls `getRestoreData(): EditorDescriptor`). The traits (`TEXT_NAVIGATION_TRAIT`,
  `FRAGMENT_NAV_TRAIT`, `REOPEN_TRAIT`, `TEXT_SELECTION_TRAIT`, `FRESH_EMPTY_TRAIT`) are not mentioned at all.
- **Refactor:** move two facts onto the `EDITORS` row: `creatable?: { language, fileName, category }` and `linkTarget?:
  true`. `creatable-items.ts` and `EditLinkDialogView` read them. Fix the guide and add the missing steps as a
  checklist. Extend `scripts/describe-tables-check.mjs` to compare `IFacadeEditorId` with the registered facades.
- **Payoff:** a fresh agent finishes a new editor from one page, and forgotten lists fail the lint.
- **Risk / contracts:** creatable item ids are persisted in settings; keep them.

### EDC-6: Markdown search should not rebuild the document
- **Priority:** P2   - **Effort:** M   - **Where:** `markdown/MarkdownBlockView.ts:334-391`, `rehypeHighlight.ts`
- **Problem:** every character typed in the find bar runs the full parse -> sanitize -> build pipeline, disposes all
  blocks and renders all Mermaid diagrams again. `<details>` sections the user opened close. Every file is also rendered
  twice on open: `startWikiRootLookup` calls `renderIfNeeded(true)` even when the root did not change (`:326`).
- **Refactor:** split into `markdown-pipeline.ts` (text + options -> HAST, no DOM) and a `MarkdownHighlighter` that
  marks text in the rendered DOM (wrap/unwrap text nodes with the same `.highlighted-text` class). `renderIfNeeded`
  loses `highlightText`. Drop `force` in the root lookup; the `wikiRoot` comparison already covers it.
- **Payoff:** find works on large documents, diagrams do not flicker, and expanded sections stay open.
- **Risk / contracts:** `setMatchCount`, `scrollToMatch` and the `.highlighted-text` classes (`TableBlock.ts:43` uses
  them).

### EDC-7: One content-origin policy for rendered Markdown
- **Priority:** P1   - **Effort:** S   - **Where:** `markdown/markdown-sanitize.ts`, `hast-dom.ts:114-119`,
  `rehypeMarkdownOverrides.ts:87-129`; callers `ResourceContentView.ts:87`, `MarkdownOutputView.ts:24`
- **Problem:** URL safety is split over three files with two rules, and "is this document trusted" is guessed from
  `filePath` starting with `http` (B8).
- **Refactor:** `MarkdownBlockProps.origin: "local" | "untrusted"`, with `untrusted` as the default when no `filePath`
  is given. `markdown-sanitize.ts` owns `isAllowedResourceUrl(value, origin)` and applies it to `src`, each `srcset`
  candidate and `url()` in `style`. It reuses `isWebImageUrl`. The href rewrite keeps percent-escapes for absolute URLs
  (B9).
- **Payoff:** closes B8 and B9. A new Markdown host must choose an origin.
- **Risk / contracts:** local notes keep local and UNC images, as US-2142 decided. Agents may show local images in the
  Log View through `output.markdown`; that caller should pass `local` on purpose.

### EDC-8: Move shared state and content path out of `BoardEditorModel`
- **Priority:** P2   - **Effort:** M   - **Where:** `board/BoardEditorModel.ts:384-419,586-623,654-687,787-817,904-910`
- **Problem:** 918 lines after the split. Three features still have their state, their persistence rule and their
  cleanup in three distant places of the class: shared state (methods, `sharedStateSeq`, restorable subset), the
  materialized content file (create, transient path, `contentCached`, folder removal in `dispose`) and secondary views.
- **Refactor:** `model/BoardSharedState.ts` (`set/merge/init/seq/persistedSubset()`) and `model/BoardContentFile.ts`
  (`ensurePath()/persisted()/dispose()`), next to the existing collaborators and built the same way. Take ids as
  functions (B6). Secondary views can follow later.
- **Payoff:** `getRestoreData` becomes a list of collaborator snapshots. Guardrail 3 (god files only shrink) holds for
  the next board feature.
- **Risk / contracts:** `state.sharedState` is observed by `shared-state-bridge`; keep the "bump seq before update"
  order. The persisted field names must stay.

### EDC-9: `CompareEditor` is a view; use the shared diff host for syncing
- **Priority:** P2   - **Effort:** S   - **Where:** `compare/CompareEditor.ts`,
  `shared/MonacoDiffEditorHostView.ts:63-89`
- **Problem:** the class is not an editor (no `EditorModel`, not registered), but its folder and name say so. It
  re-implements model creation, sync and language switching that the host has, and misses the host's suppression (B10).
- **Refactor:** rename it to `CompareView`. Create the host with `initialOriginal` / `initialModified`; use
  `setDiffValues` and `setLanguage`. `originalModel`, `modifiedModel`, `bindModels` and the release code go away (about
  60 lines).
- **Payoff:** removes B10. Undo in the right pane also survives an external sync.
- **Risk / contracts:** `data-name="compare-root"` and `compare-exit` are used by tests and agents.

### EDC-10: Image annotations: size and tool list need one owner
- **Priority:** P3   - **Effort:** S   - **Where:** `image/ImageEditor.ts:69-95,234-274`, `ImageAnnotationModel.ts:30`,
  `annotation-preferences.ts:15`, `ImageAnnotationPanelView.ts:11-17`
- **Problem:** the new code is well split (palette, canvas, render, store, export). Two facts are spread: the image size
  (fields on the editor, props on the view, arguments of the store) and the list of tools (three copies).
- **Refactor:** `ImageAnnotationModel` holds `size` in its state; the store and view read it. `ANNOTATION_TOOLS` moves
  to `annotation-palette.ts`. The `modified`/restore/save wiring moves from `ImageEditor` into the store. Drop the dead
  `onCommit` prop and the extra `render()` calls (the state binding already renders each change, so pointer moves draw
  twice).
- **Payoff:** removes B17, makes B7 simple to fix, and a new tool changes the palette, the renderer and one label.
- **Risk / contracts:** the stored format (`version: 1`) stays.

### EDC-11: `ImageActionsToolbarView` should not know its hosts
- **Priority:** P3   - **Effort:** S   - **Where:** `shared/ImageActionsToolbarView.ts:81,95-126,137-166,193-207`
- **Problem:** the shared toolbar decides icons, titles, disabled state, error texts and copy behavior by comparing
  `namePrefix` with `"image-"`, `"svg-"`, `"mermaid-"`, `"html-"`. A new image-like editor must edit nine branches. A
  failed copy is silent for prefixes that are not listed (HTML).
- **Refactor:** items carry what differs: `{ kind: "action", action, title?, disabled?, onRun?, errorKey }`. Each editor
  view already builds its own item list.
- **Payoff:** shared code stays closed, and every copy failure is reported.
- **Risk / contracts:** keep the generated `data-name` values.

## Small items

- `base/EditorModel.ts:236-238,322-327,333-338`: four doc comments describe members that moved to traits, and now sit
  above unrelated members. The header at `:381-383` has a broken sentence.
- `board/BoardEditorModel.ts:538-547`: the doc of the removed source-URL accessor now sits on `editorKind`; `:63` is an
  orphan comment. `archive/ArchiveEditor.ts:67-71` has the same problem.
- `board/BoardContentEditorModel.ts:21`: double-encoded characters in the class comment.
- `base/PageToolbarView.ts:296-299`: the comment is wrong until EDC-2 is done.
- `base/PageToolbarView.ts:68-76`: the switch widget recomputes candidates on every keystroke, including regex tests
  over the whole text (`editor-matchers.ts:88,117-120`). Debounce it, or test only the first few KB.
- `base/editor-catalog.ts:165`: `switchOptions` only renames `switchCandidates`. Keep one.
- `base/content-host-slot.ts:101-103` and `TextHostEditorModel.ts:15-22`: the title rule exists twice with a small
  difference (untitled host with a known file path).
- `markdown/MarkdownBodyModel.ts:68-71`: `queue` or `typedQueue` for the same object. One name removes `queueFor()`.
- `mermaid/MermaidEditor.ts:105-125`: the saved settings are read and applied twice with the same code.
- `markdown/CodeBlock.ts:131` passes `fixContrast: true` in light mode, `render-mermaid.ts:209` does not. Use one
  helper.
- `grid/formats/csv-codec.ts:58-71`, `GridEditor.ts:382`: a user-chosen `,` is detected again on every attach and can
  flip to `;` for files with decimal commas.
- `grid/components/ColumnsOptions.ts:300-311`: "Duplicate key" / "Key is required" and the column names are not in the
  message catalog; the same for `getVisibleRowsLabel` (`GridBodyView.ts:310`) and `MarkdownEditorView.ts:104`.
- `core/utils/parse-utils.ts:20`: converting a column to "number" uses `parseInt`, so `1.5` becomes `1`.
- `grid/index.ts:22-36`: re-exports "kept for outside callers", but `log-view` imports the deep path. Remove one way.
- `image/ImageEditor.ts:115-126,312`: after a restart `cacheFileCreated` is false for an image restored only from the
  cache, so closing the page leaves `<id>.img` (possibly a pasted screenshot) in the cache folder.
- `board/frame/chrome-bridge.ts:117`: the 3-second discard timeout reports "30 seconds".
- `board/BoardWebview.ts:64`: if `registerBoard` fails, `composition.start()` rejects unhandled and the board stays
  blank.
- `image/index.ts`, `archive/index.ts`: default states create their own ids, although the guide says modules never do.
- Known, not repeated here: undo/redo for non-text editors is in `doc/tasks/backlog.md:446-463`.
