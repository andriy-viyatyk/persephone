# US-2697: UI tests after the move to persephone-ui-kit

Epic: [EPIC-294](../../epics/EPIC-294.md)

## Goal

The UI tests find Persephone's interface again after the move to persephone-ui-kit, and check what it does now. Then the full suite runs on Windows, and what fails is repaired.

## Step 1: the known changes (edited, not run)

All selectors and names in `integration-test/` were compared by script with the old source (50fe39f56) and the present one (54dc7868a).
No test was started, so everything below is read from the source and not proven.

### Shared helpers

- [x] New `tests/helpers/ui-parts.mjs`: what the kit draws without a `data-name` (menu, tooltip, dialog title and buttons, notification, progress cover, arrow and text of a row,
  "Try again", list below a field, breadcrumb, x of an input), and `closeToasts`, `choosePageMenu`, `isRowEnabled`, `isFieldOpen`.
- [x] `sidebar-helpers.mjs`: `treeRowPattern`, `toggleExplorerFolder`. `shell-helpers.mjs`: `openFolderRowMenu`, which was in two test files.
- [x] `editors/grid/helpers.mjs`: `header`, `CELL_EDITOR`, `ADD_ROW`, `COLUMNS_LIST`, `toggleColumn`, `setTextFilter`, `setValueFilter`. `editors/helpers.mjs`: `imageZoom`.

### By kind

- [x] **Menus, popovers, dialogs, notifications, progress**: new selectors. A submenu has no name, so it is "a menu that isn't the first one".
- [x] **Lists and trees**: `option` and `treeitem` instead of `data-type="list-item"`, `aria-selected` instead of `data-selected`. In a snapshot the name of a folder row begins with its picture.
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

## Missing names

No test works around these with a guess; they use the kit's classes in `ui-parts.mjs`. Proposals:

- [ ] The picture of a folder is read as a part of the row's name: `aria-hidden="true"` in `createFolderIconElement` (`components/icons/icon-elements.ts`).
- [ ] The buttons in a row ("Edit", "Delete") and the path of the root row are also in its name: `aria-labelledby` to the label, in the kit's row.
- [ ] The rows of `menubar-folders` don't say which folder they are: `data-name` in `MenuBarView.folderRow`.
- [ ] Progress cover and its Cancel (before: `progress-overlay`, `progress-cancel`): `controls/progressModel.ts`, with an option of the kit.
- [ ] Notifications: the x and the line with the number that wait (before: `alerts-more`). Dialog: the x and the title.
- [ ] Submenus; the lists of select, tags and suggestions; list of columns and filter of the grid, with its conditions.
- [ ] "+" of the browser's tab list; the segments of the editor switch; the percent button of a picture; the marker of the minimap.

The first two matter most to agents: they read snapshots.

## Ideas for new tests

- An edit after an editor was switched survives an end that wasn't normal.
- The focus stays in the Explorer after a click on a file.

## Checks

- `node scripts/test-helpers-check.mjs`: OK.
- `node integration-test/run.mjs --list`: all files load, 1960 tests, 199 skipped by requirements.
- ESLint ignores `integration-test/`. With a temporary config (`no-undef`, `no-unused-vars`) the changed files have no unknown names; nine unused variables were there before.

## Step 2: the full run (open)

- [ ] Run the full suite on Windows and repair what fails: the test, or Persephone when it is a bug.
- [ ] Decide the missing names above.

Check these first, because they rest on assumptions:

- `sidebar/explorer`, `shell/dialogs`: Delete and F2 act on the outlined row, which depends on where the focus is after a click.
- `editors/links`: Delete with one of two links chosen; the tag list; names of rows under the mouse in snapshots.
- `editors/grid`: the filter's menu of conditions.
- `editors/markdown`: size and place of the minimap marker. `editors/graphics-preview`, `editors/image`: first zoom of an SVG, name of the percent button.
- `boards/trees`: drags that are made by script; "Try again".
- `boards/bridge`, `boards/toolbar`: the list with a search.
- `browser/navigation`: address suggestions, which US-2696 changed last.
- `shell/keyboard-controls`: held Space, paste, placeholder. `shell/menus`: submenus, second press on a button.
- `shell/dialogs`: what lies under the progress cover, and what a dialog that failed leaves behind.
