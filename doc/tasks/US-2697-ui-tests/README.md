# US-2697: UI tests after the move to persephone-ui-kit

Epic: [EPIC-294](../../epics/EPIC-294.md)

## Goal

The UI tests find Persephone's interface again after the move to persephone-ui-kit, and check what it does now. Then the full suite runs on Windows, and what fails is repaired.

## Step 1: the known changes (edited, not run)

All selectors and names in `integration-test/` were compared by script with the old source (50fe39f56) and the present one (54dc7868a).
No test was started in this step.

### Shared helpers

- [x] New `tests/helpers/ui-parts.mjs`: what the kit draws without a `data-name` (menu, tooltip, dialog title and buttons, notification, progress cover, arrow and text of a row,
  "Try again", list below a field, breadcrumb, x of an input), and `closeToasts`, `choosePageMenu`, `isRowEnabled`, `isFieldOpen`.
- [x] `sidebar-helpers.mjs`: `treeRowPattern`, `toggleExplorerFolder`. `shell-helpers.mjs`: `openFolderRowMenu`, which was in two test files.
- [x] `editors/grid/helpers.mjs`: `header`, `CELL_EDITOR`, `ADD_ROW`, `COLUMNS_LIST`, `toggleColumn`, `setTextFilter`, `setValueFilter`. `editors/helpers.mjs`: `imageZoom`.

### By kind

- [x] **Menus, popovers, dialogs, notifications, progress**: new selectors. A submenu is "a menu that isn't the first one".
- [x] **Lists and trees**: `option` and `treeitem` instead of `data-type="list-item"`, `aria-selected` instead of `data-selected`. In a snapshot a row is called by its label.
- [x] **Checkbox, radio, switch, segments**: native inputs, so the tests read `checked`.
- [x] **Fields**: the input of a select is its search while the list is open; the x is there while the mouse is on the field.
- [x] **Grid, Git Tree, Markdown, image, browser tabs**: names of cells and headers, bar, marks.
- [x] The fixture board `toolbar-values` has 12 choices: a list with 10 or fewer has no search.

### Behaviour that was changed on purpose

- The list of columns hides and shows at once. "Edit Columns" has Apply and Cancel. The old test is two tests now.
- The filter of a text column has a condition and a text.
- Enter doesn't send the link dialog, and doesn't open the list of a field. The list of the tags stays open after a choice.
- Delete and F2 in a tree are for the outlined row, also in a filtered tree.
- "Try again" is a row below the folder that couldn't be loaded.
- Text search in Markdown marks with highlights and adds no elements. Markdown has no `srcset` and no pictures in `style`.
- Zoom steps of a picture are 125 % and 150 %. An SVG is enlarged to the space.
- A held Space changes a checkbox once, when the key goes up.
- The progress cover lies over the pages. The tabs above it aren't covered, but take no clicks.

### Removed

Nothing. There were no tests of the Storybook editor.

## Between the steps: names, two bugs, the helpers tried (implemented)

### Names

- [x] **Kit**: what it draws by itself has a fixed `data-name`, one rule and one list: `ui-kit/packages/core/docs/testing.md`. The accessible name of a row is its label alone; a text at its end is its description.
- [x] **Persephone**: the picture of a folder is `aria-hidden`; a row of `menubar-folders` has the folder's id as its name, a segment of the editor switch the id of the editor.
- [x] `ui-parts.mjs` and the grid helpers use these names. The patterns for row names are the plain label now.
- [ ] Still without a name: lists of select, tags and suggestions, the marker of the minimap, the x of an input. One or two tests use their classes.
- [ ] In a narrow tab list of the browser an agent can't click a tab or "+" at its middle, which lies outside of what is in view: "Element is clipped by <div.pk-flyout-body>". With `position` it works (`browser/tabs`).

### Bugs

- [x] **An empty key in JSON** (`[{"": 1, "a": 2}]`) ended the grid page. The kit's check of the columns, and the header, took an empty key for a missing one. "Edit Columns" would have dropped such a column or refused any
  change: it keeps the empty key now. Test: `editors/grid`, "a column with an empty key".
- [x] **A click in the Explorer on a file that was only revealed** didn't open it: selected counted as open. The model remembers what it has opened. The same holds for an item that the folder page has only selected.
  Test: `sidebar/explorer`, "only revealed".

### Tried

74 single tests of 26 modules, with menus, submenus, dialogs, trees, lists, grid filters, selects, notifications, progress, tooltips. All pass at the end. Repaired on the way, all in tests: two selectors that
found two elements (`explorer-boards`, `page-tabs-add`) and the "+" of the browser tabs.
`browser/permissions` "a profile with a capital" failed once with `ERR_PROXY_CONNECTION_FAILED` and passed alone.

## Ideas for new tests

- An edit after an editor was switched survives an end that wasn't normal.
- The focus stays in the Explorer after a click on a file.

## Checks

- `node scripts/test-helpers-check.mjs`: OK.
- `node integration-test/run.mjs --list`: all files load, 1960 tests, 199 skipped by requirements.
- ESLint ignores `integration-test/`. With a temporary config (`no-undef`, `no-unused-vars`) the changed files have no unknown names; nine unused variables were there before.

## Step 2: the full run (open)

- [ ] Run the full suite on Windows and repair what fails: the test, or Persephone when it is a bug.

Not tried yet, and resting on assumptions: drags in `boards/trees` made by script, SVG and picture export, the placeholder in `shell/keyboard-controls`, published boards,
everything that needs Mneme, Tor or a microphone.
