# US-2691: Kit: lists and trees

Epic: [EPIC-294](../../epics/EPIC-294.md)

## Goal

The keyboard keeps its place in every list and tree, whatever happens to the rows, and smaller faults of the lists are gone. The findings are in the [review of 2026-12-31](../../reviews/ui-kit-review-2026-12-31.md).

## Repaired in the kit (implemented)

| Finding | Repair | Tried in the application |
|---|---|---|
| KCOR-B2, TREE-B3 | The place of the keyboard was known only by the value of its item. When that is gone, the keyboard goes to the row that has its place now, seen from the old rows around it. It doesn't select it. When all rows are others, it begins anew. When a branch is closed around it, it goes to the branch | Explorer: one file and two files deleted, a file renamed with F2, a file that went away on the disk; the next arrow went on from there. Folder page and links: deleted by key and by button |
| KCOR-B3 | A button or link in a row gives the focus on to the list, or back to its search | Edit and Delete of a link, Copy in the clipboard panel, Delete of a namespace of environment variables: the next arrow worked |
| KCOR-B6 | A list without rows has no height, instead of no display, so it keeps the focus. Tab leaves it out | A search without a result in the Explorer and in a select |
| KCOR-B4 | Only the button of something open (`aria-haspopup`) shows no tooltip, and not every element with `aria-expanded` | An open folder of the Explorer has its tooltip. The arrow beside "New page" has none while its popover is open |
| KCOR-B7 | A title is emptied and not removed while the mouse is on it, so that a removal is noticed | Rows of the file search |
| TREE-B1 | Enter in a search takes what was found, not the selected folder around it | Explorer: `src` selected, "button" typed, Enter opened `button.ts` |
| TREE-B5 | A button that a function returns each time is asked for again when another row has taken it | Unit test only |
| TREE-B6 | A value that comes twice is left out, with a message in the console | Unit test; Persephone no longer makes one, see below |
| TREE-B10 | A dragged row brings no text | See below |
| BASE-B6 | One rule for `hidden` for the whole kit | See below |
| KCOR-B14, KCOR-R4 | `toCsv`, `parseCsv`; a splitter whose panel was replaced | Unit tests and storybook only |

New in the kit: `keyItem` of a list is the item with the outline, and `keyItems` of a `MultiTree` is what a key is for.

## In Persephone (implemented)

- [x] **TREE-B6:** `git-refs-tree`: a branch belongs to the remote with the longest name that fits. `getCreatableItems` gives one row for two browser profiles with one name; it does it for all who show these rows, not only for `EditorsTreeView`.
  Tried: a repository with the remotes `a` and `a/b`; the profiles by calling the function.
- [x] **US-2689, `markedRow`:** `ProviderTree` and `LinksListView` ask the kit's `keyItem` instead of an attribute. The rule `keyTargets` stays with the models.
- [x] **TREE-B10:** three `clearData("text/plain")` are gone. The pinned links and the folders of the menu bar had forgotten it.
- [x] **Links page (found while trying KCOR-B3):** after the dialogs "Delete Link" and "Edit Link" the editor took the focus from the list to itself, so arrows were dead. `LinkEditor.refocus` does it only when the focus is nowhere in the editor.

The list of links has a selection of its own (`followSelection`). It fits: after a deletion the keyboard is at the next row, a new selection of the page still takes it along, and in another folder it begins anew.

**`hidden`:** the 134 lines that write it were gone through, those that concern an element of the kit were read, and on about 30 open pages of most kinds the elements of the kit with `hidden` were listed before and after: the same ones, and
none was seen before. So nothing was visible only by mistake there. Boards with a toolbar, the page of Git and popovers weren't among these pages; from the source nothing is expected. The clipboard list, for
which the finding was written, is hidden now.

**Focus after a button in a row:** the dialogs of links and of environment variables give it back to the list, at the row where the keyboard was, or at the row of the button when the page selects that one.

**Drags:** the data of a link, a pinned link, a folder of links and an editor in Tools & Editors have only Persephone's own type, or none (pinned links). A link and a pinned link dropped on a text left it as it was. This was done with made events, because
the automation can't drag in the window. With the mouse it was tried in the storybook.

The clipboard panel was tried with invented items: the functions that reach the clipboard were replaced in the test window.

## Not tried in the application

- The boards panel, rows of Tools & Editors with a button, a real drag with the mouse, a clipboard panel that is empty, a dragged folder of the menu bar (the test
  profile has none that can be dragged).

## Found, not changed

- Clipboard panel: after a click or an arrow the text editor of the shown item takes the focus a moment after the panel has taken it back (`takeListFocus`), so the next arrow goes into the text.
- Folder page: Enter on a folder goes into it, and then nothing has the focus.

## Tests

The kit has 22 new unit tests; 20 fail without the changes. No UI tests: they come at the end of EPIC-293.

## Files

- Kit: commit `f639043`; what a page has to change is in its `CHANGELOG.md`.
- `src/renderer/api/creatable-items.ts`, `src/renderer/components/git-tree/git-refs-tree.ts`, `src/renderer/components/tree-provider/` (`key-targets.ts`, `ProviderTree.ts`, `TreeProviderView.ts`),
  `src/renderer/editors/link-editor/` (`LinkEditor.ts`, `LinksListView.ts`), `src/renderer/editors/tools-hub/EditorsTreeView.ts`.
