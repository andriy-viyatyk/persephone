# US-2445: The parent row of a folder page is never an item

**Epic:** [EPIC-253](../../epics/EPIC-253.md) · **Finding:** EDT-B1 ([09-editors-tools](../../reviews/code-review-2026-12-21/09-editors-tools.md))

## Goal

The `..` row of a folder page can be opened (and stays a drop target), and nothing else. The local file provider refuses
to delete or rename anything that is not strictly inside its tree root.

## Background

### The bug (confirmed by code trace)

- `FileTreeProvider.listStrict` (`src/renderer/content/tree-providers/FileTreeProvider.ts`) puts a `..` directory item,
  with `href` = parent folder, first in every listing below the root.
- `CategoryViewModel` (`src/renderer/components/tree-provider/CategoryViewModel.ts`) treats it as an ordinary item:
  Ctrl+A selects it, `selectionItems()` returns it.
- `deleteItemsBatch` (`plural-actions.ts`) calls `pruneNestedItems`, which drops every other selected item because each
  is inside the selected parent. One item is left, so `deleteItemAction` asks `delete ".."?` and calls
  `FileTreeProvider.deleteItem(parent)`, a recursive `rmSync` with no containment check.
- The same selection feeds Ctrl+C / Ctrl+X, drag and the plural menu. The row also has hover Edit/Delete buttons and a
  folder context menu (Cut, Delete).

### Consumers of the row (all checked)

| Consumer | State |
|---|---|
| `CategoryViewModel` (selection, keys, drag, menus) | Broken. Fixed here, at the selection owner. |
| `LinksListView` / `LinksTilesView` (list and tile row buttons) | Broken (Edit and Delete shown on `..`). Fixed here. |
| `provider-item-controller.ts`, `plural-actions.ts`, `item-menus.ts`, `tree-keyboard-actions.ts` | Act only on what the view hands them. No change. |
| Explorer tree (`provider-tree-store.ts`) | Already removes the row (`filterTreeItems`). Switches to the shared predicate. |
| `FileTreeProvider.listTransferChildren`, `getNavigationUrl` | Already special-case it (`isParentRow`). Switch to the shared predicate. |
| Folder facade (`FolderViewEditorFacade`, `CategoryEditorModel.listItems/openItem`) | Returns the row, as documented. It has no select or delete member, so a script or agent cannot delete through it. No change. |
| `tree-drop-actions.ts` `confirmOverwriteClashes` | Compares names; `..` never clashes. No change. |
| `tree-drop-os-source.ts`, `tree-live-source.ts`, `editors/shared/source-context.ts`, `ExplorerEditorModel.listItems` | Match by child href, skip directories, or list the root (no row). No change. |
| File search (`components/file-search`) | Does not use `list()`. No change. |
| Folder page search box | Filters by title as before. No change. |
| Mneme, board (Proxy), archive, link providers | Emit no parent row. |

### One swallow case only

`pruneNestedItems` / `pruneProviderItems` can only drop the rest of a selection when a selected item is an ancestor of
the others. In a folder page the only such item is `..`. In the Explorer tree the only such selection includes the root
row (or a folder together with its own contents, which is intended): Delete and F2 are ignored when the root is selected
(`TreeProviderViewModel.onTreeKeyDown`, `hasRoot`), the root has no Delete menu item, and Cut is refused. Copy of a root
selection copies a superset and deletes nothing. No change to the pruning functions.

## Design

### 1. Owner predicate

New module `src/renderer/content/tree-providers/parent-row.ts` (next to the producer, no Node imports):

```ts
import type { ILink } from "../../api/types/io.tree";

/**
 * True for the ".." navigation row that `FileTreeProvider.list` returns below its root. The row can be
 * opened and dropped on. It is never selected, deleted, renamed, copied or dragged, and never a child.
 */
export function isParentRow(item: Pick<ILink, "title" | "isDirectory">): boolean {
    return item.isDirectory && item.title === "..";
}
```

A real folder cannot be named `..`, so the title is enough, and it survives the facade copying an item. It replaces the
private `isParentRow` (with its `parentRow` symbol and path fallback) and `filterTreeItems`.

### 2. Selection owner: `CategoryViewModel`

Invariant: `state.selectedHrefs` never names the parent row, and `selectionItems()` never returns it. Keyboard delete,
Ctrl+C/X, drag and the plural menu all read `selectionItems()`, so no change is needed in them.

### 3. Context menu on `..`

The item handler does nothing, so the event reaches the view's `onBackgroundContextMenu` and the user gets the open
folder's background menu (New File, New Folder, Paste). No extra code path.

### 4. Second guard: `FileTreeProvider`

`deleteItem` and `rename` refuse a path that is not strictly inside `rootPath` (the root itself included).

- `fpIsInside` resolves both sides, so `..` segments, mixed slashes, trailing separators, Windows case, drive roots,
  a `C:\` root and UNC shares are handled (verified with `path.win32`). Reuse it; add no comparison code.
- `deleteItem` passes the **resolved** path to `lstat`/`rm`. A trailing separator on a junction or directory link would
  otherwise make `lstat` follow the link, and the delete would remove the target's contents.
- `rename` only checks; it keeps passing the original strings (open pages track the path text).
- A link or junction inside the root is still unlinked only. Items reached through a linked folder inside the root are
  allowed, as before.
- Callers: all deletes come from trees whose items are under their root. `transfer.deleteEntry` receives paths from
  `pathForLink` (already strictly inside) on the source tree's own provider (an OS drop uses a provider rooted at the
  drive or share). Local moves use `copyPathsInto`, not `provider.rename`. Nothing legitimate is refused.
- Mneme (server rejects paths outside its root, and the root row has no Delete), board (deletes only hrefs it has
  listed, inside the board's own service), link (deletes link records, no files), archive (read-only): no guard.

### 5. Decisions

- The footer item count is unchanged (it still counts `..`), so it stays equal to the facade's `itemCount`.
- Drop onto `..` is unchanged.
- The guard error is a plain `Error` like the other provider errors in this file (not reachable from a normal view), so
  no catalog message is added.

## Implementation plan

Write the tests first (below), run them on the unfixed code and record the failures here.

### Unfixed run (recorded)

- **A** failed at step 1: the `..` menu held `cut`, `copy`, `rename`, `delete`.
- **Focus defect found by the tests** (not in the original description): a selection change re-attached the items host
  in `CategoryView.reconcileItemsArm`, so the keyboard focus fell to `body`. A click on a row followed by `Ctrl+A` or
  `Delete` therefore did nothing until the user gave the view focus again without changing the selection.
- **Destructive run of A** (steps 1-2 skipped, focus returned by clicking the footer): the footer read
  `(3 selected)` and Delete asked `delete ".."?`. Not confirmed.
- **Destructive run of B** (same footer click, confirmed, throwaway files only): because the first `Ctrl+A` was lost
  with the focus, the dialog named one file, and that file outside the tree root was deleted.

### After the fix

- A and B pass. With only the provider guard removed, B fails (the outside files are deleted).

- [x] **Tests**, then record the unfixed run.
- [x] `CategoryView.ts` (`reconcileItemsArm`): re-attach the items host only when the chain is not mounted or its parent
      changes (list/tiles), so a selection change keeps the keyboard focus. Needed for "Ctrl+A then Delete".
- [x] Add `src/renderer/content/tree-providers/parent-row.ts`.
- [x] `FileTreeProvider.ts`:
  - Delete `parentRow`, `ParentRowItem` and the private `isParentRow`; import the shared one.
  - In `listStrict`, the row becomes a plain `result.push({ title: "..", href: path.dirname(dirPath), category: dirPath, tags: [], isDirectory: true })`.
  - `listTransferChildren`: `.filter((item) => !isParentRow(item))`. `getNavigationUrl`: `isParentRow(item)`.
  - Guard:

```ts
// before
async rename(oldPath: string, newPath: string): Promise<void> {
    await fs.rename(oldPath, newPath);
}
async deleteItem(href: string): Promise<void> {
    const s = nodefs.lstatSync(href);
    // rmSync(href, { recursive: true }) or unlinkSync(href)
}

// after
/** The resolved path of an item strictly inside the tree root; throws for the root and anything outside it. */
private requireInsideRoot(itemPath: string): string {
    const resolved = path.resolve(itemPath);
    if (!path.isAbsolute(itemPath) || !fpIsInside(this.rootPath, resolved, { allowSame: false })) {
        throw new Error(`Refused: "${itemPath}" is not inside the folder "${this.rootPath}".`);
    }
    return resolved;
}
async rename(oldPath: string, newPath: string): Promise<void> {
    this.requireInsideRoot(oldPath);
    this.requireInsideRoot(newPath);
    await fs.rename(oldPath, newPath);
}
async deleteItem(href: string): Promise<void> {
    const target = this.requireInsideRoot(href);
    const s = nodefs.lstatSync(target);
    // same branches, on `target`
}
```

- [x] `tree-provider-node.ts`: remove `filterTreeItems`.
      `provider-tree-store.ts`: both calls become `.filter((item) => !isParentRow(item))`; fix the import.
- [x] `CategoryViewModel.ts` (import `isParentRow`):
  - Add beside `filterItems`: `const selectableItems = (items: ITreeProviderItem[]) => items.filter((i) => !isParentRow(i));`
  - `setSelection`: drop the open folder's parent href before comparing:

```ts
setSelection = (hrefs: string[]) => {
    // `category` check: during a navigation `items` still holds the previous folder's listing.
    const parents = this.state.get().items
        .filter((i) => isParentRow(i) && i.category === this.props.category);
    const next = hrefs.filter((href) => !parents.some((i) => sameHref(i.href, href)));
    if (sameHrefs(this.state.get().selectedHrefs, next)) return;
    this.state.update((s) => { s.selectedHrefs = next; });
};
```

  - `loadItems`: `kept` tests `selectableItems(items).some(...)` (covers a selection seeded before the listing arrived).
  - `selectionItems`: `return selectableItems(filteredItems).filter(...)`.
  - `onItemClick`, first lines (before the `multiSelect` branch). A plain click on `..` clears the local selection, a
    Ctrl/Shift click does nothing, and neither calls `props.onItemClick` (which would move the shared Explorer selection):

```ts
if (isParentRow(item)) {
    if (!e?.ctrlKey && !e?.shiftKey) this.resetSelection();
    return;
}
```

  - Shift range: `this.setSelection(selectableItems(filteredItems.slice(lo, hi + 1)).map((i) => i.href));`
  - Ctrl+A: `this.setSelection(selectableItems(this.state.get().filteredItems).map((i) => i.href));` (keep
    `preventDefault`).
  - `handleOsDragStart`: the views call this before starting any drag, so cancel there:

```ts
handleOsDragStart = (item: ITreeProviderItem, e: DragEvent): boolean => {
    if (isParentRow(item)) { e.preventDefault(); return true; }
    return this.itemController.handleOsDragStart(item, e);
};
```

  - `onItemContextMenu`: `if (isParentRow(item)) return;` before delegating (background menu follows).
- [x] `editors/link-editor/LinksListView.ts` (`admitCell`) and `LinksTilesView.ts`: the two `syncActionButton` calls
      become `!!record.onEdit && !isParentRow(link)` and `!!record.onDelete && !isParentRow(link)` (in the tile view use
      the link variable of that method).
- [x] Guide `assets/guides/editors/folder.md`, under "Selecting multiple items", add: "The `..` row opens the parent
      folder and accepts dropped items. It cannot be selected, renamed, deleted, copied or dragged, and `Ctrl+A` leaves
      it out; right-clicking it shows the menu of the open folder." Then `npm run guides:check`.
- [x] `npm run typecheck`, `npm run lint`, run the new tests and the existing
      `editors/folder` and `sidebar/explorer` modules at completion.

## Tests

Extend `integration-test/tests/editors/folder/folder-view.test.mjs`, reusing `openFolderView`, `snapshotRowRef`,
`openContextMenu`, `closeOpenMenu`. Keys are pressed with `ctx.call("window.screen.pressKey", ["Control+a"], { dialog: true })`
and `["Delete"]`, **without** `target`. Files are checked on disk with `nodeFs`. Nothing uses the OS clipboard.
No test depends on the delete being permanent (US-2447 moves it to the Recycle Bin); two files at most are deleted.

**A. "Folder View never treats the parent row as an item".** Fixture `workspace/project/keep.txt`,
`workspace/project/src/persephone-ui-test-a.txt`, `.../src/persephone-ui-test-b.txt`, `workspace/project/empty/`.
Explorer root `workspace`, so the parent of `src` is **not** the root and only the view's exclusion protects it.

1. Open `project`, double-click `src`. Right-click the `..` row: menu ids include `new-file` and not `delete`,
   `rename`, `cut`, `copy`. Close the menu.
2. Assert the category view holds two `[data-name="link-row-delete"]` and two `[data-name="link-row-edit"]` elements.
3. Click the `a` row (real focus; check `document.activeElement.closest('[data-type=category-view]')`), press
   Ctrl+A: the footer (`[data-name="category-footer"]`) reads `2 selected`.
4. Press Delete: the dialog text (`[data-type="dialog"]`) contains `2 items`. Only then `dialogs[0].click("Delete")`.
5. Both files are gone; `project/keep.txt` and `project/src` exist.
6. Navigate back and double-click `empty` (only `..` listed). Click the `..` row once, press Ctrl+A, then Delete:
   no `[data-type="dialog"]` exists, and `project/keep.txt` exists.

Fails without the fix at step 1 (menu has Delete). Run steps 3-6 first as well to record the destructive failure:
the footer reads `3 selected` and the dialog asks about `".."`; the test stops before confirming.

**B. "Folder View refuses to delete outside the tree root"** (the provider guard). Fixture `workspace/project/`,
`outside/persephone-ui-test-c.txt`, `outside/persephone-ui-test-d.txt`.

1. `openFolderView(ctx, workspaceParent, "project")`; read `url = await editor.sourceUrl`.
2. `ctx.app.pages.navigatePageTo(pageId, "tree-category://v1." + Buffer.from(JSON.stringify({ type: "file", url,
   category: outsidePath })).toString("base64"))` and wait for `editor.categoryPath === outsidePath`.
3. Click a file row, Ctrl+A, Delete, confirm in the dialog.
4. Wait for the page text to contain `could not be deleted`; both files still exist.

Fails without the guard (both files are deleted). If `navigatePageTo` does not attach the Explorer provider to that
link, open the link with `app.openRawLink` from `ctx.script`; if neither shows the listing, drop test B and record that
the guard cannot be reached from the UI.

A script or agent has no member that reaches `FileTreeProvider.deleteItem`, so there is no such call to test.

## Concerns

- US-2446 later edits `FileTreeProvider.rename` / `addItem`: it keeps the `requireInsideRoot` checks.
- Left for EDT-2: `list()` still returns the `..` row (documented facade output).

No open questions.

## Acceptance criteria

- On `..`: double-click opens it and a drop on it still works; no selection by click, Ctrl, Shift or Ctrl+A; no hover
  buttons; no drag; right-click shows the folder background menu.
- Ctrl+A then Delete deletes exactly the listed children.
- `deleteItem` and `rename` on `FileTreeProvider` refuse the root and any path outside it.
- One predicate, `isParentRow`; `filterTreeItems` and the private copy are gone.

## Files changed

| File | Change |
|---|---|
| `src/renderer/content/tree-providers/parent-row.ts` | New: `isParentRow` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | Shared predicate; root guard on `deleteItem` and `rename` |
| `src/renderer/components/tree-provider/CategoryViewModel.ts` | Parent row excluded from selection, drag, click, menu |
| `src/renderer/components/tree-provider/CategoryView.ts` | Keep keyboard focus when the selection changes |
| `src/renderer/components/tree-provider/tree-provider-node.ts` | Remove `filterTreeItems` |
| `src/renderer/components/tree-provider/provider-tree-store.ts` | Use `isParentRow` |
| `src/renderer/editors/link-editor/LinksListView.ts` | No row buttons on the parent row |
| `src/renderer/editors/link-editor/LinksTilesView.ts` | No tile buttons on the parent row |
| `assets/guides/editors/folder.md` | Describe the `..` row |
| `integration-test/tests/editors/folder/folder-view.test.mjs` | Tests A and B |

No change: `provider-item-controller.ts`, `plural-actions.ts`, `item-menus.ts`,
`item-crud-actions.ts`, `tree-keyboard-actions.ts`, `tree-drop-actions.ts`, `TreeProviderViewModel.ts`,
`CategoryEditor.ts`, `CategoryEditorModel.ts`, `FolderViewEditorFacade.ts`, the other providers, message catalogs.

**User-visible:** the `..` row loses its buttons, selection highlight, drag and folder menu (double-click still opens
it). No message keys added or changed.
