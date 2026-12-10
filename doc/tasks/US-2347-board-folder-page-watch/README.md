# US-2347: Board folder pages update live (BUG-18)

**Epic:** [EPIC-239](../../epics/EPIC-239.md) · **Finding:** BUG-18 (decision D4 of the
[2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md); area report
[02-tree-providers.md](../../reviews/refactoring-2026-12/02-tree-providers.md), "Bugs found in passing" 1) ·
**Guardrails:** 3, 4, 5, 7, 8, 11 · **Depends on:** [US-2346](../US-2346-board-tree-owner-rules/README.md)

## Goal

A board tree's folder page (the `tree-category://` page, `CategoryView`) re-lists itself when the board reports a
change in that folder, as the Explorer tree already does. The folder page subscribes through one owner-module adapter
that prefers a provider's per-folder watch and falls back to its whole-tree watch. The Explorer tree does not
subscribe twice.

## Background (verified against the current code)

### The bug

`CategoryViewModel.subscribeWatch` (`src/renderer/components/tree-provider/CategoryViewModel.ts`, lines 237-252)
subscribes only through `isWatchable(provider)` / `provider.watch(callback)`. `ProxyTreeProvider`
(`src/renderer/content/tree-providers/ProxyTreeProvider.ts`) implements only `watchFolder(href, path, callback)`
(line 214), which delegates to `BoardTreeWatches.watch`. So a board folder page never subscribes and never refreshes.
Providers with `watch`: file, mneme, link collections. Archive has none.

### Where the folder page gets its provider (answers the "fresh instance?" question)

Not a fresh `ProxyTreeProvider`. `CategoryEditorModel.providerHost` (`src/renderer/editors/category/CategoryEditorModel.ts`
lines 165-169) finds the page's panel editor that carries `TREE_PROVIDER_HOST_TRAIT` whose provider has the same `type`
and `sourceUrl` as the category link (`findTreeProviderHost`). `CategoryEditor.ts` passes `host.provider` into
`CategoryViewProps.provider`. That provider is the Explorer's instance (created once by
`ExplorerEditorModel.ensureTreeProvider` through `createTreeProvider` in `tree-provider-factory.ts`). Consequences:

1. The folder page and the Explorer tree share one `ProxyTreeProvider`, one `AcceptedTreeProviderTracker` (US-2346) and
   one `BoardTreeWatches`. Each `watchFolder` call is an independent intent with its own `subscriptionId`
   (`tree-folder:<explorerId>:<n>`), so the folder page's intent does not disturb the tree's intents.
2. The instance outlives the folder page, so the page must release its own intent (it does: see "Lifetime").
3. A folder page with no matching Explorer panel has no provider (`providerHost` is null; the editor shows nothing),
   so there is nothing to watch. Not a case this task adds.

### The category and the href

The folder page's `props.category` is the board **path** (`"/"` for the root, `"/sub"` below it), the same string the
tree passes to `watchFolder` as `path` (`treeItemListPath(provider, node.data)`; the root case is `provider.rootPath`).
The host's `watchSubscribe` request takes `treePath: intent.path` only (`board-tree-watches.ts` `start()`). The `href`
argument of `watchFolder` is used for exactly one thing in `BoardTreeWatches`: the `relist: [{ href }]` batch it hands
to the callback. The folder page's callback ignores the batch (it always calls `loadItems()`). So the page does not need
the folder's real href (and `resolveLink(path)` would need the path listed first and throws otherwise, which is the
wrong dependency for a watch). The adapter passes `path` as the `href` argument; the value is an echo key that only the
Explorer's `ProviderTreeFolderWatches` gives meaning to.

### The double-subscription risk and why `watch` on `ProxyTreeProvider` is rejected

`ProviderTreeWatchController` (`src/renderer/components/tree-provider/provider-tree-watch-controller.ts`, line 26)
subscribes through `isWatchable(provider)` with a whole-tree `watch`; `ProviderTreeFolderWatches` (line 34) subscribes
per expanded folder through `isFolderWatchable(provider)`. Adding `watch(callback)` to `ProxyTreeProvider` makes it
satisfy both, so the Explorer tree would subscribe once whole-tree (to what folder? `watch` has none) and once per
folder. That is the regression to avoid.

### Re-subscription on navigation (the second finding)

`CategoryViewModel.setProps` calls `subscribeWatch()` only on `providerChanged` (line 207). The model survives a
navigation inside the same provider (the category prop changes: `navigated`). For whole-tree watches that is fine; for
a per-folder watch it would leave the subscription on the first folder. The subscription must be re-run when the
category changes. `navigated` already includes a provider change when `!first`, so the condition `first || navigated`
(the same one that gates `loadItems()` on line 216) covers every case.

### Lifetime and owner changes (what is already handled)

- `subscribeWatch` registers `this.own(() => this.watchSubscription?.())` once and releases the previous subscription
  before each new one; `dispose` releases it too. The unsubscribe returned by `BoardTreeWatches.watch` bumps the
  intent generation, calls the host unsubscribe and deletes the intent, so closing the page or navigating away releases
  the board service watch.
- A board reload, trust revoke or service owner change: after US-2346 `BoardTreeWatches` listens to
  `tracker.onOwnerChanged`, bumps every intent's generation, unsubscribes and restarts each intent when an owner exists
  (drops it when none). The folder page's intent is an ordinary intent in the same map, so it restarts or drops with the
  tree's. The folder page's callback is not called by the restart; it fires when the new service watch notifies. The
  Explorer's recovery refreshes the tree after an owner change, not the folder page (the page re-lists on the next
  watch event or when the user refreshes). Accepted: same behaviour as every other provider's folder page after a
  reload.
- The intent starts asynchronously (`start` awaits `tracker.require()`), and swallows a failure ("Watch is optional").
  A page opened before declarations are ready starts watching when they are ready.

### `loadItems` keeps the old items during a relist (checked)

`loadItems` (lines 259-287) sets `loading = true` and leaves `items` untouched until `list` resolves. `CategoryView.ts`
line 220 shows the loading placeholder only when `state.loading && state.items.length === 0`. On failure it sets
`items = []` and shows the error. A watch-triggered relist therefore does not flash. Selection is re-validated
against the new items (line 268). No change.

### Existing tests and the demo board

- No UI test covers folder-page watching of any provider (`integration-test/tests/sidebar/watching/watching.test.mjs`
  covers the Explorer tree over `file` only; `boards/trees/*` have no `watch`, no folder-page navigation). The board
  tree fixture (`integration-test/fixtures/boards/trees/tree-board/scripts/service.mjs`) has no `watch` handler and a
  `tree-category://` navigation helper does not exist in `boards/trees`. A new UI test would need a fixture `watch`
  with a trigger plus folder-page navigation helpers: not trivially extendable, so the acceptance check is the live
  check below (no new test; consistent with the project's "no unit tests" rule).
- The bundled demo board (`assets/demo-board`, manifest `{ "type": "demo/mem", "schemes": ["mem"], "tree": true }`,
  service `scripts/service.mjs`) is read-only (`list`, `stat`, `watch`: no mkdir/write/rename). Its `list("/")` returns
  `demo.txt` plus `pulse.txt` **only while `Math.floor(Date.now() / 5000)` is even**, and `watch("/")` fires
  `onChange({})` every 2.5 s. So the root listing changes by itself every 5 s and a notification arrives every 2.5 s:
  an ideal self-driving live check, no mutation needed. The "open demo/mem tree" button opens
  `persephone.openTree({ type: "demo/mem", config: {}, rootPath: "/" })`.

## Decision

**Option (b): one adapter owned by `content/tree-providers`**, in
`src/renderer/content/tree-providers/tree-provider-capabilities.ts` (the module that already owns `isWatchable`,
`isFolderWatchable`, the watch batch type), named `watchTreeFolder`:

```ts
/** Subscribe to changes of one folder. A per-folder watch wins over a whole-tree watch so a provider that offers both is
 *  never subscribed twice; `path` doubles as the batch's href key (only the Explorer tree interprets batches). */
export function watchTreeFolder(provider: ITreeProvider, path: string, callback: () => void): (() => void) | undefined {
    if (isFolderWatchable(provider)) return provider.watchFolder(path, path, callback);
    if (isWatchable(provider)) return provider.watch(callback);
    return undefined;
}
```

Reasoning (the user delegated the choice; D4's intent is "board folder page updates live"):

- Option (a) (a branch in `CategoryViewModel`) is a call-site special case where an extension point exists
  (guardrail 4) and spells the capability preference a third time (tree controller, folder watches, page).
- Option (c) (give `ProxyTreeProvider` a `watch` member adapting onto `watchFolder`, the literal D4 wording) needs a
  folder for `watch`, which it has no argument for, and makes the Explorer controller double-subscribe. D4's intent
  (folder page updates live, no double subscription) is met by the adapter; the review's phrase "adapt `watch` onto
  `watchFolder`" is satisfied one level up, in the capability module, where both providers' shapes are known.
- The adapter does not change the Explorer: `ProviderTreeWatchController` and `ProviderTreeFolderWatches` keep their own
  calls (they need the batch, the controller's whole-tree semantics, and per-folder href keys). Folding them into the
  adapter would change behaviour (and US-2348 to US-2351 own those files); out of scope.
- The adapter only passes `callback: () => void`; a `(batch) => void` listener is assignable, and both provider shapes
  accept a callback with fewer parameters.

No new `ProxyTreeProvider` member, no `window.persephone` change, no `BOARD_BRIDGE_VERSION` bump (guardrail 6 does not
apply), no host change.

## Implementation plan

**Owners and reuse:** `watchTreeFolder` (tree-provider-capabilities.ts, owner of watch capability shapes) reuses
`isFolderWatchable` and `isWatchable`; the per-folder intent, owner-change restart and board service subscription stay
owned by `BoardTreeWatches` (US-2346 result); the folder page only calls the adapter.

**Re-read before editing:** US-2346 changes `ProxyTreeProvider.ts` and `board-tree-watches.ts` (an
`AcceptedTreeProviderTracker` replaces the three callbacks). This task edits neither. Before implementing, re-read both
(and confirm `ProxyTreeProvider.watchFolder` still has the signature `(href, path, callback)` and
`BoardTreeWatches.watch` still returns an unsubscribe that also cancels a not-yet-started intent) and confirm that
US-2346 is staged. If the signature moved, adapt `watchTreeFolder`'s one `watchFolder` call. Also re-read
`CategoryViewModel.ts` first: US-2348 edits it too (see line notes below) and line numbers may have shifted.

### Step 1: the adapter (`src/renderer/content/tree-providers/tree-provider-capabilities.ts`)

- [ ] Add `watchTreeFolder` (snippet above) after `isWatchable` (after line 65). The file is in `content` (strict
  folder, no new imports needed: `ITreeProvider`, `isFolderWatchable`, `isWatchable` are already in scope).

### Step 2: `CategoryViewModel` (`src/renderer/components/tree-provider/CategoryViewModel.ts`)

Net line change: negative (about -3). Touched lines only: 4, 207, 227-231 (comment), 245-251.

- [ ] Line 4 (import): replace `isWatchable` with `watchTreeFolder` in the existing import
  (`isLocalFileProvider, isWatchable, treeTransferCapability` -> `isLocalFileProvider, treeTransferCapability, watchTreeFolder`).
  US-2348 also edits this import line (the tree action policy); merge both edits, do not overwrite.
- [ ] Line 207, `setProps`: re-subscribe on navigation, not only on a provider change.

```ts
// before
if (providerChanged) this.subscribeWatch();
// after
if (first || navigated) this.subscribeWatch();
```

  `providerChanged` then has no other use: delete the `const providerChanged = ...` declaration (line 186) so strict /
  lint do not flag an unused variable.
- [ ] Lines 245-251, `subscribeWatch` body:

```ts
// before
const provider = this.props.provider;
if (isWatchable(provider)) {
    const unsubscribe = provider.watch(() => {
        // A debounced callback can still arrive after the page closed.
        if (this.isLive) void this.loadItems();
    });
    this.watchSubscription = unsubscribe;
}
// after
this.watchSubscription = watchTreeFolder(this.props.provider, this.props.category, () => {
    // A debounced callback can still arrive after the page closed.
    if (this.isLive) void this.loadItems();
});
```

- [ ] Update the doc comment of `subscribeWatch` (lines 221-236): replace the sentence about `watch` being an opt-in
  capability with: the subscription is per folder (re-run on every category change); board tree providers watch
  through `watchFolder`, the others through `watch`; `watchTreeFolder` owns the choice. Keep the "re-listing is cheap
  and never flashes" paragraph. Fix the "Live-refresh subscription on the provider's optional `watch`" field comment
  (line 175) to "Live-refresh subscription for the current folder. See `subscribeWatch`."
- [ ] `own(...)` registration, `dispose`, `isLive` guard: unchanged.

### Step 3: housekeeping

- [ ] `doc/active-work.md` / `doc/epics/EPIC-239.md` status at completion (already linked). `/document` later:
  `doc/architecture/key-files.md` entry for `watchTreeFolder`; mention in the board tree docs that folder pages watch
  per folder.

## Concerns (resolved)

- **Re-subscribing on every navigation is wasted work for file providers** (a recursive `fs.watch` is recreated each
  time the user changes folder). Accepted: the code already did this on every provider change, the cost is one watcher
  per navigation, and a conditional ("only resubscribe when the provider is folder-watchable") would add a branch and
  lines to a god file (guardrail 3) to save little. If testing shows churn, make the adapter return a per-folder flag
  later.
- **The root folder is watched twice on a board (tree intent + folder-page intent).** Each intent has its own
  `subscriptionId`, so the host and service treat them as two subscriptions (`demo/mem` creates two timers). Accepted;
  the same already holds for two Explorers on one board. No dedupe in `BoardTreeWatches` (a rule that would hide
  independent lifetimes).
- **The folder page does not refresh after a board reload by itself** (see "Lifetime and owner changes"): same as other
  providers; the next watch event refreshes it.
- **`path` as the `href` echo:** only the Explorer's `ProviderTreeFolderWatches` interprets batch hrefs; the adapter's
  callback type is `() => void`, so the value cannot leak into any consumer.
- **File provider behaviour unchanged:** `FileTreeProvider` has no `watchFolder`, so `watchTreeFolder` falls to
  `watch(callback)`; mneme and link-collection providers likewise; archive returns `undefined` as before.
- **`first || navigated` and the seed case:** `setProps` returns early when `!first && !navigated && !seed`; for `seed`
  only (selection changed from outside, same folder) the subscription is not touched, which is correct.
- **Strict folders:** `components` and `content` are strict; the adapter returns `(() => void) | undefined` and
  `watchSubscription` is `(() => void) | undefined`. No `!`. Import zones: `components` -> `content` is allowed and
  already used on line 4.

## Acceptance criteria

- [ ] `watchTreeFolder` exists only in `tree-provider-capabilities.ts`; `CategoryViewModel` has no `isWatchable` /
  `isFolderWatchable` reference and no provider-type branch.
- [ ] `ProxyTreeProvider` has no `watch` member (the Explorer tree still subscribes once per expanded folder; verify
  `provider-tree-watch-controller.ts` takes the `isWatchable` branch only for non-board providers).
- [ ] `subscribeWatch` re-runs on category change and on provider change; the previous subscription is released first.
- [ ] `CategoryViewModel.ts` has fewer lines than before the task (note the line count before and after).
- [ ] `npm run typecheck` and `npm run lint` pass; no `window.persephone` change.
- [ ] Live checks below pass.

## Live checks (implementer and owner, dev Persephone, one at a time; stop the VM first, RAM is tight)

Use the bundled demo board (`assets/demo-board`, trusted, service running). Its `demo/mem` root listing toggles
`pulse.txt` every 5 s and its service-side `watch("/")` notifies every 2.5 s.

1. Open the demo board page, click "open demo/mem tree" (an Explorer on the `demo/mem` tree appears). In the Explorer
   click the tree root so the root folder page opens (a `tree-category://` page for `/`). Without touching anything,
   observe that `pulse.txt` appears and disappears in the folder page about every 5 s (a refresh within 2.5 s of each
   change). Before this task it stays frozen on the first listing.
2. Navigate away from the root (the demo tree has no subfolders: use the breadcrumb root chip or a second
   Explorer-opened page) and back; the page keeps updating (re-subscription works), and the Explorer tree beside it
   still updates (no double-subscription regression; confirm the tree does not flicker or re-list twice per tick).
3. Close the folder page; the Explorer tree keeps updating. Reload the board (Boards panel); both keep working after
   the next watch tick.
4. Revoke trust, then re-trust: the page returns to updating after the owner is restored (next tick).
5. A `file` folder page (e.g. a local folder opened with the Explorer) still refreshes after an outside file create.
6. No console errors on close/reopen.

## Files with no changes (do not investigate)

- `src/renderer/content/tree-providers/ProxyTreeProvider.ts` and `board-tree-watches.ts` (US-2346 owns them; this task
  only calls the existing `watchFolder`)
- `src/renderer/components/tree-provider/provider-tree-watch-controller.ts`, `provider-tree-folder-watches.ts`
  (Explorer subscriptions stay as they are)
- `src/renderer/editors/category/*` (`providerHost` and the props wiring are correct)
- `src/renderer/components/tree-provider/CategoryView.ts` (the loading gate already keeps old items)
- `FileTreeProvider.ts`, `MnemeTreeProvider.ts`, `ArchiveTreeProvider.ts`, `LinkTreeProvider.ts`
- `src/module-service-host/*`, `src/renderer/api/module-service.ts`, `src/shared/board/*` (`watchSubscribe` with
  `treePath` already works)
- `assets/demo-board/*` and `integration-test/*` (no fixture or test changes; live check only)
- Any `window.persephone` surface, `BOARD_BRIDGE_VERSION`, translation catalogs, user guides

## Files changed

| File | Change |
|---|---|
| `src/renderer/content/tree-providers/tree-provider-capabilities.ts` | add `watchTreeFolder(provider, path, callback)` |
| `src/renderer/components/tree-provider/CategoryViewModel.ts` | `subscribeWatch` calls the adapter with `props.category`; re-run on `first \|\| navigated`; drop `providerChanged` and the `isWatchable` import; comments (net line count decreases) |
| `doc/active-work.md`, `doc/epics/EPIC-239.md` | status updates at completion (already linked) |
