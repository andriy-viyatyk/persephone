# US-2693: Grid, filters and dates

Part of [EPIC-294](../../epics/EPIC-294.md). In persephone-ui-kit (commit `7f99e12`) and in Persephone. What changed in the kit is in its `CHANGELOG.md`.

## Goal

A filter finds the rows that the user sees, a column can be hidden and brought back whatever its header says, and typed numbers and dates mean what is written.

## What was done

| Finding | Cause | Repair |
|---|---|---|
| **KGRD-B2** | The list of columns left out every column without a name. | Kit: it is there under its key, "(a)". Only a column of buttons isn't: an empty name and `hideable: false`. |
| **KGRD-B3** | A text with a time became a moment in the time zone of the computer. | Kit: a text that stands in the cell as it is counts by its first ten characters. |
| **KGRD-B4** | An empty CSV cell is `""` and counted as a text that is no date. | `grid-utils.ts` counts blank texts by themselves. |
| **KGRD-B5** | The only grid without `onGridContextMenu`: its menu and that of the application opened. | `GridOutputView` gives it. |
| **KGRD-B7** | The compact file list set a variable that the kit's grid doesn't read. | It sets `--pk-font-size`. |
| **KGRD-B8** | Edit Columns hid its content during the question, but not the frame around it. | It stays as it is: the dialog is always above it. |
| **KGRD-R1** | The grid searches, filters and sorts again when its rows are given again, and `GridBodyView` gave them at every change. | It gives them only when they are others. In the kit the same array means "changed in place", so the repair is here. |
| **KGRD-R3** | The kind of filter stayed when the type of a column changed. | Edit Columns drops it, and a filter that is set there: its values are of the old type, and the list `"12"` finds no number 12. |
| **KADV-B2, B7, B8** | See the review. | Kit: "0,125" is a decimal; the filter takes 9999-12-31 and years before 1900, another date field says that the year is the problem; after February the arrow key gives the day of before. Persephone has the new text `uikit.yearFarAway`. |

Found while trying it: when the page was hidden while Edit Columns was open, the popover went, but its model stayed, and the next press on the button did nothing. `onDismiss` closes the model too.

**Left out:** KGRD-R2 (ranges for numbers in CSV files), a new feature that wasn't asked for.

## How it was tried

In an application of its own (profile `dev`), with invented files, before and after the change, with real clicks and keys:

- **CSV with an empty first header:** the column is in the list, can be hidden and shown; the text of the file is unchanged.
- **CSV with dates and an empty cell:** the filter opens with the calendar and offers "Also rows without a value".
- **JSON with times in UTC**, east of Greenwich: the filter for March 11 leaves the two rows that read March 11; before, it left one of March 10 and lost one.
- **Edit Columns:** two columns to "number", with words in them: the question stands above the popover; Cancel leads back, Yes applies; the filter of the column is gone and opens with the list.
- **100,000 rows** with a sort and a search: one step of another width takes 1 ms in place of 31.
- **Rows:** a row added and edited, text changed from outside, an empty text and another one, the other editor and back, another file in the same page.
- **Table in the log:** one menu, with "Inspect". **Git "Changes":** 12 px.
- **New text:** in a date field made from Persephone's own module, not in the filters of a Mneme root.

**Not tried:** the files of a commit in the Git tree (the same component as "Changes"), a computer west of Greenwich, other languages, Linux. No UI test was run or written, as decided in EPIC-293.

## Files

- `src/renderer/editors/grid/`: `GridBodyView.ts`, `components/ColumnsOptions.ts`, `utils/grid-utils.ts`
- `src/renderer/editors/log-view/items/GridOutputView.ts`, `src/renderer/components/file-grid/FileGrid.css`
- `src/renderer/controls/`: `control-text.ts`, `kit-dates.ts`; `src/renderer/i18n/startup.ts`, `src/shared/i18n/en/uikit.ts`
- `ui-kit` at `7f99e12`
