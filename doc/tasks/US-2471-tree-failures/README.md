# US-2471: Trees and searches say when they failed

Epic: [EPIC-258](../../epics/EPIC-258.md). Findings:
[EDT-B13, B15, B17, B18, B19](../../reviews/code-review-2026-12-21/09-editors-tools.md).

## Goal

A folder or a file search that failed says so and can be retried, and a failed listing never counts as
"nothing there". Pasting or dropping items into the folder where they already are says so.

## Order

Implement after [US-2469](../US-2469-folder-page-rows/README.md) (removes the `..` row from `list()`, adds
`LatestRequest` to `CategoryViewModel.loadItems`) and [US-2470](../US-2470-link-operations/README.md) (link
capability in `tree-drop-actions.moveItemsInto`). Changes below are named by function; apply them to the code those
tasks left.

## Background

### B18: who calls `list()`, and what a rejection does

Only `FileTreeProvider.list` and `MnemeTreeProvider.list` change to throw. `ProxyTreeProvider` (board trees)
already throws, so most paths are already exercised by board trees.

| Caller | When `list` rejects | Change needed |
|---|---|---|
| `ProviderTreeStore.buildTree` (from `TreeProviderViewModel.buildTree`: first build, refresh, watch rebuild, provider change) | `buildTree` catches: `state.error`, the view shows the error panel with Retry. The queued watch waiter already has `.catch` | Recovery, see below |
| `ProviderTreeStore.loadChildren` "load-unloaded" (expand, restored paths, `revealItem`, `expandPath`, forced reload after a refresh) | `ProviderTreeLoading.load` catches: the folder row gets Retry, the error is its tooltip. `revealItem` and `expandPath` do not reject | B13 |
| `loadChildren` "relist-loaded" | Uses `listIncremental`, which already throws for both incremental providers | No |
| `CategoryViewModel.loadItems` (folder page) | Catches: `.cv-error` text. **No Retry button today** | Add Retry |
| `CategoryEditorModel.listItems` (facade `items`, `count`, `listItems()`, and the facade `refresh()` as far as US-2469 left it) | The script or agent call rejects with the message | No |
| `ExplorerEditorModel.listItems` (agent `panels.explorer.items`, `itemCount`, `listItems()`) | The call rejects | No |
| `refreshExplorerTree` for an unmounted tree (`explorer-tree-refresh.ts`) | Caught, `console.warn` | No |
| `confirmOverwriteClashes` (`tree-drop-actions.ts`) | **Would reject into the drop or paste flow** | Catch here (below) |
| `resolveOsTreeDropItem` (`tree-drop-os-source.ts`) | Inside the `try` of `transferTreeFiles`: each file is reported as failed with the message | No |
| `verifyLiveSelection` (`tree-live-source.ts`) | Board snapshot clipboard and download only; never a File or Mneme provider | No |
| `resolveNewChild`, case-only rename (`tree-provider-path.ts`) | Local uses `listIncremental`; Mneme uses `list`, and the input dialog shows the error. All other names use `stat` | No |
| `getSiblingItems` -> `captureBoardSourceContext` (`editors/shared/source-context.ts`), called by `board-page-router.ts` and `board/editor-switch-strategies.ts` | **Would stop opening a file in a board editor, or the switch to it** (a readable file in a folder that cannot be listed) | Catch here |
| `LinkTreeProvider.list` users, boards panel, file search | In memory, or they do not call `list()` | No |

`FileTreeProvider.listChildren` (transfers) and `listIncremental` already throw. `stat` does not change.

### What the user sees after this task

| Case | Result |
|---|---|
| Explorer root missing (restored page, disconnected drive) | Error panel with the Node message and Retry. Today: a root row with nothing under it |
| Root goes away while open | Same panel. The watch recovers (`recoverRemoved`) and the tree returns by itself |
| Subfolder with denied access | Row keeps a Retry button, tooltip "EPERM: operation not permitted, scandir ..." |
| Folder page whose folder was deleted or denied | "ENOENT: ... scandir ..." in the page, with Retry. A recreated folder under the Explorer root reloads by itself |
| Mneme not connected at start | Unchanged: the panel says "Mneme is not connected."; no tree exists yet, and `MnemeRootEditorModel.ensureStatusSub` builds it on connect |
| Mneme drops while the tree is open | Expand: the row gets Retry. Rebuild: error panel with Retry. Today: empty. It does not recover by itself today either (only `resources/list_changed` rebuilds); none is added |
| Watch refresh while a folder is being deleted | Unchanged path: the relist throws, the watch controller rebuilds, the folder is gone from its parent. A deleted root ends in the error panel |

**The raw Node message is good enough.** It names the cause and the path, the panel already shows `errMessage(error)`,
and a translated sentence per error code is not worth a new set of keys. Long paths need wrapping (CSS below).

### Recovery after a failed build (Explorer)

A throwing root list reaches the `catch` of `TreeProviderViewModel.buildTree`, which sets `tree: null`. Expansion
(`ProviderTreeExpansion` map) and `selectedValues` survive, and nothing is written to `onStateChange`. Two things
would be lost on the next good build:

- **Selection of nested rows.** With no previous tree, only the root level is loaded when the selection is pruned to
  visible rows. Fix: keep the last good tree across the failure and carry it like a normal refresh.
- **Live refresh.** If the root was missing when the watch subscribed (a restored page), main rejects the
  subscription and `path-watch.subscribe` ends it (`ended: "error"`); `recoverRemoved` covers only a watch that was
  already running. Fix: subscribe again after the build that recovers. The folder page does the same in its Retry.

### B13

`retryLoad` -> `loadChildrenIfNeeded` -> `ProviderTreeLoading.load(href)` without `force`, which returns because the
node still has `items`. `load` with `force` already keeps the old items when the reload fails (the tree is not
published, only `loadErrors`), and `markLoading` removes the error.

The "Directory type changed" throw in `loadChildren` fires on every attempt, because the old children are carried
into each rebuild. A folder that became a file is also given its old children by the carry loop in `buildTree`.

### B17

`TreeProviderViewModel.buildTree` reads `displayTree`, `searchText` (and `expandedPaths` computed from them) before
`await store.buildTree(...)` and uses them afterwards. `previousTree` is also read before, and must stay so (folder
loads are invalidated and blocked while `loading`). `showLinks` and `rootLabel` are fine.

In practice the stale filter lasts until the forced reload that follows the build publishes (it re-reads the text),
or stays when that reload fails.

### B15: how the search really fails

`search-worker.ts` skips an unreadable **folder**, but `searchFileContent` reads a file without a `try`: one file
that cannot be read (denied, or locked by another process) throws, and the worker posts `{type: "error"}` for the
whole search. That is a real failure a test can cause with `icacls` on its own file. Other sources: worker bundle
missing ("Search worker unavailable"), worker crash. An invalid glob does not throw.

The renderer's error handler (`FileSearchModel.subscribeToIpc`) only clears `isSearching`. Batches already received
stay in `allResults`; matches still pending in the worker are lost.

### B19

`confirmOverwriteClashes` compares names and finds the source itself; `copyPathsInto` then skips it. Cut and paste
in the same folder today: the overwrite question, nothing moves, and **the cut clipboard is emptied**.

The "already there" rule is spelled in `copyPathsInto` and again in `moveFilesInto`. Its owner becomes
`api/copy-files.ts`. (`moveTreeItemsWithResults` compares provider categories for provider trees; not the same rule.)

## Implementation plan

- [x] Write the tests (below) and run them on the unfixed code.

### 1. Providers

- [x] `content/tree-providers/FileTreeProvider.ts`, `list`:

```ts
// before
async list(dirPath: string): Promise<ITreeProviderItem[]> {
    try {
        return this.listStrict(dirPath);
    } catch {
        return [];
    }
}

// after
async list(dirPath: string): Promise<ITreeProviderItem[]> {
    return this.listStrict(dirPath);
}
```

- [x] `content/tree-providers/MnemeTreeProvider.ts`, `list`:

```ts
// before
const client = mnemeConnection.getClient();
if (!client) return [];
let entries: MnemeTreeEntry[];
try {
    entries = (await mnemeClient.tree(client, path))?.entries ?? [];
} catch {
    return [];
}

// after
const tree = await mnemeClient.tree(this.requireClient(), path);
// A tool error comes back as text, which parses to null.
if (!tree) throw new Error(`Mneme could not list "${path}".`);
const entries = tree.entries;
```

  Remove the `MnemeTreeEntry` import if it becomes unused.

### 2. Callers that must not fail

- [x] `components/tree-provider/tree-drop-actions.ts`, `confirmOverwriteClashes`. It is the one owner for all four
  flows (move in the tree, `importFilesInto`, `dropOsFilesInto`, `pasteOsClipboardInto`); each already stops on
  `false`, so nothing is copied or moved, no refresh runs and a cut clipboard stays. A target folder that no longer
  exists is the same case: stop with the message (no caller passes a folder that does not exist yet).

```ts
// before
const existing = new Set((await provider.list(targetPath)).map((l) => hrefCompareKey(l.title)));

// after
let listed: ILink[];
try {
    listed = await provider.list(targetPath);
} catch (error: unknown) {
    // A folder that cannot be listed never means "no clash".
    ui.notify(errMessage(error, t("menus.failedToLoadItems")), "warning");
    return false;
}
const existing = new Set(listed.map((l) => hrefCompareKey(l.title)));
```

  Update the doc comment: returns false when the user cancels **or the folder cannot be listed**.

- [x] `editors/shared/source-context.ts`, `captureBoardSourceContext`: wrap the `getSiblingItems` call; on error
  `console.warn("Board source context unavailable", error)` and return `undefined` (the context is optional).

### 3. Tree view model (`components/tree-provider/TreeProviderViewModel.ts`)

- [x] Recovery. Add the field `private failedBuild: { lastTree: TreeProviderNode | null } | undefined;`.
  Reset it in `setProps` when the provider changes (before `buildTree`).

```ts
// buildTree, before the await
const previousTree = this.state.get().tree ?? this.failedBuild?.lastTree ?? null;

// success path, after the state update
if (this.failedBuild) {
    this.failedBuild = undefined;
    // A watch of a folder that was missing when it subscribed is dead.
    this.treeWatch.subscribe(provider);
}

// catch, after the isCurrent check
this.failedBuild = { lastTree: previousTree };
```

- [x] B17. Move the reading of the search text behind the await:

```ts
// before
const { displayTree, searchText } = this.state.get();
const expandedPaths = this.expansion.expandedPaths(displayTree, searchText);
const previousTree = this.state.get().tree;
try {
    const listedTree = await this.store.buildTree(expandedPaths, this.props.rootLabel, operation);
    if (!listedTree) return;
    let workingTree = listedTree;

// after
const previousTree = this.state.get().tree ?? this.failedBuild?.lastTree ?? null;
try {
    const listedTree = await this.store.buildTree(this.props.rootLabel, operation);
    if (!listedTree) return;
    // Read after the await: the user may have typed in the search box meanwhile.
    const { displayTree: shownTree, searchText } = this.state.get();
    const expandedPaths = this.expansion.expandedPaths(shownTree, searchText);
    let workingTree = listedTree;
```

  In `provider-tree-store.ts`, `buildTree`: drop the unused `_expandedHrefs` parameter. The long comment about a
  removed inline refresh stays (EDT-5).

- [x] Carry loop in `buildTree`: give old children only to a node that is still a folder:
  `findNode(workingTree, path)?.data.isDirectory` instead of `findNode(workingTree, path)`.
- [x] B13 retry:

```ts
// before
retryLoad = (href) => { void this.loadChildrenIfNeeded(href); };
private loadChildrenIfNeeded = async (href: string) => { ...; await this.loading.load(href); };

// after
retryLoad = (href) => { void this.loadChildrenIfNeeded(href, true); };
private loadChildrenIfNeeded = async (href: string, force = false) => { ...; await this.loading.load(href, force); };
```

### 4. Tree store and view

- [x] `provider-tree-store.ts`, `loadChildren`: delete the whole `throw new Error("Directory type changed")` block.
  The next line already gives children only to a folder, and an old file has none, so the changed item is taken
  without old children. Simplify the catch:

```ts
// before
const current = isCurrent();
if (!current && (mode === "relist-loaded" || sorted.length === 1)) return null;
if (mode === "relist-loaded") throw error;
throw error;

// after
if (!isCurrent() && (mode === "relist-loaded" || sorted.length === 1)) return null;
throw error;
```

- [x] `TreeProviderView.ts`, the `renderTrailing` closure: a row that is now a file shows no Retry:
  `const error = node.data.isDirectory ? state.loadErrors[key] : undefined;`
- [x] `TreeProviderView.css`: add `overflow-wrap: anywhere;` for `.tree-provider-error`.

### 5. Folder page

- [x] `CategoryViewModel.ts`: add

```ts
/** Retry after a failed listing. The watch of a folder that was missing is dead, so subscribe again. */
retry = () => { this.subscribeWatch(); void this.loadItems(); };
```

- [x] `CategoryView.ts`: in the error arm put a `ButtonView` (`name: "folder-view-retry"`, `size: "sm"`,
  `children: t("menus.retry")`, `onClick: this.model.retry`) below the `.cv-error` text. Create it once as a child,
  remove its root in the other arms.
- [x] `CategoryView.css`: add `overflow-wrap: anywhere;` to `.cv-error`.

### 6. File search

- [x] `shared/i18n/en/menus.ts`:

```ts
searchFailed: { message: "Search failed: {error}" },
itemsAlreadyInFolder: { message: { one: "The item is already in this folder.", other: "The items are already in this folder." } },
```

  Language packs are translated at epic completion by someone else.

- [x] `components/file-search/FileSearchModel.ts`:
  - `FileSearchInternalState.error: string | null` (internal only, not in the saved `FileSearchState`); `null` in
    `defaultFileSearchState` and in the constructor's restored state.
  - Error handler: `s.isSearching = false; s.error = data.message;` (keep the `console.error`, do not call
    `emitStateChange`: the saved state stays the last completed search).
  - Set `s.error = null` in `sendSearch`, in the empty-query branch of `setQuery`, in `cancelSearch` and in
    `clearSearch`.
- [x] `FileSearchView.ts`: add `error` to `ChromeState` and to the chrome `bind` selector.

```ts
// statusText, after the empty-query line
if (state.error) return t("menus.searchFailed", { error: state.error });

// applyArm (add "error" to its Pick)
const showEmpty = Boolean(this.filtered.length === 0 && state.query.trim() && !state.isSearching && !state.error);
```

  Results received before the error stay listed. Enter runs the search again.

- [x] `FileSearch.css`: add `overflow-wrap: anywhere;` to `.fs-status`.

### 7. Already in the target folder

- [x] `api/copy-files.ts`:

```ts
/** True when `sourcePath` already sits directly in `folder`: there is nothing to copy or move. */
export function isAlreadyInFolder(sourcePath: string, folder: string): boolean {
    return fpNormalizeForCompare(fpJoin(folder, fpBasename(sourcePath))) === fpNormalizeForCompare(sourcePath);
}
```

  `copyPathsInto` uses it instead of its own comparison (`if (isAlreadyInFolder(src, targetDir)) continue;`).

- [x] `tree-drop-actions.ts`:

```ts
/** Leaves out the items that already sit in `targetDir`; says so when that leaves nothing to bring. */
export function itemsToBring<T>(items: T[], pathOf: (item: T) => string | undefined, targetDir: string): T[] {
    const rest = items.filter((item) => {
        const path = pathOf(item);
        return !path || !isAlreadyInFolder(path, targetDir);
    });
    if (items.length && !rest.length) {
        ui.notify(t("menus.itemsAlreadyInFolder", { count: items.length }), "info");
    }
    return rest;
}
```

  - `dropOsFilesInto`: call it before the "Move or copy?" question; return false when empty; use the rest for the
    count, the names, the clash check and the copy.
  - `copyLocalItemsInto`: the same before its confirm (`pathOf` = `item.href`).
  - `moveFilesInto`: replace the `sem.parent` filter with `!isAlreadyInFolder(i.href, targetPath)`; stays silent
    (a drag onto its own folder is a common slip). Drop `sem` and the unused import.
- [x] `os-clipboard.ts`, `pasteOsClipboardInto`, after the empty-clipboard check:

```ts
const paths = itemsToBring(clip.paths, (path) => path, targetDir);
if (!paths.length) return false;
if (!await confirmOverwriteClashes(provider, targetDir, paths.map((path) => fpBasename(path)), "items")) return false;
// copyPathsInto(paths, ...). The cut-clipboard check below keeps comparing with `clip.paths`.
```

  Cut and paste in the same folder now: the info message, and the clipboard stays cut.

### 8. Check

- [x] `npm run typecheck`, `npm run lint`.
- [ ] Live smoke test: open a folder, remove it from outside, put it back (done); not done, the first is covered by T4: copy and paste a file in place; drag a
  file from Windows Explorer onto its own folder (no test can produce a real OS drop).

## Decisions

| Decision | Reason |
|---|---|
| Raw Node message in the existing panels, no new keys for it | Cause and path are what the user needs |
| Catch inside `confirmOverwriteClashes`, not in its four callers | One rule, one owner; callers already stop on `false` |
| Keep the last good tree across a failed build | Selection and expansion survive with no new pruning rule |
| Retry button on the folder page | The epic asks for Retry; the page has none |
| No Mneme reconnect listener | Recovery did not exist before; Retry covers it |
| Say "already there", no "name - Copy" | Epic design |
| Search error is not persisted | The saved state is the last completed search |

## Files that need no change

`ProxyTreeProvider.ts`, `ArchiveTreeProvider.ts`, `LinkTreeProvider.ts`, `provider-tree-loading.ts`,
`provider-tree-watch-controller.ts`, `provider-tree-folder-watches.ts`, `provider-tree-expansion.ts`,
`tree-provider-path.ts`, `tree-paste-actions.ts`, `item-crud-actions.ts`, `tree-live-source.ts`,
`tree-drop-os-source.ts`, `drop-dispatch.ts`, `path-watch.ts`, `explorer-tree-refresh.ts`,
`ExplorerEditorModel.ts`, `CategoryEditorModel.ts`, `editors/mneme-root/*`, `main/search-service.ts`,
`main/search-worker.ts`, `ipc/search-ipc.ts`.

Board clipboard paste does not pass through `pasteOsClipboardInto` (it is a snapshot clipboard), so it is unchanged.

## Tests

Write them first and run them on the unfixed code. All data is made up. Each test restores permissions and renamed
folders in `finally`, then removes its fixture and closes its pages.

"Deny" below means, on Windows, `icacls <path> /deny *S-1-1-0:(RD)` with `execFile`, undone by
`icacls <path> /remove:d *S-1-1-0`; on Linux `chmod 000` / restore. Add `denyRead(path)` returning the restore
function to `integration-test/tests/helpers/sidebar-helpers.mjs`.

**T1. A missing Explorer root shows an error and recovers** (`tests/sidebar/watching/watching.test.mjs`,
`requires: ["launch"]`)
1. `openExplorerFixture` with `sub/inner.txt` and `top.txt`; expand `sub`; click `inner.txt` so it is selected.
2. `fs.renameSync(root, root + "-away")`.
3. Wait for `[data-name="tree-provider-error"]`; it contains `ENOENT`.
4. Rename back. Without any click, wait for `inner.txt`; `selectedExplorerRows` is `["inner.txt"]`.
5. Rename away, wait for the panel, `ctx.restartApp()`, wait for the panel again.
6. Rename back, click `[data-name="tree-provider-retry"]`; wait for `inner.txt` under `sub` (expansion restored).
7. Write `later.txt` into the root from outside; wait for its row (the watch lives again).

Unfixed: fails at step 3 (no error panel; the root row is just empty).

**T2. A folder that cannot be read says so in the tree and on its page** (`tests/editors/folder/folder-view.test.mjs`)
1. `openExplorerFixture` with `locked/secret.txt` and `open.txt`; deny `locked`.
2. Expand `locked`. Wait for `[data-name="tree-provider-folder-retry"]`.
3. Click the `locked` row. In the folder page, `.cv-error` contains `EPERM` (Linux `EACCES`) and
   `[data-name="folder-view-retry"]` exists.
4. Restore. Click the page's Retry; `editor.items` contains `secret.txt`.
5. Click the tree row's Retry if it is still there; `secret.txt` shows in the tree and no Retry button remains.

Unfixed: fails at step 2 (the folder opens empty, no Retry).

**T3. Pasting into a folder that cannot be listed changes nothing** (`tests/sidebar/explorer/explorer.test.mjs`,
`requires: ["desktop", "windows"]`)
1. Fixture: `source.txt` ("new text"), `target/source.txt` ("old text"). Copy the root `source.txt`.
2. Deny `target`. Right-click `target`, choose `paste`.
3. Wait for an entry in `app.ui.alerts.list()` that contains `EPERM`.
4. No dialog is open. Restore; `target/source.txt` still reads "old text". Close the alert.

Unfixed: no alert; the file is overwritten with "new text" without a question.

**T4. Pasting where the items already are says so** (`explorer.test.mjs`, `requires: ["desktop", "windows"]`)
1. Fixture: `a.txt`, `other/b.txt`. Copy `a.txt`, paste on the root row.
2. Wait for an alert with "already in this folder"; `dialogs.count` is 0. Close it.
3. Cut `a.txt`, paste on the root row: the same alert, `a.txt` exists. Close it.
4. Expand `other` and paste on `other` (the clipboard must still be cut): `other/a.txt` exists, `a.txt` does not.
5. Mixed: select `other/a.txt`, Ctrl+click a new root file `c.txt`, copy, paste on the root row. `a.txt` appears in
   the root, no overwrite dialog opens, `c.txt` is unchanged.

Unfixed: fails at step 2 (the overwrite dialog opens). Cancel it in `finally`.

**T5. Retry reloads a board folder that failed to refresh** (`tests/boards/trees/loading-errors-and-restore.test.mjs`,
`requires: ["launch"]`)

Fixture (`fixtures/boards/trees/tree-board/scripts/service.mjs`): the operations are shared with US-2469, which adds
`hold-next-list` (path), `held-lists` and `release-lists`. This task adds one: `{ op: "fail-list", path, value }`; while it is on,
`list` of that path throws `tree-test-list-failed`.

1. Open the tree; expand `/docs`, `/docs/nested`.
2. `fail-list` `/docs/nested`; `persephone.refreshTree({ type: "test/tree", config: { conn: "a" } })`.
3. Wait for the folder Retry button; `guide.txt` is still listed.
4. `fail-list` off; click Retry. Wait until the button is gone; `guide.txt` is listed.

Unfixed: fails at step 4 (Retry does nothing, the button stays).

**T6. A file that became a folder is shown as a folder** (`watching.test.mjs`)
1. Fixture: `watched/swap` (a file), `watched/keep.txt`. Expand `watched`.
2. In one synchronous block: `rmSync(swap)`, `mkdirSync(swap)`, `writeFileSync(watched/added.txt)`.
3. Wait for `added.txt`. `swap` is a folder row (expanding it shows no error), and there is no Retry button.

Unfixed: `added.txt` never appears and `watched` shows Retry ("Directory type changed").

**T7. Text typed while a tree rebuilds filters the rebuilt rows** (`loading-errors-and-restore.test.mjs`,
`requires: ["launch"]`, needs the T5 fixture ops and `add-file`)
1. Open the tree; expand `/data`. Ctrl+F on `[data-type="tree-provider-view"]`, type `rea` (the Readme rows show).
2. `add-file /sample-new.txt` (only a rebuilt root has this row). `hold-next-list /`. Start the refresh without
   awaiting it and wait until `held-lists` is 1.
3. Type `sam` in the search input.
4. `hold-next-list /` again, then `release-lists`: the held root listing publishes the build. The forced reload that
   follows lists `/` first and would filter the rows again, so it is held; wait until `held-lists` is 1.
5. Wait for the `sample-new.txt` row; no `readme.md` row.
6. `finally`: `release-lists`.

Unfixed: `readme.md` stays and `sample-new.txt` never appears while the box says `sam`.

**T8. A failed search says it failed** (`tests/sidebar/search/search.test.mjs`)
1. Fixture: `other.txt` (no match), `z-locked.txt` (contains `needle-token`); deny `z-locked.txt`.
2. Open Search, type `needle-token`.
3. Wait until `.fs-status` starts with "Search failed:" and contains `EPERM` (Linux `EACCES`); `.fs-empty` is hidden.
4. Restore; press Enter in the query box. The results list `z-locked.txt` and `.fs-status` no longer says failed.

Unfixed: fails at step 3 (status "No results" and "No results found").

**Rewrite: Mneme** (`tests/tools/mneme/mneme.test.mjs`, `requires: ["mneme"]`, "Mneme Root browses..."): before
opening the document, add one unindexed folder `spare/` to the fixture root. After the New File checks, set
`mneme.enabled` false, expand `spare` in the Wiki tree and wait for the folder Retry button; set `mneme.enabled`
back to true, wait for connected, click Retry and the button goes away. Unfixed: no Retry button.

**Guards** (pass before and after): the existing tests in `explorer`, `watching`, `search`, `boards/trees` and
`folder-view`, in particular the OS clipboard copy/move tests and "a nested list error is visible and expanding again
retries successfully".

### Results on the unfixed code

Run 2026-12-22, only these tests. All fail; none is a guard. Steps after the failing assertion have not run yet.

| Test | Result | Failure text | After the fix |
|---|---|---|---|
| T1 missing Explorer root | fails | timed out: "the tree shows the error panel" | passes (step repaired, see below) |
| T2 denied folder | fails | timed out: "the tree row of the denied folder offers Retry" | passes |
| T3 paste into denied folder | fails | timed out: "a message says why nothing was pasted" | passes |
| T4 paste in place | fails | dialog "Overwrite? 1 item already exists here ... a.txt", expected none | passes |
| T5 Retry on a board folder | fails | timed out: "Retry reloads the folder and the button goes away" | passes |
| T6 file became a folder | fails | timed out: "the watched folder lists added.txt" | passes |
| T7 text typed during a rebuild | fails | timed out: "the rebuilt tree is filtered by the text in the box" (`readme.md` rows stay) | passes (step repaired, see below) |
| T8 failed search | fails | timed out: "the status line says the search failed" | passes |
| Mneme rewrite | fails | timed out: "a folder that cannot be listed offers Retry" (after `spare` is expanded) | passes |

After the fix (2026-12-23), only these tests, plus `npm run typecheck` and `npm run lint` clean. Two steps that had
never run were wrong in the test:

- T1: Windows reports no event when the watched root is renamed, so the open tree cannot notice it. The test now
  keeps a copy aside, deletes the root, and restores it with one rename. Renaming or moving an open Explorer root
  from outside stays undetected until a refresh (not changed here).
- T7: a rebuild keeps the old rows of an open folder (the root too) until the forced reload, so `sample-new.txt` is
  not in the published build. The test now asserts the filtered old rows while the reload is held, then
  `sample-new.txt` after releasing it. Checked: with the search text read before the await again, it fails.

Also added beyond the plan: `copyLocalItemsInto` runs `confirmOverwriteClashes` (it overwrote a same-named file
after only the "Copy N items?" question); no test covers it.

Notes: tree rows are read only when visible (the tree keeps hidden pooled rows in the DOM). T6 adds
`swap/child.txt` and expands `swap` to show it is a folder. The Mneme test also asserts `spare` is expanded and
re-enables Mneme in a `finally`.

## Concerns

- The deny commands need no elevation on a folder the test created. A test stopped half way leaves a deny entry
  that `removeDir` cannot pass; `finally` must restore first.
- T1 step 5 relies on the restarted page restoring with its root missing.
- T5 and T7 rely on the module service handling `service.request` while a `list` request is waiting.

## Found, not fixed here

- One unreadable or locked file aborts the whole content search (`searchFileContent` in `main/search-worker.ts` has
  no `try`); T8 uses this, so a fix needs a new trigger there.
- `ArchiveTreeProvider.list` still returns `[]` on any error, so a damaged archive looks empty.

## Acceptance criteria

- [x] A missing or denied local folder shows an error with Retry, in the tree and on the folder page; never "empty".
- [x] After recovery the Explorer keeps expansion and selection and refreshes live.
- [x] A failed overwrite check copies and moves nothing and says why.
- [x] Retry reloads a folder that already has rows; a changed item type causes no error.
- [x] A rebuilt tree is filtered by the current search text.
- [x] A failed search shows its error in the status line and no "No results found".
- [x] Pasting or dropping into the items' own folder asks nothing and says they are already there; the rest of a
  mixed selection is copied.
- [ ] Opening a file in a board editor works when its folder cannot be listed (read in the code, not tested).

## Files Changed

| File | Change |
|---|---|
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `list` throws |
| `src/renderer/content/tree-providers/MnemeTreeProvider.ts` | `list` throws |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | Failed listing stops; `itemsToBring`; `moveFilesInto` uses the shared rule |
| `src/renderer/components/tree-provider/os-clipboard.ts` | Leave out sources already there |
| `src/renderer/api/copy-files.ts` | `isAlreadyInFolder` |
| `src/renderer/editors/shared/source-context.ts` | Source context is optional on a failed listing |
| `src/renderer/components/tree-provider/TreeProviderViewModel.ts` | Recovery, search text after await, carry only into folders, forced retry |
| `src/renderer/components/tree-provider/provider-tree-store.ts` | No type-change throw, one throw, unused parameter |
| `src/renderer/components/tree-provider/TreeProviderView.ts`, `.css` | No Retry on a file row; wrap the error |
| `src/renderer/components/tree-provider/CategoryViewModel.ts` | `retry` |
| `src/renderer/components/tree-provider/CategoryView.ts`, `.css` | Retry button; wrap the error |
| `src/renderer/components/file-search/FileSearchModel.ts`, `FileSearchView.ts`, `FileSearch.css` | Error in state and status line |
| `src/shared/i18n/en/menus.ts` | `searchFailed`, `itemsAlreadyInFolder` |
| `integration-test/...` | Tests T1-T8, Mneme rewrite, `denyRead` helper, tree-board fixture ops |
