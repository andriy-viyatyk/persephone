# US-2505: A permission change keeps what the user accepted

Epic: [EPIC-264](../../epics/EPIC-264.md). Findings: PLAT-B10, PLAT-B11 in
[02-board-platform.md](../../reviews/code-review-2026-12-21/02-board-platform.md). Both still exist in the code.

## Differences from the epic design

1. **"Trusted at that moment" is not the rule.** A trust record is keyed by folder path only, so it can outlive its folder and
   another board can be put there. Main therefore keeps exactly the remembered paths that the accepted change dialog showed:
   the user sees the board name and the paths, and answers for them. A call without that list keeps nothing.
2. **The line carries the paths.** It states the count and its tooltip lists them.
3. **B11 needs no change for browser sessions or `uses` today** (both are sorted when normalized and when loaded). The new
   comparison still ignores their order, so the rule does not depend on that.

## Goal

A user who accepts a permission change keeps the files and folders they remembered for that board and is told so. A stored grant
whose flags are in another order is not reported as changed. No grant gets wider.

## Background

- `BoardTrustService.setTrust` ([board-trust-service.ts](../../../src/main/board-trust-service.ts)) builds a new record
  `{ root, permissions, uses }` and drops the old one, with `folderGrants` and `fileGrants` on it. The whole body runs inside
  `this.change()`, one `SerialQueue` step, the same queue that `addFileAccessGrant` / `revokeFileAccessGrant` use.
- The only readers of the remembered paths are `BoardFileAccessService` (`getFileAccessGrants`) and the snapshot
  (`fileAccessFor`, shown with Revoke buttons in Board Info). Bundled boards have none.
- `allowedByScope` in [board-file-access.ts](../../../src/main/board-file-access.ts) uses them only when the granted
  `fileSystem` is `"board"`. With `false` they grant nothing; with `"full"` they add nothing.
- An automatic reduction (`reduceGrants` in the snapshot builder) already keeps them (`...grant`).
- `BoardGrant.same` compares `JSON.stringify` text. `validateTrustFile` adds a missing `themes` / `computerAudio` flag at the
  end of the flags object and saves the file, so the manifest's normalized set never compares equal again.

### Every path to `setTrust(root, true)`

`boardRegistry.trust` is the only renderer caller of `setBoardTrust(…, true)`; `board-handlers.ts` is the only main caller of
`setTrust`. `acceptedFileAccess` is the new argument.

| Path | Record listed? | `acceptedFileAccess` | Remembered paths today | After |
|---|---|---|---|---|
| Permission change accepted (`request-board-trust.ts:83`), including after a git or ZIP catalog update | yes | what the dialog showed | dropped | **the shown ones that are still stored** |
| First trust (`requestBoardTrust`, also `app.boards.registerBoard`, catalog "register"), also when another window trusted it meanwhile | no (yes in the race) | none | none or dropped | none |
| Update or git switch with no widening (`installVersion`, `switchGitBoard`) | no `setTrust` call | - | kept | unchanged |
| Unregister / uninstall / delete, then register | no (record removed) | none | gone | gone |
| `createBoardFromTemplate` (`app.boards.createBoard`, `createDemoBoard`, agent) | only a stale record | none | dropped | dropped |
| `BoardLifecycle.rename` (`untrust(old)`, `trust(new)`) | only a stale record at the new path | none | dropped | dropped |
| Restored or migrated list (`trustedBoards.txt` import, invalid file reset, locked list read later) | no `setTrust` call | - | none or as stored | unchanged |

### Decisions for changed sets

- **`fileSystem` removed or lowered to `false`:** the paths stay. They grant nothing under `false`, automatic reductions keep
  them already, and they are listed in Board Info with Revoke. They become usable again only through another widening, which
  shows this dialog with the line again.
- **Raised to `"full"`:** they stay and add nothing.
- **Legacy to flags, flags to legacy:** same rule. A legacy grant cannot create a path (`planRemember` answers "covered"), so any
  present were accepted under an earlier flags grant.
- **Another board at the same path:** nothing detects it, and nothing needs to for a widening: the dialog names the board and
  shows the paths that would stay. Unregister drops them.

### Owners

| Rule | Owner |
|---|---|
| "Which remembered paths survive a trust" | `BoardTrustService.setTrust` (reuses `comparePathKey`) |
| "What the user was shown" | `request-board-trust.ts`, from `permissionSnapshot().fileAccess` |
| "Same permission set" | `BoardGrant.same` |

## Implementation plan

Keep each file's line endings. Steps 1 to 3 are under `src/shared/`, `src/ipc/` and `src/main/` (the dev app restarts;
check the page count first, as the epic rules say).

- [x] **1. `src/shared/board/board-grant.ts`** - replace `permissionJson` (and use it in `same`):

In `board-grant.ts`: `sortedFields` lists every field of an object in a fixed order, and `permissionKey`
applies it to the legacy object, to the other top-level fields, to the flags and to each browser session (hosts
sorted, sessions sorted by id). Only a **known** flag (a key of `NO_FLAGS`) is left out when it is `false` or
missing, so a field or flag this code does not know always counts as a difference.

- [x] **2. IPC** - `setBoardTrust` in `src/ipc/contracts/boards.ts` and its handler in `src/ipc/main/board-handlers.ts` get a
  fifth optional argument `acceptedFileAccess?: BoardFileAccessGrants` (the existing type of
  `src/ipc/board-snapshot-channels.ts`); the handler passes it to `setTrust`.
- [x] **3. `src/main/board-trust-service.ts`** - `setTrust` gets `acceptedFileAccess?: BoardFileAccessGrants`.
  - the comparison (the stored `uses` comparison stays):

```ts
// before
if ((expectedPermissions && JSON.stringify(permissions) !== JSON.stringify(expectedPermissions))
// after
if ((expectedPermissions && !BoardGrant.same(permissions, expectedPermissions))
```

  - next to the absolute-root check, before anything changes: throw unless `acceptedFileAccess` is `undefined` or an object
    whose `folderGrants` and `fileGrants` are arrays of strings (it arrives over IPC).
  - the record, still inside the same `this.change` step, reading `this.grants`:

```ts
// before
const grant = { root: boardRootIdentity.path, permissions, uses: expectedUses ?? uses };
// after
const previous = this.grants.find(({ root }) => BoardRoot.from(root).equals(boardRootIdentity));
// Only stored paths the user was shown survive. The argument selects among stored values and is never
// copied into the record, so the renderer cannot add a grant.
const kept = (stored: readonly string[] | undefined, accepted: readonly string[] | undefined): string[] => {
    const keys = new Set((accepted ?? []).map(comparePathKey));
    return (stored ?? []).filter((value) => keys.has(comparePathKey(value)));
};
const grant: TrustedBoardGrant = {
    root: boardRootIdentity.path, permissions, uses: expectedUses ?? uses,
    folderGrants: kept(previous?.folderGrants, acceptedFileAccess?.folderGrants),
    fileGrants: kept(previous?.fileGrants, acceptedFileAccess?.fileGrants),
};
```

- [x] **4. Catalog** - `src/shared/i18n/en/board.ts`, next to `serviceUseChanges`:

```ts
permissionChangeRememberedKept: { message: { one: "Accepting keeps the {count} file or folder you remembered for this board.", other: "Accepting keeps the {count} files and folders you remembered for this board." }, note: "Shown in the permission-change dialog. {count} is the number of remembered files and folders; the paths are in its tooltip." },
```

- [x] **5. `src/renderer/api/boards/board-registry.ts`** - `BoardPermissionSnapshot` gets `fileAccess: BoardFileAccessGrants`;
  `permissionSnapshot()` fills it with `this.fileAccess(root)` (a copy). `trust()` gets the optional `acceptedFileAccess` and
  passes it to `api.setBoardTrust`.
- [x] **6. `src/renderer/api/dialogs/TrustBoardDialog.ts`** - `change` gets `remembered?: BoardFileAccessGrants`.
- [x] **7. `src/renderer/api/boards/request-board-trust.ts`** - in the change branch, `remembered` is `snapshot.fileAccess` when
  it holds at least one path, else `undefined`. The same value goes into the dialog's `change` and into
  `boardRegistry.trust(boardRoot, proposed, [...snapshot.manifestUses], remembered)`; it is never read again after the dialog.
  The first-trust call passes nothing. The snapshot is fresh: `boardRegistry.reload()` runs just before.
- [x] **8. `src/renderer/ui/dialogs/TrustBoardDialogView.ts`** - in the change body, after the service-use changes line, when
  `change.remembered`: a `createTextElement(t("board.permissionChangeRememberedKept", { count }))` (`count` = both arrays'
  lengths) with `dataset.name = "board-permission-change-remembered"` and
  `title = [...remembered.folderGrants, ...remembered.fileGrants].join("\n")`. The paths are not translated.
- [x] **9. `src/renderer/scripting/ai-vision/dialogs/trust-board.ts`** - member `rememberedNote` (MEMBERS row: "In a permission
  change, the remembered files and folders that Accept keeps, with their paths; absent when there are none.") returning
  `englishMessage("board.permissionChangeRememberedKept", { count })` followed by one path per line; the `change` getter copies
  the arrays. `npm run lint` checks the table.
- [x] **10. Docs**
  - `assets/guides/boards/trust-and-permissions.md`, "Permission changes need your decision": the dialog says how many
    remembered files and folders stay (the tooltip lists them) and Accept keeps them; Unregister drops them.
  - `assets/guides/agents/boards/permissions.md` (the paragraph about the **Board permissions changed** dialog): the same, short.
  - `doc/architecture/overview.md` (written at epic completion), "Trust and capability grants are separate": remembered paths live on the trust record, end
    with trust, and an accepted permission change keeps those the dialog showed.
  - `npm run guides:check`. The translation of the message is added at epic completion (`npm run i18n:check`).

## Tests

New file `integration-test/tests/boards/permissions/permission-change.test.mjs`, using `helpers/boards.mjs` and the fixture
`boards/permissions/widen-board`. Every test name starts with `permission change: `.

Helpers in the file:
- `manifest(name, flags)` as in `permissions.test.mjs`.
- `editTrustRecord(ctx, root, change)`: `ctx.restartApp(callback)`; the callback edits
  `<userData>/data/trustedBoards.json` with `node:fs` while the app is stopped (`userData` from
  `ctx.app.main.runtime.paths`, as `browser/permissions/profile-keys.test.mjs` does; match the root with `samePath`).
- `seedRemembered(ctx, root)`: creates `<work>/us2505-data/folder/a.txt` and `<work>/us2505-data/file.txt` outside the board
  (made-up text) and puts them in the record's `folderGrants` / `fileGrants`. This replaces the native "Allow" box.

All tests that restart declare `requires: ["launch"]`. Every step waits on a dialog title, `frameReady` or a property, so there
is no timing to control. Each test ends with `dialogs[0].cancel`, closes its page, unregisters and restores the manifest.

| Test name | What the user does | On today's code |
|---|---|---|
| "an accepted permission change keeps the remembered folder and file" | Trust with `fileSystem: "board"`, seed, add `themes`, reload. Check `dialogs[0].change.remembered`, `rememberedNote`, and the text and `title` of `[data-name="board-permission-change-remembered"]`; click Accept. The board reads `file.txt` and lists the folder; `trustedBoards.json` still has both paths. | Fails: no line, `permission-denied` after Accept |
| "a refused permission change keeps the remembered paths and grants nothing" | Same setup, `dialogs[0].cancel`. `trustedBoards.json` still has both paths, `themes: false`; reopening asks again. | Guard |
| "kept paths grant nothing once file access is removed" | Seed, then a manifest with `fileSystem: false` and `themes: true`; Accept. The board's `readFile(file.txt)` is denied; the record still has the paths. | Fails: paths dropped |
| "unregistering then trusting again starts with no remembered paths" | Seed, `unregisterBoard`, trust again: no paths. | Guard |
| "creating a board over a stale trust record starts with no remembered paths" | Add a record with paths for a folder that does not exist then `app.boards.createBoard(name, dir)`: the new record has no paths. | Guard |
| "a stored grant with flags in the old order shows no pending change" | Trust with all flags false; remove `themes` and `computerAudio` from the record (the load migration appends the flags). Open the board: no dialog; Board Info `properties.permissionChangePending` is false. | Fails: pending is true |
| "a real change on an old-order record still asks" | Same record, manifest with `themes: true`: the change dialog appears, `change.changes` is exactly `themes` added. | Guard |

Run: `npm run test:ui -- --area boards/permissions --test "permission change: "`.

## Test results

| Test (`permission change: ` +) | Before the change | After |
|---|---|---|
| an accepted permission change keeps the remembered folder and file | failed: no `change.remembered` | passed |
| a refused permission change keeps the remembered paths and grants nothing | passed (guard) | passed |
| kept paths grant nothing once file access is removed | failed: paths dropped | passed |
| unregistering then trusting again starts with no remembered paths | passed (guard) | passed |
| creating a board over a stale trust record starts with no remembered paths | passed (guard) | passed |
| a stored grant with flags in the old order shows no pending change | failed: pending was true | passed |
| a real change on an old-order record still asks | passed (guard) | passed |

`npm run typecheck`, `npm run lint` and `npm run guides:check` pass. The architecture document and the translations
are left for epic completion.

## Concerns (resolved)

**Can the new comparison hide a real widening?** No. It drops only order and the difference between a missing and a `false`
flag, and `BoardGrant.allows`, `fileSystemMode` and `networkMode` give no access for either.

| Flag | Stored -> manifest reported as **same** | Reported as **changed** |
|---|---|---|
| boolean flags (`execute`, `service`, `openExternal`, `appScripting`, `clipboardRead`, `camera`, `microphone`, `computerAudio`, `geolocation`, `notifications`, `themes`) | missing/false -> missing/false; true -> true | missing/false -> true; true -> missing/false |
| `fileSystem` | missing/false -> missing/false; board -> board; full -> full | every other pair (false, board, full) |
| `network` | missing/false -> missing/false; internet -> internet; full -> full | every other pair (false, internet, full) |
| legacy `service` | true -> true; false -> false | true <-> false |
| kind | legacy -> legacy, flags -> flags | legacy <-> flags, always |
| browser sessions | same ids, host sets, script, purpose | any added, removed or different one |

An unknown flag or field (a file written by a newer version) counts as a difference whatever its value.

**Users of `same` and of JSON comparisons:**

| Place | Change |
|---|---|
| `isManifestChanged` (builder) | a reordered grant is no longer "changed" |
| `setTrust` `expectedPermissions` | `JSON.stringify` replaced by `same`; both sides come from `normalizePermissions`, so no accept or refusal differs today |
| `setTrust` `expectedUses`, `isManifestChanged` `uses` | stay as text: `normalizeServiceUses` sorts by id and version and builds `{ id, version }` for the manifest, the dialog and the loaded file |
| `board-registry.ts` `sameEntry` (two calls) | order-only differences no longer count as an update |
| `BoardFrameSession.applyGrant` | a reorder no longer rebuilds the frame |
| `sameUses` (renderer), `browser-session` `sameSession` | unchanged; inputs are sorted |
| `BoardSnapshotBroadcaster` | compares the whole snapshot text to number revisions; not a permission decision |
| Module service supervisor | no permission comparison; reads the granted set |

**Does a wrong `manifestChanged: true` switch anything off today?** No. Main code outside the snapshot builder does not read
`manifestChanged` or `manifestPermissions`; services and capabilities follow the granted set (`canStartService`, `permissions`).
The effect is the false "pending permission change" in Board Info with a Review button that does nothing.

**Dialog order of a migrated grant:** `themes` and `computerAudio` list last. Cosmetic; unchanged.

**A path is remembered or revoked while the dialog is open:** a new one was not shown, so it is dropped and the board asks
again; a revoked one is no longer stored, so the intersection leaves it out.

**No `window.persephone` change,** so no `BOARD_BRIDGE_VERSION` bump.

**Found, not fixed here (report to the user):**
1. `BoardLifecycle.rename` calls `trust(newRoot)` without a reviewed set: renaming a board that has a pending wider manifest
   grants it with no dialog. It also drops the remembered paths silently.
2. A trust record whose folder was deleted outside the app stays. A board later put at that path with no wider permissions runs
   with the old grant and remembered paths, with no dialog.

## Acceptance criteria

- Accepting a permission change keeps exactly the remembered files and folders the dialog showed; it states their count and lists
  them in the tooltip. With none there is no line.
- `setBoardTrust` can only keep stored paths, never add one. Without the argument, or for a root not in the list, none are kept.
- Cancel changes nothing in the trust file. First trust, unregister, create and rename start with no remembered paths.
- No path grants access under `fileSystem: false`.
- A stored grant that differs only in flag order shows no pending change; a real change still asks.
- `npm run typecheck`, `npm run lint`, `npm run guides:check` pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/board/board-grant.ts` | `same` compares meaning |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | `acceptedFileAccess` argument |
| `src/main/board-trust-service.ts` | intersection, semantic expected check |
| `src/shared/i18n/en/board.ts` | one plural message |
| `src/renderer/api/boards/board-registry.ts` | `fileAccess` in the snapshot, `trust` argument |
| `src/renderer/api/boards/request-board-trust.ts` | `remembered` |
| `src/renderer/api/dialogs/TrustBoardDialog.ts` | `change.remembered` |
| `src/renderer/ui/dialogs/TrustBoardDialogView.ts` | the line and its tooltip |
| `src/renderer/scripting/ai-vision/dialogs/trust-board.ts` | `rememberedNote` |
| `assets/guides/boards/trust-and-permissions.md`, `assets/guides/agents/boards/permissions.md`, `doc/architecture/overview.md` | docs |
| `integration-test/tests/boards/permissions/permission-change.test.mjs` | new tests |

No change: `board-trust-store.ts`, `board-trust-snapshot-builder.ts`, `board-snapshot-channels.ts`, `board-file-access.ts`,
`board-permissions.ts`, `board-browser-sessions.ts`, `board-stable-identity.ts`, `board-permission-copy.ts`, `board-scaffold.ts`,
`board-lifecycle.ts`, `BoardFrameSession.ts`, the Board Info editor model, view and facade, the module service supervisor, the
existing `permissions.test.mjs`.
