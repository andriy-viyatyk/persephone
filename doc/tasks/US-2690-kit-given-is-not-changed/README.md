# US-2690: Kit: "given" is not "changed"

Epic: [EPIC-294](../../epics/EPIC-294.md)

## Goal

A page may give a component of the kit its whole state each time, and only what is different does something. Before, an option that was given again counted as a new wish: lists jumped back to the selected item, closed
branches opened, a panel moved under the mouse. The findings are in the [review of 2026-12-31](../../reviews/ui-kit-review-2026-12-31.md). TREE-B2 of US-2689 is here too, because it is in the kit.

## The rule (implemented)

- [x] **CROS-R1, APPS-R1, KCOR-R1.** `View.update` leaves out what is the same (`===`, and NaN is the same as NaN) as the present option. When nothing is left, `onUpdate` isn't called. `undefined` takes an option away
  once.
- [x] **What the user has changed is the present option.** So an old value from the page puts a refused choice back. The components wrote `value` there already; new are the open branches of a tree, the selection of a
  `MultiTree`, the size of a splitter, the months of the calendars and the path of a path input.
- [x] **An array that is changed in place is the same one.** Give a new one, or call the new `refresh()` of a list or tree. `refresh()` of a menu asks its function for the items again.
- [x] `isGiven(option)` in `View` is for what a component does "unless the page says it", such as choosing the next tab when the selected one is gone.

## What it repairs

| Finding | Repair in the kit | Tried in the application |
|---|---|---|
| KCOR-B1, CROS-B2 | A list, tree, category list or open select goes to its value only when that is another one | Scrolled, then something changed: Explorer, links and tags of a Links page, files of a commit, branches, tools of the MCP inspector while typing an argument. The place stayed. A closed branch stayed closed in the Explorer and in the branches |
| APPS-B3 | The same for the tab list | 35 browser tabs, one of which changes its title every second: the list stayed where it was scrolled to |
| KCOR-B5 | A value whose row comes later is gone to then, unless the user has scrolled, pressed or used a key meanwhile | Open Tabs in the sidebar shows the tab in front |
| APPS-B4 | A size that comes while the user drags waits. What the user chooses wins | The edge of the browser's tab panel, dragged while the page changes all the time: it followed the mouse and kept the width |
| APPS-B5 | Segments that are still there keep their elements | Unit test and storybook only |
| CROS-R7, KCOR-B12 | `View` runs all cleanups, a late one at once; nothing disposed can be opened | Unit tests only |
| KCOR-R2, KCOR-R3, KADV-R4 | Items are loaded again only for another function; a tree works out its rows once; what is typed into a path stays | Unit tests only |
| TREE-B2 | `Tree.itemOf` gives the branch for its rows "No items" and "Couldn't be loaded" | Right-click on "No items" of an empty folder in the Explorer: the menu of that folder, which is selected. "New File…" made the file in it |

## In Persephone (implemented)

- [x] `MenuView` has no `refresh` of its own any more: it gave the same function again, which does nothing now. The kit's does the same for its callers.
- [x] `EditorsTreeView`: the filter calls `refresh()`, because only the words are different and not the items.
- [x] `LinksListView`: `LinkRows.refresh(links)` is `redrawLinks(links)`, as the list has a `refresh()` with another meaning. The selection by keyboard of US-2689 fits: the links page gives no `value`, so the list never
  goes to it by itself; `followSelection` still does.

All calls of `update` on components of the kit were listed by type and read. Those that put a refused value back go on working. Tried: the editor switch after a switch that fails (the failure was made for the test), and
the saved connections of the MCP inspector, the same one chosen twice. No caller changes an array in place and gives it again.

Also tried: the page menu of the browser while the page changes (it is asked again and stays open), the filter of the editors in Tools & Editors, a double click on the header of a result in the MCP inspector.

## Not tried in the application

- An open select while its page updates (language of a translated page, toolbar of a board). It was tried in the storybook and has a unit test.
- The content list of Settings when a board adds a section, the bookmarks drawer, pinned links, the clipboard list.

## Left

- `LinkFilterNavigationPanelView`: the links below the tags and hostnames in the side panel still go back to the selected link when anything in the file changes. Persephone does it itself (`scrollSelected` in `applyState`), and
  did so before the kit.

## Tests

The kit has 45 new unit tests for this; 30 of them fail with the old source, the others hold what had to stay. No UI tests: they come at the end of EPIC-293.

## Files

- Kit: commit `43a7827`; what a page has to change is in its `CHANGELOG.md`.
- `src/renderer/controls/MenuView.ts`, `src/renderer/editors/tools-hub/EditorsTreeView.ts`, `src/renderer/editors/link-editor/LinksListView.ts`.
