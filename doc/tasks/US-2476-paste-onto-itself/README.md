# US-2476: Pasting an item onto itself through two trees never deletes it

**Epic:** [EPIC-259](../../epics/EPIC-259.md). Finding: CORE-B18 in
[04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md).

## Goal

Copying or moving an item to the place where it already is (same storage, same path) does nothing and says so, also when the
two trees have different roots.

## Background

**CORE-B18 is present in the code.**

- `src/renderer/components/tree-provider/tree-paste-actions.ts` `pasteTreeClipboardInto` compares `sourceIdentity`, which
  includes the root path (`boardTreeSourceIdentity`). Two trees over one board storage are "two trees", so it goes to
  `transferTreeItemsWithResults` → `runTreeTransfer` (`tree-drop-actions.ts`) → `TreeTransfer` → `TransferRun`.
- `src/renderer/content/tree-providers/TransferRun.ts` uses `backingStoreKey` only to refuse a folder into itself.
  `copyNode` finds that the destination exists (it is the source), asks, writes the file onto itself, and
  `deleteMovedSources` then deletes it.
- A folder pasted into its own parent is the same case: every file is "overwritten", then the folder is deleted.
- A folder pasted onto itself or into itself is already refused (`treeTransferContainmentRefused`). No change.
- Also reachable by drag between two such trees (`drop-dispatch.ts` action `transfer`).

**Local files:** every `FileTreeProvider` has `backingStoreKey` `local-filesystem`. Paste in the Explorer goes through the OS
clipboard (`os-clipboard.ts` `pasteOsClipboardInto`), which calls `itemsToBring` (case-insensitive `isAlreadyInFolder`) and
is safe today, also with different roots. A local row drag is an OS drag and lands in `dropOsFilesInto`, also safe. Where the
OS drag is not available (`desktop.fileDragOut`), a drag between two local roots reaches `TransferRun`, which the new rule covers.

**How the destination is known:** `targetCapability.joinChild(folderPath, item.title)`, the same value `copyNode` computes.
**How paths are compared:** `treePathSemantics(provider).same` (`tree-provider-capabilities.ts`): local paths ignore case as
the platform does, board and other provider paths are exact. The capability has no compare of its own.

**The test in `drop-dispatch.ts` (~line 140)** is a different rule, "the target is the item or inside it", and is
`capability.isInside`, which `TransferRun` also uses; `path === targetPath ||` there is implied by it. Leave it.

## Implementation plan

- [x] 1. `src/renderer/content/tree-providers/tree-provider-capabilities.ts`: add the one owner of the rule
  (imports `ILink`, `ITreeProvider` are there already):

```ts
/** Copying or moving `item` into `folderPath` of `target` would write it onto itself: same storage, same path. */
export function isTransferOntoItself(source: ITreeProvider, item: ILink, target: ITreeProvider, folderPath: string): boolean {
    const from = treeTransferCapability(source);
    const to = treeTransferCapability(target);
    if (!from || !to || from.backingStoreKey !== to.backingStoreKey) return false;
    try {
        return treePathSemantics(target).same(from.pathForLink(item), to.joinChild(folderPath, item.title));
    } catch {
        return false; // an item or a name the provider refuses is reported by the transfer itself
    }
}
```

- [x] 2. `TransferRun.planItem`: first statement inside the `try`, before `sourceCapability.stat` (the defence for every
  caller of `TreeTransfer`):

```ts
if (isTransferOntoItself(this.source.provider, item, this.target.provider, this.target.folderPath)) {
    plan.result.status = "skipped";
    plan.result.failures.push(t("menus.itemsAlreadyInFolder", { count: 1 }));
    return;
}
```

  `plan.entry` stays unset, so `copyPlanned` and `deleteMovedSources` pass it over.

- [x] 3. `src/renderer/components/tree-provider/tree-drop-actions.ts`:
  - `itemsToBring` takes a predicate; keep its comment and message:

```ts
export function itemsToBring<T>(items: T[], isThere: (item: T) => boolean): T[] {
    const rest = items.filter((item) => !isThere(item));
    if (items.length && !rest.length) ui.notify(t("menus.itemsAlreadyInFolder", { count: items.length }), "info");
    return rest;
}
```

  - Update its callers: `copyLocalItemsInto` `(item) => isAlreadyInFolder(item.href, target.path)`; `dropOsFilesInto`
    `(item) => !!item.filePath && isAlreadyInFolder(item.filePath, targetDir)`; `os-clipboard.ts` `pasteOsClipboardInto`
    `(path) => isAlreadyInFolder(path, targetDir)` (import `isAlreadyInFolder` from `../../api/copy-files`).
  - `runTreeTransfer`, before the confirmation (so nothing is asked), then use `bring` instead of `items` in the count, the
    `TreeTransfer().transfer` source and the error result of the `catch`:

```ts
const bring = itemsToBring(items, (item) => isTransferOntoItself(sourceProvider, item, targetProvider, target.path));
if (items.length && !bring.length) return [];
```

  An empty result keeps a cut clipboard (`consumeBoardCut` needs one `moved` outcome per item) and skips the source refresh.

- [x] 4. `doc/tasks/backlog.md`: remove the row "Cut and paste of an item onto itself through two board trees deletes it".

## Concerns

- Trees with a different `config` count as different storage even when a board maps both to the same files. Persephone cannot
  know that; no change.
- A drag copy of a board item into its own folder (Ctrl) used to offer "Keep Both". It now says the item is already there, as
  local files do since EPIC-258. A "name - Copy" duplicate stays in the backlog.
- A cut and paste into the own folder **within one tree** stays silent (`moveTreeItemsWithResults` filters by `category`). It
  loses nothing; a message there would also appear on an accidental drop, so it is not added.
- Not covered: moving `x/a/a` up into `x`, where the destination contains the source (names repeated on two levels). It is a
  different rule; not part of this finding.

## Acceptance criteria

- Cut or copy of a board file or folder, pasted into its own folder through a tree with another root: no question, the
  "already in this folder" message, the file keeps its content, a cut clipboard stays.
- Other items of the same paste are still transferred.
- `npm run typecheck` and `npm run lint` pass.

## Tests (written, not run)

`integration-test/tests/boards/trees/transfer.test.mjs`: **"pasting an item onto itself through two trees keeps it"** — file cut,
file copy, folder cut over three board trees, then two Explorer trees with different roots. It answers any question as a user
would, then reads the storage. On the present code it fails at the first read (the file is gone). The Explorer part is a guard:
it passes today. The fixture service `integration-test/fixtures/boards/trees/tree-board/scripts/service.mjs` got a `read-file`
operation. The drag routes are not reached by the suite; `TransferRun` covers them.

## Files changed

| File | Change |
|---|---|
| `src/renderer/content/tree-providers/tree-provider-capabilities.ts` | `isTransferOntoItself` |
| `src/renderer/content/tree-providers/TransferRun.ts` | skip in `planItem` |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | `itemsToBring` predicate, filter in `runTreeTransfer` |
| `src/renderer/components/tree-provider/os-clipboard.ts` | `itemsToBring` call |
| `doc/tasks/backlog.md` | row removed |

**No change:** `tree-paste-actions.ts`, `drop-dispatch.ts`, `tree-clipboard.ts`, `FileTreeProvider.ts`, `ProxyTreeProvider.ts`,
`copy-files.ts`, i18n (the key `menus.itemsAlreadyInFolder` exists), guides.

## Results on the unfixed code (2026-12-23)

The test failed as expected: after the paste the file was gone.

## Results after the fix

Passed.
