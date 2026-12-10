# US-2341: Installed-entry rules, Git error messages and translated renderer errors

**Epic:** [EPIC-238](../../epics/EPIC-238.md) (catalog source owner). **Findings:** CAT-7 and the renderer half of CAT-6
in [01-board-catalogs.md](../../reviews/refactoring-2026-12/01-board-catalogs.md). **Guardrail:** 8 in §6 of the
[review](../../reviews/refactoring-review-2026-12.md) (a rule used twice gets a name).
**Runs after** US-2340 (adds `boardGitCatalog.owningSourceKey/isSourceEnabled`, removes inline
`listBoardCatalogSources` calls in the same files). Every edit below is anchored by symbol, not line number, so it applies
on top of US-2340. **Before** US-2343.

## Goal

Give "is the registry entry still the one I read", "the Git checkout fields of an entry", "refresh after an installed board
changed" and "checkout/publish error code to message" one named owner each, and make renderer Git flows throw translated
messages.

## Background

### 1. Comparators (verified field sets)

All compare `id`, `BoardRoot.from(left.root).equals(right.root)`, `version`, `source`, `commit`, `treeHash`, `branch`;
none compares `lastNotifiedVersion`. They differ here:

| Comparator | `tag` | `installedAt` | Notes |
|---|---|---|---|
| `sameEntry` (`board-git-install.ts`, exported as `sameInstalledGitEntry`) | yes | no | `!left` is false |
| `samePublishEntry` (`board-git-publish.ts`) | **no** | no | its one caller builds `expected` with `installedAt: current.installedAt` |
| `sameInstalledBoardEntry` (`board-install-registry.ts`, "strict") | yes | **yes** | |
| `sameZipEntry` (`board-git-adoption.ts`) | `!current.tag` | no | `current` must have no `source/tag/branch/commit/treeHash` (falsy checks), compared with the ZIP `candidate` |
| `sameAdoptedEntry` (`board-git-adoption.ts`) | yes | no | **dead**: only caller is `if (sameAdoptedEntry(...)) continue; continue;` |

New signature, derived from the table:

```ts
export interface SameInstalledEntryOptions { ignoreInstalledAt?: boolean; ignoreTag?: boolean }
export function sameInstalledBoardEntry(left, right, options?: SameInstalledEntryOptions): boolean
```

No option = today's strict check. Call-site map (no check gets weaker or stricter):

| Call site | Today | After |
|---|---|---|
| `board-install-registry.ts` `recordUpdate` guard | strict | unchanged (strict) |
| `board-install.ts` `installVersion` (`Installed board changed during update`) | strict | unchanged |
| `board-lifecycle.ts` `installVersion`, `switchGitBoard` (the `sameInstalledBoardEntry(..., installed/entry)` re-checks after `release`) | strict | unchanged |
| `board-lifecycle.ts`: `delete`, `rename`, `switchGitBoard` (first and in-`try` checks), `discardGitBoardChanges` (both) | `sameInstalledGitEntry` | `sameInstalledBoardEntry(a, b, { ignoreInstalledAt: true })` |
| `board-git-install.ts` `reconcileGitBoard` | `sameEntry` | same, `{ ignoreInstalledAt: true }` |
| `BoardSourceModel.ts` (three `sameInstalledGitEntry` calls: registry subscription, `refreshStatus`, `switchTo`) | `sameInstalledGitEntry` | `{ ignoreInstalledAt: true }` |
| `board-git-publish.ts` `recordUpdatedGitBoard` | `sameInstalledGitEntry` | `{ ignoreInstalledAt: true }` |
| `board-git-publish.ts` `publishLocalGitBoard` (`samePublishEntry`) | no tag, no installedAt | `{ ignoreInstalledAt: true, ignoreTag: true }` (`expected.installedAt` stays; the option makes it irrelevant) |
| `board-git-adoption.ts` `sameZipEntry` | ZIP-shape check | `{ ignoreInstalledAt: true }` with `candidate` as `expected` |

`sameZipEntry` is the one non-identical mapping. `candidate` comes from `listInstalled().filter(entry => !entry.source ...)`,
and the registry validator (`isValidEntry`) rejects any entry with `tag/commit/treeHash/branch` but no valid `source`, so a
ZIP candidate has all five fields `undefined`. Then `===` against `candidate` equals the old `!current.x` checks, except
`current.tag === ""` style empty strings, which the validator also rejects. Equivalent for every reachable input.

### 2. Required Git fields

- `requireGitString` (`board-git-install.ts`, translated `board.gitMetadataInvalid`) is used on entry fields in
  `reconcileGitBoard` (3), `switchGitBoardFiles` (3), `board-lifecycle.ts discardGitBoardChanges` (3),
  `BoardSourceModel.readStatus` (3), and on **non-entry** values in `reconcileGitBoard`: `status.commit`, `status.treeHash`,
  `manifest.version`.
- `requireGitEntryField` (`board-git-publish.ts`, English "The selected board has incomplete Git metadata; reconcile it
  before continuing.") in `pushInstalledGitBoard`, `releaseInstalledGitBoard` (3 each).
- Inline `!entry?.source || !entry.commit || !entry.treeHash` with English "Git source metadata is incomplete." in
  `BoardPublishModel.listPushFiles`, `submit`, `loadPushFiles`.

### 3. The refresh triad (`invalidateBoardDisplayText(root)` + `boardRegistry.reload()` + `customEditorRegistry.refresh()`)

| Copy | Skips |
|---|---|
| `board-git-install.ts` `installGitBoardRelease` | nothing (called by `board-install.ts downloadBoard`, `boards.ts` `installBoard` at the `installGitBoardRelease` call, `board-published-install.ts`) |
| `board-git-publish.ts` `publishLocalGitBoard`, `recordUpdatedGitBoard` | nothing (each after `boardGitCatalog.sync()`) |
| `board-install.ts` `downloadBoard` Git branch | display-text invalidation; and it is a pure duplicate, `installGitBoardRelease` just ran the full triad |
| `board-install.ts` `installVersion` (ZIP swap) | nothing |
| `board-lifecycle.ts` private `refreshAfterGitChange` | **adds** `boardInstallRegistry.load()` first (this body becomes the shared function) |

Not copies (leave): `BoardInfoEditorModel.ts` (`customEditorRegistry.refresh()` alone, with its own staleness guard),
`custom-editor-registry.ts:invalidateBoardDisplayText()` (all roots), `BoardEditorModel`, `request-board-trust.ts`
(`reload` only), the three `invalidateBoardDisplayText(root)`-only calls in `board-lifecycle.ts` (`unregister`, `delete`,
`rename` follow a trust/remove, not an install change). The ZIP **fresh-install** path in `downloadBoard` (the
`boardInstallRegistry.record` at the end) runs no triad today; its callers refresh. Out of scope, unchanged.

Safety of the one added step: `boardInstallRegistry.load()` re-reads `installedBoards.json`, prunes entries whose folder has
no manifest, and updates state only when the serialised entries differ. In `installGitBoardRelease`,
`publishLocalGitBoard` and `recordUpdatedGitBoard` the entry was persisted a moment earlier and the folder exists, so the
read is a no-op (no state event). `invalidateBoardDisplayText(root)` only drops a cache and publishes `invalidate`; adding
it to the `downloadBoard` copy is moot because that copy is removed.

**Import direction (decision: a new leaf module, no new cycle).** The step lives in
`src/renderer/api/boards/installed-board-refresh.ts` exporting `afterInstalledBoardChanged(root)`; `board-lifecycle.ts`,
`board-git-install.ts`, `board-git-publish.ts` and `board-install.ts` import it from there. Putting it on `boardLifecycle`
would add `board-git-install.ts` -> `board-lifecycle.ts`, closing a cycle (lifecycle imports `reconcileGitBoard` and
`switchGitBoardFiles`), which guardrail 5 forbids. Verified by grep of `src/renderer/api/boards/`: the new module imports
only `board-display-text.ts`, `board-install-registry.ts`, `board-registry.ts` and `custom-editor-registry.ts`. None of the
four imports `board-lifecycle`, `board-git-install`, `board-git-publish`, `board-install` or `board-git-adoption`
(`board-display-text` -> `board-manifest-io`, `board-i18n`, type-only `custom-editor-registry`; `board-install-registry` ->
`board-manifest-io` and shared/ipc; `board-registry` -> `board-manifest-io`; `custom-editor-registry` -> `board-registry`,
`board-install-registry`, `board-display-text`, `board-git-catalog` (-> `board-git-adoption` -> `board-install-registry`),
`board-link-handler-registry`, `board-file-masks`, `board-manifest-io`, `editor-catalog`, `board-provider-factory`; the last
two import nothing from `boards/`). So the new module is a leaf below all four callers: no new edge can close a cycle.
The existing `board-install.ts` <-> `board-lifecycle.ts` cycle is untouched.

### 4. Error chains (verified)

Checkout code chain in `board-lifecycle.ts notifyGitError`, `BoardInfoInstallModel.ts` (`downloadBoard` catch),
`BoardSourceModel.ts reportError`: all three map `BOARD_LOCAL_CHANGES` -> `board.gitTrackedChanges`,
`BOARD_INCOMPATIBLE` -> `board.gitIncompatibleTarget`, `BOARD_TARGET_MOVED` -> `board.gitTargetMoved`. They differ only in
the **fallback**:

- lifecycle: `ui.notify(t("api.boardInstallFailed", { error: errMessage(error) }), "error")`, and the three known codes are
  notified with level `"warning"`;
- install model: `errMessage(error, t("board.downloadFailed"))`;
- source model: `errMessage(error, t("board.sourceActionFailed"))`.

Publish chain in `BoardPublishModel.submit`: `BOARD_ID_TAKEN` -> `board.publishBoardIdTaken`, `BOARD_PUBLISH_CONFLICT` ->
`board.publishConflictError`, `BOARD_PUSH_REJECTED` -> `board.publishPushRejected`, `BOARD_PUSH_REFUSED` ->
`board.publishPushRefused`, `BOARD_GIT_IDENTITY_MISSING` -> `board.publishIdentityMissing`; fallback
`errMessage(error, t("board.publishActionFailed"))`; plus `s.identityRequired = code === BOARD_GIT_IDENTITY_MISSING`.

The eight codes are distinct strings and the checkout flows (switch/install/discard in main `board-checkout`) never raise
publish codes, so one table is safe: a checkout caller gets the same text for the same code as before.

## Implementation plan

### Step 1. `board-install-registry.ts` (owner of the comparator and the checkout fields)

- [x] Replace the exported `sameInstalledBoardEntry` (end of file) and add the type and helper. Add
  `import { t } from "../../../shared/i18n/t";`.

```ts
// Before
export function sameInstalledBoardEntry(left: InstalledBoardEntry | undefined, right: InstalledBoardEntry): boolean {
    if (!left) return false;
    return left.id === right.id && BoardRoot.from(left.root).equals(right.root)
        && left.version === right.version && left.installedAt === right.installedAt
        && left.source === right.source && left.tag === right.tag && left.branch === right.branch
        && left.commit === right.commit && left.treeHash === right.treeHash;
}
// After
export interface SameInstalledEntryOptions {
    /** Skip `installedAt` (compare "the same install", not "the same write"). */
    ignoreInstalledAt?: boolean;
    /** Skip `tag` (publish records a branch checkout, never a tag). */
    ignoreTag?: boolean;
}

/** Optimistic-concurrency check: is the registry entry still the one the caller read? No options = strict. */
export function sameInstalledBoardEntry(left: InstalledBoardEntry | undefined, right: InstalledBoardEntry,
    options: SameInstalledEntryOptions = {}): boolean {
    if (!left) return false;
    return left.id === right.id && BoardRoot.from(left.root).equals(right.root)
        && left.version === right.version
        && (options.ignoreInstalledAt || left.installedAt === right.installedAt)
        && left.source === right.source && (options.ignoreTag || left.tag === right.tag)
        && left.branch === right.branch && left.commit === right.commit && left.treeHash === right.treeHash;
}

export interface GitCheckoutFields { source: string; commit: string; treeHash: string }

/** The Git identity of an installed board; throws the translated "incomplete metadata" error when any is missing. */
export function requireGitCheckout(entry: InstalledBoardEntry | undefined): GitCheckoutFields {
    if (!entry?.source || !entry.commit || !entry.treeHash) throw new Error(t("board.gitMetadataInvalid"));
    return { source: entry.source, commit: entry.commit, treeHash: entry.treeHash };
}
```

### Step 1b. New `src/renderer/api/boards/installed-board-refresh.ts`

- [x] Create (the one "an installed board's files or record changed" step; body moved from `refreshAfterGitChange`, keeps
  `boardInstallRegistry.load()`):

```ts
import { boardInstallRegistry } from "./board-install-registry";
import { boardRegistry } from "./board-registry";
import { customEditorRegistry } from "./custom-editor-registry";
import { invalidateBoardDisplayText } from "./board-display-text";

/** Drop cached display text for `root`, then reload the install registry, board registry and custom editors. */
export async function afterInstalledBoardChanged(root: string): Promise<void> {
    invalidateBoardDisplayText(root);
    await boardInstallRegistry.load();
    await boardRegistry.reload();
    await customEditorRegistry.refresh();
}
```

### Step 2. `board-git-install.ts`

- [x] Delete `sameEntry`, `requireGitString`, `sameInstalledGitEntry`; drop imports `BoardRoot`,
  `invalidateBoardDisplayText`, `boardRegistry`, `customEditorRegistry`. Import
  `{ boardInstallRegistry, requireGitCheckout, sameInstalledBoardEntry, type InstalledBoardEntry }` and
  `import { afterInstalledBoardChanged } from "./installed-board-refresh";`.
- [x] `installGitBoardRelease` tail:

```ts
// Before
await boardInstallRegistry.record(entry);
invalidateBoardDisplayText(args.root);
await boardRegistry.reload();
await customEditorRegistry.refresh();
return entry;
// After
await boardInstallRegistry.record(entry);
await afterInstalledBoardChanged(args.root);
return entry;
```

- [x] `reconcileGitBoard`:

```ts
// Before
const sourceKey = requireGitString(entry.source);
const commit = requireGitString(entry.commit);
const treeHash = requireGitString(entry.treeHash);
const status = await api.getGitBoardStatus({ sourceKey, boardId: entry.id, root: entry.root, commit, treeHash });
const checkedOutCommit = requireGitString(status.commit);
const checkedOutTree = requireGitString(status.treeHash);
...
if (!sameEntry(current, entry)) throw new Error(t("board.gitBoardChangedDuringReconciliation"));
const manifest = await readBoardManifest(entry.root);
if (!manifest) throw new Error(t("board.gitManifestMissing"));
const manifestVersion = requireGitString(manifest.version);
// After
const { source: sourceKey, commit, treeHash } = requireGitCheckout(entry);
const status = await api.getGitBoardStatus({ sourceKey, boardId: entry.id, root: entry.root, commit, treeHash });
if (!status.commit || !status.treeHash) throw new Error(t("board.gitMetadataInvalid"));
const checkedOutCommit = status.commit;
const checkedOutTree = status.treeHash;
...
if (!sameInstalledBoardEntry(current, entry, { ignoreInstalledAt: true })) throw new Error(t("board.gitBoardChangedDuringReconciliation"));
const manifest = await readBoardManifest(entry.root);
if (!manifest) throw new Error(t("board.gitManifestMissing"));
if (!manifest.version) throw new Error(t("board.gitMetadataInvalid"));
const manifestVersion = manifest.version;
```

  (The three non-entry checks stay inline with the same key and the same position in the flow, so behavior is identical.)
- [x] `switchGitBoardFiles`: replace the three `requireGitString(reconciled.*)` with
  `const { source, commit, treeHash } = requireGitCheckout(reconciled);`.

### Step 3. `board-git-publish.ts`

- [x] Imports: remove `sameInstalledGitEntry` (board-git-install), `invalidateBoardDisplayText`, `boardRegistry`,
  `customEditorRegistry`; add `sameInstalledBoardEntry, requireGitCheckout` (registry), `afterInstalledBoardChanged` (`./installed-board-refresh`),
  `t` (`../../../shared/i18n/t`), `codedError` (`../../../shared/coded-error`), `BOARD_ID_TAKEN` (extend the existing
  `shared/board/board-publish` import). `BoardRoot` and `InstalledBoardEntry` stay in use.
- [x] Delete `samePublishEntry` and `requireGitEntryField`.
- [x] `publishLocalGitBoard`:

```ts
// Before
if (!manifest) throw new Error("Publish requires a readable board manifest.");
if (!boardId) throw new Error("The board folder name is not a valid board id.");
...
    const error = new Error(`Board id "${boardId}" is already installed from another folder.`) as Error & { code: string };
    error.code = "BOARD_ID_TAKEN";
    throw error;
...
if (before) throw new Error("This folder is already installed from a catalog and is not an eligible Publish target.");
...
throw new Error("The local board manifest changed while it was being published.");
...
if (samePublishEntry(current, {...})) return result;
throw new Error("The board install registry changed while publication was in progress; the published commit needs registry reconciliation.");
...
await boardGitCatalog.sync();
invalidateBoardDisplayText(root.path);
await boardRegistry.reload();
await customEditorRegistry.refresh();
// After
if (!manifest) throw new Error(t("board.publishManifestUnreadable"));
if (!boardId) throw new Error(t("board.publishInvalidId"));
...
    throw codedError(BOARD_ID_TAKEN, t("board.publishBoardIdInstalledElsewhere", { id: boardId }));
...
if (before) throw new Error(t("board.publishAlreadyInstalledFromCatalog"));
...
throw new Error(t("board.publishManifestChanged"));
...
if (sameInstalledBoardEntry(current, {...same literal...}, { ignoreInstalledAt: true, ignoreTag: true })) return result;
throw new Error(t("board.publishRegistryChanged"));
...
await boardGitCatalog.sync();
await afterInstalledBoardChanged(root.path);
```

- [x] `pushInstalledGitBoard` / `releaseInstalledGitBoard`: `const checkout = requireGitCheckout(before);` then
  `sourceKey: checkout.source, ..., commit: checkout.commit, treeHash: checkout.treeHash` in place of the six
  `requireGitEntryField(...)` calls (the `...args` spread and `branch` stay).
- [x] `requireInstalledGitBoard`: `throw new Error(t("board.gitSelectedBoardChanged"))`.
- [x] `recordUpdatedGitBoard`: `sameInstalledBoardEntry(current, before, { ignoreInstalledAt: true })`;
  `t("board.gitRemoteDoneRegistryChanged")`, `t("board.gitRemoteDoneManifestMismatch")`; tail
  `await boardGitCatalog.sync(); await afterInstalledBoardChanged(before.root);`.

### Step 4. `board-git-adoption.ts`

- [x] Delete `sameAdoptedEntry`, `sameZipEntry`; remove `BoardRoot` and `type InstalledBoardEntry` imports; import
  `sameInstalledBoardEntry`.

```ts
// Before
if (!sameZipEntry(current, candidate)) {
    if (sameAdoptedEntry(current, candidate, result.sourceKey, adopted.tag, adopted.commit, adopted.treeHash)) continue;
    continue;
}
// After
if (!sameInstalledBoardEntry(current, candidate, { ignoreInstalledAt: true })) continue;
```

  The `isEnabledSource` helper and `listBoardCatalogSources` call belong to US-2340; do not touch.

### Step 5. `board-install.ts`

- [x] Remove imports `boardRegistry`, `invalidateBoardDisplayText`, `customEditorRegistry` (no other use in the file); add `import { afterInstalledBoardChanged } from "./installed-board-refresh";`.
- [x] `downloadBoard` Git branch: delete the two lines `await boardRegistry.reload(); await customEditorRegistry.refresh();`
  (the preceding `installGitBoardRelease` already ran the whole triad; keeps one reload instead of two). `return root;` stays.
- [x] `installVersion` tail: replace the three triad lines with `await afterInstalledBoardChanged(root);`.
  Keep `sameInstalledBoardEntry(current, existing)` strict. Nothing else in this file changes (US-2343 reshapes it).

### Step 6. `board-lifecycle.ts`

- [x] Imports: drop `requireGitString`, `sameInstalledGitEntry`, `BOARD_*` constants; add `requireGitCheckout`
  (registry), and `knownGitBoardErrorMessage` from `./board-git-errors`.
  `invalidateBoardDisplayText`, `boardRegistry`, `customEditorRegistry` stay (used by `unregister`/`delete`/`rename`
  and the new method).
- [x] Delete the private `refreshAfterGitChange`; import `afterInstalledBoardChanged` from `./installed-board-refresh` and call it
  in `switchGitBoard` and `discardGitBoardChanges` (replacing `this.refreshAfterGitChange(root)`). `invalidateBoardDisplayText`,
  `boardRegistry` and `customEditorRegistry` imports stay only if still used (`unregister`/`delete`/`rename` use
  `invalidateBoardDisplayText` and `boardRegistry`; drop `customEditorRegistry` if unused after the change).
- [x] `sameInstalledGitEntry(x, y)` -> `sameInstalledBoardEntry(x, y, { ignoreInstalledAt: true })` at the six sites listed
  in Background 1 (`delete`, `rename`, `switchGitBoard` x2, `discardGitBoardChanges` x2). The strict
  `sameInstalledBoardEntry` calls (`installVersion`, `switchGitBoard` line after `release`) stay without options.
- [x] `discardGitBoardChanges`:

```ts
// Before
await ui.showProgress(api.discardGitBoardChanges({ sourceKey: requireGitString(entry.source), boardId: entry.id,
    root, commit: requireGitString(entry.commit), treeHash: requireGitString(entry.treeHash) }), ...);
// After
const checkout = requireGitCheckout(entry);
await ui.showProgress(api.discardGitBoardChanges({ sourceKey: checkout.source, boardId: entry.id,
    root, commit: checkout.commit, treeHash: checkout.treeHash }), ...);
```

- [x] `notifyGitError` (keeps the warning/error split):

```ts
// Before
const code = typeof error === "object" && ... ;
if (code === BOARD_LOCAL_CHANGES) void ui.notify(t("board.gitTrackedChanges"), "warning");
else if (...) ...
else void ui.notify(t("api.boardInstallFailed", { error: errMessage(error) }), "error");
// After
const known = knownGitBoardErrorMessage(error);
if (known) void ui.notify(known, "warning");
else void ui.notify(t("api.boardInstallFailed", { error: errMessage(error) }), "error");
```

  Note: the table also contains the five publish codes; a publish code reaching a checkout notify is impossible (see
  Background 4), and if it did it would now show its own text as a warning instead of "Install failed: <message>".

### Step 7. New `src/renderer/api/boards/board-git-errors.ts`

- [x] Create (owner of code-to-message for Git board flows; built on `isCoded`):

```ts
import { BOARD_INCOMPATIBLE, BOARD_LOCAL_CHANGES, BOARD_TARGET_MOVED } from "../../../shared/board/board-checkout";
import { BOARD_GIT_IDENTITY_MISSING, BOARD_ID_TAKEN, BOARD_PUBLISH_CONFLICT, BOARD_PUSH_REFUSED, BOARD_PUSH_REJECTED } from "../../../shared/board/board-publish";
import { isCoded } from "../../../shared/coded-error";
import type { MessageKey } from "../../../shared/i18n/en";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";

const GIT_BOARD_ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
    [BOARD_LOCAL_CHANGES]: "board.gitTrackedChanges",
    [BOARD_INCOMPATIBLE]: "board.gitIncompatibleTarget",
    [BOARD_TARGET_MOVED]: "board.gitTargetMoved",
    [BOARD_ID_TAKEN]: "board.publishBoardIdTaken",
    [BOARD_PUBLISH_CONFLICT]: "board.publishConflictError",
    [BOARD_PUSH_REJECTED]: "board.publishPushRejected",
    [BOARD_PUSH_REFUSED]: "board.publishPushRefused",
    [BOARD_GIT_IDENTITY_MISSING]: "board.publishIdentityMissing",
};

/** Translated text for a known checkout/publish error code; `undefined` for anything else. */
export function knownGitBoardErrorMessage(error: unknown): string | undefined {
    const key = isCoded(error) ? GIT_BOARD_ERROR_KEYS[error.code] : undefined;
    return key ? t(key) : undefined;
}

/** Known code text, else the error's own message, else `t(fallbackKey)` (each caller keeps its own fallback). */
export function gitBoardErrorMessage(error: unknown, fallbackKey: MessageKey): string {
    return knownGitBoardErrorMessage(error) ?? errMessage(error, t(fallbackKey));
}
```

  `GIT_BOARD_ERROR_KEYS[error.code]` on a plain object: use `Object.hasOwn(GIT_BOARD_ERROR_KEYS, error.code)` (or a `Map`)
  so a code such as `"toString"` cannot hit the prototype; the implementer should use a `Map<string, MessageKey>`.
  Confirm the `MessageKey` import path (`shared/i18n/en`, as in `board-permission-copy.ts`) and `t(key)` typing (a union key
  without params compiles only if no listed key needs params; none do).

### Step 8. Callers of the chain

- [x] `BoardInfoInstallModel.ts` `downloadBoard` catch: delete the `code`/ternary block and the `BOARD_*` import;
  `this.setInstallUi(entry, { phase: "error", error: gitBoardErrorMessage(error, "board.downloadFailed") });`.
  (Do not touch the `api.listBoardCatalogSources()` enable checks: US-2340.)
- [x] `BoardSourceModel.ts`:
  - `reportError`: `this.state.update((state) => { state.error = gitBoardErrorMessage(error, "board.sourceActionFailed"); });`,
    drop `BOARD_*` import.
  - `readStatus`: `const { source, commit, treeHash } = requireGitCheckout(entry); return api.getGitBoardStatus({ sourceKey: source, boardId: entry.id, root: entry.root, commit, treeHash });`
  - three `sameInstalledGitEntry(...)` -> `sameInstalledBoardEntry(..., { ignoreInstalledAt: true })`; imports: drop
    `requireGitString, sameInstalledGitEntry` from board-git-install (keep `reconcileGitBoard`), add the two registry names.
- [x] `BoardPublishModel.ts`:
  - `submit` catch:

```ts
// Before
const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
this.state.update((s) => { s.error = code === BOARD_ID_TAKEN ? ... : errMessage(error, t("board.publishActionFailed"));
    s.identityRequired = code === BOARD_GIT_IDENTITY_MISSING; });
// After
this.state.update((s) => {
    s.error = gitBoardErrorMessage(error, "board.publishActionFailed");
    s.identityRequired = isCoded(error) && error.code === BOARD_GIT_IDENTITY_MISSING;
});
```

    Keep the `BOARD_GIT_IDENTITY_MISSING` import (from `board-publish`); remove `BOARD_ID_TAKEN`, `BOARD_PUBLISH_CONFLICT`,
    `BOARD_PUSH_REJECTED`, `BOARD_PUSH_REFUSED`; add `isCoded` import. `errMessage` is still used elsewhere in the file.
  - One private helper replaces the three inline checks (`listPushFiles`, `submit` non-publish branch, `loadPushFiles`):

```ts
private async requireGitEntry(): Promise<{ entry: InstalledBoardEntry } & GitCheckoutFields> {
    await boardInstallRegistry.load();
    const entry = boardInstallRegistry.getByRoot(this.root);
    if (!entry) throw new Error(t("board.gitMetadataInvalid"));
    return { entry, ...requireGitCheckout(entry) };
}
```

    Call sites: `const { entry, source, commit, treeHash } = await this.requireGitEntry();`, then
    `{ sourceKey: source, boardId: entry.id, root: entry.root, commit, treeHash }` (and in `submit` the push/release
    request objects use `source`, `commit`, `treeHash` for `sourceKey/commit/treeHash`, still `entry.id/root/branch`).
    Import `requireGitCheckout`, `type InstalledBoardEntry`, `type GitCheckoutFields` from the registry.

### Step 9. Catalog keys (`src/shared/i18n/en/board.ts`, append inside the existing object next to `gitMetadataInvalid` / `publish*`)

New keys (exact English; wording unchanged from the current throws):

| Key | English |
|---|---|
| `board.publishManifestUnreadable` | `Publish requires a readable board manifest.` |
| `board.publishBoardIdInstalledElsewhere` | `Board id "{id}" is already installed from another folder.` |
| `board.publishAlreadyInstalledFromCatalog` | `This folder is already installed from a catalog and is not an eligible Publish target.` |
| `board.publishManifestChanged` | `The local board manifest changed while it was being published.` |
| `board.publishRegistryChanged` | `The board install registry changed while publication was in progress; the published commit needs registry reconciliation.` |
| `board.gitSelectedBoardChanged` | `The selected Git board changed; reload Board Info before continuing.` |
| `board.gitRemoteDoneRegistryChanged` | `The remote operation succeeded, but the board registry changed concurrently; reconcile its commit and tree manually.` |
| `board.gitRemoteDoneManifestMismatch` | `The remote operation succeeded, but the local manifest does not match; reconcile the board manually.` |

Reused, no new key: `board.publishInvalidId` ("The board folder name is not a valid board id." is byte-identical to the
`publishLocalGitBoard` throw), `board.gitMetadataInvalid` (see Concerns 1).

Translations into `assets/languages/` are **not** done here; they happen at EPIC-238 close
([localization.md](../../standards/localization.md), `npm run i18n:check`). Add these eight keys to the epic's translation
list. Run `npm run i18n:check` only to confirm the English catalog change is detected (new keys missing in packs is
expected until epic close).

## Concerns

1. **Two English texts collapse into `board.gitMetadataInvalid` ("Git board metadata is incomplete or invalid.").**
   `requireGitEntryField` ("The selected board has incomplete Git metadata; reconcile it before continuing.") and the
   inline "Git source metadata is incomplete." both go away because the epic wants one translated check. Only a corrupted
   registry entry reaches them (the validator rejects partial Git fields on load). Accepted; recorded as a deliberate text
   change. `app.boards`-style agent texts are not touched: none of these throws is part of a documented `app.boards` error
   text (grep `assets/guides` and `board-info-editor.d.ts` for them before closing; `BoardPublishModel.runFacade` already
   used `t()` for its other errors).
2. **Locale-dependent messages in agent-facing paths.** `board.publish*` throws reach the Board Info facade
   (`runFacade`) and now follow the UI language, like `board.publishUnavailable` and `board.sourceBusy` do today. English
   output is unchanged. Accepted (the epic asks for translated renderer errors).
3. **No new import cycle.** The refresh step is a leaf module (`installed-board-refresh.ts`) instead of a `boardLifecycle`
   method, deliberately departing from the EPIC-238 "Owners" bullet (updated in the epic). Result of the import check is in
   Background 3.
4. **Lifecycle notify behavior.** `notifyGitError` keeps level `"warning"` for known codes and the `Install failed:` wrapper
   for everything else; only the code table is shared.
5. **`ignoreTag` is a second option beyond the epic's `{ ignoreInstalledAt }` example.** Needed because `samePublishEntry`
   never compared `tag`; dropping it would make that check stricter. Kept to satisfy "no check gets weaker or stricter".
6. **`sameZipEntry` replacement** is equivalent only for ZIP candidates (Background 1); the adoption loop guarantees that
   by its `!entry.source` filter plus the registry validator.
7. **Coordination.** US-2340 replaces `.source ?? getDefaultKey()` and `getSource(...)?.enabled` in `board-lifecycle.ts`
   (`uninstall`, `installVersion`, `switchGitBoard`), `BoardSourceModel.ts`, `BoardPublishModel.ts`, `BoardInfoInstallModel.ts`
   and `board-git-adoption.ts` (`isEnabledSource`). Do not edit those lines; apply this plan around them. US-2343 merges
   `board-published-install.ts`: this task does not touch it (it only calls `installGitBoardRelease`, whose signature is
   unchanged) and leaves `downloadBoard`/`installVersion` edits to the two small spots above.
8. Out of scope: `catalogErrorMessage` in `BoardCatalogsSection.ts` (US-2345), main-side catalog error code lists (US-2342),
   non-Git English throws in `board-host-rpc.ts`, `board-page-router.ts`, `board-scaffold.ts`, `board-lifecycle.ts rename`,
   `board-install.ts` ("Target folder already exists", "Downloaded archive is not a valid board", "Board was reopened...",
   "Installed board changed during update"), `board-install-registry.ts` guards, `BoardInfoEditorModel.ts:634`: not Git flows
   or agent-facing English by design (D3); left as is.

## Acceptance criteria

- [ ] `sameInstalledBoardEntry(a, b, options?)` and `requireGitCheckout(entry)` exist in `board-install-registry.ts`;
  `sameEntry`, `sameInstalledGitEntry`, `samePublishEntry`, `sameZipEntry`, `sameAdoptedEntry`, `requireGitString`,
  `requireGitEntryField` are gone (grep finds none under `src/`); `recordUpdate` still uses the strict form.
- [ ] Every call site follows the map in Background 1; no strict check lost `installedAt`, no relaxed check gained it.
- [ ] No inline `!entry.source || !entry.commit || !entry.treeHash` remains under `src/renderer/` (grep).
- [ ] `afterInstalledBoardChanged(root)` in `installed-board-refresh.ts` is the only place that calls `boardRegistry.reload()` +
  `customEditorRegistry.refresh()` together after an install change; `refreshAfterGitChange` is gone; `board-install.ts` no
  longer imports `boardRegistry`, `customEditorRegistry` or `invalidateBoardDisplayText`; the module imports none of
  `board-lifecycle`, `board-git-install`, `board-git-publish`, `board-install` (no new cycle).
- [ ] The dead branch in `board-git-adoption.ts` is gone and adoption behaves the same.
- [ ] `board-git-errors.ts` exists; `board-lifecycle.ts`, `BoardInfoInstallModel.ts`, `BoardSourceModel.ts` and
  `BoardPublishModel.ts` have no hand-built `"code" in error` or `code === BOARD_*` chains; fallbacks per caller unchanged
  (`api.boardInstallFailed` wrapper, `board.downloadFailed`, `board.sourceActionFailed`, `board.publishActionFailed`);
  `identityRequired` still set for `BOARD_GIT_IDENTITY_MISSING`.
- [ ] `board-git-publish.ts` throws `codedError(BOARD_ID_TAKEN, ...)`; no `throw new Error("...")` English literal remains in
  `board-git-publish.ts` or `BoardPublishModel.ts`; the eight new keys are in `src/shared/i18n/en/board.ts` with the exact
  texts above.
- [ ] `npm run typecheck` and `npm run lint` pass (import zones included). Manual check: Board Info on a Git board: switch
  version with local changes (warning text), discard changes, push/release error toast; install a catalog board; publish a
  local board with an id clash (id-taken text).

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/boards/board-install-registry.ts` | options-aware `sameInstalledBoardEntry`; `requireGitCheckout`, `GitCheckoutFields`, `SameInstalledEntryOptions`; `t` import |
| `src/renderer/api/boards/installed-board-refresh.ts` | **new**: `afterInstalledBoardChanged(root)` |
| `src/renderer/api/boards/board-git-errors.ts` | **new**: `knownGitBoardErrorMessage`, `gitBoardErrorMessage` |
| `src/renderer/api/boards/board-git-install.ts` | delete local comparator/`requireGitString`/`sameInstalledGitEntry`; use registry helpers; `afterInstalledBoardChanged` (new module) |
| `src/renderer/api/boards/board-git-publish.ts` | delete `samePublishEntry`/`requireGitEntryField`; registry helpers; `codedError`; `t()` messages; `afterInstalledBoardChanged` (new module) |
| `src/renderer/api/boards/board-git-adoption.ts` | delete two comparators and the dead branch; one `sameInstalledBoardEntry` call |
| `src/renderer/api/boards/board-install.ts` | remove duplicate triad (Git branch); `afterInstalledBoardChanged` in `installVersion`; drop three imports, add one |
| `src/renderer/api/boards/board-lifecycle.ts` | private `refreshAfterGitChange` replaced by the shared function; comparator and checkout-field replacements; `notifyGitError` via `knownGitBoardErrorMessage` |
| `src/renderer/editors/board-info/BoardSourceModel.ts` | comparator, `requireGitCheckout`, `gitBoardErrorMessage` |
| `src/renderer/editors/board-info/BoardInfoInstallModel.ts` | `gitBoardErrorMessage` in the Git install catch |
| `src/renderer/editors/board-info/BoardPublishModel.ts` | `gitBoardErrorMessage`, `requireGitEntry` helper, `isCoded` |
| `src/shared/i18n/en/board.ts` | eight new keys |
| `doc/active-work.md`, `doc/epics/EPIC-238.md` | status and the new-keys list for epic-close translation |

## Files that need NO change

`src/shared/coded-error.ts` (`isCoded`, `codedError` exist), `src/shared/board/board-checkout.ts` and `board-publish.ts`
(code constants exist), `src/renderer/api/boards/board-published-install.ts` (US-2343), `src/renderer/api/boards.ts`
(`installBoard` keeps calling `installGitBoardRelease`), `board-display-text.ts`, `board-registry.ts` (its own `sameEntry`
compares `BoardEntry`, unrelated), `custom-editor-registry.ts`, `BoardInfoEditorModel.ts`, `BoardCatalogsSection.ts`
(US-2345), `src/main/**` (US-2342), `assets/languages/**` (epic close), `assets/guides/**` (no user-visible change beyond the
unified metadata text).
