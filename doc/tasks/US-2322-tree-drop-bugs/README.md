# US-2322: Tree drop bugs (BUG-12, BUG-21)

**Epic:** [EPIC-233](../../epics/EPIC-233.md) (roadmap item 0.2). **Source:** [2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) §2.2, report [02 tree providers](../../reviews/refactoring-2026-12/02-tree-providers.md) "Bugs found in passing" 2 and 3.

## Goal

Fix the case-sensitive overwrite check in `importFilesInto` by calling the comparison rule its sibling prompts already use (BUG-12), and remove the dead `TreeProviderViewModel.dropOsFilesInto` (BUG-21). Both are small, local changes; no structure moves.

## Background

All paths are under `src/renderer/components/tree-provider/` unless stated. Line numbers are as of commit `7f694278`; search by symbol if they drift.

### BUG-12: confirmed

`importFilesInto` (`tree-drop-actions.ts:462-492`) builds its clash set with raw titles:

```ts
const existing = new Set((await provider.list(targetCategory)).map((l) => l.title));
const clashing = items.filter((i) => existing.has(i.name)).map((i) => i.name);   // :474-475
```

The two sibling prompts in the same file go through the named rule `hrefCompareKey` (imported at `:18` from `src/shared/path-containment.ts`):

- `moveFilesInto` `:423-428`: `existing = new Set(list.map((l) => hrefCompareKey(l.title)))`, filter `existing.has(hrefCompareKey(i.title))`.
- `dropOsFilesInto` `:525-530`: the same with `i.name`.

`hrefCompareKey` (`src/shared/path-containment.ts:6-9`) replaces `\` with `/` on Windows and lower-cases when `pathsAreCaseInsensitive` (`src/shared/platform.ts:21`, `= isWindows`). So the rule depends on the host OS, not on the target provider. The siblings apply it with no provider check; `moveFilesInto` and `dropOsFilesInto` only run for `isLocalFileProvider` (`:351`, `:503`).

Reachability of the unfixed path (two callers):

1. `dropOsFilesInto` `:511-513`: byte-only items (no `filePath`) on a local file provider are handed to `importFilesInto`. `FileTreeProvider` has `rename` (`FileTreeProvider.ts:313`), so the check runs. `FileTreeProvider.importFiles` (`:300-311`) then writes with `nodefs.writeFileSync(path.join(targetCategory, item.name), ...)`, silently overwriting. On Windows, `readme.md` dropped onto a folder with `README.md` is not flagged (the set holds `README.md`, `has("readme.md")` is false), then overwrites the existing file.
2. `TreeProviderViewModel.importFiles` (`TreeProviderViewModel.ts:729-734`), called from `TreeProviderView.ts:588` for non-local providers. Of the providers with `importFiles` (`FileTreeProvider`, `MnemeTreeProvider.ts:169`, `LinkTreeProvider.ts:176`), only Mneme also has `rename` (`MnemeTreeProvider.ts:154`) and so enters the check; `LinkTreeProvider` has none and is skipped on purpose (comment at `:469-472`). Board trees (`ProxyTreeProvider`) have no `importFiles`; their file drops go through `transfer-files` (`drop-dispatch.ts:84`).

**Provider dependence of the rule.** The named rule is host-OS based. Applying it to Mneme titles on Windows prompts for a case-only difference, which Mneme's Windows-hosted folder would also treat as the same file. On Linux/macOS `pathsAreCaseInsensitive` is false and behaviour is unchanged. A false positive costs one extra confirm; a false negative is silent data loss. No per-provider case flag exists in the codebase (`ITreeProvider` has none), so adding one would be a new rule and belongs to the later tree-capability epic, not here. Decision: call `hrefCompareKey` unconditionally, exactly like the siblings.

### BUG-21: confirmed

`TreeProviderViewModel.dropOsFilesInto` (`TreeProviderViewModel.ts:736-747`) wraps the `dropOsFilesInto` action (imported as `dropOsFilesIntoTarget`, `:12`) and calls `buildTree()` afterward. A repo-wide search (`src/` and docs) for `dropOsFilesInto` finds only:

- `tree-drop-actions.ts:498` (the action definition), `:512` (a comment), `:39` (a comment);
- `CategoryViewModel.ts:6`, `:655` (calls the **action**, then `loadItems()`);
- `TreeProviderView.ts:38`, `:586` (calls the **action** directly);
- `TreeProviderViewModel.ts:12`, `:738`, `:744` (the dead method itself);
- docs only otherwise (`doc/architecture/trait-system.md:467`, `key-files.md:689`, reports/epics).

No call site uses `model.dropOsFilesInto`; there are no other trees with their own view model that call it. The method is dead.

Target rule difference: the dead model method uses `importCategoryFor(node)` (`:715-718`: directory href, else `category || provider.rootPath`) with title `fpBasename(path)`; the view uses `resolveDropTarget` (`tree-drop-actions.ts:49-52`: directory list path, else `item.category`, title from `treePathBasename`). The view's call is only reached for `isLocalFileProvider` (`TreeProviderView.ts:585`), where list path and href are the same absolute path, so the rules agree for directories. They differ only for a file node whose `category` is empty: the dead method falls back to `provider.rootPath`, the view passes `""`. File items from `FileTreeProvider` always carry their parent directory as `category`, so this does not occur. The view's rule is kept (it also matches the sibling `copyLocalItemsInto` / `transferTreeFiles` calls in the same handler).

Is the missing rebuild a visible problem? The view's call is only taken for the local file provider (`isLocalFileProvider`). Evidence that the rebuild is already covered there:

- `FileTreeProvider.watch` (`FileTreeProvider.ts:369-390`) subscribes recursively to the root with a 500 ms debounce; `ProviderTreeWatchController.subscribe` (`provider-tree-watch-controller.ts:23-27`) wires it for any `isWatchable` provider and refreshes the affected folders. A drop into a folder under the root produces a change batch, so the dropped files appear after about half a second. (The only no-op case is archive/asar source URLs, line `:370`; those are not writable drop targets.)
- Every provider that is not local goes through `this.model.importFiles` (`TreeProviderView.ts:587-589`), which already calls `buildTree()` (`TreeProviderViewModel.ts:731-733`). So non-watched providers (Mneme, link collections) already show dropped files without a manual refresh.

Decision: delete the dead method rather than route the view through it. Routing would add a redundant full rebuild after a watch-driven refresh, would need the method to take a `DropTarget` instead of a node (a rewrite of dead code), and would change nothing a user can see. This is not a new decision on drop architecture: the larger move of drop execution into the model (`ProviderItemController`) is TREE-6 and is left to its epic.

## Implementation plan

- [x] **1. BUG-12.** In `src/renderer/components/tree-provider/tree-drop-actions.ts`, `importFilesInto`, use `hrefCompareKey` on both sides (same shape as `dropOsFilesInto` `:525-530`):

  Before:
  ```ts
  const existing = new Set((await provider.list(targetCategory)).map((l) => l.title));
  const clashing = items.filter((i) => existing.has(i.name)).map((i) => i.name);
  ```
  After:
  ```ts
  const existing = new Set((await provider.list(targetCategory)).map((l) => hrefCompareKey(l.title)));
  const clashing = items.filter((i) => existing.has(hrefCompareKey(i.name))).map((i) => i.name);
  ```
  `hrefCompareKey` is already imported (`:18`). Do not add a local lower-casing or a new helper (guardrail 8). The message `menus.overwriteFiles` keeps listing the dropped names (`i.name`).
- [x] **2. BUG-21.** In `TreeProviderViewModel.ts`, delete `dropOsFilesInto` (`:736-747`, including its doc comment) and the imports it alone used: `dropOsFilesInto as dropOsFilesIntoTarget` (`:12`) and `fpBasename` from the `file-path` import (`:8`; the remaining names `fpIsAbsolute`, `fpNormalizeForCompare`, `fpResolve` stay). `DropTarget` (`:15`) stays: `moveTargetFor` uses it.
- [x] **3. Comment fix.** `TreeProviderViewModel.importFiles` has no stale reference after the deletion, but `tree-drop-actions.ts:1-3` says the actions are shared by `TreeProviderViewModel` and `CategoryViewModel`. After this change the Explorer-tree callers of `dropOsFilesInto` are in `TreeProviderView`; change that sentence to "shared by the Explorer tree (`TreeProviderView`/`TreeProviderViewModel`) and `CategoryViewModel`". No behaviour change.
- [ ] **4.** Run `npm run typecheck`, `npm run lint`, `npm run build-prod`.

## Concerns / Open questions

- **Host-OS rule on non-local providers (BUG-12).** `hrefCompareKey` follows the host OS, not the provider. Mneme on Windows will prompt for case-only differences; this is the safe direction and matches the siblings. A per-provider case-sensitivity declaration is a capability and belongs to the tree item capabilities work (epic 2.2: TREE-1/TREE-2 href identity). Not planned here.
- **Three overwrite prompts remain three copies (TREE-11).** `moveFilesInto`, `importFilesInto` and `dropOsFilesInto` each still build their own clash list. The shared `confirmOverwriteClashes` is epic 2.2 scope; this task only makes the three agree.
- **Drop dispatch and execution (TREE-1, TREE-2, TREE-6).** Moving drop execution out of `TreeProviderView` into `ProviderItemController`, and the single `executeTraitDropAction`, belong to epic 2.2. This task only deletes the dead model method TREE-6 names; TREE-6's remaining refactor still stands.
- **Transfer engine (TREE-8)** (`TreeTransfer` phases, `runTreeTransfer` parameters) belongs to epic 5.2. Untouched.
- **Rebuild after a local OS drop relies on the file watch.** If the watch were disabled or delayed, the local drop would show late; today's behaviour is unchanged by this task. Not a regression risk.
- **Adjacent, out of scope:** `CategoryViewModel.performDrop` calls `dropOsFilesInto` for every provider that yields an `import-files` action; the action returns `false` for non-local providers, so a byte drop onto a Mneme folder page would do nothing. Not verified live and not part of BUG-12/21; recorded for epic 2.2 (the folder page and the tree should share one executor).
- **UI text and bridge:** No English UI messages are added or changed (the existing `menus.overwriteFiles` / `menus.overwriteFilesTitle` are reused), so no translation work. `window.persephone` does not change, so no `BOARD_BRIDGE_VERSION` bump.
- No unit tests (project rule).

## Acceptance criteria

1. `importFilesInto` contains no comparison of raw `title` / `name` strings; both sides go through `hrefCompareKey`. (Code check.)
2. `TreeProviderViewModel` has no `dropOsFilesInto` member and no unused imports; repo search for `model.dropOsFilesInto` / `.dropOsFilesInto(` on a view model finds nothing. (Code check.)
3. `npm run typecheck`, `npm run lint` and `npm run build-prod` pass.
4. Live check, byte-only drop (cannot be synthesized as an OS drag in the app window; use an in-app drag): on Windows, drag a Mneme or other byte-only document named `readme.md` onto an Explorer folder that contains `README.md`. The Overwrite / Cancel prompt (`menus.overwriteFiles`) appears; Cancel leaves `README.md` untouched. Dropping a differently named byte-only item imports without a prompt.
5. Live check, real files: an Explorer-tree drag with a Move/Copy choice onto a folder with a clashing name still shows the move-or-copy prompt, then the overwrite prompt (unchanged behaviour, regression check). If an OS-level drag cannot be performed, verify by dragging a file from the folder-content page or Recent files panel (these yield `FILE_LINK` payloads).
6. Live check, BUG-21: after the drop from criterion 5 (copy) into a visible Explorer folder, the new file appears in the tree within about a second without a manual refresh (watch-driven). A drop into a Mneme tree folder (via `model.importFiles`) still appears immediately (rebuild).

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | `importFilesInto`: compare names through `hrefCompareKey`; header comment wording |
| `src/renderer/components/tree-provider/TreeProviderViewModel.ts` | Delete dead `dropOsFilesInto` and its now-unused imports (`dropOsFilesIntoTarget`, `fpBasename`) |

## Files that need NO change

- `src/renderer/components/tree-provider/TreeProviderView.ts` (keeps calling the action with `resolveDropTarget`; its `isLocalFileProvider` / `model.importFiles` split already provides the rebuild or the watch)
- `src/renderer/components/tree-provider/CategoryViewModel.ts` (calls the action and `loadItems()`)
- `src/renderer/components/tree-provider/drop-dispatch.ts` (resolver)
- `src/renderer/content/tree-providers/FileTreeProvider.ts`, `MnemeTreeProvider.ts`, `src/renderer/editors/link-editor/LinkTreeProvider.ts`
- `src/shared/path-containment.ts` and `src/shared/platform.ts` (the named rule already exists)
- `src/shared/i18n/en/` and `assets/languages/` (no message change)
- `doc/architecture/trait-system.md:467` and `key-files.md:689` already describe the view routing to the action, not the model method; `/document` at completion decides whether any wording needs touching.
