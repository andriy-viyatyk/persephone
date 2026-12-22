# US-2464: Grid rows survive Compare mode; a late write never replaces newer text

Epic: [EPIC-256](../../epics/EPIC-256.md). Finding:
[EDC-B4](../../reviews/code-review-2026-12-21/08-editors-content.md), and the Grid part of the EPIC-255 follow-up
("For roadmap item 1.3").

## Goal

Rows added or deleted in the Grid are still there after the Grid view is rebuilt (Compare mode, loading shell), and a
Grid write that is still waiting never rewrites text that arrived after the edit.

## Background

- `GridEditor._rows` (`src/renderer/editors/grid/GridEditor.ts`) is only the seed for a new view. av-grid replaces its
  row array on add and delete, so while a grid exists the rows live in `grid.getRows()`.
- `setGrid(null)` clears `gridPort` without taking the rows back. Compare mode and the loading shell dispose the view
  while the model lives on (`PageContentView.sync` -> `clearContent`), so the next view starts from the old seed.
- A grid edit is written one microtask later (`scheduleSerialize`, flag `_serializeQueued`). The microtask writes only
  while the flag is still true.
- A content change from outside reaches `reparseRows` synchronously inside `changeContent` (state dispatch ->
  `ContentHostSlot` content fan-out), so before that microtask. The write then serializes the **new** rows over the new
  text: the text is reformatted (indentation, line breaks, final newline), and text that does not parse becomes `[]`.

### Order at view disposal

- `GridBodyView.dispose` disposes its child `DataGridView` first. `VanillaView.dispose` runs the registered disposers
  (`grid.destroy()`) **before** `onDispose` (`onGrid(null)`), so `setGrid(null)` is reached **after** `destroy()`.
- `getRows()` returns `model.options.rows` without an "is destroyed" check, and `destroy()` does not clear it, so it
  still answers with the live rows.
- `setGrid(null)` is called twice: from `DataGridView.onDispose` (through `onGrid`) and from `GridBodyView.onDispose`.
  The second call finds the port empty and must leave `_rows` alone. `releaseGridHandles` in `onUpdate` can also call
  it with no port attached.
- Other state av-grid owns: columns (add, delete, resize, order, hidden) reach the model through `onColumnsChange`;
  sort, filters, search and focus with its selection are in model state and are applied to the new grid. Lost: scroll
  position, and text typed in a cell editor that is still open (`destroy()` cancels it, see "Seen, not in scope").

### A waiting write and a changed host

| Path | What happens to the waiting write | After this task |
|------|-----------------------------------|-----------------|
| Script writes `page.content` in the same tick | Reparse runs first, then the write reformats the new text | Dropped |
| Edit made after that content write, same tick | `scheduleSerialize` | Written: it sets the flag again. An earlier microtask that sees it writes the same current rows |
| File watcher, save, "Reload" question (`SourceSync`) | `flushPendingEdits` runs before the read and before apply | Already correct |
| `SourceSync.reload()` (replaces the text, drops edits), first load | Reparse | Dropped |
| Lock, unlock, password change | `TextFileEncryptionModel.change` flushes before the snapshot and after `compute`; no await before `transition` | Already correct |
| Script writes cipher text | `write()` refuses a locked host | Dropped |
| CSV delimiter or header row change | Reparse replaces the rows with the old text; the edit is lost | Flushed first |
| Compare: typing on the right side | `changeContent` -> reparse; the edit before Compare was written long ago | Already correct |
| Compare entered in the same tick as a mutation | View disposed, then the microtask serializes `_rows` (the old seed) | Correct: `_rows` holds the live rows |
| View disposal otherwise (close, move) | As above | Correct |
| Editor switch | `extract` removes the flush hook and the host; a still waiting write would do nothing | Not reachable: both switch paths await `createEditor` before `switchFrom`, so the microtask has run. US-2462 adds the flush before extraction |

**Rule:** dropping the flag in `reparseRows` is enough. Every content change that the Grid did not write itself goes
through `reparseRows`, so a `document-state` snapshot adds nothing. A content write equal to the current text fires no
event, and the waiting edit is written: nothing newer exists, so that is correct.

`setDelimiter` and `toggleWithColumns` must call `flushPendingEdits()` before they change state: the write then uses the
old options, and the reparse reads it with the new ones. Flushing later (in the state subscriber) is too late, because
`codecOptions()` already returns the new values.

### Links, Env Vars, Log view

Links and Env Vars compare `data` with `lastSerializedData`; `loadData` sets both, so their 300 ms debounce writes
nothing after a reload. Log view differs: see "Seen, not in scope".

## Implementation plan

All code changes are in `src/renderer/editors/grid/GridEditor.ts`.

- [x] Write the tests (below) and run them on the unfixed code.
- [x] `setGrid`: take the live rows back.

```ts
// before
if (grid) this.gridPort.attach(grid);
else this.gridPort.clear();

// after
if (grid) {
    this.gridPort.attach(grid);
} else {
    // The grid owns the row array. Take it back, or the next view starts from the old rows.
    // `getRows` still answers here, although the grid is already destroyed.
    const live = this.gridPort.get();
    if (live) this._rows = live.getRows() as any[];
    this.gridPort.clear();
}
```

- [x] Change the `_rows` comment: it is the seed, and holds the rows again while there is no grid.
- [x] `reparseRows`: drop a waiting write. First statement of the method, before the encryption gate.

```ts
reparseRows(content: string): void {
    // The rows now come from this text: a waiting write belongs to rows that are gone.
    this._serializeQueued = false;
```

- [x] CSV options: write a waiting edit first.

```ts
// before
setDelimiter = (delimiter: string): void => {
    if (delimiter === this.state.get().csvDelimiter) return;
    this.columnSettings.forget();

toggleWithColumns = (): void => {
    this.columnSettings.forget();

// after
setDelimiter = (delimiter: string): void => {
    if (delimiter === this.state.get().csvDelimiter) return;
    this.flushPendingEdits();
    this.columnSettings.forget();

toggleWithColumns = (): void => {
    this.flushPendingEdits();
    this.columnSettings.forget();
```

- [x] Run the new tests again; `npm run typecheck`, `npm run lint`.
- [x] Short live smoke test (Grid + Compare).

## Tests

New file `integration-test/tests/editors/grid/live-rows.test.mjs`. Run only this file:
`npm run test:ui -- --area editors/grid --test "Live rows"`. No full or area-wide run. Every test name starts with
`Live rows`. Target: under 1 minute.

Shared helpers: `open` from `../../helpers/pilot-helpers.mjs`, `closePage` from `../helpers.mjs`; copy `cell`,
`editCell`, `save` and `lines` from `columns-kept.test.mjs`. Close every page in `finally`. Fixtures are under
`us-2464-live-rows/`. "Script" means one `ctx.script(...)` call with
`const p = app.pages.findPage(ID);` first and `true;` last, with no `await` between the statements. "Content" means
``ctx.callText(`pages[${JSON.stringify(id)}].content`)``.

### (a) Live rows: rows added and deleted in the Grid survive Compare mode

1. `left = open(ctx, 'us-2464-live-rows/compare/people.csv', 'name,city\nAda,Kyiv\nBo,Lviv\nCy,Riga\n', 'grid-csv')`.
2. `await ctx.app.pages[left.id].editor.setCsvWithColumns(true)`; wait `rowCount === 3`.
3. Write `us-2464-live-rows/compare/other.txt` = `other\n`, `right = ctx.app.pages.openFile(...)`,
   `ctx.app.pages.group(left.id, right.id)`.
4. Click `cell(0,'name')`, press `Control+Insert`; wait `rowCount === 4`.
5. `editCell(cell(0,'name'), 'di')`, `editCell(cell(0,'city'), 'oslo')`.
6. Click `cell(2,'name')` (Bo), press `Control+Delete`; wait `rowCount === 3`.
7. `ctx.app.pages.compare.enter(left.id)`; wait until `[data-name="compare-exit"]` is visible.
8. Click `[data-name="compare-exit"]`; wait `pages.compare.pairs` is `[]` and `cell(0,'name')` is visible.
9. Expect `editor.rows.map(r => r.name)` to equal `['di','Ada','Cy']`.
10. `editCell(cell(2,'city'), 'bern')`, then `save` (Ctrl+S).
11. Expect `lines(file)` to equal `['name,city','di,oslo','Ada,Kyiv','Cy,bern']`.

Unfixed: step 9 fails with `['Ada','Bo','Cy']`.

### (b) Live rows: a content write in the same tick is not rewritten by the Grid

One page: `open(ctx, 'us-2464-live-rows/script/data.json', '[{"name":"Ada"},{"name":"Bo"}]\n', 'grid-json')`.

1. Script: `p.editor.addRows(1); p.content = '[{"name":"script"}]';`. Expect content to be exactly
   `[{"name":"script"}]`, `editor.rows` to equal `[{name:'script'}]`, `rowCount` 1.
   Unfixed: content is the same data indented over several lines.
2. Script: `p.content = '[{"name":"first"}]'; p.editor.addRows(1);`. Expect `JSON.parse(content)` to equal
   `[{name:'first'},{}]` and 2 rows. Passes before and after (guard: the later edit must be written).
3. Script: `p.editor.addRows(1); p.content = '[{"name":"second"}]'; p.editor.editCell('name', p.editor.rowKeys[0], 'changed');`.
   Expect `JSON.parse(content)` to equal `[{name:'changed'}]`. Passes before and after (guard).

A second test with its own page (same content, `us-2464-live-rows/invalid/data.json`), so that it runs on the unfixed
code even when the first one stops early. Script: `p.editor.addRows(1); p.content = 'not json';`. Expect content to be
exactly `not json`. Unfixed: `[]`.

### (c) Live rows: changing a CSV option keeps an edit made in the same tick

1. Page 1: `open(ctx, 'us-2464-live-rows/delimiter/data.csv', 'a1,b1\na2,b2\n', 'grid-csv')`. Script:
   `p.editor.editCell('a', p.editor.rowKeys[0], 'z'); p.editor.setCsvDelimiter(';');`.
   Expect `lines(content)` to equal `['z,b1','a2,b2']` and `editor.rows` to equal `[{a:'z,b1'},{a:'a2,b2'}]`.
   Unfixed: `z` is gone (the old rows are written back).
2. Page 2: `open(ctx, 'us-2464-live-rows/header/data.csv', 'name,city\nAda,Kyiv\nBo,Lviv\n', 'grid-csv')`. Script:
   `p.editor.editCell('b', p.editor.rowKeys[2], 'z'); p.editor.setCsvWithColumns(true);`.
   Expect `lines(content)` to equal `['name,city','Ada,Kyiv','Bo,z']` and `editor.rows` to equal
   `[{name:'Ada',city:'Kyiv'},{name:'Bo',city:'z'}]`.
   Unfixed: the last line is `Bo,Lviv`.

### Results (2026-12-22)

| Test (`Live rows: ...`) | Unfixed code | Unfixed failure | After the fix |
|---|---|---|---|
| rows added and deleted survive Compare mode | fails, as expected | names are `Ada, Bo, Cy` | passes |
| a content write in the same tick is not rewritten | fails, as expected | content is indented over several lines | passes |
| a Grid edit after a content write is still written (guard) | passes | | passes |
| invalid content written in the same tick stays | fails, as expected | content is `[]` | passes |
| changing the CSV delimiter keeps an edit | fails, as expected | rows are `a1,b1`, `a2,b2` (`z` lost) | passes |
| turning the CSV header on keeps an edit | fails, as expected | last line is `Bo,Lviv` | passes |

After the fix: `npm run test:ui -- --area editors/grid --test "Live rows"`, 6 passed, 0 failed. `npm run typecheck` and `npm run lint` pass.

Changes to the specified steps: the two guard steps of (b) and the two pages of (c) are separate tests, so each runs
on the unfixed code; each same-tick script is followed by a 500 ms wait before the assertions.

## Seen, not in scope

- **Log view, late write over newer text** (`editors/log-view/LogViewEditor.ts` `flushDirty`, `updateEntryInContent`;
  `JsonlLogDocument.appendIncremental`). Trigger: a script or the Text side of Compare changes an existing line while
  the line count does not shrink and the first entry keeps its id. The change is not parsed (only appended lines are),
  so a dialog answer or entry update that follows (or waits in the 300 ms debounce) writes the old in-memory entry over
  the newer line.
- **Log view, full reparse with a waiting update** (same files; `dirtyIndices` is not cleared by
  `loadContentIncremental`). The in-memory update is lost and the debounce re-serializes the new line at that entry.
  Result: reformatting only, not older data.
- **Links, Env Vars:** no late write over newer text found.
- **Open cell editor** (`DataGridView` -> `grid.destroy()` cancels it): text typed but not committed is lost when the
  view is disposed without a blur, for example Compare entered by a script.

### Backlog line

| Item | Description | Priority |
|------|-------------|----------|
| A board can write an older text over a reload | A content-host board that debounces `persephone.host.setContent` can send text built before a reload or an external change, and Persephone writes it over the newer text (`content-host-bridge.ts` `setContent`). Give `host.content` a version that `content.set` sends back, and drop a write made for an older one (bump `BOARD_BRIDGE_VERSION`). EPIC-255 / EPIC-256 follow-up. | Medium |

The fix needs a bridge change because the frame has already received the new text when the late call arrives, so
without a version in the message neither side can tell that the board's text was built on the older one.

## Concerns

All resolved.

- **`getRows()` after `destroy()`** is av-grid behaviour, not a documented promise. Test (a) fails if an upgrade changes
  it.
- **Same array, not a copy:** `_rows` takes av-grid's array. The old grid is destroyed, so model writes to it
  (`addRows` without a grid) are safe.
- **US-2462 and US-2463:** no common code with US-2462. US-2463 changes `GridEditor` later and keeps these three rules.
  The tests compare CSV by lines and JSON by value (except step (b)1, which needs exact text), so they stay valid.

## Acceptance criteria

- [x] Rows added and deleted in the Grid are shown after Compare mode, and the next edit saves them.
- [x] A content write after a grid mutation in the same tick leaves exactly the written text.
- [x] A grid mutation after a content write in the same tick is written.
- [x] A CSV delimiter or header change keeps an edit made in the same tick.
- [x] The new tests failed on the unfixed code as described and pass after the change.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/grid/GridEditor.ts` | `setGrid(null)` takes the rows back; `reparseRows` drops the waiting write; `setDelimiter` and `toggleWithColumns` flush first |
| `integration-test/tests/editors/grid/live-rows.test.mjs` | New tests |

No change needed: `grid/GridBodyView.ts`, `uikit/DataGrid/DataGridView.ts`, `ui/app/PageContentView.ts`,
`editors/base/content-host-slot.ts`, `editors/base/TextHostEditorModel.ts`, `editors/base/view-port.ts`,
`core/utils/echo-guard.ts`, `editors/content-host/*`, `editors/compare/CompareEditor.ts`,
`scripting/api-wrapper/GridEditorFacade.ts`, av-grid, user guides.
