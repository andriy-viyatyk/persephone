# US-2615: A catalog checkout prepares, then applies

Epic: [EPIC-282](../../epics/EPIC-282.md). Findings: CAT2-4, CAT2-B3, CAT2-B4 of
[03-catalogs-tools.md](../../reviews/code-review-2026-12-24/03-catalogs-tools.md); the small items "a clone that was cut off" and "a fetch
that hits its limit"; the backlog rows "Removing a catalog item or board folder that holds an `.asar` file can fail in main" and "Git board
install into a folder with a missing parent".

## Goal

A network problem, a cancel or a failed file write never leaves a half-changed item, a blocked repository or a running Git process. An
interrupted item can be installed, updated or removed again without help.

## Background

- `CatalogCheckoutService` (`src/main/catalog/catalog-checkout.ts`): `install` runs `read-tree -u --reset` with lazy fetch; `switch` runs
  `read-tree -u -m` and rolls back with `read-tree -u --reset`. `BoardCheckoutService` (`src/main/board-catalog/board-checkout.ts`) has its
  own `read-tree -u` in `install` and `discard`. `updateCatalogFolderToTip` (`catalog-release.ts`) has a fourth.
- No command of these has a time limit, except the rebase (300 s). Nothing removes `<index>.lock` or a pin lock.
- `CatalogRepository.fetchObjectBlobs` / `fetchMissingBlobs` (`catalog-repository.ts`) fetch named blobs through `fetch --stdin`.
- `execute` (`src/main/git/git-runner.ts`) implements a deadline as an `AbortSignal` of simple-git.
- Network calls with a deadline: `catalog-repository.ts` (clone, fetch, `ls-remote`, blobs), `board-checkout.ts` `networkRaw`,
  `catalog-remote-update.ts`, `git-push.ts`, `host-pull-request.ts`.
- Catalog sources can be `https://` or `ssh://`.
- Removal in main uses the asar-patched `fs` (`catalog-install-service.ts` `removeRecorded`, `cleanupCreatedInstall`).
  `src/main/os/path-watch-paths.ts` already loads `original-fs`.
- The renderer shows no progress for a toolset or extension install. Boards use `ui.showProgress`. `createProgress(label, {cancelLabel})`
  (`uikit/Progress/progressModel.ts`) has a Cancel button (`data-name="progress-cancel"`).

## Findings

| Finding | Verdict |
|---|---|
| CAT2-4 | Confirmed: four places spell `read-tree -u`. |
| CAT2-B3 | Confirmed. A killed Git leaves `<index>.lock`, `refs/persephone/installed/<digest>.lock` and, on a ref delete, `packed-refs.lock`. |
| CAT2-B4 | Confirmed (was PLAUSIBLE). Git waited 400 s with the index lock held and ended only because it was killed. |
| Deadlines (new) | **The existing deadlines do not stop Git on Windows.** The abort kills only the `cmd/git.exe` launcher. The real `git`, `git fetch` and `git-remote-https` keep running and keep the index lock. |
| Rollback (new) | Today's rollback (`read-tree -u --reset current`) restores changed files but leaves the files that the new release added. The next update is then refused: an untracked file would be overwritten. |
| Install failure (new) | When `read-tree` fails during an install there is no index, so nothing is removed: the folder stays with the files written so far. |
| Cut-off clone | Confirmed: `ensureClone` clones straight into `catalog.git`. |
| `.asar` | Confirmed for a valid archive (`EBUSY`). An invalid one was removed. |
| Missing parent | Confirmed: `rev-parse` with `--work-tree` two missing levels deep ends with `fatal: Invalid path`. One missing level works. |

### Proof

Bundled Git 2.56.1, throwaway repositories in the scratch folder, a local smart-HTTP server (`git upload-pack --stateless-rpc` behind
`node:http`) with switchable modes: `silent` (accepts, sends nothing), `silent-post` (answers the ref list only), `half` (half of the pack,
then nothing), `trickle`.

**Stalled lazy fetch.** `git clone --bare --filter=blob:none`, then `read-tree -u --reset <tree>` in each mode. All three were still
waiting with `<index>.lock` present after 400 s.

**Index lock.** `git update-index --index-info` with an open stdin.

| Step | Result |
|---|---|
| `fs.rename` of the lock while it lives | `EBUSY` |
| `read-tree` while it lives | exit 128, `Unable to create '...lock': File exists` |
| `update-index -q --refresh` while it lives | exit 0, silent |
| after `taskkill /T /F` | lock stays, `rename` works, `read-tree` gives the same `File exists` text |

So Git's text cannot tell a held lock from a left one. The rename probe can.

**Ref locks.** `git update-ref --stdin` with `start`, `update` or `delete`, `prepare`: `rename` of `<pin>.lock` and `packed-refs.lock`
**succeeds while the process lives**, because Git closes these files early. After a tree kill both stay, and every later `update-ref` fails.
The open-file rule does not work for them.

**Dry run.** `read-tree -n -u -m a b` against the real run:

| Folder state | Dry run | Real run |
|---|---|---|
| clean; local edit in an unchanged file; tracked file deleted | 0, nothing changed | 0 |
| local edit in a changed or removed file | 128, nothing changed | 128, nothing changed |
| untracked file at an added path (also with identical bytes); folder at an added path | 128, nothing changed | 128, nothing changed |

`read-tree -n -u --reset` changes nothing. With `GIT_NO_LAZY_FETCH=1` and all blobs missing, the dry run succeeds.

**A real run that fails in the middle.** `lock-file.mjs` with share `Read`.

| Held file | Result |
|---|---|
| a changed file | exit 128 `unable to unlink old`. All **other** files are already the new ones (added, changed, removed). Index unchanged. No lock left. |
| a removed file | exit 0 with a warning. Index new. The old file stays as untracked. |
| an existing file at an install target | exit 128. Other files written. No index. |

**Put-back prototype**, after the first row, with a local edit in an unchanged file, an untracked file, and foreign bytes at one added
path: delete the added files whose hash is the new blob, `checkout-index -f` the changed and removed ones from the old index. Result: all
release files old; the local edit, the untracked file and the foreign file untouched; `diff-files` lists only the local edit.

Also proved with a finished apply: restore through a temporary index (`read-tree <old>`, then `checkout-index -f -z --stdin`), then
`read-tree --reset <old>` **without `-u`** on the real index. The index tree is the old one and only the local edit differs.
`read-tree -m <old>` is refused there (`not uptodate`), so it cannot be used.

**An install that fails on a long name.** A tree with `a.txt`, `m/x.txt` and a 300-character name: `unable to create file`; the first
two files exist; no index.

**Maintenance.** After a fetch Git runs `maintenance run --auto --detach` (traced). With `maintenance.autoDetach=false` it runs
`--no-detach`, also against `gc.autoDetach=true`. `gc.autoDetach=false` alone does the same.

**Missing blob on the server.** `fetch --stdin` of an unknown id: `remote error: upload-pack: not our ref <id>`. Today
`classifyCatalogError` calls this `branch-not-found`.

**Thousands of files.** 5001 missing blobs: `cat-file --batch-check` 1.6 s, one `fetch --stdin` 6 s, none missing after. No batching.

**Links and submodules.** The bare clone has `core.symlinks=false` on Windows: a `120000` entry becomes a plain file. A `160000` entry
becomes an empty folder. Its id is a commit and must not be in the blob list.

**Progress.** `fetch --progress` writes about once a second while data arrives, but **nothing while the first object is incomplete**: a
single large blob was silent for 33 s of a steady transfer. In the same time `objects/pack/tmp_pack_*` grew with every chunk. A dead line
writes nothing and grows nothing. A `clone` grows `objects/pack/tmp_pack_*` in the same way.

**Killed Git on Windows** (spawned as the app does, `cmd/git.exe`, during a stalled lazy fetch).

| Kill | Survivors | Index lock |
|---|---|---|
| `child.kill()` (what simple-git does) | 5 processes, `close` never fires | held |
| `taskkill /T /F` | none, `close` fires | left, not held |

**`.asar`** (`electron.exe` with `ELECTRON_RUN_AS_NODE=1`): `fs.promises.rm` of a folder with a valid archive gives `EBUSY`.
`original-fs` removes it, but only when the patched `fs` has not opened the archive before in that process.

**Not proved.** Everything Linux (`/proc`, process group kill): check on the Linux VM at completion.

## Implementation plan

### 1. Errors: `src/shared/catalog/catalog-error.ts`

| Constant | Code | Thrown when |
|---|---|---|
| `CATALOG_LOCKED` | `catalog-locked` | a lock is held by a running process |
| `CATALOG_CHECKOUT_REFUSED` | `catalog-checkout-refused` | the dry run refuses |
| `CATALOG_DOWNLOAD_STALLED` | `catalog-download-stalled` | no data for the silence limit |
| `CATALOG_TIMEOUT` | `catalog-timeout` | a total limit |
| `CATALOG_OBJECT_MISSING` | `catalog-object-missing` | the server lacks a needed blob (`not our ref` on a blob fetch), or `localOnly` and a blob is absent |
| `CATALOG_FILES_PARTIAL` | `catalog-files-partial` | a put-back could not restore a file; the message is the list of paths |
| `CATALOG_CANCELLED` | `catalog-cancelled` | Cancel, or the window went away |

Add `"timeout"` to `CATALOG_ERROR_CODES`. `catalogErrorCodeOf` maps the stalled and total-limit codes to `"timeout"`, so a refresh result
keeps the reason. The three codes that `git-transfer.ts` throws live in `src/shared/git-transfer-error.ts` (`main/git/` may not import
catalog modules); `catalog-error.ts` gives them their catalog names. `catalog-source-actions.ts` maps it to `settings.boardCatalogErrorTimeout`.

### 2. Platform backends (owner of every platform branch here)

- `src/main/os/process-tree.ts`: `spawnOptions()` (Linux: `detached: true`) and `killTree(child)` (Windows: `taskkill /PID /T /F`, started
  **before** the parent is killed; Linux: `process.kill(-pid, "SIGKILL")`). Feature id `process.tree`. It is the third copy of this rule:
  `command-runner.ts` `treeKill` calls it; lower its `platformChecks` entry in `eslint.config.mjs`. `killTree` takes an optional signal
  (Linux only; `command-runner` keeps its `SIGTERM`).
- `src/main/os/open-file-holder.ts`: `removeIfNotOpen(file): Promise<"removed" | "open" | "absent">`. Feature id `process.openFiles`.
  - Windows: rename to `<file>.stale-<uuid>`, then remove that. `EPERM`, `EACCES`, `EBUSY` mean `open`.
  - Linux: resolve the real path; `readlink` every `/proc/<pid>/fd/*`. A match means `open`. Skip a process whose `fd` folder cannot be
    read. When `/proc` itself cannot be listed, answer `open`. Then rename and remove.
- Each of the two is an owner file (interface, `selectPlatformBackend`) with `*-windows.ts` and `*-linux.ts` beside it, as the coding
  style asks.
- `src/main/os/original-fs.ts`: the one `createRequire(__filename)("original-fs")`; `path-watch-paths.ts` imports it.

### 3. Locks: `catalog-index-store.ts`, `clearAbandonedLocks(target)`

The one rule. Call it only under the item's root and source lock.

1. `<index>.lock`: `removeIfNotOpen`. `open` throws `CATALOG_LOCKED`.
2. `<repo>/<pin>.lock` and `<repo>/packed-refs.lock`: Git closes them, so age decides. A lock younger than 30 s is waited for until it is
   30 s old. Then `removeIfNotOpen`.

**How we know that a lock is left over** (paragraph for the epic document). An index lock stays open while its Git process lives, so the
operating system answers: no process has it open. A ref lock is closed early, so that test says nothing. But every Git process that this app
starts ends inside the source lock that started it: maintenance runs in the foreground, and a limit or Cancel kills the whole process tree.
So a ref lock found inside the source lock can only belong to an orphan of a crashed app, or to nobody. `update-ref` holds its lock for
milliseconds. A ref lock that is 30 s old is left over.

**Foreground maintenance** (`git-binary.ts`, catalog Git only): config arguments `maintenance.autoDetach=false` and
`gc.autoDetach=false`, beside `core.hooksPath=` and `core.autocrlf=false`.

```ts
// before
config: ["core.hooksPath=", "core.autocrlf=false"]
// after
config: ["core.hooksPath=", "core.autocrlf=false", "maintenance.autoDetach=false", "gc.autoDetach=false"]
```

Callers: `CatalogCheckoutService.currentCheckout`, `status`, `materialize`, `dropIndex`; `installCatalogIndex`; `BoardCheckoutService.adopt`
(its first step). `dropIndex` no longer swallows a lock error.

### 4. Git with a limit or a signal: `src/main/git/git-transfer.ts` (new)

`git-runner.ts` `runGit` and `runGitInDirectory` use it when `deadlineMs`, `signal` or `silenceMs` is set. Other commands stay on simple-git.

- `git-binary.ts` exports the executable, the environment and the config arguments that `catalogGit` uses, so both runners start Git the
  same way. `GitRunOptions` gets `signal?`, `silenceMs?`, `watchDirectory?`.
- Own `spawn` with `processTree.spawnOptions()`. Success is exit code 0. An error has the message (stderr, then stdout, `\r` progress
  removed, as `outputText` does) and `gitOutput`, so `classifyCatalogError` and `classifyPushRejection` work unchanged. Keep the output cap.
- Abort, deadline and silence all call `killTree` and wait for `close`.
- `push` and `ls-remote` have a deadline, so they run here too and their whole tree is killed.
- What simple-git protected on these commands is kept: the same filtered environment (`childEnvironment` / `bundledEnvironment`), no
  shell, the URL after `--`, and a refusal of `--upload-pack`, `--receive-pack`, `--exec` and `-c protocol.*` arguments.
- **Maintenance is not part of a limited command.** Clone and fetch get `-c maintenance.auto=false`. After a successful one the
  repository runs `git maintenance run --auto` under the same source lock, with no silence or total limit (it is local). Its failure is
  logged and ignored: it never turns a finished fetch into a failed one. `runGit` does this for every `fetch` that runs with a limit or not;
  a clone runs no maintenance.
- Silence: progress is any output byte **or** a changed total size of `<watchDirectory>/objects/pack/tmp_*`, checked every 5 s.
- `GIT_SILENCE_LIMIT_MS = 180_000`. It covers the connection, a sign-in window of the credential helper, and SSH as well as HTTPS. A test
  instance reads `PERSEPHONE_TEST_GIT_SILENCE_MS` (`test-mode/git-config.ts`, `getTestGitSilenceMs`; `run.mjs` sets 10000 for owned runs).

Limits:

| Command | Silence | Total |
|---|---|---|
| clone, fetch of refs (refresh, publish tip, branch, commit, tag) | 180 s | 30 min (`GIT_NETWORK_DEADLINE_MS`): a refresh has no Cancel |
| blob fetch of a checkout | 180 s | none: a large item on a slow line must install; Cancel ends it |
| `ls-remote` | none | as today: it has no progress, and the answer is small |
| `push`, `credential fill` | none | as today (US-2617 owns push) |

Add `--progress` to every clone and fetch above. Remove the `deadlineMs` parameter chain of `refresh` / `refreshKind` / `refreshFlow`.

### 5. `src/main/catalog/catalog-materialize.ts` (new), reached only as `CatalogCheckoutService.materialize`

```ts
interface MaterializeRequest {
    from?: string;               // tree in the folder now; absent: install
    to: string;
    mode: "install" | "switch" | "restore";   // restore = discard (`--reset`)
    localOnly?: boolean;
    operation?: CatalogOperation;             // signal and commit()
    beforeApply?: () => Promise<void>;        // install: empty-folder check, record, mkdir
    afterApply?: () => Promise<void>;         // manifest check and pin; a failure puts the files back
}
```

Steps:

1. `clearAbandonedLocks`.
2. **Place for US-2618 `assertNoItemLinks`.**
3. **Prepare** (the folder, index and pin are not touched). Needed blobs: `ls-tree -r -z` of `to` for install and restore;
   `diff-tree -r -z --no-renames from to`, both sides, for switch. Drop mode `160000`. Find the missing ones with `cat-file --batch-check`
   (`noLazyFetch`). For switch, first write missing **old** blobs from the files on disk (`hash-object -w --no-filters`; an adopted ZIP
   install has files but no blobs). Restore does the same for missing blobs, so a Discard of an adopted board does not download files
   that are already there. Then fetch the new side; then the rest of the old side, whose failure is ignored. `localOnly` with a
   missing new blob throws `CATALOG_OBJECT_MISSING`.
4. `operation.commit()`: from here Cancel does nothing. **US-2618 `assertNoItemLinks` again.**
5. Dry run: switch `read-tree -n -u -m from to`; restore `read-tree -n -u --reset to`. A refusal throws `CATALOG_CHECKOUT_REFUSED`.
6. `beforeApply`.
7. Apply with `noLazyFetch: true`.
8. `afterApply`. After success, remove a file of a removed path that is still there with the old bytes (the warning case above), but not
   when an added path differs from it in letter case only.
9. A failure in 7 or 8, modes install and switch: `putBack`, then rethrow. If a file could not be restored, throw
   `CATALOG_FILES_PARTIAL`. Mode restore has no put-back: the user asked to discard, and a second Discard finishes it.

`putBack(from ?? empty tree, to)`; file work through `original-fs`; never follow a link (**US-2618 check here**):

1. Skip paths flagged `S` (`ls-files -v`).
2. Added paths: delete only when the bytes are the release's blob, or a strict prefix of it (a write that Git did not finish). Then remove
   the folders of added paths that are empty and were not there before the apply (this also keeps an empty folder that the user made). A
   gitlink folder is removed only when empty.
3. Changed, removed and retyped paths: nothing to do when the bytes are the old blob. Restore when the file is missing, is the new blob or a
   prefix of it: `read-tree from` into a temporary index (`withTempIndex`), `checkout-index -f -z --stdin`. Any other content is left.
4. Hash again and collect what is not restored.
5. Index: a failed apply has not written it. After a failed `afterApply`: `read-tree --reset from` without `-u` (switch) or `dropIndex`
   (install).

`blobIdOnDisk` (today inside `cleanupCreatedInstall`) becomes one function that both use. A symbolic link is hashed by its target text.
`cleanupCreatedInstall` stays for `revert` of an install, moves to `original-fs`, and gets the US-2618 place.

### 6. Callers

| Caller | Change |
|---|---|
| `CatalogCheckoutService.install` | `materialize({to, mode: "install"})`. `beforeApply`: check again that the folder is absent, `recordInstall`, `mkdir`. `afterApply`: pin. No `mkdir` before the download. |
| `CatalogCheckoutService.switch` | `materialize({from, to, mode: "switch", afterApply: pin})`. Delete both hand-written rollbacks. A failed pin write also restores the old pin. |
| `BoardCheckoutService.install` | `materialize` mode install. `beforeApply`: the "absent or empty" check again, then `mkdir`. `afterApply`: manifest version check, pin. Put-back removes the folder only when this install made it, so an existing empty folder stays. |
| `BoardCheckoutService.discard` | prepare and dry run run before `update-index --no-skip-worktree`; then `materialize` mode restore. |
| `updateCatalogFolderToTip` | policy gets the checkout target; `materialize` mode switch with `afterApply: update-ref`. Only `CATALOG_CHECKOUT_REFUSED` returns `false`; every other error is thrown, not reported as a conflict. Local edits in other files stay. |
| `catalog-install-service.ts` | pass the operation to `install` and `update`. `revert` and the update rollback keep `localOnly`. US-2614 adds permission steps around these calls; do not move them. |

The two shapes that change:

```ts
// switch, before
try { await runGit(gitTarget, ["read-tree", "-u", "-m", current.treeHash, next.treeHash], { noLazyFetch }); }
catch (error) { await runGit(gitTarget, ["read-tree", "-u", "--reset", current.treeHash], { noLazyFetch }); throw error; }
// after
await this.materialize(target, { from: current.treeHash, to: next.treeHash, mode: "switch", localOnly, operation,
    afterApply: () => this.raw(target, true, ["update-ref", target.pin, next.commit]) });

// rebase (updateCatalogFolderToTip), before
try { await policy.run(target, ["read-tree", "-u", "-m", baseTree, tipTree], policy.deadlineMs, false); }
catch { return false; }
// after
try { await catalogCheckoutService.materialize(target, { from: baseTree, to: tipTree, mode: "switch", afterApply: movePin }); }
catch (error) { if (isCoded(error) && error.code === CATALOG_CHECKOUT_REFUSED) return false; throw error; }
```

Missing parent: in `BoardCheckoutService.resolve`, and in `CatalogCheckoutService.resolveMappedTree` and `readMappedBlob`, run the
object reads on `{ repo }` only. They need no work tree and no index.

Removal: `removeRecorded` uses `originalFs.promises.rm`.

### 7. Clone beside, then rename: `CatalogRepository.ensureClone`

Inside `board-sources/<key>/`: remove own left-overs `catalog.git.new-*` (ignore errors), clone into `catalog.git.new-<uuid>`, rename to
`catalog.git` (retry `EPERM`/`EBUSY` a few times). On failure remove only that temporary folder. Never remove `board-sources/<key>/` or its
`discard-allowed` marker (US-2620).

### 8. Cancel

- `src/main/catalog/catalog-operations.ts` (new): `run(webContents, operationId, work)`. The operation has `signal` and `commit()`.
  `cancel(webContents, operationId)` acts only on the caller's own operation. `onWebContentsGone` (`destroyed`, `render-process-gone`,
  `did-navigate`) does the same as Cancel.
- Before `commit()` a cancel rejects the IPC call at once with `CATALOG_CANCELLED`, also while it waits in a queue or for a catalog load.
  The work checks the signal when it reaches the lock and passes it to the blob fetch. After `commit()` the operation finishes.
- `ipc/contracts/boards.ts`: `operationId?: string` on `installCatalogItem`, `updateCatalogItem`, `installGitBoard`, `switchGitBoard`; new
  `cancelCatalogOperation(operationId)`; handler in `ipc/main/board-handlers.ts`.

| Phase when cancelled | Result |
|---|---|
| queued, resolving | rejected at once; nothing was done |
| downloading | Git tree killed; no folder, record, index, pin or registration; fetched objects stay in the clone |
| applying | ignored; the operation completes |

### 9. Renderer

- `renderer/api/catalog/catalog-download-progress.ts` (new): `runCancellableDownload(label, (operationId) => promise)` with
  `createProgress(label, { cancelLabel: t("dialogs.buttonCancel") })`; the abort signal calls `api.cancelCatalogOperation`.
- Used by `CatalogItemLifecycle.install` and `update`, `installGitBoardRelease` and `switchGitBoardFiles`. Remove the `ui.showProgress`
  around the two board calls in `BoardInfoInstallModel` (Git branch) and `BoardLifecycle.switchGitBoard`, so there is one overlay.
- `CATALOG_CANCELLED` is silent: the lifecycle returns `{ installed: false, reason: "cancelled" }`, `switchGitBoard` returns `false`,
  Board Info shows nothing. A replaced board folder is put back by the existing `replaceFolder`.
- `CatalogItemLifecycle.translate` and `board-git-errors.ts` map the new codes.

### New texts

| Key | English |
|---|---|
| `tools.catalogDownloading` | Downloading {name}… |
| `tools.catalogRepositoryLocked` | Another Git process is still working on this item. Try again when it has finished. |
| `tools.catalogFilesInTheWay` | Local files in the item folder are in the way of this version. Nothing was changed. |
| `tools.catalogDownloadStalled` | The download stopped because the server sent nothing for a long time. Nothing was changed. |
| `tools.catalogTimeout` | The repository took too long to answer. |
| `tools.catalogObjectMissing` | The repository no longer has a file of this version. Refresh the catalog and try again. |
| `tools.catalogFilesPartial` | The change failed, and these files could not be put back: {files} |
| `settings.boardCatalogErrorTimeout` | The repository took too long to answer while the catalog was refreshed. |

`BOARD_BRIDGE_VERSION`: no change. `window.persephone` is not touched.

### 10. Documents and backlog

`doc/architecture/board-catalogs.md` (prepare/apply, locks, limits, cancel), `key-files.md`, the guides for Cancel and the errors. In
`doc/tasks/backlog.md`: remove the `.asar` and missing-parent rows; keep "Discard for toolsets and site extensions" (it is one
`materialize` call now, but it still needs an IPC method, two buttons, a question and a guide text: not small); add "working-copy network
commands leave Git processes on Windows" (`runWorkingCopy` has the same abort) and "publish reads an `.asar` file with the patched `fs`".

## Tests

New helper `integration-test/tests/helpers/git-http.mjs`: the smart-HTTP server with modes `ok`, `silent` (nothing is answered), `silent-post`
(the ref list is answered, `GET info/refs` and the `command=ls-refs` POST; a request for objects is not), `trickle`, a count of open
connections, and the search for the fixture's Git processes. A test routes one repository to it with
`git config --file <profile>/test-gitconfig url.http://127.0.0.1:<port>/<slug>.git.insteadOf https://catalog.test/<slug>.git`
(the longest prefix wins over the runner's rule; every Git start reads the file) and removes the line in `finally`.

Toolset cases: new module `integration-test/tests/tools/catalog/checkout-failures.test.mjs`.

| Name | Steps | Fails on the unfixed code because | requires |
|---|---|---|---|
| US-2615 an update that cannot write one file is taken back | install v1; v2 changes, adds, removes; hold a changed file (`lockFile`, `Read`); Update; release; Update | the added files stay after the failure and the second update is refused | launch, git, windows |
| US-2615 an install that fails in the middle leaves nothing | a release with a 300-character file name (`update-index --cacheinfo`) after ordinary files; Install | the folder stays with the first files | launch, git |
| US-2615 left-over lock files do not block a new install | install, note the file name in `catalog-index/`, Remove; create the index lock and the pin lock with an old time; Install | `File exists` | launch, git |
| US-2615 a fresh pin lock is waited out | as above, pin lock with a time 25 s ago | `File exists` | launch, git |
| US-2615 a held index lock is kept and explained | hold `<index>.lock` with `lockFile`; Update | raw Git text instead of the message | launch, git, windows |
| US-2615 a stalled download ends and changes nothing | install; route to `silent-post`; Update; then `ok`, Update | waits past the test limit | launch, git |
| US-2615 a slow download of one large file completes | 2 MB random blob, `trickle` with gaps of 4 s, total over 20 s | passes before too; it guards the silence rule | launch, git |
| US-2615 Cancel during the download leaves no trace and no process | route to `silent-post` (the download, not the catalog load, waits); Install; click `progress-cancel` | no Cancel button; check: no folder, record, pin, registration, open connection | launch, git |
| US-2615 a tool folder with an .asar file can be removed | install; write a valid archive into the folder; Remove | `EBUSY` | launch, git |
| US-2615 a repository clone that stalls leaves no clone | route to `silent`; add the repository; then `ok` and add again | no error within the test limit | launch, git |

Board cases: extend `integration-test/tests/boards/catalog/board-install-failures.test.mjs`.

| Name | Steps | Fails on the unfixed code because | requires |
|---|---|---|---|
| US-2615 a version switch that cannot write one file is taken back | local untracked file; hold a changed file; switch | added files stay | launch, git, windows |
| US-2615 a board installs into a folder with missing parents | install into `<work>/a/b` through the install member that takes a folder | `Invalid path` | git |
| US-2615 a board install into an empty existing folder still works | create the empty folder; Board Info Download; "Delete & continue" (the script members refuse an existing folder) | passes before too; guard | git |

Release rebase: extend `tools/catalog/publish-release.test.mjs` with "US-2615 a push that cannot take over a remote change keeps local
edits" (remote changes one file, the user another, hold the remote-changed file; Release, the only such action of a toolset). Unfixed: a conflict is
reported and the file that the remote change added stays. requires launch, git, windows.

Not tested: a closed window during a download (no user step can reach the profile afterwards from the closed window; it is the same code as
Cancel); the Linux `/proc` probe and group kill (the lock tests run on Linux, except the held-lock one).

## Test results

Run on the unfixed code (2026-12-24, dev target). Select with `--area tools/catalog` or `--area boards/catalog` (a module is a folder) and
`--test "US-2615"`. `run.mjs` sets `PERSEPHONE_TEST_GIT_SILENCE_MS=10000` for owned runs. No Git process of a fixture was left.

| Test (prefix `US-2615`) | Result | Failure text |
|---|---|---|
| an update that cannot write one file is taken back | fails | `"added": "added 2\n", "more": true`, second update `Untracked working tree file … would be overwritten` |
| an install that fails in the middle leaves nothing | fails | `{"folder": true, "record": false, "registered": false, "index": false, "pin": false}` |
| left-over lock files do not block a new install | fails | `fatal: Unable to create '…catalog-index\<digest>.lock': File exists` |
| a fresh pin lock is waited out | fails | `update_ref failed … cannot lock ref 'refs/persephone/installed/<digest>' … File exists` |
| a held index lock is kept and explained | fails | `Update failed: fatal: Unable to create '…<digest>.lock': File exists … Rollback failed: …` |
| a stalled download ends and changes nothing | fails | `Expected "still running" toContain "sent nothing for a long time"` (60 s) |
| a slow download of one large file completes | passes (guard) | |
| Cancel during the download leaves no trace and no process | fails | `the download shows a Cancel button: Timed out after 5000 ms` |
| a tool folder with an .asar file can be removed | fails | `Toolset removal was incomplete and can be retried: EBUSY: resource busy or locked, rmdir '…fixture.asar'` |
| a repository clone that stalls leaves no clone | fails | `{"asked": true, "ended": false}` (the dialog still waits after 60 s) |
| a push that cannot take over a remote change keeps local edits | fails | `"added": "added 2\n"` stays after the refused release |
| a version switch that cannot write one file is taken back | fails | `"added": "added 2\n", "nested": "added 2\n"`, second switch `refused` |
| a board installs into a folder with missing parents | fails | `fatal: Invalid path '…'` |
| a board install into an empty existing folder still works | passes (guard) | |

### After the fix (2026-12-24, dev target)

`npm run lint` passes. `npm run typecheck` has two errors, both from US-2616 in progress (`reviewBoardPush`, `reviewCatalogRelease` not
yet in the IPC contract); `typecheck-strict.mjs` passes.

| Run | Result |
|---|---|
| `US-2615`, `tools/catalog` | 10 passed, 1 failed, 0 skipped |
| `US-2615`, `boards/catalog` | 3 passed, 0 skipped |
| Existing: blocks tracked edits; confirmed install; Git replace from Board Info; a Git board removed; rolls back then updates | passed |

**To run after US-2616** (the Release dialog waits on the missing member, "Loading reviewed files…"): "US-2615 a push that cannot take
over a remote change keeps local edits"; "a toolset installed from a catalog can be edited and released"; "Release again after a pushed
release"; "Tools tab publishes a local toolset"; "Board Info publish and release"; "overlapping remote folder edit". The release rebase
through `materialize` is therefore not yet verified. No separate manual smoke test: install, update, Cancel and remove are done by the
tests. Linux (`/proc` probe, group kill) is not verified.

### Review fix (FIX1, 2026-12-25)

- An install whose put-back could not remove every file (`CATALOG_FILES_PARTIAL`) keeps its record, so Remove can delete the folder.
  The registration stays revoked.
- Such an item, one left by a crash and one unregistered by `tools.unregisterToolset` are in no list: the Search card offers **Remove**
  (`CatalogItemKind.isUnlisted`, toolset: the root is not registered; `CatalogItemSurface.unlisted`).
- Test "US-2615 a partly removed install can be removed from Search" (Windows: a deny-delete ACL on the tools folder makes the
  put-back fail): failed before (no record), passes after.
- The board test "a version switch that cannot write one file is taken back" closes its error toast.

## Concerns (decided)

- **Ref locks use age, not the open-file test** (30 s; section 3). The design rule is wrong for them (proof above).
- **"Git reports nothing" also means "the pack did not grow".** Output alone would stop a large file on a slow line.
- **Old blobs are prepared too.** The design names the new tree only; the put-back needs both sides.
- **Silence limit 180 s.** A user with a dead line has Cancel on install, update and switch.
- **SSH** gets the same watcher; no `core.sshCommand` override.
- **Restore mode (Discard) has no put-back.** It can be repeated.
- **A removed file that Windows keeps open** stays as untracked; step 8 tries once more.
- **`.gitattributes` line-end rules** in a release would make a file differ from its blob. Such a file is left and reported, never deleted.
- **A left `catalog.git` of an older version** is still repaired by a board refresh only. It holds pins, so `ensureClone` does not delete it.
- **Window closed during apply.** The apply finishes. A board without a record is US-2619's case.

## Acceptance criteria

- `read-tree -u` appears only in `catalog-materialize.ts` (the index-only `read-tree` calls stay).
- A failed or cancelled install leaves no folder (an existing empty folder stays), record, index, pin or registration.
- A failed update, switch or rebase leaves the old files, index and pin; local, untracked and `.env` files have their bytes.
- No lock is removed while a process holds it; no left lock blocks a later operation.
- A limit or Cancel leaves no Git process.
- A slow but steady download completes; a dead one ends after the silence limit with its own message.
- `npm run typecheck`, `npm run lint` and the tests above pass; a short live smoke test of install, update, Cancel and remove.

## Files changed

| File | Change |
|---|---|
| `src/shared/catalog/catalog-error.ts` | codes |
| `src/shared/git-transfer-error.ts` | new |
| `src/shared/platform-features.ts` | `process.tree`, `process.openFiles` |
| `src/main/os/process-tree.ts`, `open-file-holder.ts`, `original-fs.ts` | new |
| `src/main/os/path-watch-paths.ts`, `src/main/processes/command-runner.ts`, `eslint.config.mjs` | use the shared parts |
| `src/main/git/git-transfer.ts` (new), `git-runner.ts`, `git-binary.ts` | limits, signal, tree kill, foreground maintenance |
| `src/main/test-mode/git-config.ts`, `integration-test/run.mjs` | test silence limit |
| `src/main/catalog/catalog-materialize.ts`, `catalog-operations.ts` | new |
| `src/main/catalog/catalog-checkout.ts`, `catalog-index-store.ts`, `catalog-repository.ts`, `on-demand-catalog-repository.ts`, `catalog-release.ts`, `catalog-remote-update.ts`, `catalog-install-service.ts`, `catalog-publish-kind-service.ts` | as above |
| `src/main/board-catalog/board-checkout.ts`, `board-release.ts`, `board-catalog-repository.ts`, `board-catalog-results.ts`, `refresh-flow.ts` | as above |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | operation id, cancel |
| `src/renderer/api/catalog/catalog-download-progress.ts` (new), `catalog-item-lifecycle.ts`, `catalog-source-actions.ts` | progress, texts |
| `src/renderer/api/boards/board-git-install.ts`, `board-lifecycle.ts`, `board-git-errors.ts`, `src/renderer/editors/board-info/BoardInfoInstallModel.ts` | progress, cancel |
| `src/shared/i18n/en/tools.ts`, `settings.ts` | texts |
| tests and documents | as above |

No change: `board-index-store.ts`, `catalog-item-root.ts` (US-2618), `catalog-source-service.ts` (US-2620), `git-push.ts`,
`connection-environment.ts`, `catalog-tree-builder.ts`, `toolset-checkout-policy.ts`, the board ZIP path, the preload and board bridge.
