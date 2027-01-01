---
title: "Grid Editor"
audience: both
summary: "View and edit tables, rows, and columns in JSON, CSV, and JSONL Grid pages."
editorId: ["grid-json", "grid-csv", "grid-jsonl"]
---

# Grid Editor

Grid is a spreadsheet-like editor for tabular JSON, CSV, and JSONL data. The three script-facing
ids share one surface: `grid-json`, `grid-csv`, and `grid-jsonl`.

## How to Open

- Open a `.json` array or single object and choose **Grid** in the page toolbar.
- Open a `.csv`, `.jsonl`, or `.ndjson` file and choose **Grid**.
- Files named `.grid.json`, `.grid.csv`, or `.grid.jsonl` open directly in the matching Grid module.
- Use the arrow beside **+** and choose **Grid (JSON)**, **Grid (CSV)**, or **Grid (JSONL)**.

On a new or extensionless page, choose **JSON**, **CSV**, or **JSONL** from the tab's language menu,
then choose the matching **Grid** option in the page toolbar.

## Layout

```
+---------------------------------------------------------------------+
| [Nav] [Back][Forward] [Columns] [Edit Columns] [CSV Options]   [Search] [Editor switch] | toolbar: history and column controls left; search and switch right
+---------------------------------------------------------------------+
| [column: condition ×] [column: condition ×] [Clear all]             |  filter bar below the toolbar, only while a filter is set
| Column headers — click to sort, drag to reorder. A filter button    |  each column header carries a filter button at its right edge,
| appears at the right edge of a header when you hover it.            |  shown on hover or while that column is filtered
| Cells — double-click to edit, Ctrl+C / Ctrl+V to paste from Excel.  |  grid body, below the toolbar
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Search → `grid-search`
- Columns → `grid-columns` (show, hide and order columns)
- Edit Columns → `grid-edit-columns` (the pencil)
- CSV Options → `grid-csv-options` (the button shows the delimiter in use, such as `,-csv` or `;-csv`)
- Column filter → `grid-column-filter`
- Apply → `columns-options-apply`
- Cancel → `columns-options-cancel`
- Header checkbox → `csv-options-header`
- Delimiter → `csv-options-delimiter`
- Other (custom delimiter) → `csv-options-other`
- Page navigation and Editor switch → no entry: shell-owned controls
- Grid cells and cell editors → no entry: editor-internal data-grid controls

### When the Columns list is open

```
+---------------------------------------------------------------------+
| [x] [column name]                                           [handle]|  one row per column, below the Columns button
|                                                              [Reset]|  bottom-right of the list
+---------------------------------------------------------------------+
```

Clear a checkbox to hide the column, and drag its handle to move it. Both take effect at once.
**Reset** shows all columns again, in the order and width that the file gives them.

### When Edit Columns is open

```
+---------------------------------------------------------------------+
| [Key | Type]                                                        |  one row per column; Type is not there for a CSV file
| [Add column]                                                        |  below the rows
|                                                     [Apply] [Cancel]|  bottom-right of the Edit Columns popup, after the first change
+---------------------------------------------------------------------+
```

Here you rename a column, change its type, add one, or delete one with `Ctrl+Delete`. Nothing changes in
the file until **Apply**. Changing the type of a column clears its filter.

Column settings, filters, and sorting are remembered by column name. Remembered settings never
hide data: a column they do not know is shown at its place in the file. Changing the CSV
delimiter or header row resets the column settings. Renaming a column in Edit Columns keeps its
values and clears that column's filter and sort.

If you customized a
header-free CSV in an older version, its columns may have been saved as `0`, `1`, `2`, and so on;
those old settings are not migrated to the current letter names, so you may need to set them again.

### When the CSV Options popup is open

```
+---------------------------------------------------------------------+
| [x] First row is a header                                           |  CSV Options popup, top
| Delimiter: ( ) ,  ( ) ;  ( ) \t                                     |  below the header checkbox, one below the other
| Other: [  ]                                                         |  bottom of the CSV Options popup
+---------------------------------------------------------------------+
```

### When a column filter is open

```
+---------------------------------------------------------------------+
| [Column header]                                             [Filter]|  filter button at the header's right edge
| [column name] [condition ▾]                                         |  top of the filter popup, below the header
| [list of values | text | number range | calendar]                   |  depends on the condition
|                                                      [Clear] [Apply]|  bottom-right of the filter popup
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Page navigation and Editor switch — no entry: shell-owned controls are addressed by the shared chrome.
- Grid cells and transient cell editors — no entry: editor-internal data-grid controls.

## Data and editing

JSON arrays of objects become rows and their properties become columns. A single JSON object is also
accepted and becomes one row; it is saved as an object while that row is the only one. Plain values in
a JSON array or a JSONL file (such as `5` or `"text"`) appear in a `value` column and are saved as plain
values unless you fill other columns in that row. The columns are the keys of all rows, in the order in
which they first appear. A file with more than 1,000 different keys shows the first 1,000 or so; the status
bar says how many columns are not shown. Their values stay in the file. Types are inferred as strings, numbers, or booleans; cell edits and
paste operations validate those types. JSONL/NDJSON reads one object per line. A CSV without a header row uses
spreadsheet-style column names (`a`, `b`, `c`, …); a CSV with headers uses the names from its first
row.

A CSV header can be irregular and is saved as it was. A repeated name gets the column key `a (2)`,
`a (3)`, and so on. A column with an empty header cell, or with fields past the end of the header, has
a blank caption and a letter as its key. Renaming a column in **Edit Columns** writes the new
name to the header row.

A new row in a list of plain values is a plain value. A new row in a list of arrays is an array.

In JSON and JSONL, a number too large or too precise for an ordinary number (for example a 20-digit id)
is kept and edited as typed; a decimal of up to 17 significant digits is treated as an ordinary number.
In a number column, invalid or emptied input writes `0` and **Delete** clears the cell to `null`, also
for these numbers. Changing a column's type to number in **Edit Columns** converts only values that are a
decimal number as a whole; other values (also codes such as `007`) stay as they are, and Persephone
asks first, with their count. Large numbers stay exact.

Use **Search** to find text across cells. Click a header to sort ascending or descending, drag it to
move the column, and drag its edge to change the width. The status bar shows visible and total row counts.

## Filters

Click the filter button of a column header, or press `Alt+Down` in the column. A filter begins with the
list of the column's values; you can search in it or paste values. Click the condition beside the column
name to choose another one:

| Column | Conditions |
|---|---|
| All | **is any of**, **is none of**, **is empty**, **is not empty** (a boolean column has no **is none of**) |
| Text | also **contains**, **doesn't contain**, both also with **any of** several texts, **starts with**, **equals** |
| Number | also **is in the range**, **is outside the range**: one or both ends, which you can calculate with the buttons below |
| Days (every text is a date such as `2026-03-11`, also with a time) | opens with **is in the range**: a calendar of two months and periods such as **Last month** |

In CSV files all columns are text, unless every value is a day. Filters of several columns combine. The bar
above the grid shows them: click one to change it, **×** to remove it, or **Clear all**. Filters are saved with
the Grid view: they are there again after you switch the editor or restart Persephone.

Double-click a cell or press **Enter** or **F2** to edit; **Escape** cancels. Boolean cells toggle
with their checkbox, **Space**, or **Enter**. Row and column insertion/deletion use `Ctrl+Insert`,
`Ctrl+Delete`, `Ctrl+Shift+Insert`, and `Ctrl+Shift+Delete`; moving past the last row or column can
add one when editing is enabled.

Rows can be inserted and deleted while the grid is sorted or filtered. `Ctrl+Insert` puts the new
rows directly before the focused row in the file's own order, wherever the sort shows that row;
a row added by moving past the last row goes at the end of the file. The new row stays where you
inserted it while you fill it in, and takes its sorted place (or is hidden by the filter) when you
next change the sort or filter. `Ctrl+Delete` deletes only the selected rows you can see; rows
hidden by a filter are never deleted. Deleting every row of a CSV with a header row keeps the header
line; without a header row the file becomes empty.

## What Grid writes to the file

An edit changes only the values you edit, add or delete. The rest of the text stays as it is: spacing,
line breaks, the final line break, number spelling, CSV quoting, blank lines and short CSV rows. In
JSON and JSONL, key order and repeated keys stay too. New text follows the style of the file. A JSON
file with no object to copy gets four-space indentation; new JSONL text is compact. When Grid can't
change a row's text safely, it writes that row anew. In CSV, reordered columns are written in their
new order with the next change.

## CSV delimiter

Grid looks for a comma, semicolon, tab or `|`, and ignores quoted text. The **CSV Options** button
shows the delimiter in use. A delimiter that you or a script choose is kept with the document and is
not detected again. It can't contain a quote or a line break.

## Copy and paste

`Ctrl+C` copies one raw value or a selected range as tab-delimited data. `Ctrl+Shift+C` includes
headers. The context menu can copy the selection as headers, JSON, or an HTML table. `Ctrl+V` pastes
tab-delimited values, growing rows and columns as needed; pasting one value into a selected range
fills the range. The same workflow works with Excel.

## Agent API

Use `pages.addEditorPage("grid-json", "json", title, content)`, or the corresponding `grid-csv`
and `grid-jsonl` id, for a new content page. After narrowing `page.editor.id` to one of the three
ids, the `GridEditor` facade exposes the grid state and row/cell operations. The verified page
elements include `grid-search`, `grid-column-filter`, `grid-columns`, `grid-edit-columns`,
`grid-csv-options`, `columns-options-apply`, `columns-options-cancel`, `csv-options-header`,
`csv-options-delimiter`, and `csv-options-other`; transient cell controls are not currently facade
elements. `grid-column-filter` can temporarily reveal its hover-gated button for highlighting
without clicking, focusing, opening the filter popup, or changing filter state.

## Errors and limits

Encrypted content cannot be displayed as a grid until you unlock the file.

Grid requires data compatible with its selected language. A malformed JSON array/object, invalid JSONL
line, or malformed CSV produces a parse error rather than a useful table. A JSON file that holds a
single plain value (`5`, `"text"`, `null`) is not a table and shows an error too.

While the text cannot be read, or the file is locked, the grid is read-only: nothing is written, and
script calls that change rows, cells or columns throw an error. Correct the text in the Text editor, or
unlock the file.

Rows do not need the same properties; a missing property is an empty cell.
