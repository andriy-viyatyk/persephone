# US-2686: Data grid, from persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md). Status: implemented, not reviewed.

## Goal

All tables of Persephone are the kit's `AVGrid`, and the package `av-grid` is gone. So is `uikit/DataGrid`, the wrapper around it with its own tooltip.

## What became of each

| Where | Now |
|-------|-----|
| Grid editor (JSON, JSONL, CSV) | `AVGrid` directly in `GridBodyView`. All options are given again at every change, because the grid compares them itself |
| Columns of the Grid editor | two buttons: the kit's list to show, hide and order them (`grid-columns`), and Edit Columns for names, types, adding and deleting (`grid-edit-columns`) |
| Git Tree, File History | `AVGrid` directly in `GitTreeView` |
| Changed files | `AVGrid` directly in `FileGridView` |
| Environment variables, tables in the log | `AVGrid` directly in their views |
| Lists on the engine alone: search results, tiles of links, log | `RenderGrid` and `MeasuredRowGrid` from `@persephone-ui/render-grid` |

`uikit/kit-grid.ts` exports the grid with its stylesheet and its texts. Types and plain functions come from `@persephone-ui/av-grid`. The texts of the grid are
Persephone's messages for the first time (`i18n/grid-texts.ts`); they were always English before. The kit wasn't changed for this task.

## Behaviour that changed

- **Filters:** every column offers all conditions of the kit, so the choice "options" or "text" in Edit Columns is gone, and a stored one is ignored. Stored filters are still read.
- A column in which all texts are days opens its filter with a calendar.
- "Reset" in the list of columns returns to what the file says, also after a restart: the grid gets the plain columns first and the remembered layout after that.
- **Scripts:** `page.editor.filters` gives conditions such as `{ op: "in", values: [...] }`; before it was a list for "options" and `type: "text"` for texts.
- The lanes of the Git Tree run through from row to row.
- The full text of a cell that is cut off is the kit's tooltip.

## Checks

- `npm run typecheck`, the strict gate, import cycles, describe tables, ESLint for the changed files.
- Tried in the running application: filters (list, days, bar, reload), hiding a column and Reset after a reload, Edit Columns with a new name and another type, editing, adding and
  deleting rows, a number too large for a double, search, broken text, switching to the text and back, CSV with header row, context menus, Git Tree, changed files, File History with
  L and R, environment variables, a table in the log, tiles; the grid in the themes Persephone, Persephone Light and Monokai.
- A filter in the form of the old version is taken by the grid (checked in a unit test that was not kept).
- Not tried: pasting from Excel, dragging a column, "Load more" of the Git Tree, a production build, Linux.
