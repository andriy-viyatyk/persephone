# US-2447: Explorer deletes go to the Recycle Bin

Epic: [EPIC-253](../../epics/EPIC-253.md). Decision D3 of the [2026-12-21 review](../../reviews/code-review-2026-12-21.md).
Implemented **last** in the epic, after US-2444, US-2445 and US-2446.

## Goal

Deleting local files and folders in the Explorer tree, on a folder page, in the script library panel and in menu-bar
folders (single and several; menu, `Delete` key, row button) moves them to the Recycle Bin (Trash). Where that is not
possible, a separate question comes before a permanent delete. The text always says what will happen.

## Background

### The behavior today

Confirmed by code trace. All Explorer-style deletes end in `FileTreeProvider.deleteItem`
(`src/renderer/content/tree-providers/FileTreeProvider.ts`: `rmSync` / `unlinkSync`), after one question
(`menus.deleteItemConfirmation` / `menus.deleteItemsConfirmation`) that does not say the delete is permanent. Callers:
`deleteItemAction` (`components/tree-provider/item-crud-actions.ts`) and `deleteItemsBatch` (`plural-actions.ts`),
both reached through `ProviderItemController.deleteItem` / `deleteItems`. The only `shell.trashItem` call is the board
bridge's `trashFile` (`src/main/board-host/rpc/files.ts`).

### What `shell.trashItem` does on Windows (Electron 44.9.3, measured with a throwaway Electron app)

| Case | Result |
|---|---|
| Small file, read-only file, path of 366 characters | resolves, item is in the bin |
| Junction | resolves, only the link is moved, the target is intact |
| Path with `/`, `\\?\` prefix, missing item | rejects `Failed to parse path`, nothing changes |
| UNC path (`\\localhost\C$\...`), `subst` drive | rejects `Failed to perform delete operation`, item stays |
| **Single file larger than the bin capacity (sparse file)** | **resolves and the file is permanently deleted** (bin item count unchanged) |
| Folder whose content is larger than the capacity | rejects, folder untouched |
| **Name `x.` when `x` also exists** | **resolves; `x` (the other file) goes to the bin, `x.` stays** |
| File, or a file inside the folder, held open without sharing; folder is a process's current directory | rejects `Operation was aborted`, everything stays |
| **A directory watch (`fs.watch`, own process or another) on a subfolder of the folder** | **the promise never settles** (measured 90 s, also after the watch was closed); folder stays; other calls still work |
| A directory watch on the folder itself, or a recursive watch on its parent | resolves |

So the Electron call alone is not safe: it needs a pre-check (oversized file, unsafe name, no identifiable bin), the
app's own directory watches must be released first, and the wait must be bounded. `FileTreeProvider.deleteItem`
(Node `fs`, which uses namespaced paths) is not affected by the trailing-dot case.

Not measured (no safe way on this machine): the bin switched off for a drive ("delete immediately"), a removable
drive, a mapped network drive, a file symlink (needs elevation), Linux. The design does not call `trashItem` in the
first three. On Linux Electron uses `gio trash`, which fails (rejects) on mounts without a trash and has no size limit.

`mountvol <root> /L` prints the volume GUID without elevation and fails for `subst` drives. The capacity is
`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{guid}`: `MaxCapacity` (REG_DWORD, MB),
`NukeOnDelete` (REG_DWORD).

### What stays permanent, and why

- `ITreeProvider.deleteItem` keeps its meaning (remove now). `TreeTransferCapability.deleteEntry` (second half of a
  cross-tree move, after a verified copy; `TransferRun.deleteTree`) calls it and must not fill the bin. "Replace" in a
  transfer overwrites the target in place and deletes nothing first. `copyPathsInto` moves use `fs.delete` /
  `fs.removeDir`. None of these change.
- Scripts and agents: `app.fs.delete` ("Delete a file. No-op if file doesn't exist", `api/types/fs.d.ts`),
  `app.fs.removeDir` ("Remove a directory") and their ai-vision members (`namespaces/fs.ts`, caution "deletes a file" /
  "recursive deletes its contents") promise a direct delete: unchanged. No script or agent member reaches the Explorer's
  `FileTreeProvider`; an agent that clicks Delete in a menu gets the same questions as the user.
- Board trees, Mneme, link collections (`ProxyTreeProvider`, `MnemeTreeProvider`, `LinkTreeProvider`) have no bin:
  same questions and texts as today. Archive trees are read-only.
- Boards panel "Delete Board", `uninstallBoard`, toolsets, site extensions, profiles, themes, languages: `fs.removeDir`
  / `fs.delete` with their own "permanently" texts. Git "Reset files" is a Git operation. All unchanged.

## Design

### Owners

| Rule | Owner |
|---|---|
| "Move a local path to the bin, or say why not" | new `src/main/file-trash.ts`: `trashPath(path): Promise<TrashOutcome>`; used by the renderer endpoint and by board `trashFile` |
| Windows pre-checks | new `src/main/file-trash-windows.ts`, chosen with `selectPlatformBackend("files.trash", …)`; Linux/macOS backend returns no refusal |
| Releasing watches around a removal | `src/main/path-watch-service.ts`, new `releaseWatchersInside` |
| "This tree deletes to a bin" | `tree-provider-capabilities.ts`: `TreeTrashCapability` + `TreeActionPolicy.deleteMode` |
| The delete questions and flow | new `src/renderer/components/tree-provider/delete-actions.ts` |
| Test instances do not fill the user's bin | new `src/main/test-mode/trash.ts` |

### Outcome type (`src/ipc/contracts/files.ts`)

```ts
export type TrashRefusal = "network" | "unsupported-drive" | "bin-disabled" | "too-large" | "unsafe-name" | "check-failed" | "failed";
export type TrashOutcome =
    | { status: "moved" }
    | { status: "missing" }
    | { status: "unavailable"; reason: TrashRefusal; detail?: string }
    | { status: "no-answer" };
// FilesApi
moveToTrash: (path: string) => Promise<TrashOutcome>;
// fileTimeoutExemptions
moveToTrash: "Main bounds the wait for the OS shell itself.",
```

`detail` is the raw OS message, for logs and the board error only. No text matching anywhere.

### `src/main/file-trash.ts`

Constants in one commented block: `answerTimeoutMs: 60_000` (a large folder can take long; the call cannot be
cancelled), `capacityMargin: 0.95` (the exact Windows limit is not measured), `defaultCapacityShare: 0.05`,
`volumeFactsTtlMs: 30_000`, `toolTimeoutMs: 5_000`.

`trashPath(input)`:

1. `refusal = backend.refusal(input)` on the **original** string (before `path.resolve`); if `lstat` fails with
   `ENOENT` / `ENOTDIR`, return `missing`.
2. Refusal → `{ status: "unavailable", reason }`. `trashItem` is not called.
3. `target = path.resolve(input)` (also turns `/` into `\`).
4. `finish = await releaseWatchersInside(target)`.
5. If `await testInstanceTrash(target)` handled it, `moved`. Else race `shell.trashItem(target)` with the timeout
   (clear the timer; attach a `catch` so a late rejection is not unhandled).
6. Resolved → `moved`. Rejected → `unavailable` / `failed` with `detail: errMessage(e)`. Timeout → `missing path ?
   moved : no-answer`.
7. `finally`: `finish(removed)`.

### `src/main/file-trash-windows.ts` (interface `{ refusal(input): Promise<TrashRefusal | undefined> }`), in this order

1. Any path segment ends with `.` or a space → `unsafe-name` (skip `.` and `..` segments).
2. Starts with `\\` (UNC, `\\?\`) → `network`.
3. `mountvol.exe <root> /L` fails (mapped network drive, `subst`) → `unsupported-drive`.
4. `reg.exe query` of the volume key. Key absent **and** `<root>$Recycle.Bin` absent → `unsupported-drive`.
5. `NukeOnDelete` = 1, or policy `NoRecycleFiles` = 1 under
   `HKCU|HKLM\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer` → `bin-disabled`.
6. A plain file (not a folder, not a link) with `size >= capacity * capacityMargin` → `too-large`. `capacity` =
   `MaxCapacity` MiB; absent → `fs.promises.statfs(root)` total × `defaultCapacityShare`.

**Volume facts cache.** Steps 3-5 and the capacity are facts of a drive root, not of an item: `{ guid,
capacity, nukeOnDelete, policyOff, binPresent }`. Keep them in a `Map` by lower-cased root holding the lookup
**promise** (concurrent items share one pending lookup) for `volumeFactsTtlMs`; a failed lookup is removed at once. Per
item only steps 1, 2 and the `lstat` size comparison run. A stale entry can matter only if, within those 30 s, the user
turns the bin off, shrinks it, or a different volume takes the same drive letter: an item of the running delete may then
be passed to `trashItem` and, for an oversized file or a switched-off bin, be deleted permanently without the second
question. The other direction (bin turned on or enlarged) only asks the permanent question once more than needed.

**A failed pre-check refuses.** Each tool call has `timeout: toolTimeoutMs`. Exit code 1 from `mountvol` is the normal
`unsupported-drive` answer, and exit code 1 from `reg query` means the key or value is absent. Anything else (tool
missing or blocked, timeout, other exit code, unreadable output, `statfs` or a non-`ENOENT` `lstat` error, any throw
inside `refusal`) gives `check-failed`; `trashPath` catches it, returns `unavailable`, and never calls `trashItem`.

Run both tools with async `execFile` and `windowsSystemExecutable` (`src/shared/windows-executable-lookup.ts`);
no PATH lookup. Folders over the capacity need no size walk: the shell rejects them (measured).

### `releaseWatchersInside(target)` (`path-watch-service.ts`)

Same loop as `beginMove`: for every watcher with `isPathInside(canonical, watcher.root)` add a token to
`suspensionOwners` and close the handle. Returns `finish(removed: boolean)`:

- `removed`: for each subscription of those watchers, `sendBatch(subscription, { changes: [{ path: subscription.path,
  type: "deleted" }] })`, then `endWatcher(record, "removed")`. The separate change batch is needed because
  `FileProvider.watch` ignores a bare `ended` when it has not received a batch.
- not removed: delete the token and, when no owner is left, `openWatcherHandle` if the root is still a folder.

No move intent is used (there is no destination). Ancestor watches (the Explorer's recursive one) stay and report the
removal as today.

### Test instances (`src/main/test-mode/trash.ts`)

```ts
/** Test instances move deleted items into the profile, except names that ask for the real bin. */
export async function testInstanceTrash(target: string): Promise<boolean>
```

`false` when `!isTestInstance()` or `path.basename(target).startsWith("persephone-ui-test-bin-")`. Otherwise
`fs.promises.rename` into `<userData>/test-trash/<counter>-<basename>` and `true` (a rename error propagates and
becomes `failed`). Same shape as `test-mode/downloads.ts`; no environment variable. The pre-checks and watch release
still run. So the existing delete tests no longer touch the user's bin, and one item per run does. Instances started
with `--open` / `--attach` are not test instances and use the real bin.

### Board `trashFile`

```ts
// before
try { await shell.trashItem(checkedPath); }
catch (error: unknown) { throw fileAccessError(error); }
// after
const outcome = await trashPath(checkedPath);
if (outcome.status === "unavailable") throw fileAccessError(new Error(outcome.detail ?? REFUSAL_TEXT[outcome.reason]));
if (outcome.status === "no-answer") throw fileAccessError(new Error("The OS did not finish moving the file to the Recycle Bin."));
if (outcome.status === "missing") throw new BoardRpcError("not-found", "The file does not exist.");
```

`REFUSAL_TEXT` is exported by `file-trash.ts` (English, one line per reason). Signature, `void` result and error
mapping are unchanged; the only new behavior is that a file Windows would have destroyed (too large, bin off) is now
rejected. **No `BOARD_BRIDGE_VERSION` bump** (`window.persephone` does not change).

### Renderer

`tree-provider-capabilities.ts`:

```ts
export interface TreeTrashCapability { moveToTrash(href: string): Promise<TrashOutcome>; }
export function treeTrashCapability(provider: ITreeProvider): TreeTrashCapability | undefined {
    return (provider as ITreeProvider & { trash?: TreeTrashCapability }).trash;
}
// TreeActionPolicy
readonly deleteMode: "trash" | "direct";   // treeTrashCapability(provider) ? "trash" : "direct"
```

`FileTreeProvider` (not added to the public `ITreeProvider` type):

```ts
readonly trash: TreeTrashCapability = {
    moveToTrash: async (href) => api.moveToTrash(this.requireInsideRoot(href)),   // guard from US-2445
};
```

`requireInsideRoot` returns `path.resolve(href)`, which keeps trailing dots, so main still sees the unsafe name.
`deleteItem` and `deleteEntry` stay as US-2445 left them. `api` comes from `../../../ipc/renderer/api`.

`delete-actions.ts` takes over `deleteItemAction` (from `item-crud-actions.ts`) and `deleteItemsBatch` +
`BatchDeleteOutcome` (from `plural-actions.ts`), with the same signatures; `provider-item-controller.ts` imports from
it. Direct mode behaves exactly as today. No `provider.type` check anywhere.

Wording (Recycle Bin vs Trash): in `delete-actions.ts`, `selectPlatformBackend<TrashWording>("files.trash", { win32,
linux, darwin })` with methods `button()`, `question(title)`, `questionMany(count)`, `couldNotMove(title)`,
`couldNotMoveMany(count)`. Add `"files.trash": { win32: true, linux: true, darwin: true, unsupported: false }` to
`src/shared/platform-features.ts`. No `isWindows` / `process.platform` in the flow.

**One item (trash mode)**

1. `ui.confirm(question, { title: menus.deleteConfirmation, buttons: [button, DialogButton.cancel] })`. No
   `defaultButton`: US-2444 focuses Cancel.
2. `moveToTrash(item.href)` (for a folder, under `ui.createProgress`). `moved` / `missing` → refresh.
3. `unavailable` → second question: `"{Could not move} {reason} Delete it permanently? This cannot be undone."`,
   buttons `[menus.deletePermanently, DialogButton.cancel]`, no `defaultButton`. Confirmed → `provider.deleteItem`;
   errors as today.
4. `no-answer` → `ui.notify(menus.trashNoAnswer, "warning")`, refresh, **no** permanent question (the pending OS
   operation cannot be cancelled).
5. A thrown error (root guard, IPC) → `menus.failedToDelete` toast, as today.

**Several items (trash mode)**

1. One question with the pruned count.
2. The existing progress loop calls `moveToTrash`; collect `unavailable` items, `no-answer` titles and thrown errors.
3. After the progress closes, if anything is unavailable, ask **once**: count, up to 5 names plus "and N more", the
   reason when all share it, else `trashReasonMixed` (never one item's reason for all; if any of them is `failed`,
   append the `trashReasonFailed` text, so the partial-folder warning is not lost). Names in this list, in the
   single-item questions and in toasts are cut to 80 characters with a middle ellipsis (one helper in
   `delete-actions.ts`; the extension stays visible). The title and count stay true for any mix: every listed item
   could not be moved, and "Delete permanently?" applies to all of them. Confirmed → a second progress loop with `deleteItem`.
4. Report errors and `no-answer` items in the existing `itemsCouldNotBeDeleted` toast. Return `"batch"` (selection
   cleared, refresh) also when the permanent question was cancelled.

A UNC or other no-bin item also gets the first question, then the second: one code path, both texts true.

Selection, open pages and footer behave as today: a file open in a tab gets the deleted state through the watches.

## Messages (`src/shared/i18n/en/menus.ts`)

Add:

| Key | English |
|---|---|
| `moveToRecycleBin` / `moveToTrash` | `Move to Recycle Bin` / `Move to Trash` |
| `moveToRecycleBinConfirmation` / `moveToTrashConfirmation` | `Move "{title}" to the Recycle Bin?` / `… to Trash?` |
| `moveItemsToRecycleBinConfirmation` / `moveItemsToTrashConfirmation` | plural: `Move {count} item(s) to the Recycle Bin?` / `… to Trash?` |
| `couldNotMoveToRecycleBin` / `couldNotMoveToTrash` | `"{title}" could not be moved to the Recycle Bin.` / `… to Trash.` |
| `itemsCouldNotMoveToRecycleBin` / `itemsCouldNotMoveToTrash` | plural: `{count} item(s) could not be moved to the Recycle Bin:\n{names}` / `… to Trash:\n{names}` |
| `andMoreItems` | plural: `and {count} more` |
| `deletePermanentlyQuestion` | `Delete permanently? This cannot be undone.` |
| `deletePermanently` | `Delete permanently` |
| `trashReasonNetwork` | `It is on a network location.` |
| `trashReasonUnsupportedDrive` | `This drive has no Recycle Bin.` |
| `trashReasonBinDisabled` | `The Recycle Bin is turned off.` |
| `trashReasonTooLarge` | `It is too large for the Recycle Bin.` |
| `trashReasonUnsafeName` | `A name in its path ends with a dot or a space.` |
| `trashReasonCheckFailed` | `Persephone could not check whether the Recycle Bin can take it.` |
| `trashReasonMixed` | `The reasons differ.` |
| `trashReasonFailed` | `It may be in use by another program. A permanent delete may then remove only part of a folder.` |
| `trashNoAnswer` | `The system did not finish moving "{title}". Another program may be using a folder inside it.` |

The Windows-only reasons never occur on Linux, so their wording stays. Existing `menus.deleteItemConfirmation`,
`deleteItemsConfirmation`, `menus.delete`, `deleteCount`, `deleteConfirmation` are unchanged (they stay for direct-mode
trees; the menu item stays "Delete"). Translations are done at epic completion.

## Implementation plan

- [x] Write the tests (below) and run them on the unfixed code; record the failures here.
- [x] `src/shared/platform-features.ts`: `files.trash`.
- [x] `src/ipc/contracts/files.ts`: types, `moveToTrash`, exemption. `src/ipc/main/files-handlers.ts`:
      `moveToTrash: async (_event, path: string) => trashPath(path)`.
- [x] `src/main/path-watch-service.ts`: `releaseWatchersInside`.
- [x] `src/main/file-trash.ts`, `file-trash-windows.ts`, `test-mode/trash.ts`.
- [x] `src/main/board-host/rpc/files.ts`: use `trashPath`; drop the `shell` import if unused.
- [x] `tree-provider-capabilities.ts`, `FileTreeProvider.ts`.
- [x] `delete-actions.ts`; remove the moved functions and unused imports from `item-crud-actions.ts` and
      `plural-actions.ts`; update `provider-item-controller.ts`.
- [x] `en/menus.ts`.
- [x] Update existing tests; run the new and changed ones; `typecheck`, `lint` (`npm run i18n:check` will report the
      new keys until translation).
- [x] Guides; `npm run guides:check`.
- [x] `doc/architecture/key-files.md` rows for `file-trash.ts` and `delete-actions.ts`;
      `doc/standards/integration-tests.md`: the `persephone-ui-test-bin-` rule.

## Implementation notes

Phase 1 (main side, capability, `delete-actions.ts` draft). Checked with a throwaway Electron app on own temp files:
too-large, unsafe-name, network, `subst` drive and missing items are never passed to the OS; a folder held as a
process's current directory is rejected and its watch comes back; a folder with watched subfolders is moved and its
watches end as deleted; releasing a junction leaves watches of its target. Two small items went to the real bin.

Differences from the design, both on the safe side: `releaseWatchersInside` does not resolve a link to its target;
a refusal stands when `lstat` of the refused item fails (unreachable share).

Phase 2 (renderer). Test before fix: on the unwired renderer, `sidebar/explorer` and `editors/folder` gave 11 passed,
9 failed, each new or updated delete test at the question that did not name the bin. After the wiring: 20 passed.
`shell/dialogs`, `sidebar/watching`, `boards/bridge` and `boards/trees`: 74 passed. Board `trashFile` has no suite
test; a temporary one (not kept) saw the file moved and a second call answer `not-found`.

## Tests

Real keys without a `target`; files checked with `nodeFs`. Button label in tests:
`isWindows ? "Move to Recycle Bin" : "Move to Trash"` (export it from `helpers/sidebar-helpers.mjs`).

**New, `integration-test/tests/sidebar/explorer/explorer.test.mjs`:**

1. "Explorer Delete moves a file to the Recycle Bin". File `persephone-ui-test-bin-small.txt` (the only item per run
   that reaches the real bin). Open the row's context menu → Delete (or select and press `Delete`): the dialog text
   names the Recycle Bin / Trash and Cancel has the focus; press Enter → file exists. Delete again, click the move
   button → file gone, no second `[data-type="dialog"]`. Fails on the unfixed code at the dialog text.
   Bin membership is not checked: that needs a native query or listing the user's bin.
2. "Explorer asks before a permanent delete when there is no bin", `{ requires: ["windows"] }`. Create
   `persephone-ui-test-bin-huge.bin` with `nodeFs.writeFile(p, "")`, `execFile("fsutil", ["sparse", "setflag", p])`,
   `nodeFs.truncate(p, 4 * 1024 ** 4)` (no disk space used; over any bin capacity). Use the **context menu** only:
   clicking the row would open the file. Delete → first question → move → second question contains `permanently`,
   `cannot be undone`, `too large`; press Enter → file exists with the same size. Repeat and click "Delete
   permanently" → gone. Remove the file in `finally`. Nothing reaches the bin. On the unfixed code the first question
   does not name the bin, and confirming it destroys the file without another question.
3. "Explorer never moves a neighbour of a name ending in a dot", `{ requires: ["windows"] }`. Create
   `persephone-ui-test-bin-dot` and `persephone-ui-test-bin-dot.` (second one through a `\\?\` path). Delete the dotted
   row from the context menu → second question; Cancel → both exist; again, "Delete permanently" → only the dotted one
   is gone (check with `readdir`). Remove through `\\?\` in `finally`.
4. "Explorer deletes a folder while a file in its subfolder is open". `us-2447/…/outer/inner/open.txt`, open it in the
   page, then delete `outer` from the context menu and confirm → `outer` gone, no second question. (It moves to the
   test trash folder; a watch that was not released makes that rename fail and the second question appears.)

**Extend, `integration-test/tests/editors/folder/folder-view.test.mjs`:** "Folder View asks once for items that cannot
go to the bin", `{ requires: ["windows"] }`: two small files and one sparse file named as in test 2; `Ctrl+A`, `Delete`,
move → one permanent question naming only the sparse file; Cancel → the small files are gone (test trash), the sparse
file stays.

**Update (button label only):** `explorer.test.mjs` "Explorer context menu creates, renames, and deletes fixture
entries" (three delete confirmations), `folder-view.test.mjs` "Folder View creates, renames, and deletes local fixture
items", the US-2445 tests (`dialogs[0].click("Delete")`, `buttons.includes("Delete")`) and any US-2444 / US-2446 test
that confirms an Explorer delete. Their items go to the test trash folder. The US-2445 root-guard test still passes:
the guard throws in `moveToTrash` and the toast says "could not be deleted".

No test for `no-answer`: it needs a foreign process holding a watch and a 60 s wait. No test for the oversize refusal
on Linux (no size limit there).

## User-visible changes and guides

- Explorer-style deletes go to the Recycle Bin / Trash; a permanent delete has its own question.
- Board `trashFile` rejects a file the bin cannot take instead of destroying it.
- `assets/guides/editors/folder.md` ("Selecting multiple items"), `tabs-and-navigation/file-explorer-and-panels.md`
  (both delete sentences), `tabs-and-navigation/menu-bar.md` (Delete in the edit group), `shortcuts.md` (`Delete` row),
  `agents/boards/files-and-app-access.md` (`trashFile` may reject).

## Concerns (decided)

- **Focus on the move question is Cancel**, although a move can be undone: the bin behavior rests on checks that cannot
  cover every drive type, and a caller that names nothing is safe (epic decision).
- **`failed` offers a permanent delete** (D3), and its text warns that a folder in use may be partly removed.
- **`no-answer` offers nothing**: the OS may still move the item later.
- A file-symlink and a volume mounted into a folder (its capacity is read from the drive root) are not verified.
- Left to other items: EDT-2 (`..` row in `list()`), UI-1 / UI-2.

## Acceptance criteria

- [x] Single and several deletes from the tree, folder page, script library and menu-bar folders move to the bin.
- [x] No permanent delete happens without a question that says "permanently" and "cannot be undone".
- [x] A file larger than the bin and a name ending in a dot or space are never passed to `shell.trashItem`.
- [x] A folder with an open file in a subfolder is moved without a hang.
- [x] Transfers, `app.fs`, board/Mneme/link trees behave as before; board `trashFile` signature unchanged.
- [x] A test run puts one item in the user's bin.

## Files changed

| File | Change |
|---|---|
| `src/main/file-trash.ts`, `src/main/file-trash-windows.ts` | New: trash owner and Windows pre-checks |
| `src/main/test-mode/trash.ts` | New: test trash folder |
| `src/main/path-watch-service.ts` | `releaseWatchersInside` |
| `src/main/board-host/rpc/files.ts` | `trashFile` uses `trashPath` |
| `src/ipc/contracts/files.ts`, `src/ipc/main/files-handlers.ts` | `moveToTrash`, `TrashOutcome` |
| `src/shared/platform-features.ts` | `files.trash` |
| `src/renderer/content/tree-providers/tree-provider-capabilities.ts` | `TreeTrashCapability`, `deleteMode` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `trash` capability |
| `src/renderer/components/tree-provider/delete-actions.ts` | New: delete flows |
| `src/renderer/components/tree-provider/item-crud-actions.ts`, `plural-actions.ts`, `provider-item-controller.ts` | Delete flows moved out |
| `src/shared/i18n/en/menus.ts` | New keys |
| `integration-test/tests/sidebar/explorer/explorer.test.mjs`, `editors/folder/folder-view.test.mjs`, `helpers/sidebar-helpers.mjs` | Tests |
| Guides and `doc/` listed above | Docs |

No change: `TransferRun.ts`, `copy-files.ts`, `api/fs.ts`, `api/types/*.d.ts`, `assets/editor-types/*`, `ProxyTreeProvider.ts`,
`MnemeTreeProvider.ts`, `LinkTreeProvider.ts`, `TreeProviderViewModel.ts` and `CategoryViewModel.ts` (they already call
`ProviderItemController`), `item-menus.ts`, `dialog-buttons.ts`, `board-shim`, `port-protocol.ts`, `run.mjs`.
