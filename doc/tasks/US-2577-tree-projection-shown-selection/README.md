# US-2577: One projection of the tree; actions take only the rows that are shown

Epic: [EPIC-277](../../epics/EPIC-277.md). Findings: EDT2-4, EDT2-B12 and the `pruneNestedItems` small item in
[09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md).

## Goal

Delete, copy, cut, drag, the plural menu, rename and paste in a tree act only on rows that are rendered now. A delete
question about several items names them. The tree filters, expands and publishes in one place.

## Background

EDT2-B12 exists today. `TreeProviderViewModel.selectedNodes` (and `primaryNode`) look the selected hrefs up in the full
`tree`, not in `displayTree`. A filtered-out row is deleted, copied, cut and dragged with the others.
`trashMany` and `deleteManyDirectly` (`delete-actions.ts`) ask with a count only.

The small item exists too: `delete-actions.ts` `deleteItemsBatch` and `ProviderItemController.dragItemsFor` use
`pruneNestedItems` (href prefix). The menu and copy use `pruneProviderItems`. With opaque board hrefs, Delete counts a
folder and its child as two items and then reports the child as "could not be deleted".

EDT2-4: filter, expansion, snapshot, publish and folder watches are written in five places in `TreeProviderViewModel`,
and the watch controller computes the same for a sixth publish (`publishWatchTree`). Their behavior today:

| Today | Selection rule | `store.setSnapshot` | Also | Folder watches | `onStateChange` |
|---|---|---|---|---|---|
| `buildTree` | keeps `visibleHrefs(workingTree)`: open rows, filter ignored | yes | `loading.expireLoaded`, `error: null`, `loading: false`, watch resubscribe after a failed build, `loadMany` | yes | no |
| `publishLoadedChildren` | keeps all | yes | - | yes | no |
| watch controller + `publishWatchTree` | keeps what exists (`treeItemKey`) | yes (controller) | returns when `displayTree` is null | yes | no |
| `hideSearch` | keeps all | no | `enterSearchBoundary(false)` first; `searchText`, `searchVisible` | yes | if it was a deep search |
| `setSearchText` | keeps all | no | `enterSearchBoundary` first; `loadExpired` on entering deep search | yes | if it leaves deep search |
| `recomputeDisplayTree` | keeps all | no | - | yes | no |

Two more places publish without filtering: the `catch` arm of `buildTree` (null tree) and `publishExpansionChange`
(prunes with the `buildTree` rule on collapse). No snapshot is lost by setting it in every publish: `state.tree` and
`store.snapshot` are always the same object.

## Design

### Projection (owner: `TreeProviderViewModel`)

- `private project(tree, searchText)` returns `{ displayTree, expandedValues }` (`computeDisplayTree`, then
  `expansion.getDisplayExpansion`).
- `private publish(tree, { selection, patch })` computes the projection with `patch.searchText ?? state.searchText`,
  applies the selection rule, sets the snapshot, updates the state (`patch`, `tree`, `displayTree`, `expandedValues`,
  `selectedValues`) and calls `reconcileFolderWatches(tree)`.
- Named selection rules: `"all"` (default), `"existing"` (watch), `"open"` (rebuild and collapse). One private
  `keptSelection(tree, searchText, rule)` holds the three.
- `"open"` is what the epic calls "keep what is shown". It must keep ignoring the search filter: a rebuild while the
  tree is filtered would otherwise drop the selection that the epic keeps.
- `onStateChange`, `enterSearchBoundary`, `expireLoaded`, `loadExpired`, `loadMany` and the resubscribe stay at their
  call sites.

### Shown rows (owner: `ProviderTreeExpansion`)

- `visibleNodes(tree, searchText)` returns the rendered nodes in row order (the walk of today's `visibleHrefs`).
  `visibleHrefs` is derived from it.
- `selectedNodes` resolves each href with `selectedNode(state.tree, href)` as today, then keeps a node only when its
  `data` object is in `visibleNodes(state.displayTree, ...)`. `computeDisplayTree` copies nodes but keeps `data`, so this
  identifies the row, not the href. In a link tree with two rows of one href, the picked row is still the only one that
  counts: when it is hidden, nothing is acted on, also if its twin is shown.
- `primaryNode` is the last entry of `selectedNodes`.
- `selectedNodes` is the one getter: Delete, F2, Ctrl+C/X/V, `getSelectedItems` (menu, drag, OS drag) all read it.

### What the rule gives in each state

| State | Rendered rows used |
|---|---|
| Deep search (3+ letters) | matches and their folders, except folders collapsed during the search |
| Short search | open folders are filtered; closed folders stay as rows, their content does not count |
| Cleared search | the normal expansion again; a match inside a closed folder no longer counts |
| `showLinks=false` | directories only; a selected file (for example from `selectedHref`) never counts |
| Collapsed folder | rows inside it do not count (the collapse also prunes them, as today) |
| Outside `selectedHref` names a file in a closed folder | it does not count: Delete, F2, copy and cut do nothing; Ctrl+V pastes into the root, as with no selection |

The Explorer reveals a navigated file while its panel is active, so the last case needs a later collapse or a host that
does not reveal. `selectedValues` itself is unchanged, so the row is selected again when it is shown.

### The delete question (owner: `delete-actions.ts`)

- One helper `listedNames(provider, items, all)`: the first five of `items`, then `menus.andMoreItems`. Lines joined with
  `\n`; each label passes `shortName`.
- A title that occurs more than once in `all` is shown with its folder: `item.category` relative to
  `provider.rootPath` (strip the root and the separator; else keep the category), joined with `fpJoin` when
  `treeActionPolicy(provider).localFilesystem`, else `joinTreeChild`. An empty folder gives the plain title.
- `trashMany`: `` `${wording.questionMany(n)}\n${listedNames(provider, targets, targets)}` ``.
- `deleteManyDirectly`: the same with `menus.deleteItemsConfirmation`.
- The refused list of `trashMany` uses the same helper (`items` = the refused, `all` = `targets`).
- No new message.

### Pruning

`deleteItemsBatch` and `dragItemsFor` use `pruneProviderItems`. It throws when containment is unknown: Delete then
notifies `errMessage(error, t("menus.failedToDelete"))` and deletes nothing; drag falls back to the unpruned set, as
`multiTargets` does. Give those two one private method in the controller.

### Folder page

`CategoryViewModel.selectionItems()` already takes only shown rows (`filteredItems`); its rule does not change. It gets
the same question through `deleteItemsBatch`. One thing contradicts it: the footer of `CategoryView.updateFooter` counts
`state.selectedHrefs` ("3 selected" while Delete takes one). It must count `this.model.selectionItems()`.

### Readers of the selection

| Reader | After the change |
|---|---|
| `selectedNodes`, `primaryNode`, `onTreeKeyDown` | shown rows only |
| `ProviderItemController` `dragItemsFor`, `multiTargets` (tree) | shown rows only |
| `ProviderItemController` (folder page), `CategoryViewModel.onKeyDown` | unchanged: `selectionItems()` |
| `TreeProviderViewModel.getState`, `onStateChange`, `ExplorerEditorModel.treeState` | the whole selection, hidden rows too (saved state) |
| `TreeProviderView.syncSelection`, `CategoryView` highlight | the whole selection; only rendered rows are painted |
| `CategoryView.updateFooter` | changes to shown rows |
| `selectedHref` (`ai-vision/page-panels.ts`, `FolderViewEditorFacade`, `ArchiveEditorFacade`) | unchanged: the navigation item, not the set of selected rows |

No script or agent member returns the selected set; an agent reads it from `aria-selected` on rendered rows, which now
equals what actions take. To avoid reading `selectedHref` as the Delete target, its two summaries and the d.ts comments
say: "The href of the item last opened or navigated to; not the set of selected rows."

### Code shape

```ts
// TreeProviderViewModel
private publish(tree: TreeProviderNode | null, { selection = "all", patch }: PublishOptions = {}): void {
    const searchText = patch?.searchText ?? this.state.get().searchText;
    const { displayTree, expandedValues } = this.project(tree, searchText);
    const selectedValues = this.keptSelection(tree, searchText, selection);
    this.store.setSnapshot(tree);
    this.state.update(s => { Object.assign(s, patch, { tree, displayTree, expandedValues, selectedValues }); });
    this.reconcileFolderWatches(tree);
}

// selectedNodes: before
return selectedValues.map(href => this.selectedNode(tree, href)).filter(n => !!n);
// after
const shown = new Set(this.expansion.visibleNodes(displayTree, searchText).map(n => n.data));
return selectedValues.map(href => this.selectedNode(tree, href)).filter(n => !!n && shown.has(n.data));
```

(Keep the existing type guard on the `filter`.) `keptSelection` returns the same array for `"all"`.

## Implementation plan

- [x] Write the tests below and run them on the unfixed code.
- [x] `components/tree-provider/provider-tree-expansion.ts`: add `visibleNodes`; derive `visibleHrefs` from it.
- [x] `components/tree-provider/TreeProviderViewModel.ts`: add `project`, `publish`, `keptSelection`.
  `buildTree`: `expireLoaded`, then `publish(workingTree, { selection: "open", patch: { error: null, loading: false } })`,
  then the resubscribe and `loadMany(this.expansion.expandedPaths(this.state.get().displayTree, ...))`; its `catch` arm
  is `publish(null, { patch: { error: err, loading: false } })`. `publishLoadedChildren`, `recomputeDisplayTree`:
  `publish(tree)`. `hideSearch`, `setSearchText`: boundary, then `publish(tree, { patch })`. `publishExpansionChange`
  uses `keptSelection(..., "open")`. Delete `publishWatchTree`, `selectionVisibleValues`.
- [x] Same file: `selectedNodes`, `primaryNode` as above. Delete `operationItems`, the `pruneNestedItems` import and the
  empty "Lazy loading" heading.
- [x] `provider-tree-watch-controller.ts`: options become `getProvider`, `rebuild`,
  `publish(tree)`; delete the three getters, the `computeDisplayTree` block and `setSnapshot`. The view model passes
  `publish: (tree) => this.publish(tree, { selection: "existing" })`.
- [x] `provider-tree-store.ts` `buildTree`: delete the comment about the removed inline refresh before `return rootTree`.
- [x] `delete-actions.ts`: `listedNames`, the two questions, the refused list, `pruneProviderItems`. Update the doc
  comment of `deleteItemsBatch` ("count only, no name list").
- [x] `provider-item-controller.ts`: private `prunedOrAll(items)` for `dragItemsFor` and `multiTargets`.
- [x] `CategoryView.ts` `updateFooter`: count `this.model.selectionItems().length`.
- [x] `scripting/ai-vision/page-panels.ts`, `scripting/api-wrapper/FolderViewEditorFacade.ts` summaries;
  `api/types/page-panels.d.ts`, `api/types/folder-view-editor.d.ts` comments, and their copies in `assets/editor-types/`.
- [x] `assets/guides/shortcuts.md`, the Explorer `Delete` row: only the rows that are shown.

## Tests (write first)

Multi-rows are selected with `click(..., { modifiers: ["Control"] })`; wait with `selectedExplorerRows`. Filter with
`Control+f` on `[data-type="tree-provider-view"]`, then type into `tree-provider-search-input`. Cancel open dialogs in
`finally`. Items go to the test trash folder. Run each with
`npm run test:ui -- --area <folder> --test "<name part>"` and check "0 skipped".

In `tests/sidebar/explorer/explorer.test.mjs`:

1. `Delete in a filtered tree takes only the shown rows and names them`. Files `hidden-note.txt`, `shown-one.txt`,
   `shown-two.txt`; select all three; filter `shown`. Right-click `shown-one.txt`: the delete label is `Delete (2)`.
   Choose it: the question has `2 items` and both shown names, not the hidden one. Confirm: the two are gone, the hidden
   file exists. **Fails today:** `Delete (3)`.
2. `Delete and F2 leave a row that the filter hides`. Files `shown-one.txt`, `hidden-note.txt`; select the hidden one,
   filter `shown`, press Delete, then F2 on the tree: after 500 ms no dialog. Close the search: the row is selected.
   **Fails today:** the bin question for `hidden-note.txt`.
3. `a match in a folder closed again is not deleted`. Files `match-root.txt`, `sub/match-inner.txt`; expand and collapse
   `sub`; click `match-root.txt`; search `match`; Ctrl+click `match-inner.txt`; close the search; press Delete. The
   question names `match-root.txt` alone. Cancel. **Fails today:** `2 items`.
4. `the delete question tells equal names apart`. Files `a/report.txt`, `b/report.txt`, `f1.txt`..`f5.txt`; expand `a`
   and `b`; select the seven files (take both `report.txt` refs from one snapshot); Delete. Dialog lines:
   `path.join("a","report.txt")`, `path.join("b","report.txt")`, `f1.txt`..`f3.txt`, `and 2 more`. Cancel; all files
   exist. **Fails today:** no names.

In `tests/editors/folder/folder-view.test.mjs`:

5. `a filtered folder page counts and names only the shown items`. Three files as in test 1; `Control+a`; type `shown`
   into `[data-type="category-view"] input`. Footer has `2 selected`. Right-click a shown row, choose delete: the
   question names the two. Cancel. **Fails today:** `3 selected`, no names.

In `tests/boards/trees/mutations-and-provider.test.mjs` (`requires: ["launch"]`, add it with `--with` if skipped):

6. `Delete of a board folder and its child asks once`. Fixture change in
   `fixtures/boards/trees/tree-board/scripts/service.mjs`: connection `opaque` builds hrefs that are not path-shaped
   (`testtree://opaque/~<encodeURIComponent(path)>`), and `pathFromUrl` decodes them, and `treeFor` accepts `opaque`. Open it, expand `docs`, Ctrl+click
   `docs` and `nested`, press Delete. The question is about `docs` alone. Cancel. **Fails today:** `2 items`.

Not reached: a native OS drag and the OS clipboard (not used by these tests); copy, cut and drag read the same getter as
test 1. A link tree with two rows of one href: the picked-row rule is unchanged.

Existing tests that read these dialogs, all still valid with names appended:
`folder-view.test.mjs` "never treats the parent row as an item" (`2 items`), "asks once for items that cannot go to the
bin" (`3 items`, the second dialog) and "refuses to delete outside the tree root" (buttons). The questions read by
`explorer.test.mjs`, `tools/mneme/documents.test.mjs` and `boards/trees` are about one item and do not change.

## Concerns (resolved)

- Ctrl+click in a filtered tree builds the new selection from rendered rows, so it drops hidden ones; the folder page
  keeps them. This is a new gesture, not an action, and stays as it is.
- After a batch delete `clearSelection` also drops hidden selected rows. Kept: the action is finished.
- Ctrl+V with only hidden rows selected pastes into the root. This is the same as after a collapse today, the root row is
  always shown, and paste asks before it replaces.
- A selected folder that is deleted takes its filtered-out content with it; the question names the folder.
- US-2579 (`resolveDropTarget`) and US-2578 (`FileTreeProvider`) are not part of this task.

## Acceptance criteria

- Delete, copy, cut, drag, the plural menu, F2 and paste take only rendered rows; the selection is not cleared by a filter.
- A question about several items lists up to five names and "and N more", equal names with their folder.
- `computeDisplayTree` is called only in `TreeProviderViewModel.project`.
- The six tests pass and failed before the fix. `npm run typecheck` and `npm run lint` pass.

## Paths from a key or menu to `deleteItemsBatch`

Re-read after the change. `deleteItemsBatch` has one caller, `ProviderItemController.deleteItems`, which has three:

| Path | Items | Why only rendered rows |
|---|---|---|
| Delete key in a tree (`TreeProviderViewModel.onTreeKeyDown`) | `selectedNodes` | kept only when the row is in `visibleNodes(displayTree)` |
| Delete key on a folder page (`CategoryViewModel.onKeyDown`) | `selectionItems()` | filtered from `filteredItems` |
| Plural menu (`multiMenuItems`, tree and folder page) | `multiTargets` = pruned `getSelectedItems()` | the same two getters |

So only rendered rows can reach it. "Rendered" is a row of the shown tree with every ancestor open (scrolled-out rows of the virtual list included):
`visibleNodes` uses the same expansion rule as `getDisplayExpansion`, and the UIKit Tree only highlights `searchText`, it does not filter.
The single-item delete (row menu, folder page row button) takes the clicked row itself. The menu keeps the set it was opened with.

## Deviations

- The folder page search input is in the page toolbar: the test types into `[data-name="category-search-host"] input`.
- Test 6 adds `docs` with Ctrl+click too: a plain click on a folder navigates, and the selection follows the navigation.
- `joinTreeChild` is imported from `tree-path.ts`.
- `doc/architecture/key-files/trees-links.md`: the row that named `operationItems` now names `selectedNodes`.

## Test results

| Test | Unfixed code | Fixed code |
|---|---|---|
| 1 Delete in a filtered tree | failed: `Delete (3)` | passed |
| 2 Delete and F2 leave a hidden row | failed: bin question for `hidden-note.txt` | passed |
| 3 match in a folder closed again | failed: `2 items` | passed |
| 4 equal names apart | failed: no names in the question | passed |
| 5 filtered folder page | failed: `3 selected` | passed |
| 6 board folder and its child | failed: `2 items` | passed |
| existing: folder page parent row, cannot go to the bin, outside the tree root | not run | passed |
| existing: Explorer and board tree create, rename, delete | not run | passed |

All runs had 0 skipped.

## Files changed

| File | Change |
|---|---|
| `src/renderer/components/tree-provider/TreeProviderViewModel.ts` | `project`, `publish`, selection rules, shown rows |
| `src/renderer/components/tree-provider/provider-tree-expansion.ts` | `visibleNodes` |
| `src/renderer/components/tree-provider/provider-tree-watch-controller.ts` | calls `publish(tree)` |
| `src/renderer/components/tree-provider/provider-tree-store.ts` | stale comment |
| `src/renderer/components/tree-provider/delete-actions.ts` | names in the questions, provider pruning |
| `src/renderer/components/tree-provider/provider-item-controller.ts` | provider pruning for drag |
| `src/renderer/components/tree-provider/CategoryView.ts` | footer count |
| `src/renderer/scripting/ai-vision/page-panels.ts`, `scripting/api-wrapper/FolderViewEditorFacade.ts` | `selectedHref` summary |
| `src/renderer/api/types/page-panels.d.ts`, `folder-view-editor.d.ts`, `assets/editor-types/` copies | comment |
| `assets/guides/shortcuts.md` | Delete row |
| `integration-test/tests/sidebar/explorer/explorer.test.mjs`, `editors/folder/folder-view.test.mjs`, `boards/trees/mutations-and-provider.test.mjs`, `fixtures/boards/trees/tree-board/scripts/service.mjs` | tests, fixture |

## Files that need no change

`CategoryViewModel.ts`, `plural-actions.ts`, `tree-keyboard-actions.ts`, `tree-search-filter.ts`, `tree-provider-node.ts`,
`TreeProviderView.ts`, `ExplorerSecondaryView.ts`, `uikit/Tree/`, `src/shared/i18n/en/`.
