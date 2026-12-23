# 08 Editor framework and content editors, second round

## Summary

**Verdict: Good, with one weak spot (Grid write-back). Clearly better than the first round.**

What is good: `host-transfer.ts` is a real transaction. The loan in `ContentHostSlot` covers a failed, a cancelled and a
concurrent switch, and one switch parses the document once. The Markdown policy for untrusted text removes every loading
form that was tried (script check, see Coverage). `GridColumnSettings` can no longer remove a column. Compare uses the
shared diff host, and image annotations treat an unknown size correctly. No first-round bug of this area came back.

The 3 biggest problems:

1. **"Edit Columns > Type > number" cuts decimals and writes the result** (EDC2-B1). The first round listed it as a
   small item; it is silent data loss and the Grid has no undo.
2. **The CSV delimiter is guessed again on every attach, and an edit under a wrong guess damages the file** (EDC2-B2).
3. **A Grid edit still rewrites the whole file from parsed values** (EDC2-B6). Headers, extra fields, root shape and
   large numbers are now kept. Quotes, blank lines, short rows, `1.0`, key order and spacing are not. Refactoring EDC2-1
   removes the class.

## Coverage

- **Read in full:** all of `grid/`, `markdown/` (except `MarkdownBlockActionsView`, `MarkdownEditorView`), `image/`
  (except the CSS and `ImageToolbarView`), `mermaid/`, `svg/`, `compare/`, `archive/`; `monaco/`: `MonacoEditor`,
  `MonacoBodyView`, `MonacoEditorView`, `TranscriptController`, `TranslateTextPageController`, segmentation, rich paste.
  `base/`: content-host-slot, host-transfer, TextHostEditorModel, switch strategies and options, catalog, matchers,
  traits, view-port, PageToolbarView, TextChromeView (from line 170), TextPageKeymap, TextEditorPageView,
  EditorStatusBarView, PageHistoryButtonsView, tree-provider-host, SecondaryViewsView, LazySecondaryViewView,
  secondary-view-registry, folder-markers. `shared/`: both Monaco hosts, project IntelliSense and diagnostics,
  source-context, ColorizedCodeView, FindBarView, image-actions, menus. `uikit/DataGrid/`: DataGridView, cell-tooltip,
  index. `editor-factory.ts`.
- **Read to trace bugs:** av-grid 2.16.0 (cell values, WriteModel, EditingModel, paste, CellInput, destroy),
  `TextFileModel`, parts of `SourceSync`, `PageModel.setMainEditor`, `PageLeave`, `echo-guard`, `parse-utils`,
  `editor-cache`, `SiteActionResults`, `GridEditorFacade`, `GridOutputView`.
- **Skimmed:** `EditorModel`, `editorRegistry`, `register-editors.ts`, `ImageActionsToolbarView`,
  `TranslateTextDialogView`, the end of `ColumnsOptions.ts` (views only).
- **Not opened:** SideBarPanelHeaderView, EditorToolbarView, the two toolbar contribution views of `monaco/`,
  `tab-title-registry.ts`, the DataGrid story, all CSS files.
- **Scripts (nothing was run in the app):** the real codecs were bundled and run in node on 44 CSV texts (with and
  without header), 27 JSON and 9 JSONL texts, plus files of 39 to 86 MB. The real Markdown sanitizer ran on 15 cases for
  three origins.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| EDC-B2 | holds | Rollback, closed page, second switch and "page moved on" are handled. The rebuild strategy got none of these checks: EDC2-B8 |
| EDC-B5, B12 | holds / partly | Duplicate and empty headers, extra fields, root shape and large numbers survive. Other parts of the text do not: EDC2-B6 |
| EDC-B12 (plain values) | new problem | A **new** row in an array of plain values is written as `{"value": …}`: EDC2-B5 |
| EDC-B12 (numbers) | new problem | The check for large numbers makes ordinary files with 16-digit decimals slow to open: EDC2-B7 |
| EDC-B8 | partly | Holds for text with a path. Web text that becomes an untitled page is still "local" (in the backlog, US-2441) |
| EDC-B10 | holds | The backlog row "Compare mode marks a reloaded or locked page as modified" is stale; delete it |

EDC-B1, B3, B4, B7, B9, B11, B15, B16 and B17 hold (code read; column order, header keys and rename also checked by
script). Not checked: B6 (agent 14), B13 and B14 (content-host).

## Known open items (backlog), not repeated as findings

Ctrl+S while a cell editor is open; blank lines and short CSV rows; Edit Columns on array rows; a column added from the
grid menu is not written; a huge number typed into an ordinary number column; web text as local Markdown, and Mermaid
from a URL; the Text editor keeps the old line ending after a disk change; undo for non-text editors.

Two of them deserve a higher priority than "Low":

- **Ctrl+S in an open cell editor.** av-grid's `CellInput` stops the key, so `TextChromeView` (`:210`, bubble phase)
  never sees it. Nothing is saved, nothing is said, and the tab does not even show "modified".
  `GridEditor.flushPendingEdits` (`:759`) also ignores the open cell, so a save from the menu, an agent or a quit misses
  the typed value, and `AVGrid.destroy()` cancels it. Fix: `flushPendingEdits` first calls `grid.commitEdit()`, and
  `GridBodyView` listens for Ctrl+S in the capture phase.
- **Web text as local Markdown.** `browser/site-extensions/SiteActionResults.ts:39-45` opens page-derived Markdown
  without a path, so `bodyOrigin` (`MarkdownBodyView.ts:97-101`) says "local", and `![](file://host/share/x.png)` makes
  the app window connect to that host over SMB. The page author controls that text.

## Bugs

### EDC2-B1: Changing a column's type to "number" cuts decimals and reads dates as years
- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older (a small item of the first round, not fixed)
- **Where:** `src/renderer/core/utils/parse-utils.ts:16-22` (`parseInt`), called from
  `src/renderer/editors/grid/components/ColumnsOptions.ts:222-228`
- **Trigger -> result:** A JSON file holds prices as text: `"12.50"`, `"3.99"`. The user sets the column type to
  `number` in Edit Columns and applies. The file now holds `12` and `3`. `"1,234.50"` becomes `1`, `"2026-01-02"`
  becomes `2026`, `"1e6"` becomes `1`, a 20-digit id is rounded, and `"n/a"` becomes `undefined`, so the key disappears.
- **Why it happens:** `parseNumber` uses `parseInt(text, 10)`, which stops at the first character that is not a digit.
  The rows are rewritten and serialized at once. The Grid has no undo, and with many rows nobody sees it.
- **Fix:** one rule for "text to number": the whole trimmed text must be a number (`Number`), and large ones go through
  `isInexactNumberText` / `markExactNumber`. A value that is not a number stays as it is. If some values cannot be
  converted, say how many before Apply.

### EDC2-B2: The CSV delimiter is guessed again on every attach, and editing under a wrong guess damages the file
- **Severity:** Medium   - **Status:** CONFIRMED (codec run)   - **Origin:** older (first half: small item of the first
  round)
- **Where:** `grid/GridEditor.ts:306-318` (`onHostAttached`), `grid/formats/csv-codec.ts:129-142` (`detectOptions`)
- **Trigger -> result:** `name,desc` / `x,"a; b; c; d; e"` / `y,"p; q"`. The guess is `;`, because the characters are
  counted inside quotes too. The user picks `,` in CSV Options and the grid is right. After a switch to Text and back,
  or a restart, it is `;` again. One cell edit now writes `"x,""a"; b; c; d;" e"""`. Read again with `,`, that row is
  one broken field.
- **Why it happens:** `","` means both "default" and "chosen by the user", so a saved `","` starts the detection again.
  The writer then quotes the stray quotes of fields that were cut in the wrong place.
- **Fix:** store `csvDelimiter: undefined` until the user or the first detection sets it, and detect only then. Count
  delimiters outside quotes (`firstRecordBreak` in the same file already walks quotes) and prefer the one that gives
  equal counts per line.

### EDC2-B3: The Grid hides JSON and JSONL columns that only a few rows have
- **Severity:** Medium   - **Status:** CONFIRMED (codec run)   - **Origin:** older
- **Where:** `grid/utils/grid-utils.ts:70-105` (`detectColumns`)
- **Trigger -> result:** A JSONL log with 3,000 lines; lines 1502 and 2208 have an `error` key. The Grid shows `t` and
  `msg` only. Search and filters do not find the errors, and nothing says that a column is missing. No data is lost on
  save.
- **Why it happens:** above about 1,000 rows only a sample is looked at. The sample is meant for types and widths, but
  the keys are collected from it too. CSV passes the full key list and is not affected.
- **Fix:** collect the keys from every row (cheap) and keep the sample for types and widths. The log view grid gains
  too.

### EDC2-B4: A remote image page shows a broken picture after a restart, although its copy is in the cache
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `image/ImageEditor.ts:166-230` (`restore`), `:296-310` (`getRestoreData`); `image/image-pages.ts:22-34`
- **Trigger -> result:** Browser > "Open image in new tab" for an address with a signature that expires, or one that
  needs the network. Restart later. The page shows only the alt text, there is no message, and Save original fails. The
  image is on disk as `<id>.img`. The guide says a cached copy is used (`assets/guides/editors/image.md`, "Errors and
  limits").
- **Why it happens:** the first open sets `state.url` to the web address and writes the cache "for offline restart". The
  descriptor keeps that `url`. On restore `url` is set, so neither branch that calls `tryRestoreFromCache()` runs. The
  pipe is not saved and there is no `filePath`, so `ensurePipe()` does nothing.
- **Fix:** when `loadAnnotationDimensions()` finds that a web `url` does not load, call `tryRestoreFromCache()` and
  measure again; report a failure when there is no copy. See EDC2-3.

### EDC2-B5: A new row in a list of plain values is saved as an object
- **Severity:** Medium   - **Status:** CONFIRMED (codec run)   - **Origin:** new since 2026-12-21 (before, every plain
  JSONL line became an object)
- **Where:** `grid/formats/GridCodec.ts:48-68` (`wrapPlainRows`), `grid/GridEditor.ts:523-527` (`newRow`)
- **Trigger -> result:** A JSON file `["a","b"]` (or JSONL with one value per line). The user adds a row and types
  `new`. The file becomes `["a","b",{"value":"new"}]`. A program that reads a list of strings breaks. An array of arrays
  gets `{"0":"new"}` in the same way.
- **Why it happens:** "this row is a plain value" is stored per row key at parse time. A row made later has a new key.
- **Fix:** the document decides from all parsed items: when every item was plain, a new row is plain too; when every
  item was an array, a new row is an array. Give `GridDocument` a `newRow()` that `GridEditor.newRow` uses, so the
  format owns it.

### EDC2-B6: One cell edit still changes text the user did not touch
- **Severity:** Medium   - **Status:** CONFIRMED (codec run)   - **Origin:** older; EPIC-256 set the goal "changes that
  cell only"
- **Where:** `grid/formats/csv-codec.ts:91-125`, `json-codec.ts:29-37`, `jsonl-codec.ts:33-38`
- **Trigger -> result:** parse and write without any edit gives:
  - CSV: `"007",2` -> `007,2` and `""` -> empty (loaders that tell a quoted from an unquoted field read another value);
    blank lines are removed; a short row is padded (known, backlog); mixed line breaks become one kind; `5" pipe` ->
    `"5"" pipe"`.
  - JSON: any indentation becomes 4 spaces, so a compact or 2-space file changes on every line (a documented choice);
    `1.0` -> `1`, `1.50` -> `1.5`, `1e5` -> `100000`; keys that look like integers move to the front; `\u00e9` -> the
    letter itself.
  - JSONL: `{"a": 1.0, "b": 2}` -> `{"a":1,"b":2}` on **every** line; blank lines are removed.

  The result: a one-cell change is a diff over the whole file, and a typed reader (Python) sees `1` where `1.0` was.
- **Why it happens:** the write-back starts from values. The source text of rows nobody touched is gone.
- **Fix:** EDC2-1. Smaller step: keep the file's indentation in `textLayout`.

### EDC2-B7: Large JSON with ordinary 16-digit decimals opens about 6 times slower
- **Severity:** Low   - **Status:** CONFIRMED (measured)   - **Origin:** new since 2026-12-21
- **Where:** `grid/utils/exact-numbers.ts:12,59-73` (`MAY_BE_INEXACT`, the reviver)
- **Trigger -> result:** 400,000 rows, about 85 MB. With values such as `1.37` the codec needs 0.8 s. With computed
  values such as `137.00000000000003` it needs 4.6 s, on the UI thread, and again after every outside change.
- **Why it happens:** the cheap test matches any 16 digits in a row, which is how JavaScript and Python print most
  computed doubles. Then the reviver runs for every value of the file.
- **Fix:** make the test match the rule in `isInexactNumberText`: an integer of 16 or more digits, a decimal of 18 or
  more digits, or a 3-digit exponent.

### EDC2-B8: Switching to an editor that loads the file itself does not check anything after the wait
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older; the host transfer got these checks in EPIC-256,
  this path did not
- **Where:** `base/editor-switch-strategies.ts:57-78` (`rebuildEditorOverFile`), also used by
  `board/editor-switch-strategies.ts:85`; `:123-152` (folder switch)
- **Trigger -> result:** The user switches from Text to a board that opens the file itself, on a slow share. (1) Text
  typed while the board loads is thrown away without a question, because the question was asked before. (2) When the
  page is closed meanwhile, `setMainEditor` (`PageModel.ts:456-463`) attaches the new editor to the closed page, and
  nothing disposes it: its file watch lives on. (3) When another switch or a navigation finished first, it is replaced.
- **Fix:** EDC2-2: ask with `page.leave.confirmLeave`, check `page.leave.covers(oldEditor)` after the load, and dispose
  the new editor when the page is closed or has moved on.

### EDC2-B9: Markdown search loses the current match when the number of matches stays the same
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `markdown/MarkdownBodyView.ts:389-406`, `markdown/MarkdownBlockView.ts:444-451`
- **Trigger -> result:** Type `conf`, then `config`, with 3 matches both times. The document is rendered again, no match
  is marked as current, and the view does not scroll. The counter still says 1 of 3.
- **Why it happens:** "scroll to match" runs only when the index or the count changes. The new text has the same two
  values.
- **Fix:** send `scrollToMatch` after every render that has a highlight. It goes away with EDC-6 of the first round.

### EDC2-B10: The Image Viewer never shows a changed image file
- **Severity:** Low   - **Status:** PLAUSIBLE (the path is traced; not established: whether it is intended. The guide is
  silent)
- **Origin:** older
- **Where:** `image/ImageEditor.ts:134-140`
- **Trigger -> result:** Open `plot.png`, then let a script write it again. The page keeps the old picture until it is
  opened again; text pages reload. "Open in Drawing" and "Save original" read the **new** bytes, so they give a picture
  that is not on screen. After "Save as PNG" over the original, the marks stay on the page and return over the flattened
  picture after a restart.
- **Why it happens:** `onChanged` loads only when there is no image yet.
- **Fix:** without marks, load again and revoke the old blob URL. With marks, keep the picture and say that the file
  changed.

## Refactorings

### EDC2-1: Write the rows nobody touched from their source text
- **Priority:** P2   - **Effort:** M   - **Where:** `grid/formats/*`, `grid/utils/exact-numbers.ts`,
  `grid/GridEditor.ts:733-774`
- **Problem:** every format lists what it must remember (header text, extra fields, line break, exact numbers, plain
  values), and the list is never complete (EDC2-B5, B6, B7).
- **Refactor:** `GridDocument` keeps the source slice of each record by row key: the raw record for CSV (`csv-parse` can
  return it), the line for JSONL, the text between top-level commas for a JSON array (a small scanner). `GridEditor`
  collects the keys of touched rows: `onEdit`, `editRow`, and all rows after `onUpdateRows` or a column change.
  `serialize(rows, columns, touched)` writes slices for the others, with the original gaps between them.
- **Payoff:** "one cell edit changes one line" becomes true for all three formats at once. Writes get cheaper (today
  about 1 s per edit for 85 MB). `exact-numbers` is needed only for touched and shown values.
- **Risk / contracts:** deleted, inserted and reordered rows need a rule for the gaps. Keep today's writer for touched
  rows and for documents without slices. The guide's "four-space indentation" sentence changes.

### EDC2-2: One owner for "install the new editor after a wait"
- **Priority:** P2   - **Effort:** S   - **Where:** `base/host-transfer.ts:18-75`,
  `base/editor-switch-strategies.ts:57-78,123-152`
- **Problem:** three strategies end with `await load; page.setMainEditor(next)`. Only the host transfer checks "closed",
  "moved on" and "new edits", and only it disposes the loser (EDC2-B8, guardrail 13).
- **Refactor:** `installLoadedEditor(page, expectedMain, next, stillAllowed?)` in `host-transfer.ts`, used by all three.
- **Payoff:** a new switch strategy cannot forget the checks.
- **Risk / contracts:** reusing an attached folder editor (`findReusableFolderEditor`) must not dispose it.

### EDC2-3: Give the Image Viewer one owner for "where the picture comes from"
- **Priority:** P3   - **Effort:** M   - **Where:** `image/ImageEditor.ts:71-242,312-337`
- **Problem:** `restore()` decides between `url`, pipe, blob and cache file in six branches, and the reasons live in
  comments. EDC2-B4 and B10 are combinations nobody listed. The rest of the class is clean.
- **Refactor:** `ImageSource` with `load(signal)` -> `{ blobUrl } | { webUrl } | { failure }`, the order source -> cache
  written once, plus `reload()`, the watch, the cache file and `dispose()`. The editor keeps state, annotations and
  export.
- **Payoff:** EDC2-B4 and B10 are fixed in one place, and a new source kind touches one file.
- **Risk / contracts:** session-only images must not be cached or loaded by an `<img>` (`image-pages.ts:25`).

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| EDC-1, EDC-2, EDC-3, EDC-7 | done | EDC-2 for the host transfer only (EDC2-2); EDC-3 continues in EDC2-1 |
| EDC-4 | open | Still about 200 lines. `GridEditorView.onUpdate` still forgets the search box. Each new editor copies the pattern. Still P2 |
| EDC-5 | partly | The guide is now complete and marks the silent steps. `EditLinkDialogView.ts:36` still lists targets by hand. P3 now |
| EDC-6 | open | Still a full render per typed character and two renders on open (`MarkdownBlockView.ts:342` forces the second). P2 |
| EDC-8 | not checked | Agent 14 |
| EDC-9 | mostly done | Uses the shared host. Only the name `CompareEditor` for a view is left; a rename is optional |
| EDC-10 | partly | The size has one owner. The tool list still exists three times; `onCommit` is still dead |
| EDC-11 | open | `ImageActionsToolbarView` still compares name prefixes; a failed copy is silent for `html-`. P3 |

## Small items

- `image/ImageEditor.ts:220-222`: the background cache write is not stopped by `dispose()`; close a web image page
  before it ends and `<id>.img` stays in the cache folder.
- `GridEditor.ts:602-617`: `addRows(count, insertIndex)` counts displayed rows when the grid is mounted and file rows
  when it is not. The script help does not say which.
- `grid/index.ts:22-36`: no code imports these re-exports. Delete them. `GridEditor.ts:134,776-780`: empty section
  comments.
- `uikit/DataGrid/index.ts:116,122`: `csvToRecords` and `rowsToCsvText` of av-grid are re-exported and not used in
  `src/`; a reader now finds two `csvToRecords`. `core/utils/csv-utils.ts:4` `recordsToCsv` is not used in `src/`
  either.
- `ColumnsOptions.ts:50,58,65,326-339`: "Type", "Filter", "Key*", "Duplicate key", "Key is required", and
  `GridBodyView.ts:309-313` (row count label) are not in the message catalog.
- `base/PageToolbarView.ts:46-57,254-257`: the switch widget still recomputes its options on each keystroke and scans
  the whole text of JSON and JSONL files (`editor-matchers.ts:88,117-120`).
- `base/editor-catalog.ts:165`: `switchOptions` is still only another name for `switchCandidates`.
- `base/EditorModel.ts:330-346`, `archive/ArchiveEditor.ts:67-71`: doc comments of removed members still stand above
  others.
- `markdown/MarkdownBodyModel.ts:68-71`: still `queue` or `typedQueue` for one object.
  `mermaid/MermaidEditor.ts:105-125`: the saved settings are still read twice. `markdown/CodeBlock.ts:132`: the contrast
  fix still runs in light mode.
- `monaco/paste-rich-text.ts:17-49` (`hasRichContent`, `extractRichPasteFormats`) and
  `translate-text-segmentation.ts:150` (`translationLimits`): not used.
