> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# Data grid, from kit to application (KGRD)

## Verdict

The area is in good shape. The grid's core for editing, paste, undo of an edit and saving was hardly touched by the copy, and Persephone's new code around it is
smaller than the old wrapper and keeps widths, order, sort, filters and focus. I found no way in which the migration itself loses edited data. The worst problem is
older than the migration: in a CSV without a header row, a column that was moved once swaps places in the file again and again. The new list of columns
makes moving columns much easier, so it matters more now. The other faults are in the new features: days in filters, the list of columns, and the menu of tables in the log.

"Reproduced" below means a small vitest script with the real source of the kit and of Persephone (happy-dom), not the running application.

## Bugs

### KGRD-B1: In a CSV without header row, a moved column changes places in the file at every later visit
- **Severity:** High (the user's file is changed without being asked). It was the same in `50fe39f56`; the new list of columns only makes it more likely.
- **Certainty:** Reproduced for codec and settings; the way through `GridEditor` is traced.
- **Where:** persephone `src/renderer/editors/grid/GridEditor.ts:388` (`columnSettings.apply`), `:505` (`remember`), `:756` (`serialize`); `GridColumnSettings.ts` `apply`.
- **Cause:** Without a header the keys are letters by *position* (a, b, c). The order is remembered by key, `[b, a, c]`. The first write puts the fields into the new order, so at the
  next parse the first field is "a" again. The remembered order is then applied a second time, and the next write swaps the two columns back. Widths and hidden columns
  belong to the wrong column after each such write, too.
- **How to see it:** Open `1,Ann,x` as a grid without header. Move column b to the front, edit a cell: the file is `Ann,1,x`. Switch to text and back to the grid (or restart), edit
  any cell: the file is `1,Ann,x`. Again: `Ann,1,x`. My script did four visits, with a swap each time.
- **Fix:** In `GridEditor`, after a headerless CSV was written, remember the settings under the keys that the next parse will give: the column at place *i* gets letter *i*
  (`columnLetters`). Only the remembered settings change, not the live keys. Add a test with two visits.

### KGRD-B2: The list of columns leaves out a column without a header text
- **Severity:** Medium (lost behaviour). **Certainty:** Reproduced.
- **Where:** kit `packages/av-grid/src/view/ColumnsButton.ts:124` (`nameOf(column).trim() !== ""`); persephone `src/renderer/editors/grid/components/ColumnsOptions.ts` (the checkbox "visible" is gone).
- **Cause:** `csv-codec` gives a column with an empty header cell the name `""` on purpose, and the kit's list skips columns without a name. Edit Columns, which could hide it before,
  can't any more.
- **How to see it:** Open `,name,city` / `0,Ann,Oslo` with the header row on (tables exported with a row index often look like this). The list has only "name" and "city". The first column can't be
  hidden, or moved there. If an earlier version stored it as hidden, only "Reset" brings it back, together with everything else. The rule "at least one column is shown" also
  doesn't count it.
- **Fix:** In the kit: leave out only status columns, and columns whose `name` is empty *and* that say `hideable: false`; for the others show the key (in brackets or grey). Or let the page say it with `hideable`.

### KGRD-B3: A filter for a day finds other rows than those that show this day
- **Severity:** Medium. **Certainty:** Reproduced.
- **Where:** kit `packages/av-grid/src/filterCondition.ts:225` (`dayTest`); persephone `src/renderer/editors/grid/utils/grid-utils.ts:120` (sets `filterType: "date"`).
- **Cause:** A text with a time, such as `2026-03-11T22:30:00Z`, is turned into a moment and compared with midnight of the *computer's* time zone. That is right for a column with `displayFormat: "date"`, where the
  cell shows the local day. The Grid editor has no `displayFormat`: its cell shows the raw text, whose day is the UTC one.
- **How to see it:** East of Greenwich, filter `[{"t":"2026-03-10T22:30:00Z"},{"t":"2026-03-11T09:00:00Z"},{"t":"2026-03-11T22:30:00Z"}]` by 2026-03-11 to 2026-03-11. The rows that remain read
  "2026-03-10T22:30" and "2026-03-11T09:00"; the one that reads "2026-03-11T22:30" is gone.
- **Fix:** In the kit's `rangeTest`: when the column has no date format and the value is a text that begins with `YYYY-MM-DD`, compare those ten characters ("conditions look at the text on the
  screen" is already the rule for texts). `dayTest` needs the `displayFormat` for it. Correct the sentence about the time zone in `types.ts`.

### KGRD-B4: One empty cell takes the calendar and the range away from a CSV column with dates
- **Severity:** Medium. **Certainty:** Reproduced.
- **Where:** persephone `src/renderer/editors/grid/utils/grid-utils.ts` `countType` and `:120`.
- **Cause:** An empty CSV cell is `""`. It counts as a text that is no date, so `dateCount !== stringCount`. The column then is an ordinary text column, whose menu has no range at all (`filterOps.ts`, `OF_KIND.text`).
  In JSON the same column with `null` works, because `null` isn't counted.
- **How to see it:** CSV with header, `n,closed` / `5,2026-01-02` / `50,`. The filter of "closed" offers list and texts only. Fill the empty cell and open the file again: it opens with the calendar.
- **Fix:** Don't count blank texts for the date decision (a `blankCount`, and `dateCount === stringCount - blankCount`). The filter's "Also rows without a value" is made for such columns.

### KGRD-B5: A right click in a table of the log opens two menus on top of each other
- **Severity:** Medium. **Certainty:** Reproduced with a stand-in for the global listener; the real path is traced.
- **Where:** persephone `src/renderer/editors/log-view/items/GridOutputView.ts:117` (`gridOptions`): the only grid without `onGridContextMenu: showGridContextMenu`.
- **Cause:** The kit's grid opens its own menu and only prevents the default. The event goes on to `document`, where `GlobalEventService.handleContextMenu` opens the application's menu ("Inspect") at the same point. The
  kit's menus don't close each other, so both stay open, and the second one covers "Copy".
- **How to see it:** `ui.show.grid(...)` or any script that writes a table to the log; right click on a cell.
- **Fix:** Add `onGridContextMenu: showGridContextMenu`, as in the other five grids. The option was missing before too, but the old adapter says that the grid's menu was replaced then.

### KGRD-B6: A filter opened from the header stays open over another page
- **Severity:** Low (needs the keyboard). **Certainty:** Reproduced (hidden host in happy-dom); Ctrl+Tab is traced through `KeyboardService`.
- **Where:** kit `packages/core/src/floating/follow.ts:65`, used by `packages/av-grid/src/view/FilterPopover.ts` (`followHeader`).
- **Cause:** A popover closes when its anchor is hidden, but only when the anchor is an element. The filter gives a function, because header cells are reused, and for a function "while there is none,
  everything stays where it is". So it can't tell "scrolled out of view" from "the whole grid is hidden". Opened from the filter bar it closes correctly.
- **How to see it:** Open a column's filter from its funnel, press Ctrl+Tab. The popover stands over the other page, and "Apply" filters the grid that nobody sees.
- **Fix:** An option of `follow` / `open`, such as `within: Element`: closed when this element isn't shown. `FilterPopover` gives the root of the grid.

### KGRD-B7: The small font of "Changed files" is gone
- **Severity:** Low (cosmetic). **Certainty:** Traced.
- **Where:** persephone `src/renderer/components/file-grid/FileGrid.css:10`.
- **Cause:** `[data-compact]` sets `--p-font-base: 12px`. The old grid read it; the kit's grid reads `--pk-font-size`, which is a fixed 14px. The rows are still 20 px high, so 14 px text stands in them.
- **How to see it:** Git panel, "Changes": compare the text size with the version before.
- **Fix:** Set `--pk-font-size: var(--pk-font-size-small)` there instead.

### KGRD-B8: While Edit Columns asks its question, an empty frame stays beside the dialog
- **Severity:** Low (cosmetic). **Certainty:** Traced.
- **Where:** persephone `src/renderer/editors/grid/components/ColumnsOptions.ts`, `ColumnsOptionsContentView.onMount` (`this.root.style.visibility`).
- **Cause:** `root` was the popover itself; now it is `.popover-content` inside of it. Only the content is hidden, and border and background of `.pk-popover` stay.
- **How to see it:** Edit Columns, change a text column with a word in it to "number", Apply.
- **Fix:** Delete the line and its comment. The dialog is modal and in the top layer, so the popover can't cover it any more.

## Refactoring

### KGRD-R1: Don't give the grid its own rows again at every change
- **Where:** persephone `GridBodyView.ts` `gridOptions` / `updateGrid`.
- **Problem:** The comment says "the grid compares with what it has". That is true for columns, search and filters, but not for `rows`: rows that come together with columns always run search, filters and
  sort again. `updateGrid` runs for each step of dragging a column's edge and for each letter of the search. Measured with 100,000 rows, 10 columns, a sort and a search:
  **104 ms for each mouse step** while resizing, 0 ms when `rows` is left out. The old wrapper did the same, so it isn't a regression, but one can feel it.
- **Proposal:** Leave `rows` out in `updateGrid`, because `rowsForGrid()` only returns the array that the grid already has. Give them only when the model or the grid has changed.
- **Worth:** P1. **Size:** S.

### KGRD-R2: Ranges for numbers in CSV files
- **Where:** persephone `grid-utils.ts` `detectColumns`; kit `filterOps.ts` `OF_KIND`.
- **Problem:** All values of a CSV are texts, so no CSV column ever offers "is in the range", although `rangeTest` could read "50" as a number. Users will miss it first in CSV files.
- **Proposal:** Let the detection say that all texts of a column are numbers, as it does for dates, and set only what the filter needs, never `dataType` (that would change what is written). `filterType: "number"`
  opens with the range instead of the list, against the user's decision for number columns, so the kit needs a way to say "numbers, but open with the list", or the page gives `filterOps`.
- **Worth:** P2. **Size:** M.

### KGRD-R3: `filterType: "date"` outlives a change of the type
- **Where:** persephone `ColumnsOptions.ts` `updateColumns` (`...existing`).
- **Problem:** A column of dates that is changed to "number" or "boolean" keeps the calendar as its filter until the file is parsed again.
- **Proposal:** Drop `filterType` when `dataType` changes.
- **Worth:** P3. **Size:** S.

## Checked and fine

- **Kit:** reading, testing and naming of conditions (`filterCondition`, `filterOps`, `filterPresets`, `filterRows`); filters in the forms that older versions stored, also "(undefined)" and objects after JSON (tried);
  no change event for the same filter given again; the popover with list, texts, numbers and days, and that no half-finished range gets to `readCondition`; `NumberRange`; the filter bar and its focus;
  `ColumnArrangement` (what counts as the page's and as the user's, Reset, added and renamed columns); `orderedKeys`; CSV writer and reader of `core` against the old ones; `DataCell`, `HeaderCell`, select column,
  cell tooltips; the options editor in the cell and its keys; the context menu; the changes in `RenderGrid`; the order in which options are applied (rows before columns when both come).
- **Persephone:** `GridBodyView` and `GridEditor` against the old wrapper: creating, taking over and giving back the rows, restoring widths, order, hidden columns, sort and focus, Reset after a restart, read-only state,
  error state; Edit Columns (rename, swap, delete, new type, exact numbers, the question about numbers); toolbar and list button when the grid comes and goes; `GitTreeView` (selection, load more, width of the graph, saved layout,
  L and R); `FileGridView`; environment variables grid; log table (saved widths, rows added by a script); `RevisionPickerView`; facade `page.editor` and its types; translated texts; class names and
  variables of the grid that Persephone uses.
- **Not done:** nothing was looked at in the running application. Not read closely: `LinksTilesView`, `LogBodyView` and `PooledRowHost` on the engine alone (only their diff), the visual side of `filters.css`, the
  kit's calendars, `MultiList` beyond what the grid uses, stories and documents of the kit. The parts of the grid that didn't change since the copy were not reviewed again.
