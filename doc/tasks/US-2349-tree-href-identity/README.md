# US-2349: One href identity and one path-join rule

**Epic:** [EPIC-239](../../epics/EPIC-239.md) (TREE-2 of [area report 02](../../reviews/refactoring-2026-12/02-tree-providers.md), renderer part; the host half, `joinBoardTreePath`, is US-2346) · **Guardrails:** 3, 4, 5, 7, 8
**Status:** Planned. The epic's task table links this document; `doc/active-work.md` must list it under EPIC-239 when work starts.
**Builds on:** [US-2346](../US-2346-board-tree-owner-rules/README.md) (shared `joinBoardTreePath`; `ProxyTreeProvider.joinItemPath` is gone; its private `hrefKey` was left for this task) and [US-2348](../US-2348-tree-action-policy/README.md) (`TreePathSemantics`, `treePathSemantics(provider)`, `identityForProvider` and the `publishWatchTree` filter routed through `sem.key`). Both land first; re-read the code, symbols below are searched by name, not line.

## Goal

Item identity inside a tree has two named forms in one module (`href-utils.ts`): `hrefKey(href)` for opaque membership and `treeItemKey(provider, href)` for matching against paths that arrive from outside the provider's own listing. Child paths are joined by one rule per provider kind: the provider's `transfer.joinChild` when it has a transfer capability, `joinTreeChild` otherwise. Containment has one local owner (`fpIsInside`) and one board owner (a shared board function). Pure refactor, with one deliberate, Windows-only tightening of `hrefKey` (separators). No menu, dialog, shortcut or board-facing contract changes.

## Background (verified against the current code)

### Identity today

- `href-utils.ts`: `hrefKey(href)` lowercases the whole href when `pathsAreCaseInsensitive` (Windows) unless the href's scheme is board-owned; **separators are compared as written**. `sameHref`, `sameHrefs` build on it. `normalizeHref` repeats the same scheme and case rule through `hrefCompareKey` (which additionally turns `\` into `/` on Windows) and strips trailing `/`; it has one caller (`drop-dispatch.ts getTraitDropAction`, the self/descendant move guard).
- `shared/path-containment.ts`: `hrefCompareKey` (Windows: `\` to `/`, then lower-case), `resolvedPathCompareKey` (adds trailing-slash strip), `isKeyInside`. `core/utils/file-path.ts`: `fpNormalizeForCompare(p) = resolvedPathCompareKey(path.resolve(p))`, `fpIsInside(parent, child, options)` = `isKeyInside` of both normalized forms.
- `provider-tree-store.ts identityForProvider`: local provider -> `fpNormalizeForCompare(href)` (resolves `..`, strips trailing slash, equates `\` and `/`, lower-cases on Windows), others -> raw href. Used by `refreshWatchBatch` (matching watch paths against loaded nodes) and `loadChildren`. The `force` branch of `loadChildren` matches old children with `sameHref` instead, with no reason documented (both sides come from one provider listing).
- `TreeProviderViewModel.publishWatchTree`: the same rule inlined (US-2348 routes it through `sem.key`).
- `ProxyTreeProvider.ts` private `hrefKey(href) { return href; }`: 7 call sites keying `hrefToPath`; shadows the shared name. It cannot import the shared one (`content/` may not import `components/`: eslint zones), and board hrefs are case-sensitive in the shared `hrefKey` already (board-scheme exemption), so the wrapper is pure noise.
- `editors/shared/source-context.ts` has a **private third `sameHref`**: `\` and `/` equated and always lower-cased (not platform- or board-aware), used to find the current item among sibling items.

### The separator disagreement (the report's example)

`hrefKey("C:/a") !== hrefKey("C:\\a")` while `fpNormalizeForCompare` equates them. Where it can bite: the file provider produces hrefs with `fpJoin` (backslashes on Windows); script and agent input is converted by `toItemHref` to `fpResolve(path)` (also backslashes); a persisted `selectedHref` / expanded path or an OS-drag payload can carry `/`. The in-tree sets (`selectedSet`, `expansionMap`, `loadingHrefs`, row ids) use `hrefKey`, so a `/`-spelled restored href silently fails to match its `\`-spelled node, while the watch and selection filter paths (`identityForProvider`) match it. Two identity rules, one disagreement.

### Join spellings today (renderer)

| Site | Rule | Verdict |
|---|---|---|
| `components/tree-provider/tree-path.ts joinTreeChild(category, name)` | empty -> name; trailing `\` or `/` -> concat; else `category + "/" + name` | **stays**: the generic fallback for providers with no transfer capability (link/category, Mneme, Archive) |
| `FileTreeProvider.transfer.joinChild` -> `fpJoin` | OS-native join after name validation | **stays**: local join owner (native separators, archive-path aware) |
| `ProxyTreeProvider` `joinItemPath` | removed by US-2346 -> `joinBoardTreePath` (shared) | already done |
| `module-service-host/tree-provider-dispatch.ts` | removed by US-2346 -> `joinBoardTreePath` | already done |
| `tree-drop-actions.ts moveTreeItemsWithResults`: `capability?.joinChild(...) ?? \`${target.path}/${item.title}\`` | hand-joined fallback | **goes** -> `joinTreeItemPath` (below) |
| `tree-drop-actions.ts moveItemsInto`: `targetPath ? targetPath + "/" + source.title : source.title` | hand-joined | **goes** -> `joinTreeItemPath` (equals `joinTreeChild` for every input except a trailing-separator `targetPath`, where it fixes a doubled slash) |
| `item-crud-actions.ts newChildHref` | `transfer ? transfer.joinChild : joinTreeChild` already | **stays** (this is the rule being named) |
| `item-crud-actions.ts createNewFolder`, `renameItem` (`joinTreeChild(directory, name)` regardless of capability) | generic join; for a board tree equals `joinBoardTreePath` on valid paths; for the file provider yields `C:\a/b` (accepted by `fs`) | **stay unchanged**: routing them through `transfer.joinChild` would add name validation that throws outside the existing `try` in `renameItem`, an error-surface change (see Concerns) |
| `CategoryViewModel.getItemListPath`, `tree-provider-path.ts treeItemListPath` | `joinTreeChild(item.category, item.title)` | **stay** (list path of a listed item; same fallback rule) |

### Containment spellings today

1. `ProxyTreeProvider.pathInside` (private): tri-state. Requires two valid board paths, prefix with `/` boundary -> `true`; equal-or-prefix only after lower-casing -> `undefined` (board paths are case-sensitive but the backing store may not be: unknown); else `false`.
2. `FileTreeProvider.transfer.isInside` and `pathForLink`: `isKeyInside(fpNormalizeForCompare(parent), fpNormalizeForCompare(child)[, { allowSame: false }])` = exactly `fpIsInside`. (`FileTreeProvider` line ~350 compares precomputed watch keys with `isKeyInside`; stays.)
3. `tree-drop-actions.ts moveFilesInto`: `fpNormalizeForCompare` on source and target plus `isKeyInside(srcCmp, targetCmp)` = `fpIsInside(src, target)`; it also normalizes `fpDirname(i.href)` against the target for the "already in target folder" no-op.

Consumers of the tri-state: `TreeTransfer.compareInside` (throws `treeTransferContainmentUnknown` on `undefined`), `plural-actions.pruneProviderItems` (same throw), `tree-drop-actions.moveTreeItemsWithResults` (`inside !== false` fails), `drop-dispatch.getTraitDropAction` (`isInside(...) !== false` refuses the drop).

## Decisions

1. **Two named forms, one module, no more.** `href-utils.ts` owns `hrefKey(href)` (opaque; no provider at hand) and the new `treeItemKey(provider, href)` = `treePathSemantics(provider).key(href)` (provider-aware). `sameHref`, `sameHrefs` stay as the `hrefKey` comparators; `normalizeHref` is rewritten on top of `hrefKey` (below), not a third rule.

2. **`hrefKey` is still needed, and stays the membership key.** `selectedSet`, `expansionMap`, `deepSearchCollapsedKeys`, `loadingHrefs`, `CategoryView` row ids, `CategoryEditor.getItemId` and the many `sameHref(x, provider.rootPath)` "is this the root" checks have no cheap provider handle (`ProviderTreeExpansion`, `ProviderTreeLoading` and `tree-search-filter` are provider-free classes) and run per row per render; `fpNormalizeForCompare` does a `path.resolve` per call, which would be paid for every visible row on every render. All hrefs in those sets come from the same provider's listing or from a persisted/script value that must meet them, so the cheap key is enough **once it equates separators** (Decision 3).

3. **`hrefKey` normalizes separators on Windows (record: yes).** New rule: not a board-owned scheme -> `hrefCompareKey(href)` (Windows: `\` to `/` and lower-case; other platforms: as written); board-owned scheme -> as written. This is `normalizeHref` minus the trailing-slash strip, so `normalizeHref(href)` becomes `hrefKey(href).replace(/\/+$/, "")` and the duplicated scheme/case branch disappears. Reasons: (a) on Windows `C:/a` and `C:\a` are the same file, so equating them cannot merge distinct items; (b) URLs and board hrefs contain no `\` (board hrefs are exempt anyway; `http` etc. hrefs lowered already); (c) Linux/macOS keep `\` as a legal file-name character because `hrefCompareKey` only replaces on Windows. **Persisted state is untouched**: `selectedHref`, expanded paths, `selectedHrefs` are stored and passed as written (`expansionMap` entries keep `href: path` as given; only the Map key and comparisons use the key). No migration.

4. **`treeItemKey` is used where a path arrives from outside the listing**: watch event paths against loaded nodes (`refreshWatchBatch`), the selection filter after a watch publish (`publishWatchTree`), and the incremental relist match in `loadChildren`. For the local provider it adds what `hrefKey` cannot: `path.resolve` (dot segments, relative input) and trailing-separator stripping. Listed hrefs never carry those, so for in-listing hrefs `hrefKey` and `treeItemKey` agree after Decision 3; the two forms differ only on external input, which is exactly where the provider-aware one is used. For non-local providers `sem.key` is the raw href (US-2348), unchanged.

5. **The `loadChildren` `force` branch uses `treeItemKey` too** (`force ? sameHref(...) : identity(...) ===` becomes one `treeItemKey` comparison). Both sides are hrefs from one provider listing, so the match set is identical, and the odd branch (no recorded reason) disappears.

6. **`ProxyTreeProvider`'s private `hrefKey` is dropped**, not renamed: the maps are keyed by the href string as the host returned it (`this.hrefToPath.get(link.href)`). A renamed identity function would still be a second spelling of "board hrefs compare exactly".

7. **`source-context.ts` private `sameHref` is replaced by the shared `sameHref`** (import from `../../components/tree-provider/href-utils`; `editors/category` already imports `hrefKey` from there, so the import direction is allowed). Behaviour: identical on Windows for path hrefs; board-scheme hrefs are now exact-match (they were lower-cased, which could match two distinct case-different board items: a latent mismatch); on Linux/macOS file hrefs compare case-sensitively as the file system does, instead of always lower-cased.

8. **One child-join helper over the two rules:** `joinTreeItemPath(provider, folder, name)` in `tree-provider-path.ts` (the existing home of `treeParentPath`, `treePathBasename`, `treeItemListPath`) = `treeTransferCapability(provider)?.joinChild(folder, name) ?? joinTreeChild(folder, name)`. Used by the two drop-action sites that hand-joined. `joinTreeChild` stays public for the sites in the table above. No `join` member is added to `TreePathSemantics` (rejected: the transfer capability already declares the provider's join; a second declaration would be a second owner).

9. **Containment is consolidated by routing to existing owners, not by a new `contains` on `TreePathSemantics`.** The three spellings are two rules: local (`fpIsInside`, already the shared owner in `file-path.ts`) and board (the case-ambiguous tri-state). `TreePathSemantics` is an identity/parent/basename object; every provider that needs containment already declares `transfer.isInside`, which is the member the unknown-aware consumers use (a `contains` on the semantics would duplicate it and need its own capability gate). So:
   - `FileTreeProvider.transfer.isInside` and `pathForLink` call `fpIsInside` (drop two `fpNormalizeForCompare` pairs and the `isKeyInside` import if unused afterwards).
   - `moveFilesInto` calls `fpIsInside(i.href, targetPath)`; its "already in the target folder" filter uses `sem.same(sem.parent(i.href), targetPath)` (US-2348's `LOCAL` semantics = `fpDirname` / `fpNormalizeForCompare`). `tree-drop-actions.ts` loses its `fpDirname`, `fpNormalizeForCompare`, `isKeyInside` imports.
   - `ProxyTreeProvider.pathInside` moves to `src/shared/board/board-tree-path.ts` as `boardTreePathContains(parent, child): boolean | undefined` (guardrail 2: board path rules live in `shared/board/`; US-2346 already put the join there); `transfer.isInside` calls it. The "unknown" answer is kept byte for byte, so `TreeTransfer.compareInside`, `pruneProviderItems`, `moveTreeItemsWithResults` and `getTraitDropAction` keep refusing on `undefined`. The old tests the area depends on (`boards/trees/transfer`) cover only the refusal; no behaviour changes.

## Caller inventory: which form each caller uses

| Caller | Today | After |
|---|---|---|
| `provider-tree-expansion.ts` (all `hrefKey`, `sameHref`) | `hrefKey` | `hrefKey` (provider-free class; membership) |
| `provider-tree-loading.ts` | `hrefKey` | `hrefKey` |
| `tree-search-filter.ts` | `hrefKey` | `hrefKey` |
| `tree-provider-node.ts` (`findNode` default `equals`, `findNodeByHref` paths) | `sameHref` | `sameHref` (callers that match external paths pass `treeItemKey` comparators) |
| `TreeProviderView.ts` (`selectedSet`, loading, root checks) | `hrefKey`, `sameHref` | unchanged |
| `TreeProviderViewModel.ts` (visible-set filters, `loadingHrefs`, `isRoot`, `canStartOsDrag`, `restored.some`, `sameHrefs`) | `hrefKey`, `sameHref`, `sameHrefs` | unchanged |
| `TreeProviderViewModel.publishWatchTree` selection filter | inline `fpNormalizeForCompare` (US-2348: `sem.key`) | `treeItemKey(provider, ...)` |
| `provider-tree-store.ts identityForProvider` + `refreshWatchBatch` + `loadChildren` | `identityForProvider` / `sameHref` (US-2348: `sem.key`) | `treeItemKey(provider, ...)`; private `identityForProvider` deleted |
| `CategoryView.ts`, `CategoryEditor.getItemId`, `CategoryViewModel.ts` | `hrefKey`, `sameHref`, `sameHrefs` | unchanged |
| `provider-item-controller.ts`, `plural-actions.ts` (`sameHref` root checks), `tree-clipboard.ts`, `tree-download-actions.ts`, `tree-keyboard-actions.ts` (`hasRoot`) | `sameHref` / `hrefKey` | unchanged |
| `ExplorerEditorModel.ts` (`hrefKey(current) === hrefKey(item.href)`) | `hrefKey` | unchanged |
| `drop-dispatch.ts getTraitDropAction` (`normalizeHref`) | `normalizeHref` | same call; function rebuilt on `hrefKey` |
| `editors/shared/source-context.ts` | private `sameHref` | shared `sameHref` (Decision 7) |
| `ProxyTreeProvider.ts` | private `hrefKey` | none (Decision 6) |
| `os-clipboard.ts`, `tree-drop-actions.ts` (three `hrefCompareKey(l.title)` clash sets), `plural-actions.pruneNestedItems` (`hrefCompareKey`) | `hrefCompareKey` | **unchanged**: entry-name clash sets are US-2350's (clash prompt); `pruneNestedItems` is a path-prefix test on raw hrefs for non-board providers and keeps its trailing-slash handling |
| `tree-provider-path.ts` (`sameTreePath`, `treePathHref`, `localTreeAncestorPaths`), `tree-drop-os-source.ts`, `FileTreeProvider.pathForLink` (list/drop path equality on local paths) | `fpNormalizeForCompare` / `sem.same` (US-2348) | unchanged except `FileTreeProvider.pathForLink` -> `fpIsInside` (Decision 9) and `tree-drop-os-source.ts` untouched (OS drop payload, local only, outside the tree identity) |
| `fpNormalizeForCompare` in `api/archive-service.ts`, `board-registry`, `copy-files`, `tools/*` etc. | file-path identity of resolved paths | **out of scope**: not tree identity |

## Implementation plan

Order: `href-utils` -> consumers of `treeItemKey` -> Proxy -> joins -> containment -> `source-context`.

- [x] 1. `src/renderer/components/tree-provider/href-utils.ts`. Reuse `hrefCompareKey`, `schemeOf`, `boardSchemeOwner`, `treePathSemantics` (US-2348). Replace the body of `hrefKey`, add `treeItemKey`, rebuild `normalizeHref`:

```ts
// before
/** Href equality follows the platform's case rule; separators are compared as written. */
export function hrefKey(href: string): string {
    const scheme = schemeOf(href);
    return pathsAreCaseInsensitive && !(scheme && boardSchemeOwner(scheme))
        ? href.toLowerCase()
        : href;
}
...
export function normalizeHref(href: string): string {
    const scheme = schemeOf(href);
    const normalized = pathsAreCaseInsensitive && !(scheme && boardSchemeOwner(scheme))
        ? hrefCompareKey(href)
        : href;
    return normalized.replace(/\/+$/, "");
}

// after
/**
 * Identity of an opaque href when no provider is at hand (selection, expansion, loading, row ids, root checks).
 * Windows: case- and separator-insensitive (`C:/a` equals `C:\a`); board hrefs are compared as written.
 * Compare, never store: persisted hrefs stay as written.
 */
export function hrefKey(href: string): string {
    const scheme = schemeOf(href);
    return scheme && boardSchemeOwner(scheme) ? href : hrefCompareKey(href);
}

/** Identity of an item href inside one tree, for paths that arrive from outside its listing (watch events,
 *  selection after a refresh): the provider's own path semantics (local: resolved, no trailing separator). */
export function treeItemKey(provider: ITreeProvider, href: string): string {
    return treePathSemantics(provider).key(href);
}
...
/** `hrefKey` without trailing separators: self/descendant guards. */
export function normalizeHref(href: string): string {
    return hrefKey(href).replace(/\/+$/, "");
}
```

  Drop the now-unused `pathsAreCaseInsensitive` import; add `import type { ITreeProvider } from "../../api/types/io.tree"` and `treePathSemantics` from `../../content/tree-providers/tree-provider-capabilities` (components may import content; no new zone). `hrefCompareKey` is on non-Windows the identity, so non-Windows behaviour is unchanged.
- [x] 2. `src/renderer/components/tree-provider/provider-tree-store.ts`: delete `identityForProvider` and the `isLocalFileProvider` / `fpNormalizeForCompare` imports (if US-2348 left any); in `refreshWatchBatch` use `const identity = (href: string) => treeItemKey(this.provider, href);`; in `loadChildren`:

```ts
// before
const old = mode === "relist-loaded" || force
    ? node.items?.find(child =>
        force
            ? sameHref(child.data.href, item.href)
            : identityForProvider(provider, child.data.href) === identityForProvider(provider, item.href),
    )
    : undefined;
// after
const old = mode === "relist-loaded" || force
    ? node.items?.find(child =>
        treeItemKey(provider, child.data.href) === treeItemKey(provider, item.href))
    : undefined;
```

  Remove the `sameHref` import if unused afterwards.
- [x] 3. `TreeProviderViewModel.publishWatchTree` (as left by US-2348): `findNode(tree, treeItemKey(provider, href), (nodeHref, target) => treeItemKey(provider, nodeHref) === target)`. Import `treeItemKey` beside `hrefKey`, `sameHref`, `sameHrefs`. Net line count must not grow (guardrail 3).
- [x] 4. `src/renderer/content/tree-providers/ProxyTreeProvider.ts`: delete the private `hrefKey` function and replace each `hrefKey(x)` with `x` in `hrefToPath.get/set/delete` (sites: `transfer.pathForLink`, `recordListedItems`, `resolveTransferHref`/`statTransferPath` result recording, `stat`, the rename/delete bookkeeping, `deleteByHref`, `getNavigationUrl`-style lookups; search `hrefKey(`; zero must remain).
- [x] 5. Containment, board: `src/shared/board/board-tree-path.ts`, add (below `joinBoardTreePath`; imports nothing from the renderer):

```ts
/** Whether board tree path `child` equals or lies under `parent`. `undefined` = cannot tell: the paths match only
 *  when case is ignored, and the backing store may be case-insensitive. Invalid paths are also unknown. */
export function boardTreePathContains(parent: string, child: string): boolean | undefined {
    if (!isValidBoardTreePath(parent) || !isValidBoardTreePath(child)) return undefined;
    const prefix = parent.endsWith("/") ? parent : `${parent}/`;
    if (child === parent || child.startsWith(prefix)) return true;
    if (child.toLowerCase() === parent.toLowerCase()
        || child.toLowerCase().startsWith(prefix.toLowerCase())) return undefined;
    return false;
}
```

  `ProxyTreeProvider.ts`: delete `pathInside`; `isInside: (parentPath, childPath) => boardTreePathContains(parentPath, childPath)`; import from `../../../shared/board/board-tree-path` (already imported by US-2346). Drop `isValidBoardTreePath` from the Proxy imports only if no other use remains (the constructor's `validateRootPath` uses it: keep).
- [x] 6. Containment, local: `src/renderer/content/tree-providers/FileTreeProvider.ts`:

```ts
// before
isInside: (parentPath, childPath) => isKeyInside(
    fpNormalizeForCompare(parentPath), fpNormalizeForCompare(childPath),
),
// pathForLink
|| !isKeyInside(fpNormalizeForCompare(this.rootPath), fpNormalizeForCompare(item.href), { allowSame: false })) {
// after
isInside: (parentPath, childPath) => fpIsInside(parentPath, childPath),
// pathForLink
|| !fpIsInside(this.rootPath, item.href, { allowSame: false })) {
```

  Add `fpIsInside` to the `file-path` import. Keep `isKeyInside` and `fpNormalizeForCompare` imports if the watch-key code near `Rebuild` / `fpNormalizeForCompare(fpDirname(...))` still uses them (it does: line ~350 and `pathForLink`'s dirname compare). `pathForLink`'s `fpNormalizeForCompare(fpDirname(item.href)) !== fpNormalizeForCompare(item.category)` stays (US-2348 may route it through `sem.same`; if so, use that).
- [x] 7. `src/renderer/components/tree-provider/tree-provider-path.ts`: add

```ts
/** Child path of `folder`: the provider's own join when it has a transfer capability, the generic join otherwise. */
export function joinTreeItemPath(provider: ITreeProvider, folder: string, name: string): string {
    return treeTransferCapability(provider)?.joinChild(folder, name) ?? joinTreeChild(folder, name);
}
```

  (import `treeTransferCapability` from `../../content/tree-providers/tree-provider-capabilities`).
- [x] 8. `src/renderer/components/tree-provider/tree-drop-actions.ts`:

```ts
// moveTreeItemsWithResults  (before)
const newPath = capability?.joinChild(target.path, item.title) ?? `${target.path}/${item.title}`;
// after
const newPath = joinTreeItemPath(provider, target.path, item.title);

// moveItemsInto  (before)
const newPath = targetPath
    ? targetPath + "/" + source.title
    : source.title;
// after
const newPath = joinTreeItemPath(provider, targetPath, source.title);
```

  In `moveFilesInto` (US-2348 supplies `sem = treePathSemantics(provider)` / `policy.localFilesystem`; compute `const sem = treePathSemantics(provider);` at the top):

```ts
// before
const targetCmp = fpNormalizeForCompare(targetPath);
const moving = targets.filter((i) => fpNormalizeForCompare(fpDirname(i.href)) !== targetCmp);
...
const illegal = moving.find((i) => {
    if (!i.isDirectory) return false;
    const srcCmp = fpNormalizeForCompare(i.href);
    return isKeyInside(srcCmp, targetCmp);
});
// after
const moving = targets.filter((i) => !sem.same(sem.parent(i.href), targetPath));
...
const illegal = moving.find((i) => i.isDirectory && fpIsInside(i.href, targetPath));
```

  `moveFilesInto` is only reachable for the local provider (`moveItemsInto` gate), so `fpIsInside` (the local owner) is right; do not add a capability branch. Remove the `fpDirname`, `fpNormalizeForCompare`, `isKeyInside` imports; keep `hrefCompareKey` (clash sets, US-2350). Import `joinTreeItemPath` from `./tree-provider-path`; remove the now-unused `capability` local in `moveTreeItemsWithResults` only if nothing else reads it (it still feeds `capability.isInside`).
- [x] 9. `src/renderer/editors/shared/source-context.ts`: delete the private `sameHref`; `import { sameHref } from "../../components/tree-provider/href-utils";` (both call sites unchanged). If a dependency-cruiser/eslint zone rejects `editors/shared -> components/tree-provider` (check `eslint.config.mjs`; `editors/category` and `editors/explorer` already do it), leave this step out and record why; do not add a zone exception.
- [x] 10. Greps (all must hold): `grep -rn "function hrefKey" src` finds only `href-utils.ts`; `grep -rn "identityForProvider" src` finds nothing; `grep -rnE '\+ "/" \+|\$\{[a-zA-Z.]+\}/\$\{' src/renderer/components/tree-provider` shows no tree-path join; `grep -rn "pathInside" src` finds nothing; `grep -rn "isKeyInside" src/renderer/components/tree-provider src/renderer/content/tree-providers` shows only the watch-key use in `FileTreeProvider`.
- [x] 11. `npm run typecheck` (strict folders `components`, `content`, `shared` stay clean; no `!`), `npm run lint` (zones green, no new exception). No unit tests (project rule). Re-count `wc -l` on `TreeProviderViewModel.ts`, `provider-tree-store.ts`, `tree-drop-actions.ts`: none may grow.

## Concerns (resolved)

- **Is changing `hrefKey` to equate separators safe for persisted state?** Yes: keys are Map keys and comparison values only; `expansionMap` entries and `selectedHref(s)` keep the string as written; nothing serializes a key. On non-Windows `hrefCompareKey` is the identity, so Linux/macOS behaviour is unchanged. On Windows the only new equalities are `\` vs `/` spellings of one path.
- **Why not make every caller use `treeItemKey`?** It needs a provider the provider-free classes do not have, and `fpNormalizeForCompare` resolves paths against the cwd on every call, a measurable cost per row per render. After Decision 3 the two forms agree on every href a provider itself listed; they differ only on external input, where `treeItemKey` is used (Decision 4).
- **Known, left divergence: opaque `hrefKey` lower-cases non-local, non-board hrefs on Windows** (Archive inner paths, Mneme paths, link hrefs) while `sem.key` for those providers is the raw href. A zip holding `A.txt` and `a.txt` collapses in selection/expansion on Windows. Pre-existing; fixing it needs a provider-aware key everywhere (Concern above) and is not a TREE-2 deliverable. Note it for a later task.
- **Error surface of join routing:** `renameItem` and `createNewFolder` keep `joinTreeChild` (no name validation before the call). Routing them through `transfer.joinChild` would throw `Invalid ... name` from `renameItem` outside its `try`. Not done; board mkdir/rename names are still validated host-side.
- **`joinTreeItemPath` and Mneme:** `moveItemsInto`'s rename branch is reachable for Mneme (no transfer capability). The old inline join and `joinTreeChild` differ only for a `targetPath` ending in a separator (old: `//name`) or an empty one (same: bare name); Mneme's own address parser normalizes both, so no observable change. Live check below.
- **`boardTreePathContains` behaviour:** moved verbatim; the `undefined` answer is preserved (and invalid paths still answer `undefined`, as before). No `TreeTransfer` change.
- **Why no `contains` on `TreePathSemantics`:** see Decision 9. `transfer.isInside` is the declared member; a second would be a second owner (guardrail 8).
- **`window.persephone` / bridge:** untouched; no `BOARD_BRIDGE_VERSION` bump. **No new catalog text** (no translations). **ai-vision text** unchanged.
- **US-2350 / US-2351 independence:** this task does not touch the clash sets (`hrefCompareKey(l.title)`), the live-source helpers or the drop executor; the two edits in `tree-drop-actions.ts` are line-local and rebase cleanly under them.

## Acceptance criteria

- [ ] `href-utils.ts` exports `hrefKey`, `sameHref`, `sameHrefs`, `normalizeHref` and `treeItemKey`; `normalizeHref` is `hrefKey` plus the trailing-slash strip; `hrefKey("C:/Proj/A")` equals `hrefKey("c:\\proj\\a")` on Windows and board hrefs stay case-sensitive.
- [ ] `identityForProvider` and `ProxyTreeProvider`'s private `hrefKey` no longer exist; the store and `publishWatchTree` call `treeItemKey`; the `loadChildren` `force` branch has no separate comparator.
- [ ] No hand-joined child path in `tree-drop-actions.ts`; `joinTreeItemPath` is the only caller-facing "transfer join or generic join" spelling; remaining joins match the verdict table.
- [ ] `boardTreePathContains` lives in `src/shared/board/board-tree-path.ts`; `ProxyTreeProvider` has no `pathInside`; `FileTreeProvider` and `moveFilesInto` use `fpIsInside`; the "unknown" board answer still makes `TreeTransfer`, `pruneProviderItems`, `moveTreeItemsWithResults` and `getTraitDropAction` refuse.
- [ ] Persisted `selectedHref` and expanded paths are stored unchanged (same strings in the saved Explorer state before and after).
- [ ] `npm run typecheck` and `npm run lint` pass; no new eslint zone or exception; no `!`; the three large files did not grow.

## Tests and live checks

UI tests that exercise identity, join and containment (run with `npm run test:ui -- --area <area>`; see `.claude/skills/ui-tests/SKILL.md`):

- `integration-test/tests/sidebar/explorer/explorer.test.mjs`: selection and expansion restore, reveal, OS clipboard copy/move (`moveFilesInto` after the containment change), folder-into-itself refusal.
- `integration-test/tests/sidebar/watching/watching.test.mjs`: watch updates through `treeItemKey` (`refreshWatchBatch`, `publishWatchTree`).
- `integration-test/tests/boards/trees/open-browse.test.mjs`, `loading-errors-and-restore.test.mjs`: board tree selection/expansion restore and relist (`hrefToPath` without the identity wrapper).
- `integration-test/tests/boards/trees/transfer.test.mjs`, `mutations-and-provider.test.mjs`: board paste/move/rename (`boardTreePathContains`, joins, containment refusal).
- `integration-test/tests/editors/folder/folder-view.test.mjs`: folder page selection (`hrefKey` ids).

Live checks (owner, Windows; one at a time):

1. Explorer on a local folder: restore a saved Explorer whose `selectedHref` / expanded paths were written with `/` while the tree lists `\` hrefs (edit the saved state or use the script API `expandPath("C:/x/y")`): the node is selected and expanded.
2. Reveal the active file with a differently-cased and mixed-separator path (`c:/PROJ\sub/File.txt`): the ancestors expand and the row is selected; touching a file in that folder (watch event) keeps the selection.
3. Drag a folder from the Explorer into itself and into its own subfolder: refused with the existing message; drag a file into its own parent folder: silent no-op.
4. Board tree: select an item, reload the board, restore: selection and expansion return; copy a folder into its own child: refused as before; paste into root `/` and a nested folder: paths `/name` and `/folder/name`.
5. A Mneme tree: move a single item into a folder and into the root through the drop (the `joinTreeItemPath` fallback).

## Files with no changes

- `src/renderer/components/tree-provider/provider-tree-expansion.ts`, `provider-tree-loading.ts`, `tree-search-filter.ts`, `tree-provider-node.ts`, `TreeProviderView.ts`, `CategoryView.ts`, `CategoryViewModel.ts`, `provider-item-controller.ts`, `tree-clipboard.ts`, `tree-download-actions.ts`, `tree-keyboard-actions.ts`, `item-crud-actions.ts`, `tree-path.ts` (keep `hrefKey`/`sameHref`/`joinTreeChild`)
- `src/renderer/components/tree-provider/os-clipboard.ts`, `tree-drop-os-source.ts`, `plural-actions.ts` (`hrefCompareKey` clash and prefix sets; US-2350)
- `src/renderer/content/tree-providers/TreeTransfer.ts`, `tree-provider-capabilities.ts` (`TreeTransferCapability` shape), `tree-path-semantics.ts` (no `join`, no `contains`), `ArchiveTreeProvider.ts`, `MnemeTreeProvider.ts`
- `src/renderer/editors/category/CategoryEditor.ts`, `src/renderer/editors/explorer/*` (`hrefKey` callers unchanged)
- `src/shared/path-containment.ts`, `src/renderer/core/utils/file-path.ts` (`hrefCompareKey`, `fpIsInside` already exist)
- `src/module-service-host/*` (US-2346), `src/shared/board-bridge-version.ts`, `eslint.config.mjs`, `scripts/typecheck-strict.mjs`, translation catalogs, user guides, `window.persephone` surface

## Files Changed

| File | Change |
|---|---|
| `src/renderer/components/tree-provider/href-utils.ts` | `hrefKey` equates separators on Windows; add `treeItemKey`; `normalizeHref` built on `hrefKey` |
| `src/renderer/components/tree-provider/provider-tree-store.ts` | delete `identityForProvider`; `treeItemKey` in `refreshWatchBatch` and `loadChildren` |
| `src/renderer/components/tree-provider/TreeProviderViewModel.ts` | `publishWatchTree` filter via `treeItemKey` |
| `src/renderer/components/tree-provider/tree-provider-path.ts` | add `joinTreeItemPath` |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | `joinTreeItemPath` for two hand joins; `moveFilesInto` via `sem.same/parent` and `fpIsInside`; drop three imports |
| `src/renderer/content/tree-providers/ProxyTreeProvider.ts` | delete private `hrefKey` and `pathInside`; `isInside` -> `boardTreePathContains` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `isInside` and `pathForLink` containment via `fpIsInside` |
| `src/shared/board/board-tree-path.ts` | add `boardTreePathContains` |
| `src/renderer/editors/shared/source-context.ts` | use the shared `sameHref` (if the import zone allows) |
| `doc/active-work.md`, `doc/epics/EPIC-239.md` | dashboard/status when work starts and completes (epic row already links this task) |
