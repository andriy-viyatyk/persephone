# US-2469: Folder pages own their parent row, and the latest request wins

**Epic:** [EPIC-258](../../epics/EPIC-258.md) (its Design section is binding)
**Findings:** EDT-2, EDT-6, EDT-B10, B14, B22 in [09-editors-tools.md](../../reviews/code-review-2026-12-21/09-editors-tools.md)
**Status:** Implemented (steps 1-10); documents (step 11) at completion. Background claims were read at `6017fc47c`.

## Goal

`provider.list()` returns real children only and the folder page adds its own `..` row for every provider. A late
folder listing or Git revision never replaces what the user chose after it, and the facade's `refresh()` reloads the
visible page.

## Background (verified)

- Only `FileTreeProvider.listStrict` creates the `..` row (`content/tree-providers/FileTreeProvider.ts`, "Add \"..\"
  entry"). Archive, board (`ProxyTreeProvider`), Mneme and link listings have none, so their folder pages have no way up
  except the breadcrumb. `isParentRow` (`parent-row.ts`) tests title `".."` + `isDirectory`; there is no private marker.
- A folder page opens for `file` (Explorer), `archive` (archive tree) and board trees. For `link` it is reachable only by
  a raw `tree-category://` link (the Links category panel filters the Link editor instead); the row works there too.
  Mneme has no folder page (its directories have no navigation URL).
- **B14 is narrower than the review says.** Folder-to-folder navigation builds a new `CategoryEditorModel` (new id), and
  `RenderEditorView` rebuilds the view, so a slow answer for folder A lands in the disposed model. The real overlap is
  inside one view: `CategoryViewModel.loadItems` is called by navigation/provider replacement, by watch batches and by
  every item action's `refresh`, and the last answer wins instead of the last request.
- **B10:** `git.show` never rejects (`api/git.ts` and `main/git-service.ts` both catch and return `""`), so a failed
  revision shows an empty side, before and after this task. The bug is only the missing "still current?" check.
- **B22:** `CategoryEditorModel.refresh` only calls `listItems()` and throws the result away.
- Every `EditorModel` already has `queue: ComponentQueue<E, Q>` (request/reply channel), disposed with the model.

## Implementation plan

### 1. `src/renderer/core/utils/latest-request.ts` (new)

```ts
/** Applies the result of the latest request only. No cache, no queue. */
export class LatestRequest {
    private current = 0;

    /** Drops every request still running. A later `run` works again. */
    cancel(): void { this.current++; }

    /** Without `onError`, a failure of the current request rejects the returned promise. */
    async run<T>(load: () => T | Promise<T>, apply: (value: T) => void, onError?: (error: unknown) => void): Promise<void> {
        const request = ++this.current;
        let value: T;
        try {
            value = await load();
        } catch (error) {
            if (request !== this.current) return;
            if (!onError) throw error;
            onError(error);
            return;
        }
        if (request === this.current) apply(value);
    }
}
```

Semantics: an overtaken or cancelled request resolves to `undefined` and calls nothing (its error is dropped too). With
no `onError`, the current error reaches the caller through the promise; a caller that `void`s it gets an unhandled
rejection, which is visible, never silent. `apply` runs outside the `try`, so its own throw is not reported as a load
failure, and `apply` may call `run` again.

### 2. The parent path: `content/tree-providers/tree-path-semantics.ts`

Add to `TreePathSemantics`:

```ts
/** Parent of a path strictly inside `root`, spelled as `root` when it is the root; else undefined. */
parentWithin(root: string, path: string): string | undefined;
```

`LOCAL_PATH_SEMANTICS` (handles other case on Windows, trailing separators, and the breadcrumb's `/`):

```ts
parentWithin(root, path) {
    if (!fpIsInside(root, path, { allowSame: false })) return undefined;
    const parent = fpDirname(path);
    return fpNormalizeForCompare(parent) === fpNormalizeForCompare(root) ? root : parent;
},
```

`POSIX_PATH_SEMANTICS` (do not use `parent()`: it returns `"/"` for the relative path `"a"` of archive and link trees):

```ts
parentWithin(root, path) {
    const trimmed = path.replace(/[\\/]+$/, "");
    const prefix = !root || /[\\/]$/.test(root) ? root : `${root}/`;
    if (!trimmed.startsWith(prefix) || trimmed.length <= prefix.length) return undefined;
    const rest = trimmed.slice(prefix.length);
    const cut = Math.max(rest.lastIndexOf("/"), rest.lastIndexOf("\\"));
    return cut < 0 ? root : prefix + rest.slice(0, cut);
},
```

Cases: archive/link root `""`, `"a"` -> `""`, `"a/b"` -> `"a"`; board root `/`, `/docs/nested` -> `/docs`; root -> none.

### 3. The one function: `content/tree-providers/parent-row.ts` (rewrite; `isParentRow` is removed)

```ts
/** The ".." row a folder page shows above the items of a folder below the root. `href` is the parent's list path. */
export function parentRowFor(provider: ITreeProvider, category: string): ILink | undefined {
    const href = treePathSemantics(provider).parentWithin(provider.rootPath, category);
    return href === undefined ? undefined : { title: "..", href, category, tags: [], isDirectory: true };
}

/** True for that row, also for a copy of it (facade `items` -> `openItem`). */
export function isParentRowOf(provider: ITreeProvider, category: string, item: ILink): boolean {
    const row = parentRowFor(provider, category);
    return !!row && item.isDirectory && item.title === row.title && treePathSemantics(provider).same(row.href, item.href);
}
```

| Provider | Row `href` | Open | Drop on the row |
|---|---|---|---|
| file | parent folder | category view of the parent (also when a board or Git claims it) | move/import into the parent |
| archive | parent inner path | category view of the parent | none (read-only) |
| board | parent tree path | category view of the parent | move/transfer into the parent path (when the tree has `transfer` and is writable) |
| link | parent category | category view of the parent | none (no transfer) |

### 4. Take the row out of the providers

- `FileTreeProvider.listStrict`: delete the "Add \"..\"" block; `return [...folders, ...files];`.
- `FileTreeProvider.listTransferChildren`: drop `.filter((item) => !isParentRow(item))`.
- `FileTreeProvider.getNavigationUrl`: `return item.isDirectory ? this.getFolderNavigationUrl(item.href) : item.href;`
  and remove the `isParentRow` import. `toForwardSlashPath`, `folderEditorLinkFor`, `EditorId` stay in use.
- `components/tree-provider/provider-tree-store.ts`: delete both `isParentRow` filters (`buildTree`, `loadChildren`) and
  the import.
- `requireInsideRoot` stays.

### 5. `components/tree-provider/CategoryViewModel.ts`

State gains `parentRow: ITreeProviderItem | null` and `rows: ITreeProviderItem[]` (what is drawn). `items` and
`filteredItems` hold real children only, so selection, Ctrl+A, delete, copy and drag cannot reach the row.

`rows` must live in state, not be built per render: `LinksTilesView.onUpdate` treats a new array identity as new data and
calls `scrollToRow(0)`, so a freshly spread array would scroll tiles to the top on every click.

```ts
/** The parent row follows the search filter like any title (so a search usually hides it). */
const visibleRows = (parentRow: ITreeProviderItem | null, filtered: ITreeProviderItem[], searchText: string) =>
    parentRow && filterItems([parentRow], searchText).length ? [parentRow, ...filtered] : filtered;
```

`setSearchText` sets `rows` together with `filteredItems`. Loading:

```ts
private readonly listing = new LatestRequest();

loadItems = (): Promise<void> => {
    if (!this.isLive) return Promise.resolve();
    const { provider, category } = this.props;
    this.state.update((s) => { s.loading = true; s.error = null; });
    return this.listing.run(
        () => provider.list(category),
        (items) => {
            const parentRow = parentRowFor(provider, category) ?? null;
            /* filteredItems, kept selection: as today */
            this.state.update((s) => { /* as today */ s.parentRow = parentRow; s.rows = visibleRows(parentRow, filteredItems, searchText); });
        },
        (error) => this.state.update((s) => {
            s.items = []; s.filteredItems = []; s.rows = []; s.parentRow = null;
            s.loading = false; s.error = errMessage(error, t("menus.failedToLoadItems"));
        }),
    );
};

dispose = () => { this.listing.cancel(); /* watch subscription as today */ };
```

Every change of provider or category already calls `loadItems`, so "latest request" covers "current provider and
category". `loading` cannot stick: only the latest request owns it, and it always ends in `apply` or `onError`
(disposal aside). The promise of an overtaken request resolves when its own listing answers, without applying; an
action's `await refresh()` may therefore resume while a newer listing is still running, which no caller depends on.

Guards:

- `onItemClick`: replace `isParentRow(item)` with `item === this.state.get().parentRow` (same reference flows state ->
  view -> callback). It stays: the row is still rendered and clickable, and must not be passed to `props.onItemClick`.
- `dropTargetFor`: before the directory branch, the parent row targets its `href` (today it builds `<folder>/..`):

```ts
const folder = (path: string): DropTarget =>
    ({ path, title: treePathBasename(provider, path) || provider.displayName });
if (item && item === this.state.get().parentRow) return folder(item.href);
if (item?.isDirectory) return { path: treeItemListPath(provider, item), title: item.title };
return folder(category);
```

  `dropDirHref` and `dropKey` need no change (they already use `item.href` for a directory).
- Remove: the parent filter in `setSelection`, the `selectableItems` helper (use `filteredItems` / the slice directly),
  the guard in `handleOsDragStart` and in `onItemContextMenu` (the views below never call them for the row; a right-click
  on it still bubbles to the background menu of the open folder).

### 6. `components/tree-provider/CategoryView.ts`

- `CategoryItemsViewProps` (in the model file) gains `parentRow?: ITreeProviderItem`; `itemProjection` returns
  `items: state.rows`, `parentRow: state.parentRow ?? undefined`.
- `StateSelection`, the `bind` selector and `itemProjectionDeps` gain `parentRow` and `rows` (deps use `rows`).
- `applyState`: loading arm when `state.loading && state.items.length === 0 && !state.parentRow`; empty placeholder when
  `state.rows.length === 0`.
- `updateFooter`: `total = state.items.length + (state.parentRow ? 1 : 0)`, `shown = state.rows.length` (the row is
  counted today).

Behavior kept: a local subfolder with no items shows the row and "1 items", no "Empty folder", no loading flash on
reload; an empty root shows "Empty folder"; a search that matches nothing shows "No matching items"; an error shows the
message without rows. Changed: an empty archive/board subfolder shows the row instead of "Empty folder".

### 7. Item views

- `editors/link-editor/LinksItemsView.ts`: `LinkCollectionViewProps` gains
  `/** A navigation row: no buttons, menu, drag or selection. */ parentRow?: ILink;`
- `LinksListView.admitCell` and `LinksTilesView.admitCell`: `const isParent = link === props.parentRow;`, then
  `selected = !isParent && ...`, `record.dragSourceId = isParent ? undefined : props.dragSourceId`,
  `record.onContextMenu = isParent ? undefined : props.onContextMenu`,
  `syncActionButton(record, "edit", !!record.onEdit && !isParent)` and the same for delete. Remove the `isParentRow`
  imports. `draggable` already derives from `record.dragSourceId`, and `dragstart` already cancels without it.
- `editors/category/CategoryEditor.ts`, `categoryItemsViewProps`: add `parentRow: itemProps.parentRow`.

**av-grid 2.16.0 rule:** these two views are `RenderGrid` pooled views, not `DataGridView`. `concrete.update()` gets the
whole props object built by `listProps`/`tilesProps` on every update, so `parentRow` must be in
`categoryItemsViewProps` (not only in the initial props). The Link editor's own lists pass no `parentRow`.

### 8. `editors/category/CategoryEditorModel.ts`

- `listItems`: `const parent = parentRowFor(provider, categoryPath);`
  `return (parent ? [parent, ...items] : items).slice(0, 200).map(copyItem);`
- `openItem`:

```ts
const up = isParentRowOf(provider, this.categoryPath ?? provider.rootPath, item);
// A board/archive parent path is not an item href, so only the local tree selects it.
if (!up || treeActionPolicy(provider).localFilesystem) { /* set selectedHref as today */ }
const url = up
    ? encodeCategoryLink({ type: provider.type, url: provider.sourceUrl, category: item.href })
    : provider.getNavigationUrl(item) ?? item.href;
```

  For local folders the URL equals what the removed `getNavigationUrl` special case produced.
- B22:

```ts
export type CategoryViewRequest = { type: "reload" };
export class CategoryEditorModel extends EditorModelClass<CategoryEditorModelState, ComponentQueueEvent, CategoryViewRequest>

async refresh(): Promise<void> {
    /* no-provider error as today */
    // No mounted view: nothing is stale, a view loads when it mounts.
    if (this.queue.hasRequestHandler) await this.queue.execute({ type: "reload" });
}
```

- `core/state/ComponentQueue.ts`: add `get hasRequestHandler(): boolean { return this._requestHandler !== null; }`
  (without it, `execute` on a never-mounted page would wait until the page closes).
- `CategoryEditorView.onMount`:
  `this.own(this.model.queue.register(() => this.categoryView?.model.loadItems()));`

`refresh()` resolves after the reload was applied. A failed listing is shown in the page (it does not reject).

### 9. Facade texts

- `scripting/api-wrapper/FolderViewEditorFacade.ts`: `items` help, replace the last sentence with: `Below the provider
  root the list starts with a ".." row (href = the parent folder; openItem on it goes up), in every provider. An empty
  folder is [] at the root and only that row below it.` `itemCount` summary: add `the ".." row included`.
- `api/types/folder-view-editor.d.ts` and `assets/editor-types/folder-view-editor.d.ts` (identical copies): doc comment
  on `items` with the same sentence.

### 10. File Diff (B10)

`editors/file-diff/FileDiffBodyModel.ts`: state gains `toRev: string` (the `revKey` of the text in `toText`, `""` before
the first load).

```ts
private readonly requests = { from: new LatestRequest(), to: new LatestRequest() };

private resolveAndSet = (side: "from" | "to"): Promise<void> => {
    const sel = this.editor.state.get()[side];
    return this.requests[side].run(() => this.resolveSide(sel), (text) => {
        this.state.update((s) => {
            if (side === "from") s.fromText = text;
            else { s.toText = text; s.toRev = revKey(sel); }
        });
    });
};
// dispose(): cancel both (replaces the isLive check).
```

No `onError`: `resolveSide` cannot reject (see Background). In `onDiffMount` the write-back also requires the shown
text to be the working one: `if (this.editor.state.get().to.kind !== "unstaged" || this.state.get().toRev !== "unstaged") return;`

`FileDiffBodyView.ts`: `BodyProjection` gains `toRev`;
`readOnly: !(this.revision.kind === "unstaged" && this.bodyProjection.toRev === "unstaged")`. Add `toRev` to
`diffDependencies`; keep `appliedToRev` and call `setDiffValues(fromText, toText, toRev !== this.appliedToRev)`
(set `appliedToRev` there and after a branch mount).

`editors/shared/MonacoDiffEditorHostView.ts`: `setDiffValues(original, modified, replaceModified = false)`, and
`if (replaceModified || modifiedEditor.getOption(readOnly)) modifiedEditor.setValue(modified)`.

The sequences:

| Sequence | Today | After |
|---|---|---|
| Unstaged -> commit | read-only at once, listener ignores a non-unstaged `to`; safe | same |
| commit -> Unstaged, commit text already shown | working text arrives by `executeEdits`, so **Ctrl+Z puts the commit text into the working file** (second hole) | replaced with `setValue`: no undo entry across revisions |
| commit (still loading) -> Unstaged | the late commit text lands in the editable side; typing writes it back (B10) | the late result is dropped |
| Unstaged selected, text not yet shown | editable | read-only until `toRev === "unstaged"` |

External changes of the working file keep the same revision, so they stay undoable as today.

### 11. Developer and user documents (at completion)

`doc/architecture/secondary-views.md` (the paragraph about the "privately marked" synthetic parent row and "File
safety"), `key-files.md` row for `parent-row.ts` (+ `latest-request.ts`), `folder-structure.md` comment,
`assets/guides/editors/folder.md` (the `..` row is in every folder page below its root), `assets/guides/whats-new.md`.

## Consumers of `list` / `listStrict` / `listIncremental` / `isParentRow`

| Consumer | Change in behavior |
|---|---|
| `CategoryViewModel.loadItems` | gets real items; adds the row itself (step 5) |
| `CategoryEditorModel.listItems` (facade) | adds the row (step 8) |
| `provider-tree-store` `buildTree`, `loadChildren` | filters removed; same result |
| `FileTreeProvider.listTransferChildren` | filter removed; same result |
| `FileTreeProvider.listStrict` / `listIncremental` | no row |
| `ExplorerEditorModel.listItems` | lists the root; never had the row |
| `explorer-tree-refresh.ts` | lists the root and discards; none |
| `tree-provider-path.ts` `resolveNewChild` (title compare) | none (`..` is not a valid name) |
| `tree-drop-actions.ts` `confirmOverwriteClashes` | none |
| `tree-drop-os-source.ts`, `tree-live-source.ts` (lookup by href) | none; they can no longer match the row by accident |
| `editors/shared/source-context.ts` | keeps files only; none |
| `ProxyTreeProvider.list`/`listIncremental`, `module-service-host/tree-provider-dispatch.ts`, Archive, Mneme, Link providers | never had the row |
| `MenuBarView`, `ScriptLibraryPanelView` | use the tree store; none |
| Scripts | no script API hands out a file provider's `list()` |
| `assets/guides`, `assets/editor-types` | only `editors/folder.md` and `whats-new.md` mention the row (step 11) |
| `integration-test` | `folder-view.test.mjs`: local expectations stay true; the archive test changes (below) |

## Tests (write first, run on the unfixed code; the user or the epic owner decides when to run)

No user data; all content is created under `ctx.fixture` or comes from the fixture board.

**Fixture support** (`integration-test/fixtures/boards/trees/tree-board/scripts/service.mjs`, extend `onRequest`):

- `{ op: "add-file", path }`: add a file to connection `a`.
- `{ op: "hold-next-list", path }`: the next `list` of `path` computes its items **first**, then waits for release.
  Only that one call is held.
- `{ op: "held-lists" }`: number of waiting calls. `{ op: "release-lists" }`: resolve them.
- The waiting promise also rejects on `signal` abort. Call these with
  `board.editor.evaluate("async () => await window.persephone.service.request({...})")`; release in `finally`.

To open a board folder page: `openTree` the fixture, then
`explorer.openItem({ title: "docs", href: "testtree://a/docs", category: "/", isDirectory: true, tags: [] })`, wait for
`editor.id === "category-view"`, then double-click `nested` in `[data-type="category-view"]`.

1. **Rewrite** `editors/folder/folder-view.test.mjs` "Archive Folder View lists a nested category...": items are
   `[["..", true], ["inside.txt", false]]`; after the existing menu check, `openItem(items[0])` and wait for
   `categoryPath === ""`, items contain `nested` and no `..`.
   Unfixed failure: items equal `[["inside.txt", false]]`.
2. **New** `boards/trees/folder-page.test.mjs` "a board folder page has a parent row that opens and takes drops":
   open `/docs/nested`. Assert `items[0]` is `..` with href `/docs`; exactly one `link-row-delete` in the category view
   (only `guide.txt`). Right-click `..`: the menu has no `rename`/`delete`; close it. Drop: in one
   `window.screen.evaluate`, make a `DataTransfer`, dispatch `dragstart` on the Explorer tree row `Readme.md`, then
   `dragenter`, `dragover`, `drop` on the category view's `..` row and `dragend` on the source; answer the move
   confirmation if one opens; assert `/docs` lists `Readme.md` (the fixture tree is in memory; no file to restore, but
   tests that follow in this file must not rely on `/Readme.md`). Then `openItem(items[0])` -> `categoryPath === "/docs"`, items[0] `..`
   with href `/`. Unfixed failure: `items[0].title` is `guide.txt`.
3. **New**, same file, "refresh() reloads the visible board folder page" (B22): open `/docs/nested`, `add-file
   /docs/nested/added.txt`, `await editor.refresh()`, wait for the row `added.txt` in the category view snapshot.
   Unfixed failure: the row never appears (wait times out).
4. **New**, same file, "a slow earlier listing does not replace a later one" (B14): open `/docs/nested`;
   `hold-next-list /docs/nested`; row menu of `guide.txt` -> New Folder `one` (its reload is held); wait for
   `held-lists === 1`; New Folder `two` (its reload answers at once); wait for rows `one` and `two`; `release-lists`;
   wait 500 ms; assert both rows are still there. Unfixed failure: row `two` disappears. (Item actions are used as the
   trigger because `refresh()` does not reload the page on the unfixed code.)
5. **New** `tools/git/file-diff-revisions.test.mjs` "a late revision does not replace the working side" (B10),
   `requires: ["git"]`: repository with commits `initial` and `second` of `notes.txt` and an uncommitted change. Open
   the file, `switchTo("file-diff")`, wait for `from.kind === "commit"` and the working text. Hold only the chosen
   revision (pattern of `editors/switching/held-switch.test.mjs`): wrap `window.electron.ipcRenderer.sendMessage` and
   keep messages with `channel === "gitShow" && args[1] === <initial hash>`. Click
   `[data-name="file-diff-picker-to"]`, click `initial` inside that popover; wait for one held message; open the picker
   again, click `Unstaged changes`; release; wait 500 ms. Assert the modified side shows the working text; type `X` at
   its end; `page.content` is the working text plus `X`. Unfixed failure: the modified side (and after typing
   `page.content`) holds `initial`'s text. Restore `sendMessage` in `finally`.
6. **New**, same file, "Undo after returning to Unstaged keeps the working text": pick `initial` (not held), wait for
   its text, pick `Unstaged changes`, wait for the working text, press `Control+z` in `.monaco-diff-editor
   .editor.modified`, assert `page.content` is still the working text. Unfixed failure expected: content becomes
   `initial`'s text (from reading `setDiffValues`; if it passes unfixed, keep it and mark it a guard).

Guards that already exist: the local parent-row tests in `folder-view.test.mjs` ("never treats the parent row as an
item", breadcrumb/Back/Forward with `..` first).

### Results on the unfixed code

Run 2026-12-22, only these tests. All fail; none is a guard. Steps after the failing assertion have not run yet.

| Test | Result | Failure text | After the fix |
|---|---|---|---|
| 1 archive Folder View (rewrite) | fails | items `[["inside.txt", false]]`, expected `..` first | passes |
| 2 board parent row and drop | fails | `"guide.txt" toBe ".."` | passes (test repaired, below) |
| 3 `refresh()` reloads the page | fails | timed out: "the page shows added.txt" | passes |
| 4 slow earlier listing | fails | rows `["one"]`, expected `["one", "two"]` | passes |
| 5 late revision (B10) | fails | modified side `"initial text"`, expected `"working text"` | passes |
| 6 Undo after Unstaged | fails | content `"initial text\n"`, expected `"working text\n"` | passes |

Tests 5 and 6 read the modified side as `.view-lines:not(.line-delete)`: the inline diff layout also draws removed
lines inside the modified editor.

Test 2 repair: a move in a board tree always ends with the "Transfer results" summary, and the test could finish its
wait before that dialog opened. It now answers dialogs until the summary is closed; the assertions are unchanged.

## Files that need no change

`ArchiveTreeProvider.ts`, `ProxyTreeProvider.ts`, `MnemeTreeProvider.ts`, `LinkTreeProvider.ts`,
`tree-provider-capabilities.ts`, `tree-provider-link.ts`, `tree-provider-path.ts`, `tree-provider-node.ts`,
`provider-item-controller.ts`, `drop-dispatch.ts`, `tree-drop-actions.ts`, `LinksList.ts`, `LinksTiles.ts`,
`FileDiffEditor.ts`, `FileDiffEditorFacade.ts`, `api/git.ts`, `main/git-service.ts`.

## Decisions

| Decision | Reason |
|---|---|
| `parentWithin` on the path semantics | `parent()` is wrong for relative paths, and prefix tests on raw local paths break on case and `/` |
| Row `href` is the parent's list path; `openItem` builds the category link itself | `getNavigationUrl` of archive and board providers cannot resolve a `..` item |
| One `parentRow` prop on the item views | one rule instead of a title test in three files |
| `rows` kept in state | a new array per render would reset the tile scroll position |
| Parent row obeys the search filter and is counted | same as today |
| `LatestRequest` without `onError` rethrows the current error | a failure must not vanish |
| `refresh()` returns at once when no view is mounted | nothing is stale and it must not hang |
| Read-only follows the shown revision; a revision change replaces text without undo | closes both write-back holes with one field |

## Acceptance criteria

- [x] No provider returns a `..` item; `isParentRow` no longer exists.
- [x] Local, archive and board folder pages below the root show `..`; it opens the parent's folder view, takes drops
      where the tree accepts them, and has no buttons, menu, drag or selection.
- [x] Facade `items` starts with the same row and `openItem` of a copy of it goes up.
- [x] An overtaken listing or revision is never applied; the loading state never sticks.
- [x] Ctrl+Z or typing in File Diff never puts another revision into the working file.
- [x] `refresh()` reloads the visible folder page and resolves afterwards.
- [x] `npm run typecheck` and `npm run lint` pass; live smoke test done (folder page and its `..` row).

## Found, not fixed here

- `doc/architecture/secondary-views.md` says the parent row is "privately marked"; no such marker exists (corrected in
  step 11).

- The Explorer tree of a board still shows a file that was moved by a drop on a folder page (the folder page reloads,
  the tree does not). Seen in test 2.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/core/utils/latest-request.ts` | new `LatestRequest` |
| `src/renderer/core/state/ComponentQueue.ts` | `hasRequestHandler` |
| `src/renderer/content/tree-providers/tree-path-semantics.ts` | `parentWithin` |
| `src/renderer/content/tree-providers/parent-row.ts` | `parentRowFor`, `isParentRowOf`; remove `isParentRow` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | no row; no special navigation case |
| `src/renderer/components/tree-provider/provider-tree-store.ts` | remove two filters |
| `src/renderer/components/tree-provider/CategoryViewModel.ts` | parent row, rows, latest request, guards |
| `src/renderer/components/tree-provider/CategoryView.ts` | draw `rows`, pass `parentRow` |
| `src/renderer/editors/category/CategoryEditor.ts` | pass `parentRow`; register reload |
| `src/renderer/editors/category/CategoryEditorModel.ts` | facade row, open parent, refresh request |
| `src/renderer/editors/link-editor/LinksItemsView.ts` | `parentRow` prop |
| `src/renderer/editors/link-editor/LinksListView.ts`, `LinksTilesView.ts` | parent row has no actions |
| `src/renderer/scripting/api-wrapper/FolderViewEditorFacade.ts` | help texts |
| `src/renderer/api/types/folder-view-editor.d.ts`, `assets/editor-types/folder-view-editor.d.ts` | doc comment |
| `src/renderer/editors/file-diff/FileDiffBodyModel.ts`, `FileDiffBodyView.ts` | latest request per side, shown revision |
| `src/renderer/editors/shared/MonacoDiffEditorHostView.ts` | `replaceModified` |
| `integration-test/fixtures/boards/trees/tree-board/scripts/service.mjs` | hold/release/add-file |
| `integration-test/tests/editors/folder/folder-view.test.mjs` | rewrite archive test |
| `integration-test/tests/boards/trees/folder-page.test.mjs` | new, three tests |
| `integration-test/tests/tools/git/file-diff-revisions.test.mjs` | new, two tests |
| `doc/architecture/*`, `assets/guides/*` | step 11, at completion |
