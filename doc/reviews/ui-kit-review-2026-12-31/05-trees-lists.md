> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# TREE: files, folders and items in trees and lists

Paths without a repository are in `C:\projects\persephone\src\renderer`. "Kit" is `C:\projects\persephone-ui-kit\packages`.
The scripts that show the reproduced faults are beside this report (`*.test.ts`, run in the kit with `npx vitest run <file> --config <this folder>\vitest.config.mts`).

## 1. Verdict

The area is in good shape. The code that deletes, moves, renames, copies and pastes is unchanged but for imports, and the new tree gives it the right items: only rows that
can be seen, all selected ones without doubles, nothing from a closed folder. I found no way to lose files without a question that names them, but for Ctrl+X in B4.
The worst problems are where the keyboard is: Enter in the search can take the wrong row (B1), an action can be for another row than the marked one (B4), and the place is lost when a
row goes away (B3). One menu creates files in the wrong folder (B2). Most fixes are small, and belong in the kit.

Count: 0 High, 4 Medium, 6 Low.

## 2. Bugs

### TREE-B1: Enter in the Explorer's search opens the selected folder instead of the file that was found
- **Severity:** Medium. **Certainty:** Reproduced (`d.test.ts` with the real `ProviderTree`, `a.test.ts` with the kit's `Tree`).
- **Where:** kit `core/src/components/list/ListBase.ts:661-670` (`onSearch`), `core/src/components/tree/Tree.ts:252` (`firstFound`); `components/tree-provider/ProviderTree.ts:208` (`startIndex`), `:185` (`enter`).
- **Cause:** `onSearch` prefers the selected row when it is among the shown rows. A tree also shows the folders that only hold a match. `firstFound` leaves them out, `startIndex` doesn't.
- **How to see it:** click the folder `src`, press Ctrl+F, type `button`. The rows are `src`, `button.ts`, and the keyboard is on `src`. Enter closes `src`, so the result disappears, and opens the page of
  the folder `src` if another page is shown. The same with the root selected, which is above every match.
- **Fix:** in the kit: `onSearch` takes the selected row only when it is found itself. For example a method `isFound(index)` in `ListBase` (always `true`), overridden in `Tree` with `hasWords(item.label, this.words)`.

### TREE-B2: "New File", "New Folder" and "Paste" on the row "No items" go to the root of the tree
- **Severity:** Medium. **Certainty:** Reproduced that the row has no node (`d.test.ts`), the rest is Traced.
- **Where:** `components/tree-provider/TreeProviderView.ts:70-74`; `TreeProviderViewModel.ts:161` (`resolvePasteTarget` without an item is `rootPath`); `provider-item-controller.ts:199`; kit `Tree.ts:257` (`note`).
- **Cause:** the row "No items" (also "Couldn't be loaded") is new. `itemOf` returns it as an item without a node, so the view shows the menu of the empty place below the rows. A drop on the same row goes into
  the folder above it (`Tree.spotAt`), so the two don't agree.
- **How to see it:** open an empty folder, right-click "No items" below it, "New File…". The file is created in the root. "Paste" puts the files there as well.
- **Fix:** in the kit: `Tree.itemOf(event)` returns the branch for one of its notes, as a drop does. Then `MultiTree.beforeMenu` also selects the branch. Say so in the doc comment of `itemOf`.

### TREE-B3: After the row of the keyboard is deleted or renamed, the next arrow key jumps to the top of the list
- **Severity:** Medium. **Certainty:** Reproduced (`f.test.ts`: click `f8`, it disappears, ArrowDown goes to the root row).
- **Where:** kit `ListBase.ts:300-306` (`filter`), `:582` (ArrowDown from -1).
- **Cause:** `active` is found again by value. When the value is gone it becomes -1, and the arrow keys begin at the first row, which also scrolls there. The old tree and list kept the index, so the next row was active. A renamed
  file has another value too.
- **How to see it:** in the Explorer or a folder page with many files: click one, Delete, confirm, ArrowDown. Or F2 in the Explorer, then ArrowDown. Every list of the kit has it (recent files after "Remove from recent", links after "Delete").
- **Fix:** in `ListBase.filter`, when nothing is searched and the value is gone: `active` = the nearest usable row at the old index. Not when all items are others (another folder is shown): there -1 is right; take it only when a neighbour of the old row is still there.

### TREE-B4: In a folder page, Delete, Ctrl+C and Ctrl+X take another row than the one the arrow keys have marked
- **Severity:** Medium. **Certainty:** Traced.
- **Where:** `editors/link-editor/LinksListView.ts:70-85` (`LinkRows`), `components/tree-provider/CategoryViewModel.ts:407-440` (`onKeyDown` takes `selectionItems()`).
- **Cause:** the list of a folder page can now be walked with the arrow keys (the old one couldn't). They move only `active`, which gets the same bright outline as a selected row. Enter opens the marked row, the context menu key is for the marked row, but Delete, Ctrl+C and
  Ctrl+X are for what was clicked before.
- **How to see it:** folder page as a list: click `a.txt`, ArrowDown to `b.txt`, Delete: the question names `a.txt`. With Ctrl+X there is no question: pasted elsewhere, `a.txt` is moved.
  In the Explorer tree it is the same, and was the same before the migration.
- **Fix:** one rule for both: when the row of the keyboard isn't among the selected ones, a key is for the row of the keyboard (as in VS Code). The lists need to tell which row that is: a getter in the kit
  such as `activeItem`, given to `selectionItems()` / `TreeProviderViewModel.selectedNodes` by the view. Shift with an arrow should select in the folder page as it does in the tree.

### TREE-B5: A button in a row is sometimes missing
- **Severity:** Low (rare: about 0.5 % of the drawn rows in a random test, but it stays until the row is drawn for another item). **Certainty:** Reproduced (`c.test.ts`: 900 random steps of opening, scrolling and searching; after 52 of them a row had lost its button).
- **Where:** kit `ListBase.ts:407-414` (`drawRow`). Those who give the same element again: `editors/explorer/ExplorerSecondaryView.ts:338` ("Open board", "Open toolset"), `TreeProviderView.ts:187` ("Retry"),
  `editors/board/BoardsSecondaryView.ts:340` (the dot of a running board), `editors/tools-hub/ToolsetCatalogSurface.ts:63` ("Publish", "Update").
- **Cause:** `trailing` may be a function. The kit checks whether an *element* is still in its row, but not one that a function returned. Row element A shows the button; the item moves to row element B, which takes the button; A gets
  the item back, sees the same function and does nothing. The old code knew this trap: see the comment in `view/pooled-row-host.ts` ("only safe behind a guard that checks the host").
- **How to see it:** scroll and open or close folders around a `board.json` in the Explorer.
- **Fix:** in the kit: keep the element that the function returned in `Row`, and ask again when its parent isn't `trailingPlace`.

### TREE-B6: One name that comes twice makes a whole tree disappear
- **Severity:** Low. **Certainty:** the exception is Reproduced (`e.test.ts`), the ways to it are Traced.
- **Where:** kit `Tree.ts:166` (`readItems` throws); `components/git-tree/git-refs-tree.ts:139-158`; `api/creatable-items.ts:200` used by `editors/tools-hub/EditorsTreeView.ts:186`.
- **Cause:** the kit's tree throws on a repeated value; the old one accepted it. Git: with the remotes `a` and `a/b`, the branch `a/b/x` belongs to both by its prefix and gets `remotebranch:a/b/x` twice. Tools & Editors: the id of
  a browser profile is its name, and `settings.json` may be edited by hand, so two may have the same.
- **How to see it:** two profiles with one name in the settings file, open Tools & Editors: the panel doesn't come up.
- **Fix:** in `git-refs-tree.ts` give a branch only to the longest remote name that fits; in `EditorsTreeView.createRows` leave out an id that is there already. In the kit: `console.error` and leave the second item out instead of throwing. The throw is there for "below itself it would have no end", which leaving out solves too.

### TREE-B7: A folder opened in a search can show its spinner until the search ends
- **Severity:** Low. **Certainty:** Traced.
- **Where:** `TreeProviderViewModel.ts:391` (`pathsToLoad`), `:403` (`loadChildrenIfNeeded` returns while the tree is built); `TreeProviderView.ts:152`; kit `Tree.ts:297`.
- **Cause:** a folder that is opened while searching isn't in `expansion`. When the tree is built again meanwhile, its load is dropped, and `pathsToLoad` has only open folders and loaded ones, so nobody loads it. The kit still waits for its promise and doesn't ask again, also not after closing and opening.
- **How to see it:** search for a closed folder that was never opened, open it while files change in a watched folder.
- **Fix:** `pathsToLoad` also returns the folders that the tree waits for (or see R2, which ends this kind of fault).

### TREE-B8: The active file isn't scrolled to when its folder is still being loaded (not new)
- **Severity:** Low. **Certainty:** Traced. The old code had it too, but now the tree asks for all open folders at once, so a folder is more often in this state.
- **Where:** `components/tree-provider/provider-tree-loading.ts:57` (`if (this.pending.has(key)) return`), `TreeProviderViewModel.ts:469-486` (`revealItem`; also `if (!tree) return`).
- **Cause:** `loadMany` goes on at once when somebody else loads the folder. Then the children aren't there, and `reveal` finds no row. Nobody repeats it.
- **How to see it:** restart with a file open that lies deep in open folders on a slow drive: the Explorer stays at the top.
- **Fix:** keep the promise per folder in `ProviderTreeLoading` and return it from `load` when it is pending; in `revealItem` wait for the first build.

### TREE-B9: "Collapse all" does nothing that one sees during a search
- **Severity:** Low (lost behaviour). **Certainty:** Traced.
- **Where:** `TreeProviderViewModel.ts:341`; kit `Tree.ts:324-335` (during a search the open branches are `searchStates`).
- **Cause:** the model closes the normal folders; the tree shows those of the search. The old model closed both. The script calls `collapsePath` and `expandPath` have the same.
- **How to see it:** search in the Explorer, press "Collapse all". After the search all folders are closed, which nobody expected by then.
- **Fix:** `TreeProviderRows` gets `collapseAll()`, which calls the tree's own while searching.

### TREE-B10: A pinned link dropped on a text editor puts its title into the text
- **Severity:** Low. **Certainty:** Suspected (the data is there; not tried in Monaco. Three other lists clear it for this reason).
- **Where:** `editors/link-editor/PinnedLinksPanelView.ts:55-66`; kit `core/src/components/list/rowDrag.ts:122`.
- **Cause:** the kit puts the labels as `text/plain` into every drag. `ProviderTree`, `LinkRows` and `EditorRows` clear it, the pinned links don't. Before, they carried only Persephone's own type.
- **Fix:** the kit shouldn't set `text/plain`, or only when asked: three of the five lists in Persephone that use it undo it, and the pinned links and the folders of the menu bar forgot. (A drag needs some data only in old Firefox.)

## 3. Refactoring

### TREE-R1: Loading one folder makes all rows of the tree three times
- **Where:** `provider-tree-loading.ts:156` (`publishStatus`), `TreeProviderView.ts:110`, `ProviderTree.show`; kit `Tree.ts:146-152`.
- **Problem:** `loadErrors` is a new object on every status change, and that counts as a change of the tree. So a folder that is loaded calls `show` for "begins", "is loaded" and "has items". `show` makes a row for every loaded file, also those in closed folders. Measured
  with the real class: 1,000 files 2 ms, 10,000 files 18 ms, 30,000 files 43 ms per call. A start with 100 open folders and 10,000 files is about 300 calls, 2 to 3 seconds of work in pieces. In the kit, `Tree.onUpdate` also filters twice when `items` change.
- **Proposal:** publish `loadErrors` only when an error came or went. Keep the row of a node that is the same object as before (`updateNodeChildren` must then return an unchanged node as it is, instead of copying every folder). In the kit: filter once.
- **Worth:** P2. **Size:** S for the first and last, M for all.

### TREE-R2: Two owners of "this folder is loading"
- **Where:** `TreeProviderView.ts:38-39, 152-180`, `ProviderTree.load` (a promise that never resolves), kit `Tree.ts:64-66, 294-316`.
- **Problem:** the model loads folders and knows their state. The kit's tree has a second state for the same, and is kept in step by a promise that can only be rejected, a map of rejecters and a rule in the kit ("the page has brought them itself"). B7 comes from this.
- **Proposal:** the kit's `TreeItem` gets two plain fields for a page that loads itself: `loading?: boolean` and `error?: string` (with the event for "Try again"). `loadItems` stays for simple pages. `waiting`, `settleWaiting` and `load` disappear here.
- **Worth:** P2. **Size:** M.

### TREE-R3: What a key or a menu is for is decided in four places
- **Where:** `TreeProviderViewModel.selectedNodes`, `CategoryViewModel.selectionItems`, `MultiTree.selectedItems`, `MultiTree.draggedWith`.
- **Problem:** the kit's tree knows what is selected and visible, and the model works it out again from hrefs (one search through the whole tree per selected item; after Ctrl+A on thousands of files at every key press). `CategoryViewModel` has a third version with its own Shift and Ctrl rules.
- **Proposal:** fix B4 first, with one named rule. Later let the folder page's list use a multi-select list of the kit that has the rules of `MultiTree`, and let the tree give the model its nodes instead of hrefs.
- **Worth:** P3 (the rule of B4 itself P1). **Size:** L.

### TREE-R4: Small remains
- `TreeProviderViewProps.refreshKey` has no user (`TreeProviderViewModel.ts:49`).
- While dragging inside one tree of a board the mouse shows "copy", but the drop moves (`TreeProviderView.ts:244` calls `treeDropMode(false, …)`; it was so before). The kit now knows the source of the drag, so `canDrop` can say it right.
- **Worth:** P3. **Size:** S.

## 4. Checked and fine

- `delete-actions`, `item-crud-actions`, `plural-actions`, `drop-dispatch`, `tree-drop-actions`, `tree-paste-actions`, `tree-clipboard`, `os-clipboard`: compared with `50fe39f56`; only imports and the options of the progress dialog changed.
- Which items a tree action gets: hidden, filtered and closed rows are left out; two links with one address resolve to the row that was picked; a selected row that is gone is ignored; the root can't be deleted, cut or dragged; with Ctrl and Shift, right click outside and inside of the selection.
- A click that comes right after an update: the kit writes the rows at once, so the row and its item always fit (tried in `e.test.ts`).
- Drops: the note "No items" goes to its folder, a file row to its folder, a folder not into itself, other places are refused; drag out of the window with several files (`handleOsDragStart`, cancelled drags); the link and folder lists with their enter and leave counts.
- State: open folders (also those that aren't loaded) and the selection over a reload and a restart; closing a folder closes those in it; a failed root and "Retry"; a failed folder with and without old items.
- Search: what is loaded is brought up to date, watches of closed folders, Escape in the Explorer, the menu bar and the recent files, blur of the empty field, the actions work only on rows that are shown.
- `RootsTree`, `BoardsTree`, `ToolsTree`, `GitRefsView`, `EditorsTreeView`, `RepositoryList`, `ClipboardSecondaryView`, `OpenTabsListView`, `RecentFileListView`, `FileListView`, the folder list of `MenuBarView` with its moving, `ScriptLibraryPanelView`, `LinkCategoryPanel`, archive and Mneme.
- `FileSearchView`, `PagePipeStatusView`, `PageLoadingShellView`, `CatalogPublishDialogView`, `SecondaryViewsView` and its header: read once and compared, no fault found.
- **Not done:** nothing was tried in the running application (rule of the review), so neither Windows' own file drag nor Monaco as a target; `LinksTilesView`, `EditLinkDialogView` and `LinkToolbarViews`, the catalog cards of `tools-hub`, and `editors/toolset` only by their diff or not at all;
  `TransferRun`, `ProxyTreeProvider` and `MnemeTreeProvider` have no change and weren't read; Linux.
