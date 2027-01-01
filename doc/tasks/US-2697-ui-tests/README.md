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

## Step 2: the full run on Windows

- [x] First run, 2026-12-31, commit `5ab87d5a5`, 3 workers, 77 minutes: 1901 passed, 35 failed, 26 skipped.
- [x] The 35 failures repaired; each of these tests passes when it runs alone.
- [x] The 21 skipped `desktop` tests on the main desktop: all pass. The other five need Tor (2) or Linux (3).
- [x] Second full run, 2027-01-01, commit `ae5c4cfc9`, 3 workers, 75 minutes, because the kit's handling of the focus changed: 1934 passed, 2 failed, 26 skipped.
- [x] `routed-content` "ordinary files": a notification of the test before lay over the row. Repaired, passes.
- [x] `terminal-output` "a detached session that floods": the end of the program wasn't told within 60 s, once. A fault of the service channel, see below. Repaired, passes.

### Faults in Persephone and the kit

- **Focus after a menu or popover that the mouse opened** (four tests of US-2621). The caret didn't go back to the editor or the grid. The kit didn't know Monaco's `EditContext` as something one writes in,
  a second press on the button had already taken the focus, and a press on a splitter left it nowhere. New in the kit: `hasLostFocusToOpener`, used by the Menu Bar too.
- **Notifications** covered the buttons of the header (they begin at 54 px now), and a long warning stayed for up to half a minute (10 seconds at most now).
- **Board toolbar**: in a narrow window the path was squeezed to 30 px. It keeps 160 px; the board's controls go to a second row.
- **Old Markdown links** to the second of two equal headings (`#rsum-1`) found nothing.
- **Buttons**: the text had no box of its own, so an agent couldn't click `text="…"`.

- **Service channel** (`src/shared/service-channel.ts`; older than this branch): what the other side sent before it closed the channel was thrown away when nobody had listened yet. A terminal session that has ended sends
  its screen and exit and closes at once, so a board that subscribed a moment later got nothing. The first listener gets it now. Bridge 1.92.0. Test: `terminal-output`, "reads an attached ended session late".
  With 16 busy processes on 16 cores, three tests of `capabilities/terminal` still run out of time. Two of them are only slow; why "PowerShell integration works under a Restricted policy" failed wasn't looked into.

### Tests that were out of date

- A Windows path in a CSS selector without its backslashes escaped (`clickSwitch`, seven tests).
- The tooltip of a link row, with its picture, is built when the mouse is on the row. The row has no `title` then.
- A menu that was opened from a dialog closes with it. A right-click on an open menu does nothing.
- A local page may open other local pages since US-2675.
- `aria-placeholder`; a button without a ring has an outline of no width; a page can be a part of a pixel wider than `innerWidth`.
- Text and state read before the file was loaded (`downloads`, `env-vars`); a warning left over the toolbar by the test before (`closeToasts`).

### Not a fault of the code

`node_modules/.vite` of the dev server was emptied in the middle of both runs, so a chunk that wasn't loaded yet couldn't be loaded any more (Mermaid with ELK), also in the user's own application.
The cause was the suite: `tools/dev-build` starts `dev.mjs` in a made-up folder below the repository. It had no `package.json`, so Vite took the one of Persephone, and cleared the cache beside it.
The folder has its own now. When the renderer reports "Failed to fetch dynamically imported module": look whether `node_modules/.vite` is empty; `touch vite.renderer.config.ts` rebuilds it without a new `npm start`.

### Seen, not changed

- While the mouse is on an element, its `title` is in the tooltip, so an agent can't find it by `title`.
- `editor.status` of the environment variables says "ok" and `page.content` is empty until the file is read (the same on `main`).
- `withUserClipboard` can hide the real error of a test: its own error at the end replaces it.
