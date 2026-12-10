# US-2351: One drop-execution path

**Epic:** [EPIC-239](../../epics/EPIC-239.md) (TREE-6 of [area report 02](../../reviews/refactoring-2026-12/02-tree-providers.md), plus "Bugs found in passing" item 3) · **Guardrails:** 3, 4, 5, 7, 8

**Order:** US-2348 -> US-2349 -> [US-2350](../US-2350-tree-live-source-and-clashes/README.md) -> **US-2351**. US-2350 is already written and lands first; see Concerns 11.

**Builds on:** [US-2348](../US-2348-tree-action-policy/README.md) (routes `getTraitDropAction`'s `provider.type === "file"` checks and `TreeProviderView.onTraitDrop`'s import branch through `treeActionPolicy(provider)`), [US-2349](../US-2349-tree-href-identity/README.md) (join and containment helpers; `normalizeHref` rebuilt on `hrefKey`) and US-2350 (live-source helpers and `confirmOverwriteClashes`). All three land first. The implementer re-reads the code: symbols below are searched by name, not by line. This task does not touch the clash prompts or `TreeTransfer` (TREE-8, epic 5.2).

## Goal

A tree drop is resolved by one function and executed by one function. Both hosts (the Explorer tree and the folder page) call one pair of methods on `ProviderItemController`, `canDrop` and `drop`, and supply only their target rule and their refresh. `TreeProviderView` stops containing drop logic.

## Background

### Existing code

- `components/tree-provider/drop-dispatch.ts`: `getTraitDropAction(provider, targetHref, payload, allowLinkImport = true, forceCopy = false, targetListPath?)` is a pure resolver returning the `TraitDropAction` union (`move`, `copy-local`, `move-tree`, `import-links`, `import-files`, `transfer-files`, `transfer-source-unavailable`, `transfer`, `null`). Six positional parameters, two booleans. It computes `sameSource` itself (`linkTrait.getSourceId(payload.data) === provider.sourceUrl`).
- `components/tree-provider/TreeProviderView.ts` (VanillaView, 630 lines): `canTraitDrop` and `onTraitDrop`, an `if` chain over `action.kind` with six `resolveDropTarget(...)` calls and four `.finally(() => { if (!this.inert) void this.model.buildTree(); })` tails. Logic in a view, against [model-view-pattern.md](../../standards/model-view-pattern.md).
- `components/tree-provider/CategoryViewModel.ts` (folder page model, 686 lines): `canDropOn` and `performDrop`, the same chain, one refresh at the end.
- `components/tree-provider/TreeProviderViewModel.ts` (tree model, 753 lines): `moveItems`, `importFiles`, `importLinksTo`, `moveTargetFor`, `importCategoryFor`, the helpers the tree's chain calls into.
- `components/tree-provider/tree-drop-actions.ts`: the actual actions (`moveItemsInto`, `copyLocalItemsInto`, `moveTreeItemsInto`, `transferTreeItems`, `transferTreeFiles`, `importFilesInto`, `dropOsFilesInto`) and `resolveDropTarget`. Each returns "the caller should re-list" (many return `true` after a cancelled dialog too), but that result is **not** a reliable "nothing changed" signal (a cancelled or partly failed transfer can return `false` after changing the target), so this task does not branch on it.
- `components/tree-provider/provider-item-controller.ts`: `ProviderItemController` is owned by both models (`TreeProviderViewModel` and `CategoryViewModel` each `new ProviderItemController({... refresh ...})`) and already carries the shared item actions (paste, delete, rename, clipboard, OS drag-out, menus) with `refresh` supplied per host. Drops are the missing member.
- `components/tree-provider/tree-drop-mode.ts`: `treeDropMode(sameTree, event)` -> `"copy" | "move"` (Shift = move, Ctrl = copy, else same tree = move, other = copy).
- **BUG-21 / "found in passing" item 3 is already done.** `TreeProviderViewModel.dropOsFilesInto` no longer exists (EPIC-233 deleted it; `grep dropOsFilesInto` finds only `tree-drop-actions.ts` and the two hosts' direct calls). The task drops the view's direct call, which is what the report asked for ("removed or used"). The doc comment above `DropTarget` in `tree-drop-actions.ts` ("`dropOsFilesInto` wants the target folder's category href ...") is stale on its own: `dropOsFilesInto` is called with `target.path` (the list path) by both hosts, and the two flavours are equal only because the file provider is the only caller. Update the comment (Step 5).

### The two executors, branch by branch

Both hosts call the resolver twice on hover (`forceCopy` false, then true) to ask "is any action possible", and once on drop.

| Aspect | Explorer tree (`TreeProviderView.onTraitDrop` + `TreeProviderViewModel`) | Folder page (`CategoryViewModel.performDrop`) |
|---|---|---|
| Hover gate | `provider.writable && (resolve(false) \|\| resolve(true))` | `acceptsDrops` (writable and local/transfer) checked in `onDrop`, then `canDropOn` = same two calls with `allowLinkImport = false` |
| `allowLinkImport` | `true` | `false` |
| Resolver `targetHref` (self/descendant guard) | `node.data.href` (the hovered row, file or folder) | `dropDirHref(item)`: folder row -> its href, else the open category |
| Resolver `targetListPath` | `resolveDropTarget(provider, node.data).path` | `dropTargetFor(item).path` |
| Mode (`mode`) | `treeDropMode(sameTree, event)`, `sameTree` = link trait source id `===` `provider.sourceUrl`; the same `mode` is passed to `transfer` and `transfer-files` | `forceCopy` uses the same link-trait rule; `transfer` re-derives `treeDropMode(action.sourceProvider.sourceUrl === provider.sourceUrl, event)`; `transfer-files` uses `treeDropMode(false, event)` |
| `move` | `model.moveItems(items, node)` -> `moveItemsInto(provider, items, moveTargetFor(node))`; target = list path of the node (folder) or of its parent **found by `findParent` in the loaded tree** (silently nothing if not found); refresh = `buildTree()` only when `moveItemsInto` returned true | `moveItemsInto(provider, items, dropTargetFor(item))`; refresh when true |
| `copy-local` | `copyLocalItemsInto(provider, items, resolveDropTarget(node.data))`; refresh always (`finally`, also on rejection), skipped when the view is inert | same call, `dropTargetFor`; refresh when true |
| `move-tree` | `moveTreeItemsInto(action.provider, items, sourcePaths, resolveDropTarget(node.data))`; refresh always | same; refresh when true |
| `transfer` | `transferTreeItems(sourceProvider, provider, items, resolveDropTarget(node.data), mode)`; refresh always | same with the re-derived mode; refresh when true |
| `transfer-files` | `transferTreeFiles(files, provider, resolveDropTarget(node.data), mode)`; refresh always | same, `treeDropMode(false, event)`; refresh when true |
| `transfer-source-unavailable` | `ui.notify(treeTransferLiveSourceUnavailable)`; no refresh | same notify, then `changed = true` -> list reloads |
| `import-links` | `model.importLinksTo(items, node)`: `provider.importLinks(items, category)` in try/catch (notify `failedToImportLinks`), then `buildTree()`; category = folder href, else `node.data.category \|\| rootPath` | unreachable (`allowLinkImport` is false), no branch |
| `import-files` | local provider: `dropOsFilesInto(provider, files, resolveDropTarget(node.data))` (move/copy/cancel dialog, overwrite prompt, progress), **no refresh** (the local file watch refreshes); other providers: `model.importFiles(files, node)` -> `importFilesInto(provider, files, importCategoryFor(node))`, refresh when true | `dropOsFilesInto(provider, files, dropTargetFor(item))`; refresh when true. Only local providers reach it (see Concerns 3) |
| Confirm dialogs | all inside the `tree-drop-actions` functions (move confirm, copy confirm, move/copy choice, overwrite, transfer conflict); neither host shows its own | same |
| "Same source" for the mode | link trait source id (view) | link trait source id for `forceCopy`, `sourceProvider.sourceUrl` for the `transfer` mode |

Differences that are real: the move target (`findParent` vs `category`), the refresh rule (always for four kinds vs when the action returned true), the missing local refresh in the tree, the `transfer-source-unavailable` refresh, and the second "same source" spelling. Everything else is a copy.

## Implementation plan

Owner of each rule: **drop resolution and execution** -> `drop-dispatch.ts` (it already owns `TraitDropAction`); **per-kind actions** -> `tree-drop-actions.ts` (unchanged except one added function); **host wiring** -> `ProviderItemController`; **target rule and refresh** -> each model, supplied as options. Reused helpers: `treeDropMode`, `resolveDropTarget`, the existing `*Into` actions, `treeActionPolicy`/`isLocalFileProvider` as US-2348 leaves it.

- [ ] 1. `drop-dispatch.ts`: replace `getTraitDropAction` with `resolveTraitDrop` (one call, both modes, options object).

  ```ts
  // before
  export function getTraitDropAction(provider, targetHref, payload, allowLinkImport = true, forceCopy = false, targetListPath?)
  // after
  export interface TraitDropRequest {
      targetHref: string;        // self/descendant guard (hovered row href, or the open category)
      targetListPath: string;    // provider list path of the drop folder (required: both hosts always pass it)
      allowLinkImport: boolean;
  }
  export interface TraitDropResolution {
      sameSource: boolean;       // the one "same source" rule: link trait source id === provider.sourceUrl
      move: TraitDropAction;     // action when the drop mode is "move"  (forceCopy = false)
      copy: TraitDropAction;     // action when the drop mode is "copy"  (forceCopy = true)
  }
  export function resolveTraitDrop(provider: ITreeProvider, payload: TraitDropPayload, request: TraitDropRequest): TraitDropResolution
  ```
  Body: the existing preamble (`traits`, `linkTrait`, `items`, `sameSource`, `sourceProvider`, `sourceTransfer`, `targetTransfer`, `fileLink`, `files`) is computed **once**; the existing statements move into an inner `const actionFor = (forceCopy: boolean): TraitDropAction => { ...unchanged body... }`; return `{ sameSource, move: actionFor(false), copy: actionFor(true) }`. `targetListPath` is now required, so the `targetListPath ?? (targetHref === provider.rootPath ? ... : provider.resolveLink(targetHref))` fallback inside `move-tree` becomes `const targetPath = request.targetListPath;` (both hosts passed it already; the fallback was dead). Keep every condition inside the body exactly as US-2348/US-2349 left it. Delete `getTraitDropAction` (guardrail 8: no second spelling).

- [ ] 2. `drop-dispatch.ts`: add the executor beside the union it switches over (imports `ui`, `t`, `DialogButton` is not needed; imports from `./tree-drop-actions`; no cycle, `tree-drop-actions.ts` does not import `drop-dispatch`).

  ```ts
  export interface TreeDropTarget {
      target: DropTarget;        // list-path flavour + title for the confirm dialogs (move, copy, transfer, local import)
      importCategory: string;    // category-href flavour for importFiles / importLinks on catalog providers
  }
  export interface TreeDropExecution {
      provider: ITreeProvider;
      target: TreeDropTarget;
      mode: TreeDropMode;
  }
  /** Runs one resolved drop action. The host re-lists afterwards (the controller owns that rule). */
  export async function executeTraitDropAction(action: NonNullable<TraitDropAction>, run: TreeDropExecution): Promise<void> {
      const { provider, target: { target, importCategory }, mode } = run;
      switch (action.kind) {
          case "move": await moveItemsInto(provider, action.items, target); return;
          case "copy-local": await copyLocalItemsInto(provider, action.items, target); return;
          case "move-tree": await moveTreeItemsInto(action.provider, action.items, action.sourcePaths, target); return;
          case "transfer": await transferTreeItems(action.sourceProvider, provider, action.items, target, mode); return;
          case "transfer-files": await transferTreeFiles(action.files, provider, target, mode); return;
          case "transfer-source-unavailable":
              ui.notify(t("dialogs.treeTransferLiveSourceUnavailable"), "warning");
              return;
          case "import-links": await importLinksInto(provider, action.items, importCategory); return;
          case "import-files":
              if (treeActionPolicy(provider).localFilesystem) await dropOsFilesInto(provider, action.files, target);   // spelling as US-2348 leaves it
              else await importFilesInto(provider, action.files, importCategory);
              return;
          default: { const unreachable: never = action; return unreachable; }
      }
  }
  ```
  `mode` is the one value `treeDropMode(resolution.sameSource, event)`. It replaces the `transfer` mode of the folder page (`sourceProvider.sourceUrl === provider.sourceUrl`) and the `treeDropMode(false, event)` of its `transfer-files` (Concerns 2).

- [ ] 3. `tree-drop-actions.ts`: add `importLinksInto` (moved from `TreeProviderViewModel.importLinksTo`). The file's header comment (line ~9) says `importLinksTo` was deliberately not moved: delete that note. Append at the **end of the file** (US-2350 edits the clash code in the middle; an append avoids a merge conflict):

  ```ts
  /** Import dragged links into `targetCategory` (catalog providers). True when the caller should re-list. */
  export async function importLinksInto(provider: ITreeProvider, items: ILink[], targetCategory: string): Promise<boolean> {
      if (!provider.importLinks || !items.length) return false;
      try { await provider.importLinks(items, targetCategory); }
      catch (err) { ui.notify(errMessage(err, t("menus.failedToImportLinks")), "warning"); return false; }
      return true;
  }
  ```
  Also fix the doc comment above `DropTarget` (the `dropOsFilesInto` bullet): both flavours now live in `TreeDropTarget`; `DropTarget.path` is the list path, and `dropOsFilesInto` receives `target.path`. No other change to this file.

- [ ] 4. `provider-item-controller.ts`: add the two options and the two methods.

  ```ts
  // ProviderItemControllerOptions, add:
  resolveDropTarget(item: ITreeProviderItem | null): TreeDropTarget & { guardHref: string };
  allowLinkImport: boolean;

  // ProviderItemController, add:
  canDrop(item: ITreeProviderItem | null, payload: TraitDragPayload): boolean {
      const provider = this.options.provider();
      if (!provider.writable) return false;
      const { move, copy } = resolveTraitDrop(provider, payload, this.dropRequest(item));
      return !!move || !!copy;
  }

  async drop(item: ITreeProviderItem | null, payload: TraitDragPayload, event: DragEvent): Promise<void> {
      const provider = this.options.provider();
      const target = this.options.resolveDropTarget(item);
      const resolution = resolveTraitDrop(provider, payload, this.dropRequest(item));
      const mode = treeDropMode(resolution.sameSource, event);
      const action = mode === "copy" ? resolution.copy : resolution.move;
      if (!action) return;
      // One conservative rule for both hosts: an executed action always re-lists, whatever it returned
      // or threw (a cancelled or partly failed transfer may already have changed the target).
      try { await executeTraitDropAction(action, { provider, target, mode }); }
      finally { if (action.kind !== "transfer-source-unavailable") await this.options.refresh(); }
  }
  ```
  `dropRequest(item)` builds `{ targetHref: guardHref, targetListPath: target.target.path, allowLinkImport }` from `options.resolveDropTarget(item)`. Name the guard href inside the returned object (`TreeDropTarget & { guardHref }` above; implementer may fold it into `TreeDropTarget` as an optional-free third field if cleaner, the hosts are the only producers). Import `resolveTraitDrop`, `executeTraitDropAction`, `TreeDropTarget` from `./drop-dispatch`, `treeDropMode` from `./tree-drop-mode`, `TraitDragPayload` from `../../core/traits`. A rejection is not swallowed (same as both hosts today); the `finally` re-lists first, as the tree's `.finally` did.

- [ ] 5. `TreeProviderViewModel.ts`: delete `moveItems`, `importFiles`, `importLinksTo`, `importCategoryFor`, `moveTargetFor` (and the "Drop targets" comment block, folding its two-flavours explanation into the option below); remove the imports left unused (`moveItemsInto`, `importFilesInto`, `findParent` if unused, `ILink`/`IFileLink`, `errMessage`, `ui`, `t` only if nothing else uses them). Add to the `new ProviderItemController({...})` call:

  ```ts
  allowLinkImport: true,
  resolveDropTarget: (item) => {
      const provider = this.props.provider;
      return {
          guardHref: item.href,                              // the hovered row, as before
          target: resolveDropTarget(provider, item),         // list path + title
          importCategory: item.isDirectory ? item.href : (item.category || provider.rootPath),
      };
  },
  ```
  Plus the disposal guard (Concerns 7): `private disposed = false;` next to the other private fields, `dispose = () => { this.disposed = true; ...existing... }`, and `buildTree = async () => { if (this.disposed) return; ...existing... }`. And two forwarders: `canDrop = (item, payload) => this.itemController.canDrop(item, payload);` and `drop = (item, payload, event) => this.itemController.drop(item, payload, event);`. `item` is never `null` for the tree (a node always exists), so use `item!`-free typing by giving the option a non-null parameter in the tree via a local wrapper, or accept `ITreeProviderItem | null` and handle `null` as the root: the tree never passes `null`; keep the option type `ITreeProviderItem | null` and in the tree callback guard with `item ?? <root>` only if the typing forces it (strict folder: no `!` without a one-line reason). Net line count: about -45 / +16.

- [ ] 6. `TreeProviderView.ts`: delete the logic; forward.

  ```ts
  // before: canTraitDrop (8 lines) + onTraitDrop (35 lines)
  // after
  private readonly canTraitDrop = (node: TreeProviderNode, payload: TraitDragPayload, _level: number): boolean =>
      this.model.canDrop(node.data, payload);

  private readonly onTraitDrop = (node: TreeProviderNode, payload: TraitDragPayload, _level: number, event: DragEvent): void => {
      void this.model.drop(node.data, payload, event);
  };
  ```
  Remove imports no longer used: `getTraitDropAction`, `treeDropMode`, `copyLocalItemsInto`, `dropOsFilesInto`, `moveTreeItemsInto`, `resolveDropTarget`, `transferTreeFiles`, `transferTreeItems`, and `resolveTraits`, `LINK`, `isLocalFileProvider`, `ui`, `t` if lint reports them unused. `inert` stays (used by line ~128 and elsewhere); verify it is still read, else remove it with its `this.own(...)`.

- [ ] 7. `CategoryViewModel.ts`: delete `canDropOn` and `performDrop`; keep `onDrop` and call the controller.

  ```ts
  // onDrop, before
  if (!this.canDropOn(item, payload)) return;
  void this.performDrop(item, payload, e);
  // after
  void this.itemController.drop(item, payload, e);   // drop() resolves once and returns when no action applies
  ```
  `dropDirHref` and `dropTargetFor` stay, and `new ProviderItemController` gains:

  ```ts
  allowLinkImport: false,
  resolveDropTarget: (item) => {
      const target = this.dropTargetFor(item);
      return { guardHref: this.dropDirHref(item), target, importCategory: target.path };
  },
  ```
  Remove unused imports (`getTraitDropAction`, `treeDropMode`, `moveItemsInto`, `copyLocalItemsInto`, `moveTreeItemsInto`, `transferTreeItems`, `transferTreeFiles`, `dropOsFilesInto`, `resolveTraits`/`LINK` if unused, `ui`/`t` if unused). The `acceptsDrops` gate and `stopPropagation` handling in `onDrop` are untouched. Net: about -50 / +10.

- [ ] 8. Dashboard and epic: mark this task `[ ]` implemented-but-unreviewed per the epic rules; no catalog text, no `window.persephone`, no guide change expected (verify `npm run i18n:check` untouched).

- [ ] 9. Verification: `npm run typecheck`, `npm run lint` (import zones: `provider-item-controller.ts` and `drop-dispatch.ts` are both in `components/tree-provider/`, they import `content/` and `api/` as they already do), line counts below, then the tests and live checks.

### Before -> after, hover

```ts
// before (both hosts)
!!getTraitDropAction(provider, href, payload, X, false, path) || !!getTraitDropAction(provider, href, payload, X, true, path)   // 2 resolves, resolveDropTarget twice
// after
controller.canDrop(item, payload)                                                                                              // 1 resolve, both modes
```

## Concerns (resolved)

1. **Where the executor lives: `drop-dispatch.ts`, not `tree-drop-actions.ts`.** It owns the `TraitDropAction` union, so an exhaustive `switch` sits next to the type; `tree-drop-actions.ts` is touched by US-2349 and US-2350 (joins, clash prompts) and stays a library of single actions. No cycle: `drop-dispatch` imports `tree-drop-actions`, never the reverse.
2. **"Same source" has one rule: the link trait's source id (`getTraitDropAction`'s own `sameSource`), now returned as `resolution.sameSource`.** It decides `forceCopy` in both hosts today. The folder page's second spelling (`action.sourceProvider.sourceUrl === provider.sourceUrl` for the `transfer` mode) is equivalent: a `transfer` action exists only when the drag carried a tree token that resolved to `sourceProvider`; `getDragData` writes `sourceId: provider.sourceUrl` and `treeDragToken: registerTreeDragSource(provider)` from the same provider at drag start, so `sourceId === provider.sourceUrl` iff `sourceProvider.sourceUrl === provider.sourceUrl`. The folder page's `treeDropMode(false, event)` for `transfer-files` equals `treeDropMode(sameSource, event)` because an OS-file payload has no link trait (`sameSource` false); if a payload had both traits and was same-source, the resolver would already have returned a `move`/`copy-local` action before reaching `transfer-files`. So the tree's rule wins without a visible change.
3. **Why `import-files` needs two target flavours (and the folder page never uses the second).** Tree rows of a catalog provider may have a folder `href` that is not the list path, so `importFilesInto` / `importLinks` receive the category href (`importCategoryFor`), while move/copy/transfer/`dropOsFilesInto` use the list path. The two are carried together in `TreeDropTarget`. The folder page can only reach `import-files` for the local provider (`acceptsDrops` = writable and (local or transfer capability); a writable transfer provider hits `transfer-files` first because that branch precedes `import-files`), where `importCategory` is unused. `importCategory: target.path` there is a harmless equal value, not a new rule.
4. **The tree's move target changes from `findParent`-in-the-loaded-tree to `resolveDropTarget` (item `category`).** Five of the tree's six branches already used `resolveDropTarget`. The two are the same value: the store lists a folder with `treeItemListPath(node.data)` and each returned item's `category` is that list path (`FileTreeProvider` `category: dirPath`, `ProxyTreeProvider` `category: path`); the root node uses `rootPath` in both. The old path also silently dropped the move when `findParent` failed; that failure mode disappears. Confirm with the `boards/trees/transfer` same-board move test and the live checks (a file row target, a root target, and an archive folder target if available).
5. **Refresh rule: after every executed drop action (any kind except `null` and `transfer-source-unavailable`), the host re-lists in `finally`, regardless of the action's result.** This is the tree's current rule for `copy-local`, `move-tree`, `transfer` and `transfer-files`, extended to `move`, `import-files` and the other kinds. It is conservative on purpose: the actions' boolean is "should re-list" by convention, not "changed" (a cancelled or half-failed transfer returns `false` after it already wrote to the target), so branching on it risks a stale list. The folder page re-lists more often than today (`loadItems` keeps the old items on screen while loading, so an extra re-list is invisible); the tree re-lists after `move` / `import-files` even when nothing changed, which `buildTree` handles (it preserves expansion and selection). The tree's local `import-files` branch, which relied on the file watch, now also re-lists, idempotently with the watch. The executor therefore returns `Promise<void>`; there is no "changed" value.
6. **`transfer-source-unavailable` does not re-list** (the tree never did; the folder page reloaded after the warning for no reason). Nothing was attempted, so there is nothing to refresh.
7. **The view's `inert` guard is replaced by a model-owned guard, not dropped.** `inert` (`TreeProviderView.ts`, set by `this.own(() => { this.inert = true; })` before the driver disposes the model) only means "the view is disposed". Checked in `TreeProviderViewModel`: `dispose()` calls `store.dispose()`, `treeWatch.dispose()`, `folderWatches.dispose()` and `invalidateFolderLoads()`, but the model has **no** flag of its own, and `buildTree` is not provably safe afterwards: its first lines run `invalidateFolderLoads()`, `store.beginBuild()` (returns an operation whose `isCurrent()` is already false because the store is `disposed`) and `state.update(loading = true)` on the orphaned state, then `store.buildTree` / the `if (!listedTree) return;` early return leaves `loading: true` behind and may still call `provider.list`. A drop that outlives the Explorer (a long transfer, the user closes the tab) would hit exactly that. So the model gets the guard: `private disposed = false;`, set at the top of `dispose`, and `if (this.disposed) return;` as the first line of `buildTree`. It lives in `buildTree` (not only in the tree's `refresh` option) so the watch `rebuild` callback and the item-crud refresh are protected by the same flag. `CategoryViewModel.loadItems` had no equivalent guard before and gets none here (not a regression: its drop tail was already ungated).
8. **`targetListPath` becomes required** in the request. Both hosts always passed it; the optional fallback in the `move-tree` branch was dead code.
9. **Error surface unchanged:** nothing catches a rejected action except the existing `try/catch` inside `importLinksInto`/`importFilesInto`. `drop` rethrows after re-listing (`finally`), as the tree's unhandled `.finally` chain did.
11. **Collision check against US-2350 (lands first).** US-2350 adds `confirmOverwriteClashes` to `tree-drop-actions.ts` and rewrites the clash blocks inside `moveFilesInto`, `importFilesInto`, `dropOsFilesInto` (and `os-clipboard.ts`). This task only calls those three functions with unchanged signatures and unchanged results, and adds one new function (`importLinksInto`) plus two comment edits; none overlaps a clash block. To keep the diff apart from US-2350's added function, append `importLinksInto` at the very end of the file after whatever US-2350 left there, and re-read the file before editing. The `DropTarget` doc comment fix touches the `dropOsFilesInto` bullet, not the clash code. `dropOsFilesInto` keeps being reached through the same `import-files` branch, so the order matters only for the re-read.
12. **`ProviderItemController` stays a single-job collaborator.** It is owned by both models: `TreeProviderViewModel.ts` `private readonly itemController = new ProviderItemController({... refresh: () => this.buildTree() ...})` and `CategoryViewModel.ts` `private readonly itemController = new ProviderItemController({... refresh: () => this.loadItems() ...})`. Its job is "composes provider-item actions while leaving selection and targeting policy to each host" (250 lines today: paste, delete, rename, clipboard, OS drag-out, menus). A drop is one more item action in that family, uses the same `provider()` and `refresh` options and the same host-supplied target policy, and holds no logic of its own: resolution and execution are `resolveTraitDrop` / `executeTraitDropAction` in `drop-dispatch.ts`. The controller adds two options and about 25 lines (two methods plus a small private `dropRequest`), not 40, so it stays a thin facade and no sibling collaborator is needed. If review disagrees, the fallback is a `TreeDropController` taking the same three options, with no other change to the plan.
10. **Out of scope:** the overwrite-clash prompts (US-2350), the `TreeTransfer` split (TREE-8), menu/shortcut behaviour, `acceptsDrops`/`acceptsDrag` gating (US-2348's policy). No new `DialogButton` use or text: the same dialogs open from the same `*Into` functions. No catalog message change; no `window.persephone` change (no `BOARD_BRIDGE_VERSION` bump).

## Acceptance criteria

- [ ] `grep -rn getTraitDropAction src` finds nothing; `resolveTraitDrop` is called only by `ProviderItemController`.
- [ ] `TreeProviderView.ts` contains no `action.kind` branch and no call into `tree-drop-actions` (`canTraitDrop` / `onTraitDrop` are two forwarders); line count below 630 (expected about 585).
- [ ] `CategoryViewModel.ts` below 686 lines (expected about 645), `TreeProviderViewModel.ts` below 753 (expected about 720). `provider-item-controller.ts` grows by about 25-30 lines (not a guarded god file; if it crosses a size the repo flags, split the drop methods into a collaborator `TreeDropController` with one job and let the item controller own an instance).
- [ ] Exactly one `switch (action.kind)` over `TraitDropAction` exists (`executeTraitDropAction`) and it is exhaustive.
- [ ] Hover resolves once per target (`resolveTraitDrop` computes `move` and `copy` from one preamble).
- [ ] Every `action.kind` -> `*Into` function mapping and every confirm dialog is as in the table above; no new dialog text.
- [ ] After every executed action except `transfer-source-unavailable`, the host re-lists in `finally` (both hosts, one code path); `TreeProviderViewModel.buildTree` returns immediately once the model is disposed.
- [ ] `npm run typecheck` and `npm run lint` pass; `components/` strict gate unchanged.

## Files with no changes

`tree-drop-actions.ts` (apart from `importLinksInto` and the two comment fixes in Step 3), `tree-drop-mode.ts`, `tree-drag-source.ts`, `tree-drop-os-source.ts`, `TreeTransfer.ts` and `tree-provider-capabilities.ts` (apart from what US-2348 already changed), `ProxyTreeProvider.ts`, `FileTreeProvider.ts`, `item-crud-actions.ts`, `item-menus.ts`, `plural-actions.ts`, `tree-clipboard.ts`, `tree-keyboard-actions.ts`, `src/shared/i18n/**`, `assets/languages/**`, `assets/guides/**` (no user-visible change), the board bridge.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/components/tree-provider/drop-dispatch.ts` | `getTraitDropAction` -> `resolveTraitDrop` (options object, both modes, `sameSource`); add `executeTraitDropAction`, `TreeDropTarget`, `TreeDropExecution` |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | add `importLinksInto`; drop the "not moved: importLinksTo" header note; fix the `DropTarget` doc comment |
| `src/renderer/components/tree-provider/provider-item-controller.ts` | options `resolveDropTarget`, `allowLinkImport`; methods `canDrop`, `drop` |
| `src/renderer/components/tree-provider/TreeProviderViewModel.ts` | delete `moveItems`, `importFiles`, `importLinksTo`, `importCategoryFor`, `moveTargetFor`; pass the new options; `canDrop` / `drop` forwarders; `disposed` flag and early return in `buildTree` |
| `src/renderer/components/tree-provider/TreeProviderView.ts` | `canTraitDrop` / `onTraitDrop` become forwarders; unused imports removed |
| `src/renderer/components/tree-provider/CategoryViewModel.ts` | delete `canDropOn` / `performDrop`; `onDrop` calls the controller; pass the new options |
| `doc/active-work.md`, `doc/epics/EPIC-239.md` | status on completion |

## Tests and live checks

**Automated coverage is thin for the drop path itself.** `integration-test/tests/boards/trees/transfer.test.mjs` (EPIC-218 transfer tests) drives the same `tree-drop-actions` / `TreeTransfer` functions through Copy and Paste menus, not through a drop: it covers `transferTreeItems`-adjacent behaviour (local->board, board->local, a->b, same-board, conflicts, cancel, failed items) but not `executeTraitDropAction`. `sidebar/explorer/explorer.test.mjs` has a drag test (`us-2039/explorer-drag-cancel`) that asserts the driver **cannot** perform HTML5 drag in the app window, so real drags cannot be automated; `editors/folder/folder-view.test.mjs` covers the folder page without drops. Run all three suites for regression (`ui-tests` skill), and add no tests (project policy). If a synthetic check is wanted, a script in the renderer can build a `DataTransfer` with the trait payload and dispatch a `drop` `DragEvent` on a row; treat that as an experiment, not a requirement.

**Live checks (the verifier, with a running Persephone; one at a time, each followed by confirming the tree/list refreshes):**
1. Drag within a local Explorer tree: file onto a folder (move confirm, item moves, tree refreshes); file onto a file row (lands in that file's parent); folder onto itself and onto its own descendant (refused).
2. Ctrl-drag copy within a local tree (copy confirm, source stays); Shift-drag forces move.
3. Local -> board tree, board -> local, board -> board (a -> b), and a move inside one board tree (the `move-tree` path, including a file-row target and a root-level target); the transfer conflict dialog appears on a clash.
4. OS files onto a local Explorer folder (Move / Copy / Cancel dialog, overwrite prompt, progress) and onto a file row; OS files onto a board tree folder (`transfer-files`).
5. OS files onto the folder page, onto a folder row of the folder page, and onto its whitespace (all with the page open on a local folder); the list refreshes. Drop of the page's own row onto a sibling folder row (move) and Ctrl-drag (copy).
6. Link drag from a links/catalog page onto a catalog tree (the `import-links` path with its category target), and onto a catalog tree's folder vs a link row.
7. A drag from a board tree whose source is gone (`transfer-source-unavailable`): warning toast, no list change.
8. Hover feedback: the drop-target highlight appears for a valid target and not for an invalid one (self/descendant, read-only tree).
