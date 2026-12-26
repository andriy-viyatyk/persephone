# US-2614: Main owns the list of registered toolsets

Epic: [EPIC-282](../../epics/EPIC-282.md). Source: CAT2-2, CAT2-B5, CAT2-B8 and two small items of
[03-catalogs-tools.md](../../reviews/code-review-2026-12-24/03-catalogs-tools.md) (`registered-tools.ts` `initialized`, "Remove from tools").

## Goal

One list of registered toolsets for all windows, owned by main. Unregistering stops a toolset in every window, also a call that waits or runs.
The registration of a catalog toolset ends in main together with its folder.

## Background (verified in the present code)

- `src/renderer/api/tools/tools-trust.ts` (`toolsTrust`): each window holds its own copy of `<userData>/data/trustedTools.txt` (one path per
  line; read with `trim` and empty lines dropped; written with `join("\n")`). `trust` / `untrust` read, then write. Comparison:
  `fpNormalizeForCompare` = `resolvedPathCompareKey(path.resolve(p))`, exact folder.
- `registered-tools.ts`: enumerates `toolsTrust.listPaths()`; re-enumerates on `subscribePaths` and `refresh()`. `refresh()` reads manifests,
  not the list.
- `tool-executor.ts`: `executeToolById` -> `ensureInitialized` -> `executeTool` -> `await loadDotEnv` -> `proc.execute` (`runner:start` IPC) ->
  `appendToolLog(toolsetRoot)` after the run.
- **Who runs a tool:** only the call tree (`scripting/ai-vision/namespaces/tools.ts` `ToolsNode.execute`). Agents and scripts (`app.call`,
  `AppWrapper`) reach the same node. The toolset editor runs nothing; the "test-run" in the comment of `executeTool` does not exist.
- **Who registers:** `createToolsetWithConsent` (`toolset-operations.ts`, `showRegisterToolsetDialog`), `openToolsetForPage`
  (`editors/board/BoardsPanelEditorModel.ts`, same dialog), catalog install (`toolsetCatalogItem.confirmInstall` -> `grantTrust`), and
  `toolsetCatalogItem.registerPublished`.
- `src/main/processes/command-runner.ts` owns every process (`startJobTo`, `killJob` = tree kill); `ipc/main/command-runner-handlers.ts` binds
  the renderer channels.
- `src/main/catalog/catalog-install-service.ts`: `install`, `revert`, `removeRecorded`, `dropDeleted` run inside the item's root and source
  lock. Registration is not known there. `catalog-install-kinds.ts` is the extension point per kind.
- Pattern: `main/site-extensions/site-extension-trust-service.ts` (`JsonFileStore` + `LockedList` + snapshot event) and
  `renderer/api/site-extensions/site-extension-trust.ts` (`MainSnapshotMirror`).
- `main/storage/json-file-store.ts` reads and writes JSON only; its atomic write, lock handling and keep-aside are what this file needs.

## Findings

| Finding | Verdict, cause, trigger |
|---------|-------------------------|
| CAT2-2 | Confirmed. The list that decides what may run has one copy per window; two windows can overwrite each other's change. |
| CAT2-B5 | Confirmed. `dropDeleted` drops the record, the line stays; `checkInstalled` refuses an install over a trusted root ("already registered from another folder"). Trigger: delete `data/tools/<id>` by hand, install again. |
| CAT2-B8 | Confirmed. Window B keeps its copy until something calls `toolsTrust.load()`; `refresh()` and `executeToolById` do not. |
| `initialized` | Confirmed. `ensureInitialized` sets the flag before the load: a second caller gets an empty list; a locked file leaves it empty for the session. |
| "Remove from tools" | Confirmed. `BoardsSecondaryView.removeToolset` only untrusts; a catalog item then shows in no list. |
| New: log after removal | `appendToolLog` writes into the toolset folder after the run. A run that ends after an uninstall creates the folder again, and the next install refuses it as a foreign folder. |
| New: running tool blocks uninstall | The working directory of a tool is its folder. On Windows `fs.rm` cannot remove it, so the removal ends half done (to be shown by test 7). |
| New: publish registers again | `registerPublished` trusts the root if it is no longer trusted. `findLocal` requires a registered toolset, so this only matters when the user removed it during the publish: it then undoes the removal. |

The epic design holds. One choice within it: the question "is it registered" is not a separate call before the start; main answers it inside the
start message itself, so there is nothing between the answer and the process.

## Design

### Owners

| Rule | Owner |
|------|-------|
| The list, its file, which lines count, the comparison key | `main/toolsets/toolset-trust-service.ts` (new) |
| A tool process runs only while its toolset is registered and not being removed | `main/toolsets/toolset-runs.ts` (new) |
| Killing a process | `command-runner.ts` (existing) |
| Permission of an installed item ends with its folder | `CatalogInstallKind.permission` in `catalog-install-kinds.ts` |
| Remove a toolset from the Tools list | `renderer/api/catalog/toolset-removal.ts` (new) |

### Start and stop of a tool

1. The executor sends `runner:start` with `toolsetRoot`.
2. The handler in main calls `startRendererJob`. It checks `mayRun(root)` and spawns **synchronously in the same turn**. It must not `await`:
   `stdin` of the job follows the start message, and a job that does not exist yet drops it. The list is in memory; a list that was never read
   counts as not registered.
3. A removal processed before the start message refuses the start. A removal processed after it finds the job and kills it. There is no third case.
4. `toolsetTrustService.onChange` stops every job whose `toolsetRoot` is no longer registered, for all windows (jobs live in main).
5. A stopped or refused run: main sends the buffered output, then `runner:error` with `code: "TOOLSET_NOT_REGISTERED"` and a sentence, then
   kills the tree. The caller gets a normal `ToolRunResult` with `ok: false` and that sentence in `error`. No log entry is written for it.

### First read of the file

| File | Result |
|------|--------|
| existing | Lines read as today. Not rewritten. |
| missing | Empty list. No file until the first change. |
| empty | Empty list. |
| locked | Empty list, `LockedList` reads again (and on every `getToolsetTrust`), no tool starts, every change is refused, broadcast when read. |
| not text | Kept as `trustedTools.txt.<time>.bad`, reported once (`main.dataResetTrustedToolsets`), empty list. |

Text means: UTF-8 with or without BOM, or UTF-16 with BOM (what the renderer reads today), and no NUL character after decoding. A line that is not
`path.isAbsolute` stays in the file on every write and is left out of the snapshot. Two spellings of one folder appear once in the snapshot.
Every change reads the file again first (as `trust` does today), so a line added by hand is not overwritten.

### Catalog operations in main (inside the root and source lock)

| Operation | Order | When a step fails |
|-----------|-------|-------------------|
| `install` | If nothing is at the target path: `permission.revoke(root)`. Then files, record. | Locked list: install refused before any file. A later failure: the stale line is gone, which is correct. |
| `removeRecorded`, folder deleted | `assertWritable` -> `holdRuns` -> `fs.rm` -> `revoke` -> record -> index | Locked list: nothing changes. `rm` fails: registration and record stay, retry works. `revoke` or record fails: the record stays for a missing folder, the next `reconcile` ends both. |
| `removeRecorded`, folder kept | `assertWritable` -> `holdRuns` -> record -> `revoke` -> index | Record fails: nothing changed. `revoke` fails: the folder is a normal registered toolset in the Tools list and can be removed there. |
| `revert` of an install | `holdRuns` -> cleanup -> `revoke` -> record | As today; the line is removed only after the files. The renderer already revokes first, so this is a no-op there. |
| `dropDeleted` | `revoke` (only for a folder that an install made; an author's folder keeps its registration, because it can come back) -> record | `revoke` fails: the record stays and the next `reconcile` tries again. |

The order "record last" for a deleted folder makes the record the reminder; "record first" for a kept folder keeps the item visible.
`holdRuns` releases in `finally`; while held no tool of the folder starts, and its processes are gone (or 5 s passed) before files are deleted.

## Implementation plan

Write the tests first and run them on the unfixed code.

**Done (2026-12-24):** steps 1-6 as written. Step 7 is left to the end of the epic, except the `toolsTrust` row of `boards-api.md`, which the
document check of `npm run lint` rejected after the change.

### 1. Store format: `src/main/storage/json-file-store.ts`

Smallest extension, no second store:

```ts
// JsonFileStoreOptions
/** The format of a file that is not JSON. `parse` throws for a file that is not of this format. */
format?: { parse(content: Buffer): unknown; serialize(value: T): string };
```

`parse()`: `const raw = this.options.format ? this.options.format.parse(content) : JSON.parse(content.toString("utf8"));`
`serialize()`: `this.options.format?.serialize(value) ?? JSON.stringify(value, null, this.options.indent ?? 2)`. Extend the class comment.

`data-file-notices.ts`: add `"main.dataResetTrustedToolsets"`. `src/shared/i18n/en/main.ts`:
`dataResetTrustedToolsets: { message: "The list of registered toolsets could not be read and was reset; toolsets must be registered again. The old file was kept as {copy}" }`.

### 2. IPC contract

- New `src/ipc/contracts/toolsets.ts`:
  ```ts
  export interface ToolsetTrustSnapshot { revision: number; paths: string[] }
  export interface ToolsetsApi {
      getToolsetTrust: () => Promise<ToolsetTrustSnapshot>;
      trustToolset: (root: string) => Promise<ToolsetTrustSnapshot>;
      untrustToolset: (root: string) => Promise<ToolsetTrustSnapshot>;
  }
  export interface ToolsetsEvents { eToolsetTrustChanged: EventObject<ToolsetTrustSnapshot> }
  ```
- `src/ipc/api-types.ts`: add both to `Api` and `EventApi`, export the snapshot type.
- New `src/ipc/main/toolset-handlers.ts` (`initToolsetHandlers`, `bindDomain<ToolsetsApi>`); add it to the list in `ipc/main/controller.ts`.
- `src/ipc/contracts/boards.ts`: `uninstallCatalogItem` returns `Promise<{ revokedRegistration: boolean }>`.

### 3. `src/main/toolsets/toolset-trust-service.ts` (new)

- Store: `new JsonFileStore<string[]>("trustedTools.txt", { format: lineFormat, validate: Array.isArray, defaultValue: () => [], notice })`.
  `lineFormat.parse`: decode (see above; `new TextDecoder(..., { fatal: true })`), split on `\n`, trim, drop empty. `serialize`: `join("\n")`.
- `SerialQueue` + `LockedList`, as `SiteExtensionTrustService`. Locked message: "The list of registered toolsets is locked by another program,
  so nothing was changed. Close that program and try again."
- `toolsetKey(root)` (exported): `resolvedPathCompareKey(path.resolve(root))`.
- Members: `init()`, `getSnapshot()` (`init`, then `list.readNow()` in the queue), `isRegistered(root)` (sync), `assertWritable()`
  (`list.require()` + re-read, throws when locked), `trust(root)` (rejects a root that is not an absolute string; no write when present),
  `revoke(root): Promise<boolean>` (removes every line with the key; no write when none), `onChange(listener)`. `trust` also rejects a root with a line break or NUL. The
  revision also counts the first read, so that a window's first pull reaches `subscribePaths`.
- `mutate`: `require` -> re-read -> change the lines -> `store.save` -> then memory, `revision++`, notify listeners and
  `openWindows.send("eToolsetTrustChanged", snapshot)`. A failed save changes nothing in memory. A re-read that differs also bumps and notifies.
- `src/main/app/main-services.ts`: start entry "toolset trust initialization", same phase and shape as the site-extension trust one.

### 4. Processes

- `src/ipc/runner-channels.ts`: `RunnerStartMsg.toolsetRoot?: string` ("main starts it only while this toolset is registered");
  `code?: string` on `RunnerErrorMsg` and `IExecuteError`; `export const TOOLSET_NOT_REGISTERED = "TOOLSET_NOT_REGISTERED"`.
  `proc.d.ts` stays (the drift check accepts an optional field).
- `src/shared/execute-handle.ts`: keep the error as `{ message, code }` and pass `code` to the `error` callbacks (also the late replay).
- `command-runner.ts`: `Job.toolsetRoot` (copied in `startJobTo`), `Job.closed` callbacks run by `cleanup`, and
  `stopToolsetJobs(matches: (root) => boolean, message: (root) => string): Promise<void>`: for each matching job `flush`, send `runner:error`
  with the code, `killJob`; resolve when all are cleaned up or after `STOP_WAIT_MS = 5000`.
- `src/main/toolsets/toolset-runs.ts` (new):
  - `startRendererJob(event, msg)`: without `toolsetRoot` -> `commandRunner.start`. With it and `!mayRun(root)` -> send `runner:error` with the
    code to `event.sender`, start nothing. Else `commandRunner.start`. No `await`.
  - `mayRun(root)` = `isRegistered(root)` and the key is not held.
  - `holdToolsetRuns(root): Promise<() => void>`: count the key as held, `await stopToolsetJobs`, return the release.
  - At module load: `toolsetTrustService.onChange(() => void stopToolsetJobs((root) => !toolsetTrustService.isRegistered(root), ...))`.
  - A job that was told to stop is not told again.
  - Messages (agent-facing, English): refused "The toolset at \"<root>\" is not registered, so the tool was not started."; stopped "... was
    unregistered while the tool ran, so the tool was stopped."; held "... is being removed, so the tool was stopped / not started."
- `command-runner-handlers.ts`: `runner:start` -> `startRendererJob`.

### 5. Catalog service

- `catalog-install-kinds.ts`:
  ```ts
  /** The permission to run an installed item, keyed by its folder. */
  permission?: { assertWritable(): Promise<void>; holdRuns(root: string): Promise<() => void>; revoke(root: string): Promise<boolean> };
  ```
  Set for `toolset` only. No `kind === "toolset"` test in the service.
- `catalog-install-service.ts`:
  - `install`: after `assertTreesSafe`, before `hide`: `if (await isMissing(target.root)) await permission?.revoke(target.root);`
    (`lstat`; only `ENOENT` counts).
  - `removeRecorded`: the two orders of the table; return `{ revokedRegistration }`. `uninstall` returns it (`false` when there was no record).
  - `revert` (install branch) and `dropDeleted`: as in the table.
- `ipc/main/board-handlers.ts`: unchanged in shape; the handler already returns the service result.

### 6. Renderer

- `tools-trust.ts`: becomes `class ToolsTrust extends MainSnapshotMirror<ToolsetTrustSnapshot>`, initial `{ revision: 0, paths: [] }`,
  `revisionOf` = `revision`.
  `load()` overrides with `reload()` (callers expect a fresh list). `isTrusted`, `listPaths` keep their signatures. `subscribePaths` calls
  `start()` and subscribes with the selector `snapshot.revision`, so a pull without a change does not re-read every manifest.
  `trust` / `untrust`: `this.apply(await api.trustToolset(root))`. Rewrite the header comment; keep "not on `app` or script types".
- `registered-tools.ts`:
  ```ts
  // before
  if (this.initialized) return;
  this.initialized = true;
  await toolsTrust.load(); await this.refresh();
  // after
  this.initialization ??= (async () => { await toolsTrust.load(); await this.refresh(); this.initialized = true; })()
      .catch((error: unknown) => { this.initialization = undefined; throw error; });
  return this.initialization;
  ```
- `namespaces/tools.ts`: `search`, `execute`, `unregisterToolset` use `await registeredTools.ensureInitialized()` instead of
  `requireInitialized()`. Help of `execute`: `ok: false` when the toolset is unregistered or removed before or during the run. Help of
  `unregisterToolset`: running tools of it are stopped.
- `api/proc.ts`: a second export `executeToolsetProcess(command, toolsetRoot, options)` sharing the transport code with `proc.execute`. It is not
  a member of `proc`.
- `tool-executor.ts`: use it; `finalize` takes the code. With `TOOLSET_NOT_REGISTERED`: `error` is the message without "Failed to start tool:",
  and `appendToolLog` is skipped. Remove "and the test-run" from the comment.
- `tool-log.ts` `appendToolLog`: `if (!(await fs.exists(toolsetRoot))) return;`
- `catalog-item-kind.ts`: `revokeTrust` becomes optional ("kinds whose permission main does not end").
  `catalog-item-lifecycle.ts` `uninstall`: `revokedTrust = removed.revokedRegistration || (await this.policy.revokeTrust?.(record) ?? false)`.
- `toolset-catalog-item.ts`: delete `revokeTrust`; `registerPublished` becomes `() => registeredTools.refresh()`. `captureTrust`, `grantTrust`,
  `checkInstalled` stay.
- New `api/catalog/toolset-removal.ts`, `removeToolsetFromTools(root)`: find the record of `catalogLifecycles.toolset.records()` by
  `fpNormalizeForCompare(root)`; with a record `lifecycle.uninstall(id)` (its own question); else `toolsTrust.untrust(root)` and the
  `shell.removedFromTools` message. A failure is notified as `ToolsetCatalogSurface.perform` does.
- `BoardsSecondaryView.ts` and `TrustedToolsListView.ts`: both menu items call it; delete their `removeToolset`.

### 7. Developer and user docs

`doc/architecture/board-catalogs.md` (registration ends in main); key-files rows for the three new main and renderer modules
(`boards-api.md`, `catalogs.md`); `assets/guides/agent-tools.md` (removal stops running tools; "Remove from tools" on a catalog toolset removes
the item).

## Tests

The tests are written. Shared steps are in `integration-test/tests/tools/helpers.mjs` (hold tool, process checks, a second window,
`answeredCall`, which returns how a call that asked a question ended).

Helpers: a `hold.cjs` tool that writes its pid to `started`, ends when `release` exists or after 20 s, then writes `finished`. A "process is gone"
check uses `process.kill(pid, 0)` in the test host, in `ctx.waitFor`. Address both windows as `windows[i]`; open the second one with
`ctx.app.window.openNew()` after registration and close it in `finally`. Start a long call without `await` and give it a `catch`.

In `integration-test/tests/tools/agent-tools/agent-tools.test.mjs`:

| # | Name | Steps | Fails on unfixed code | requires |
|---|------|-------|-----------------------|----------|
| 1 | US-2614 unregistering in one window stops the tool running in another | Register `hold`; open window B; run `windows[B].tools.execute`; wait for `started`; `windows[0].tools.unregisterToolset`; await the result: `ok` false, `error` says unregistered; pid gone; no `finished`; no log entry. Another call in B says unknown tool. | The process keeps running | launch |
| 2 | US-2614 a toolset registered in one window is listed in the other | Open window B first; register in window 0; wait for `windows[B].tools.toolsets["name"].valid`; execute in B succeeds. | Never listed in B | launch |
| 3 | US-2614 a call that has not started yet does not start | Open window B; in window 0 (`windows[0].window.screen.evaluate`) wrap `window.electron.ipcRenderer.sendMessage` to queue every `runner:*` message; execute in window 0; wait until queued; unregister in B; restore and send the queue in order; `ok` false, "not started", no `started` file. | The tool runs | launch |
| 4 | US-2614 a list that is not text is kept aside and reported | `ctx.restartApp` writing bytes with NULs to `trustedTools.txt`; expect one `.bad` copy with the same bytes, one alert naming it, an empty list. | No copy, no alert | launch |
| 5 | US-2614 a list locked at start arrives later and is not replaced | Register one toolset, add a relative line; `ctx.restartApp` with `lockFile`; `tools.search` is empty, `createToolset` + confirm of a second folder fails and the bytes are unchanged; release; wait (70 s limit) until the first toolset is listed without a restart; register the second; both lines and the relative line are in the file, the relative one is not listed. | The list stays empty for the session | launch, windows |

In `integration-test/tests/tools/catalog/catalog-install.test.mjs` (fixture remote as in that module):

| # | Name | Steps | Fails on unfixed code | requires |
|---|------|-------|-----------------------|----------|
| 6 | US-2614 a toolset whose folder was deleted, and one with a stale registration, install again | Install; delete the folder with Node `rm`; install again: succeeds, tool runs. Remove it; `ctx.restartApp` adding the target path to `trustedTools.txt`; install: succeeds. | "already registered from another folder" | launch, git |
| 7 | US-2614 removing an installed toolset stops its running tool | Toolset with `hold.js`; run it; remove with "Delete"; result `ok` false; pid gone; folder, record and line are gone; the folder does not come back. | Removal is incomplete or the tool keeps running | launch, git, windows |
| 8 | US-2614 a registration that cannot be written during a removal is ended later (failure in the middle) | Install; `lockFile(trustedTools.txt, "Read")`; remove: error, folder gone, record present; release; `tools.catalog.install` of the same id shows the question and succeeds; after removing it, no line and no record. | The record is gone and the stale line refuses the install | launch, git, windows |
| 9 | US-2614 "Remove from tools" in the Boards panel removes the catalog toolset | Install; open a page with the Explorer on the data `tools` folder; `panels.explorer.openBoards()`; switch to Tools; right-click the row; `menus[0].click ["remove-from-tools"]`; answer "Remove toolset?" with "Delete"; folder, record and line gone. | No question; folder and record stay | launch, git |

Existing tests that must still pass: the confirmed-install test and the source-removal test of `catalog-install.test.mjs`,
`item-lifecycle.test.mjs` "name conflict blocks only the conflicting item", `install-record.test.mjs` US-2544, and the registration tests of
`agent-tools.test.mjs`.

Details found while writing them:

- Test 6 counts an install as done only when the question was asked, the call did not fail, and the folder, record and line exist. `tools.search`
  cannot show it: it still lists the toolset whose folder was deleted.
- Test 9 switches the panel with `[data-name="boards-tools-switch"] button[role="radio"]:has-text("Tools")`.

Not tested: the publish path no longer registering (the removal would have to fall inside one publish call; the change deletes the code).

## Test results

On the unfixed code, 2026-12-24, with `--with git`, 0 skipped. All nine fail; there are no guards.

| # | Result | Failure |
|---|--------|---------|
| 1 unregistering stops the tool in another window | failed | `Expected {"processGone": false} toEqual {"processGone": true}.` |
| 2 registered in one window, listed in the other | failed | `the second window lists the toolset` ... `Unknown toolset "Us2614Shared". Valid indexes: (none); valid names: (none).` |
| 3 a call that has not started does not start | failed | `Expected {"ok": true, "started": true} toEqual {"ok": false, "started": false}.` |
| 4 a list that is not text | failed | `Expected {"copies": [], "alerts": 0, "tools": 0} toEqual {"copies": [<the written bytes>], "alerts": 1, "tools": 0}.` |
| 5 a list locked at start | failed | `the list arrives without a restart` / `Timed out after 70000 ms waiting for callback; last value: false` (before that, `createToolset` failed with `EBUSY ... trustedTools.txt` and wrote nothing) |
| 6 deleted folder, stale line | failed | both installs: `A toolset named us2614-<id> is already registered from another folder.` |
| 7 removing stops the running tool | failed | `Expected {"processGone": false, "folder": true, "record": true, "line": true} toEqual {all false, "processGone": true}.` The uninstall itself answered `Toolset removal was incomplete and can be retried: EBUSY: resource busy or locked, rmdir ...` |
| 8 registration cannot be written during a removal | failed | `Expected {"failed": true, "folder": false, "record": false, "line": true} toEqual {..., "record": true, ...}.` |
| 9 "Remove from tools" on a catalog toolset | failed | `Expected {"title": "", "folder": true, "record": true, "line": false} toEqual {"title": "Remove toolset?", "folder": true, "record": true, "line": true}.` |

The finding "a running tool blocks uninstall" is confirmed by test 7.

After the fix, 2026-12-24, with `--with git`: tests 1-9 pass (5 in `agent-tools`, 4 in `catalog`), 0 failed, 0 skipped. The affected existing
tests pass: `agent-tools` "registered" (3) and "toolset editor" (2), `catalog-install` "confirmed install" and "source removal detaches",
`item-lifecycle` "name conflict blocks only", `install-record` US-2544 (2).

Three tests were wrong and are corrected:

- Test 5 read `toolsetName` from a `tools.search` result; the field is `toolset`, so it could never see a listed toolset.
- Test 7 expected the result from the `tools.execute` call itself. The removal's question opens while that call waits, so it answers
  "pending"; the result is now read with `script.result`.
- "confirmed install" checked the pin ref as soon as the toolset left the list. The grant now ends before the pin is dropped, so it waits.

`npm run typecheck` and `npm run lint` could not end with 0 while this task was finished: another task's unfinished change (catalog
download cancel and publish review) failed them. No error is in a file or line of this task.

## Concerns (decided)

- **`tools.unregisterToolset` on a catalog toolset** still only unregisters; it takes permission away and asks nothing. Only the menu item changes.
- **A hand edit of the file** is read at the next change or at restart, not at once.
- **A hand edit saved in an ANSI code page** with non-ASCII letters is "not text": kept aside and reported, nothing is lost.
- **A process that ignores the stop signal** (Linux) or keeps a pipe open: the hold ends after 5 s, `rm` then behaves as today.
- **A locked list refuses an install before the download is placed**, not at registration as today.
- **Boards** share the execute handle but never send `toolsetRoot`; no `window.persephone` change, no `BOARD_BRIDGE_VERSION` bump.
- **Scripts with `app.proc`** can run any command; that is not a tool run.
- **Older versions** read the same file in the same format.
- **Shared code with other tasks:** US-2615 changes `install`, `update`, `revert` and the `fs.rm` of `removeRecorded` (unpatched `fs`) in
  `catalog-install-service.ts`; keep the permission steps around its new file steps. US-2617 changes `publishItem` in
  `catalog-item-lifecycle.ts`. US-2620 appends keys to `data-file-notices.ts` and `en/main.ts`.

## Acceptance criteria

- Main alone reads and writes `trustedTools.txt`; same name and format; every window shows the same list without a restart.
- After an unregistration returns, no tool of that folder starts in any window, its running processes are being killed, and each caller gets
  `ok: false` with the reason.
- Install over a deleted folder or a stale line works; an uninstall leaves no line and no folder; a failed step behaves as in the table.
- A locked list is never overwritten; a file that is not text is kept and reported; lines that are no absolute path stay.
- No new way to register; `registerPublished` registers nothing.
- A failed first load is retried by the next caller.
- "Remove from tools" on a catalog toolset removes the catalog item.
- Tests 1-9 pass with 0 skipped; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `src/main/toolsets/toolset-trust-service.ts` | New: the list |
| `src/main/toolsets/toolset-runs.ts` | New: start gate, hold, stop |
| `src/main/storage/json-file-store.ts` | Optional `format` |
| `src/main/storage/data-file-notices.ts`, `src/shared/i18n/en/main.ts` | One key |
| `src/main/processes/command-runner.ts` | Toolset root on a job, `stopToolsetJobs` |
| `src/main/catalog/catalog-install-kinds.ts`, `catalog-install-service.ts` | `permission`, orders |
| `src/main/app/main-services.ts` | Init entry |
| `src/ipc/contracts/toolsets.ts`, `src/ipc/main/toolset-handlers.ts` | New |
| `src/ipc/api-types.ts`, `src/ipc/main/controller.ts`, `src/ipc/contracts/boards.ts`, `src/ipc/main/command-runner-handlers.ts`, `src/ipc/runner-channels.ts` | Wiring, fields |
| `src/shared/execute-handle.ts` | Error code |
| `src/renderer/api/proc.ts` | `executeToolsetProcess` |
| `src/renderer/api/tools/tools-trust.ts`, `registered-tools.ts`, `tool-executor.ts`, `tool-log.ts` | Mirror, retry, gate, log |
| `src/renderer/api/catalog/toolset-removal.ts` | New |
| `src/renderer/api/catalog/catalog-item-kind.ts`, `catalog-item-lifecycle.ts`, `toolset-catalog-item.ts` | Revocation in main |
| `src/renderer/editors/board/BoardsSecondaryView.ts`, `src/renderer/editors/tools-hub/TrustedToolsListView.ts` | Shared removal |
| `src/renderer/scripting/ai-vision/namespaces/tools.ts` | Await init, help |
| `integration-test/tests/tools/agent-tools/agent-tools.test.mjs`, `tools/catalog/catalog-install.test.mjs`, `tools/helpers.mjs` (new) | Tests 1-9 |
| `integration-test/tests/tools/catalog/catalog-install.test.mjs` | Two test corrections |
| `doc/architecture/key-files/boards-api.md` | `toolsTrust` row |
| Docs of step 7 | End of the epic |

## Files that need no change

`toolset-operations.ts`, `tool-search.ts`, `tool-scaffold.ts`, `tools-manifest.ts`, `dotenv.ts`, `BoardsPanelEditorModel.ts`,
`ToolsetEditorView.ts`, `ToolsetEditorFacade.ts`, `ToolsetCatalogSurface.ts`, `catalog-install-store.ts`, `locked-list.ts`, `durable-file.ts`,
`site-extension-catalog-item.ts`, `site-extension-trust-service.ts`, `renderer/api/types/proc.d.ts`, `board-shim.ts`, `board-host/rpc/events.ts`.
