# US-2350: One live-source module and one overwrite-clash prompt

**Epic:** [EPIC-239](../../epics/EPIC-239.md) (TREE-5 and TREE-11 of [area report 02](../../reviews/refactoring-2026-12/02-tree-providers.md); "Bugs found in passing" item 2) · **Guardrails:** 3, 4, 5, 7, 8
**Status:** Planned. The dashboard entry exists under EPIC-239 in `doc/active-work.md`.
**Builds on:** [US-2348](../US-2348-tree-action-policy/README.md) (`treeActionPolicy(provider)`; it re-routes the `sourceKind === "board"` checks in `tree-clipboard.ts`, `tree-paste-actions.ts`, `tree-download-actions.ts`) and [US-2349](../US-2349-tree-href-identity/README.md) (identity and join helpers; it leaves the three clash sets, `hrefCompareKey(l.title)`, to this task). Both land first. Search by symbol; line numbers drift.

## Goal

The freshness check that copy, paste and "Download to..." run against a live board tree (create the owned source, check it is snapshot-capable, re-list the parents, verify each item, for cut also verify deletability) has one owner, `tree-live-source.ts`. The batch "N items already exist here and will be overwritten" prompt has one owner, one function in `tree-drop-actions.ts`. Pure refactor: error texts, dialog texts, buttons, and when each dialog appears do not change (guardrail 8).

## Background (verified against the current code)

### TREE-5: the three live-source copies

All three live in `src/renderer/components/tree-provider/`. Compared step by step (paste = `verifyClipboardSource` in `tree-paste-actions.ts`; clipboard = `writeBoardTreeClipboard` in `tree-clipboard.ts`; download = `downloadBoardTreeItems` + `refreshSelectedLinks` in `tree-download-actions.ts`):

| Step | Clipboard (copy / cut) | Paste | Download |
|---|---|---|---|
| Entry gate on the source | `!sourceCapability \|\| sourceKind !== "board"` -> **throws** `menus.treeClipboardSourceUnavailable` | none | `sourceKind !== "board" \|\| !selectedItems.length` -> **silent return**; root in selection -> silent return |
| Other pre-checks | empty / root selection -> throws `menus.treeClipboardRootUnsupported`; `cut && (!writable \|\| !deleteItem)` on the **source** -> throws `menus.treeClipboardCutUnavailable`; then `nextGeneration()` + `replaceRecord()` | caller (`pasteTreeClipboardInto`) throws `dialogs.treeTransferLiveSourceUnavailable` if the record's provider has no capability, and asserts the target and the source capabilities | `pruneProviderItems` (may throw), then `sourceCapability.assertAvailable()` |
| Create the owned source | `sourceCapability.createClipboardSource?.()`; absent -> throws `menus.treeClipboardSourceUnavailable` | none (the clipboard record already holds the owned provider; the listing provider is the target when `sameTree`, else `record.provider`) | same call; absent -> throws `dialogs.treeTransferLiveSourceUnavailable` |
| Check the owned source is snapshot-capable | `treeTransferCapability(owned)` missing or `sourceKind !== "board"` -> **disposes owned**, throws `menus.treeClipboardSourceUnavailable` | the same check on the listing provider, at the start of `verifyClipboardSource`, throws `menus.treeClipboardSourceUnavailable` | `ownedCapability?.sourceKind !== "board"` -> throws `dialogs.treeTransferLiveSourceUnavailable` (**does not dispose** owned here; only the outer `finally` disposes `ownedSource`, which is already assigned, so it does) |
| `assertAvailable` | on the owned capability, inside the `try` whose `catch` disposes owned | on the listing provider's capability | on the owned capability right after the kind check; again after the folder picker and the re-list |
| Re-list parents | `[...new Set(items.map(i => i.category))]`, `owned.list(parent)` into a `Map` by href | same, on the listing provider | same, on `ownedSource` (`refreshSelectedLinks`), **after** the folder picker |
| Verify each item | by href, then `title`, `category`, `isDirectory`; fail -> `menus.treeClipboardItemUnavailable` with `{ name: item.title }`; returns the fresh links | identical comparison, same key | identical comparison; fail -> `dialogs.treeTransferLiveSourceUnavailable` (no name) |
| Cut verification | `assertAvailable()` again, then per item `pathForLink` -> `stat` -> `!stat.exists \|\| !deletionMode({ link, path, name: title, kind })` -> `menus.treeClipboardCutUnavailable` | no second `assertAvailable`; `!record.provider.writable \|\| !record.provider.deleteItem` is checked **between** listing and the stat loop (clipboard checks it before listing); same stat loop, same error | none (copy only) |
| Failure surface | thrown; `ProviderItemController.copyItemsToClipboard` catches and notifies (`errMessage`, fallback `treeClipboardCutUnavailable` or `failedPutManyOnClipboard`) | thrown; the caller's `try/finally` releases the lease, the paste entry point reports (`reportTreePasteFailure`) | whole body in `try`; `ui.notify(errMessage(error, dialogs.treeTransferFailed), "warning")` |
| Item to link | `selectedLink(item)` | n/a (already `ILink`) | `toLink(item)` |

`selectedLink` and `toLink` are byte-identical (title, href, category, `[...tags]`, isDirectory, size, mtime): one `toTreeLink`.

Differences that are real and stay (they are caller policy, not drift): who is allowed to proceed (gate and which message), which dialog family the user message belongs to, the extra source-side `writable && deleteItem` rule for cut, silent-return vs throw for the download gate, download's folder picker between "owned source ready" and "re-list".

Differences that the helper normalises, all harmless (listed so the implementer and reviewer know them):

1. Paste gains the second `assertAvailable()` before the cut stat loop (the clipboard already has it). One cheap availability re-check on a cut paste.
2. The paste cut precheck `!record.provider.writable || !record.provider.deleteItem` moves in front of the verification call (see Decision 4). If a selected item is missing **and** the source is read-only, the user now sees "cut unavailable" instead of "item no longer available". Both are warnings; the two failures must coexist to notice.
3. Download disposes the owned source when its snapshot check fails (the clipboard already did; the old download relied on the outer `finally`, which also runs). Net: no behaviour change; the helper is the one place that cleans up its own partial result.
4. The initial `assertAvailable()` of the verification on the listing provider in `verifyClipboardSource` is dropped: `pasteTreeClipboardInto` asserts `targetCapability` and `sourceCapability` immediately before, and the listing provider is one of them. Not a new window.

### TREE-11: the overwrite-clash prompt (four copies, not three)

Report line numbers are stale; symbols below. All use `hrefCompareKey` on **both** sides now. **BUG-12 verified fixed** (EPIC-233): `importFilesInto` has `existing = new Set(list.map(l => hrefCompareKey(l.title)))` and `existing.has(hrefCompareKey(i.name))`; no raw-name compare remains. All four copies: list the target folder, key titles with `hrefCompareKey`, filter the incoming names, if any clash then `ui.confirm(message, { title, buttons: [DialogButton.overwrite, DialogButton.cancel] })`, proceed only on `DialogButton.overwrite`.

| Copy | File : function | Names that are checked | Message key | Title key | When it appears | On cancel |
|---|---|---|---|---|---|---|
| 1 | `tree-drop-actions.ts` : `moveFilesInto` | `moving.map(i => i.title)` (after the no-op and into-itself filters) | `menus.overwriteItems` | `menus.overwrite` | **After** the Move confirm (`menus.move`), before the progress overlay | `return false` (nothing moved, caller skips refresh) |
| 2 | `tree-drop-actions.ts` : `importFilesInto` | `items.map(i => i.name)` | `menus.overwriteFiles` | `menus.overwriteFilesTitle` | Only `if (provider.rename)` (catalog providers dedupe inside `importFiles`; no prompt for them), before `provider.importFiles` | `return false` |
| 3 | `tree-drop-actions.ts` : `dropOsFilesInto` | `items.map(i => i.name)` (real-file drops only; byte-only drops go to `importFilesInto`, copy 2) | `menus.overwriteFiles` | `menus.overwriteFilesTitle` | **After** the Move/Copy/Cancel dialog (`menus.moveOrCopy`), before the progress overlay | `return false` |
| 4 | `os-clipboard.ts` : `pasteOsClipboardInto` | `clip.paths.map(fpBasename)` | `menus.overwriteItems` | `menus.overwrite` | After the no-files notice, before the progress overlay | `return false` |

So there are exactly two text pairs: "items" (copies 1 and 4: `overwriteItems` + `overwrite`) and "files" (copies 2 and 3: `overwriteFiles` + `overwriteFilesTitle`). Catalog check: `overwriteItems`, `overwriteFiles`, `overwriteFilesTitle` and `overwrite` exist in `src/shared/i18n/en/menus.ts` / the common button set; none is added, changed or removed.

The per-item `TreeTransferConflictDialog` model (`TreeTransfer.ts` conflict step, overwrite / keep both / skip / apply to all) is a different user model for board and cross-tree transfers (`content-pipeline.md` keeps local fast paths on purpose). Not touched.

## Design

### TREE-5: `tree-live-source.ts`

New file `src/renderer/components/tree-provider/tree-live-source.ts`. Imports only `content/tree-providers/tree-provider-capabilities` (`treeTransferCapability`, `treeActionPolicy`, `TreeTransferCapability`), the shared `t`, and the `io.tree` types: allowed by the eslint zones (`components` may import `content` and `shared`), no `await import()`, no cycle (it imports nothing from `tree-*-actions` / `tree-clipboard`). `components` is a strict-null folder: no `!`.

```ts
import type { ILink, ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { t } from "../../../shared/i18n/t";
import {
    treeActionPolicy, treeTransferCapability, type TreeTransferCapability,
} from "../../content/tree-providers/tree-provider-capabilities";

/** An owned, page-independent source plus its transfer capability. */
export interface OwnedTreeSource { source: ITreeProvider; capability: TreeTransferCapability; }

/** Message keys a caller may choose for "no usable owned source" (each entry point keeps its own wording). */
export type LiveSourceUnavailableKey =
    | "menus.treeClipboardSourceUnavailable"
    | "dialogs.treeTransferLiveSourceUnavailable";

export function toTreeLink(item: ITreeProviderItem): ILink { ... }   // today's selectedLink / toLink

/** Create the owned clipboard source of `provider`, check it is a snapshot-capable source and assert it is
 *  available. A source that fails any step is disposed here. */
export async function openOwnedTreeSource(
    provider: ITreeProvider,
    unavailableKey: LiveSourceUnavailableKey,
): Promise<OwnedTreeSource> {
    const owned = treeTransferCapability(provider)?.createClipboardSource?.();
    if (!owned) throw new Error(t(unavailableKey));
    const capability = treeTransferCapability(owned);
    if (!capability || treeActionPolicy(owned).clipboard !== "snapshot") {
        owned.dispose?.();
        throw new Error(t(unavailableKey));
    }
    try {
        await capability.assertAvailable();
    } catch (error: unknown) {
        owned.dispose?.();
        throw error;
    }
    return { source: owned, capability };
}

export interface LiveSelectionOptions {
    cut: boolean;
    /** Error text for an item that is gone or changed (each entry point keeps its own wording). */
    missingMessage: (name: string) => string;
}

/** Re-list the parents of `items` on `provider` and return the fresh link of each item; with `cut`, also check
 *  every item exists and has a deletion mode. Throws on the first failure. */
export async function verifyLiveSelection(
    provider: ITreeProvider,
    items: ILink[],
    options: LiveSelectionOptions,
): Promise<ILink[]> { ... }
```

`verifyLiveSelection` body: `capability = treeTransferCapability(provider)`; absent or `treeActionPolicy(provider).clipboard !== "snapshot"` -> `throw new Error(t("menus.treeClipboardSourceUnavailable"))` (this is exactly paste's first line; unreachable from clipboard and download, whose owned source already passed `openOwnedTreeSource`); then the listing/verify block moved verbatim (Map by href, compare `title`, `category`, `isDirectory`, `throw new Error(options.missingMessage(item.title))`); then, if `options.cut`: `await capability.assertAvailable();` and the `pathForLink` -> `stat` -> `deletionMode` loop with `t("menus.treeClipboardCutUnavailable")`.

Key type: `t` is typed by catalog key; `LiveSourceUnavailableKey` is a literal union of two existing keys, so `t(unavailableKey)` type-checks without a cast (if `t`'s parameter type rejects a union, use `Parameters<typeof t>[0]` instead; do not add casts).

### The callers after

`tree-clipboard.ts` (`writeBoardTreeClipboard`; the clipboard record, generations, `writeQueue`, leases and `readTreeClipboard` and friends are **not** touched; `selectedLink` is deleted):

```ts
// before
const items = selected.map(selectedLink);
const text = items.map((item) => item.href).join("\n");
const owned = sourceCapability.createClipboardSource?.();
if (!owned) throw new Error(t("menus.treeClipboardSourceUnavailable"));
const ownedCapability = treeTransferCapability(owned);
if (!ownedCapability || ownedCapability.sourceKind !== "board") { owned.dispose?.(); throw ...; }
try {
    await ownedCapability.assertAvailable();
    ...parents, listed, verified...
    if (cut) { await ownedCapability.assertAvailable(); ...stat loop... }
    const candidate = { ..., items: verified, provider: owned, ... };

// after
const items = selected.map(toTreeLink);
const text = items.map((item) => item.href).join("\n");
const { source: owned } = await openOwnedTreeSource(source, "menus.treeClipboardSourceUnavailable");
try {
    const verified = await verifyLiveSelection(owned, items, {
        cut,
        missingMessage: (name) => t("menus.treeClipboardItemUnavailable", { name }),
    });
    const candidate = { ..., items: verified, provider: owned, ... };
```

The earlier checks in the function stay in the same order (source snapshot-capability via the policy as US-2348 left it, root/empty selection, `cut` writable/deleteItem), then `nextGeneration()` / `replaceRecord()`, then the code above. The `catch` that disposes `owned` stays for everything after `openOwnedTreeSource` (a failure inside it disposes by itself).

`tree-paste-actions.ts`: `verifyClipboardSource` becomes a thin wrapper that keeps only the paste-specific cut precheck:

```ts
async function verifyClipboardSource(record: TreeClipboardRecord, provider = record.provider): Promise<ILink[]> {
    if (record.cut && (!record.provider.writable || !record.provider.deleteItem)) {
        throw new Error(t("menus.treeClipboardCutUnavailable"));
    }
    return verifyLiveSelection(provider, record.items, {
        cut: record.cut,
        missingMessage: (name) => t("menus.treeClipboardItemUnavailable", { name }),
    });
}
```

(Keep the wrapper rather than inlining: it has one call site, but the cut precheck is a paste rule and the name documents the step. It may be inlined at the call site if the implementer prefers; either is fine, not both.)

`tree-download-actions.ts`:

```ts
// before: toLink, refreshSelectedLinks, manual create/check/assert
const pruned = pruneProviderItems(sourceProvider, selectedItems.map(toLink));
await sourceCapability.assertAvailable();
ownedSource = sourceCapability.createClipboardSource?.();
if (!ownedSource) throw new Error(t("dialogs.treeTransferLiveSourceUnavailable"));
const ownedCapability = treeTransferCapability(ownedSource);
if (ownedCapability?.sourceKind !== "board") { throw ... }
await ownedCapability.assertAvailable();
...picker...
const currentItems = await refreshSelectedLinks(ownedSource, pruned);
await ownedCapability.assertAvailable();

// after
const pruned = pruneProviderItems(sourceProvider, selectedItems.map(toTreeLink));
await sourceCapability.assertAvailable();
const owned = await openOwnedTreeSource(sourceProvider, "dialogs.treeTransferLiveSourceUnavailable");
ownedSource = owned.source;
...picker...
const currentItems = await verifyLiveSelection(ownedSource, pruned, {
    cut: false,
    missingMessage: () => t("dialogs.treeTransferLiveSourceUnavailable"),
});
await owned.capability.assertAvailable();
```

The entry gate (`!policy.canDownload || !selectedItems.length` after US-2348), the root check, the picker and the `finally` stay as they are. `sourceCapability` is still needed for the first `assertAvailable()`; the imports of `treeTransferCapability` stay only if still used (re-check unused imports: `sameHref`, `ILink`, `treeTransferCapability`).

### TREE-11: one clash function

In `tree-drop-actions.ts` (the file's own `hrefCompareKey` import stays; `ui`, `DialogButton`, `t` are already imported):

```ts
/** Batch "overwrite N existing items?" prompt for local-style operations. Lists `targetPath`, compares names with
 *  `hrefCompareKey` (case-insensitive on Windows, so `readme.md` clashes with `README.md`), and asks once.
 *  `wording` picks the existing text pair: "items" = menus.overwriteItems / menus.overwrite,
 *  "files" = menus.overwriteFiles / menus.overwriteFilesTitle. Returns false only when the user cancels;
 *  true when nothing clashes. Per-item conflict handling (overwrite / keep both / skip) stays in TreeTransfer. */
export async function confirmOverwriteClashes(
    provider: ITreeProvider,
    targetPath: string,
    names: string[],
    wording: "items" | "files",
): Promise<boolean> {
    const existing = new Set((await provider.list(targetPath)).map((l) => hrefCompareKey(l.title)));
    const clashing = names.filter((name) => existing.has(hrefCompareKey(name)));
    if (!clashing.length) return true;
    const values = { count: clashing.length, names: clashing.join(", ") } as never;
    const bt = await ui.confirm(
        wording === "files" ? t("menus.overwriteFiles", values) : t("menus.overwriteItems", values),
        {
            title: wording === "files" ? t("menus.overwriteFilesTitle") : t("menus.overwrite"),
            buttons: [DialogButton.overwrite, DialogButton.cancel],
        },
    );
    return bt === DialogButton.overwrite;
}
```

`wording: "items" | "files"` is chosen over passing `titleKey`/`messageKey` strings (Decision 2). The `as never` cast is the existing pattern for plural placeholders in this file.

Callers after:

```ts
// moveFilesInto (after the Move confirm; list still happens after it)
if (!await confirmOverwriteClashes(provider, targetPath, moving.map((i) => i.title), "items")) return false;

// importFilesInto
if (provider.rename
    && !await confirmOverwriteClashes(provider, targetCategory, items.map((i) => i.name), "files")) return false;

// dropOsFilesInto (after the Move/Copy dialog)
if (!await confirmOverwriteClashes(provider, targetDir, items.map((i) => i.name), "files")) return false;

// os-clipboard.ts pasteOsClipboardInto
if (!await confirmOverwriteClashes(provider, targetDir, clip.paths.map((p) => fpBasename(p)), "items")) return false;
```

`os-clipboard.ts` imports `confirmOverwriteClashes` from `./tree-drop-actions` and drops its `hrefCompareKey` and `DialogButton` imports (check `DialogButton` has no other use in the file: it has none). No cycle: `tree-drop-actions.ts` does not import `os-clipboard.ts` (its imports: `plural-actions`, `tree-provider-path`, `tree-drop-os-source`, `TreeTransfer`, dialogs); `plural-actions.ts` does not import `os-clipboard.ts` either (verified by grep: only `provider-item-controller.ts` and `tree-paste-actions.ts` import it).

Guardrail 3: `tree-drop-actions.ts` is 568 lines; four ~10-line blocks (three here) become one-liners and one ~20-line function is added: net about -15. `os-clipboard.ts` shrinks (108 -> about 98). Re-count with `wc -l` before finishing; the file must end below 568 (US-2348/2349 shrink it further, so count against the file as it is when this task starts).

## Implementation plan

- [ ] 1. Re-read `tree-clipboard.ts`, `tree-paste-actions.ts`, `tree-download-actions.ts`, `tree-drop-actions.ts`, `os-clipboard.ts` as left by US-2348 and US-2349 (policy calls replace `sourceKind`; `isLocalFileProvider` is gone). Record `wc -l` of `tree-drop-actions.ts` first.
- [ ] 2. Create `src/renderer/components/tree-provider/tree-live-source.ts` (`toTreeLink`, `openOwnedTreeSource`, `verifyLiveSelection`, the two exported types) as in Design. The owned-source snapshot check uses `treeActionPolicy(owned).clipboard !== "snapshot"` (for the download path this equals `!canDownload` of the owned provider: both mean "has `createClipboardSource`"; one rule here, no second spelling).
- [ ] 3. `tree-clipboard.ts`: delete `selectedLink`; route `writeBoardTreeClipboard` through the three helpers; drop the now-unused import of `ILink`'s link-building code only if unused (the `ILink` type is still used by the record). Keep record/generation/lease code byte for byte. `treeTransferCapability` stays imported (source capability for `sourceIdentity`).
- [ ] 4. `tree-paste-actions.ts`: replace the body of `verifyClipboardSource` as in Design; remove unused imports (`ILink` stays: return type).
- [ ] 5. `tree-download-actions.ts`: delete `toLink` and `refreshSelectedLinks`; call `toTreeLink`, `openOwnedTreeSource`, `verifyLiveSelection`; remove unused imports.
- [ ] 6. `tree-drop-actions.ts`: add `confirmOverwriteClashes`; replace the three blocks (also delete the comment "Overwrite-collision confirm (same wording/pattern as importFilesInto / dropOsFilesInto)" and the long comment above the `provider.rename` branch only if it duplicates the new doc; keep the sentence explaining why catalog providers skip the prompt, next to the `provider.rename` guard).
- [ ] 7. `os-clipboard.ts`: replace the block; update imports.
- [ ] 8. Greps that must hold: `grep -rn "hrefCompareKey" src/renderer/components/tree-provider` shows `href-utils.ts`, `plural-actions.ts` (path-prefix prune, not a clash set) and `tree-drop-actions.ts` (inside `confirmOverwriteClashes` only); `grep -rn "overwriteItems\|overwriteFiles" src/renderer` shows only `confirmOverwriteClashes`; `grep -rn "treeClipboardItemUnavailable" src/renderer` shows the two callers' `missingMessage` lambdas; `grep -rn "listed.get(item.href)\|refreshSelectedLinks\|selectedLink\|function toLink" src/renderer/components/tree-provider` shows only `tree-live-source.ts`.
- [ ] 9. `npm run typecheck` (strict folder `components`: no `!`), `npm run lint` (zones green, no new exception). No unit tests (project rule).

## Concerns (resolved)

1. **Do the three copies merge their messages?** No. `missingMessage` is a callback and `openOwnedTreeSource` takes the key, so `treeClipboardItemUnavailable` (menus, with name) and `treeTransferLiveSourceUnavailable` (dialogs, no name) stay per entry point. The cut-unavailable text is the same in clipboard and paste, so it lives in the helper.
2. **Why `wording: "items" | "files"` and not `titleKey` / `messageKey`?** There are exactly two existing text pairs and each pair always travels together (message + title). Two free keys would let a caller pair `overwriteFiles` with `overwrite`, a mix that exists nowhere today, and the typed catalog keys would need casts. A two-value discriminator keeps the texts exactly as they are. The two pairs stay different on purpose (a drop of files says "files", the move/paste of tree items says "items"); unifying the wording is a product decision (catalog change, translation task), not this refactor.
3. **Where does the clash function live?** `tree-drop-actions.ts`, as the report and epic say; `os-clipboard.ts` imports it (verified no cycle). A new module was considered and rejected: the function is a drop-shaped helper beside its three callers, and a one-function module would be a wrapper whose only job is avoiding an import.
4. **Paste's cut precheck stays a paste rule, placed before verification.** Moving it into the helper would need an option (`requireWritableSource`) that the clipboard also has (it checks the source, not the owned clone, before creating anything) and the download never uses. Keeping it at the callers is simpler; the only effect is error precedence when two failures coexist (Background, difference 2).
5. **Helper does not assert availability at the start.** `pasteTreeClipboardInto` has just asserted both capabilities; `openOwnedTreeSource` asserts the owned source; asserting again at the top of `verifyLiveSelection` would add a redundant service round trip on every copy. The cut branch re-asserts, as the clipboard does today (then also in paste).
6. **Disposal contract.** `openOwnedTreeSource` disposes the source on any failure it detects; after success the caller owns disposal (clipboard: the `catch` and the record; download: its `finally`). `verifyLiveSelection` never disposes: the paste provider is the clipboard record's, which the lease owns.
7. **Case-only clash.** `hrefCompareKey` lower-cases and equates `\` and `/` on Windows only, so `readme.md` onto a folder holding `README.md` prompts on Windows and does not on Linux/macOS (case-sensitive file systems). This is the existing behaviour of all four copies; the refactor must not change it.
8. **`importFilesInto` guard.** The `provider.rename` condition stays at its call site: it decides whether the prompt applies to the provider kind (catalog providers dedupe by href), not how the prompt works.
9. **Catalog and translations.** No catalog message is added, changed or removed, so the translation rule does not apply. **No `window.persephone` change**, no `BOARD_BRIDGE_VERSION` bump. ai-vision text and `data-name`s are untouched (dialogs keep text and buttons; `DialogButton.overwrite` stays).
10. **Docs.** `/document` at epic completion adds `tree-live-source.ts` to `doc/architecture/key-files.md` and notes `confirmOverwriteClashes` next to `tree-drop-actions.ts`.

## Acceptance criteria

- [ ] `tree-live-source.ts` exists and exports `toTreeLink`, `openOwnedTreeSource`, `verifyLiveSelection`; copy, paste and Download to... use them; no second copy of the parent re-list / item comparison / cut stat loop / owned-source creation remains in `components/tree-provider`.
- [ ] Every user-visible message is unchanged: copy and cut failures show `treeClipboardSourceUnavailable`, `treeClipboardItemUnavailable` (with the item name) or `treeClipboardCutUnavailable` as before; Download failures show `treeTransferLiveSourceUnavailable` / `treeTransferFailed` as before.
- [ ] `confirmOverwriteClashes` is the only place that lists a target to find clashing names and shows the overwrite prompt; all four callers (`moveFilesInto`, `importFilesInto`, `dropOsFilesInto`, `pasteOsClipboardInto`) use it with unchanged texts, buttons, timing (after the Move / Move-or-Copy dialog for copies 1 and 3) and cancel result (`false`).
- [ ] `TreeTransferConflictDialog` and `TreeTransfer.ts` are untouched.
- [ ] `tree-drop-actions.ts` has fewer lines than it had when this task started (and than 568).
- [ ] `npm run typecheck` and `npm run lint` pass; no new eslint zone or exception; no `!`.

## Tests and live checks

UI tests that exercise these paths (run with `npm run test:ui -- --area <area>`; see `.claude/skills/ui-tests/SKILL.md`):

- `integration-test/tests/boards/trees/transfer.test.mjs`: board copy / cut / paste within and between trees (`verifyLiveSelection` incl. cut stat loop), the per-item conflict tests (`transfer conflict supports overwrite/skip/keep-both`, `apply to all ...`; these use the per-item dialog and are **not** the batch prompt), `read-only trees offer Copy and Download to... but no write actions`, `board item menus expose Download to...`.
- `integration-test/tests/boards/trees/mutations-and-provider.test.mjs`, `bridge-and-ownership.test.mjs`: owned-source availability and trust/revoke paths that `assertAvailable` serves.
- `integration-test/tests/sidebar/explorer/explorer.test.mjs`: `Explorer copies and moves fixture entries with the OS file clipboard` (`pasteOsClipboardInto`, no-clash path), the drag test (`dragging an Explorer file row fails safely ...`).
- `integration-test/tests/editors/folder/folder-view.test.mjs`: folder page OS-clipboard copy/move, drop paths.

Gap to state plainly: no existing test triggers the **batch** overwrite prompt (`menus.overwriteItems` / `overwriteFiles`) and none drives a Download to... or a cut with a vanished item. The owner checks them live (the implementer does not add tests; project rule).

Live checks (owner, Windows; one at a time, Persephone dev build):

1. Board copy, cut and paste between two board trees: items arrive; cut removes the source; the clipboard is emptied after a full move.
2. Board copy / cut and paste into a local folder (cross-tree transfer): per-item conflict dialog still appears on a name clash.
3. Copy a board item, delete it in the board (or from another tab), then paste: "The copied item is no longer available: <name>". Cut variant on a read-only board: "cut unavailable" text as before.
4. Download to... on a board file and a board folder: picker, then files appear; revoke or reload the board between choosing the folder and finishing (or delete the item first): the live-source warning toast, no crash.
5. Local Explorer: drag a file onto a folder that holds a file of the same name: Move confirm, then "Overwrite items?" prompt (`overwrite` title) with the name list; Cancel leaves both files untouched; Overwrite replaces.
6. Case-only clash on Windows: folder holds `README.md`, drag `readme.md` from another folder: the overwrite prompt appears. Same with a byte-only drop (a Mneme document dragged onto the folder): the "Overwrite files?" prompt appears (this is the BUG-12 case, already fixed by EPIC-233).
7. Drag a real file from Windows Explorer onto an Explorer folder with a clash: Move / Copy dialog first, then "Overwrite files?" (`overwriteFilesTitle`); Cancel does nothing.
8. OS clipboard paste with a clash: copy `a.txt` in Windows Explorer, paste into an Explorer folder already holding `A.TXT`: "Overwrite items?" prompt; Cancel does nothing; Overwrite replaces; a cut paste with a clash and Cancel leaves the source in place.
9. A catalog (link collection) tree: drop files into it: no overwrite prompt (the `provider.rename` guard), import runs.

## Files with no changes

- `src/renderer/content/tree-providers/TreeTransfer.ts`, `src/renderer/api/dialogs/TreeTransferConflictDialog.ts` (per-item conflict model)
- `src/renderer/content/tree-providers/tree-provider-capabilities.ts` (policy from US-2348; no new member), `ProxyTreeProvider.ts`, `FileTreeProvider.ts`
- `src/renderer/components/tree-provider/plural-actions.ts` (`pruneProviderItems` and `pruneNestedItems` use `hrefCompareKey` as a path-prefix rule, not a clash set), `provider-item-controller.ts` (`copyItemsToClipboard` catch and its cut precheck stay), `item-menus.ts`, `href-utils.ts`
- `src/renderer/components/tree-provider/tree-clipboard.ts` record logic (`readTreeClipboard`, `consumeBoardCut`, `assertBoardClipboardCurrent`, `writeLocalTreeClipboard`, generation, lease)
- `src/shared/i18n/en/*`, `assets/languages/*`, `assets/guides/*`, `src/shared/board-bridge-version.ts`, `eslint.config.mjs`, `scripts/typecheck-strict.mjs`

## Files Changed

| File | Change |
|---|---|
| `src/renderer/components/tree-provider/tree-live-source.ts` | new: `toTreeLink`, `openOwnedTreeSource`, `verifyLiveSelection` |
| `src/renderer/components/tree-provider/tree-clipboard.ts` | `writeBoardTreeClipboard` uses the helpers; `selectedLink` deleted |
| `src/renderer/components/tree-provider/tree-paste-actions.ts` | `verifyClipboardSource` shrinks to the cut precheck plus `verifyLiveSelection` |
| `src/renderer/components/tree-provider/tree-download-actions.ts` | `toLink`, `refreshSelectedLinks` deleted; helpers used |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | add `confirmOverwriteClashes`; three copies replaced; net fewer lines |
| `src/renderer/components/tree-provider/os-clipboard.ts` | fourth copy replaced; `hrefCompareKey` and `DialogButton` imports dropped |
| `doc/active-work.md`, `doc/epics/EPIC-239.md` | status when work starts and completes (entry and epic row already link this task) |
