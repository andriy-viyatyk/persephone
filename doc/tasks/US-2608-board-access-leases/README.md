# US-2608: Board access and service leases; small items of the board platform

**Epic:** [EPIC-280](../../epics/EPIC-280.md)
**Findings:** PLAT2-B4, B5, B6, B9 and "Small items" of [02-board-platform.md](../../reviews/code-review-2026-12-24/02-board-platform.md).

## Goal

A board gets exactly the files its own trust record and its own session grant, also behind a junction and when two of its pages start
together. A trust change holds back other boards only until every consumer has the new snapshot. An open document from a board provider
notices changes again after the service restarts.

## Background

### Verified findings

All four bugs are real. B4 and B5 were reproduced with a small script outside the app (`board-file-access.ts` bundled with esbuild, the trust
service replaced by a stub, a real junction in a temp folder):

```
B5 junction board, own remembered folder:           denied
B5 junction board, the OTHER record's folder:       ALLOWED    <- not in the review
B4 first source after two calls:                    ALLOWED
B4 second source after two calls:                   denied
```

- **B4** (`src/main/board/board-file-access.ts`). `recordSourceReads` reads `this.deliveredSources.get(key) ?? new Set()`, awaits `realpath` and
  `stat`, then stores its set. Of two calls, the later one replaces the earlier one. `recordPickedPaths` has the same shape.
- **B5** (same file). `resolve`, `resolveUserPicked` and the maps `picks`, `sourceReads`, `deliveredSources` use the **real** root. `isRemembered`,
  `addFileAccessGrant`, `revokeFileAccessGrant` and `getGrant` use the **caller's** root. So a board behind a junction cannot use its own remembered
  paths. Worse: when the real folder is also a trusted root (its own record), the junction board gets **that record's** remembered files and
  folders. `spellingInScope` (changed by EPIC-279) asks both records on purpose, which has the same effect for a spelling check. Two records also
  share picks and delivered sources.
- **B6** (`src/renderer/api/module-service/module-service.ts`). `loseLease` keeps the watch and status intents. Only a request takes a new lease. A
  content document makes no request on its own, so it stays silent after a restart. A replay alone is not enough: changes made while the service
  was down are not reported.
- **B9** (`src/main/board/board-trust-service.ts`). `recheckBoardAt` waits for `queue.drain()`. A queue task awaits `publish`, which awaits
  `applyBoardServiceTrustSnapshot`, which awaits every `process.stop` (up to `SERVICE_SHUTDOWN_TIMEOUT_MS` = 2 s).

### The one rule for roots (B5)

**Grants belong to the root the caller passed** (the root as the user registered or opened it, compared with `BoardRoot` keys). **Real paths are
only used to compare files** (is the target inside the board folder, is it the granted file). Owner: `BoardFileAccessService`.

| Case | Record used | Result |
|---|---|---|
| Board opened by junction `J`, record `J` | `J` | its own folder (by real path), its own remembered paths, picks and sources |
| Board opened by junction `J`, records `J` and real `R` | `J` only | nothing from `R` |
| Board opened by real `R`, record only `J` | none | not trusted, as today (`getGrant(R)` finds nothing) |
| Board opened by real `R`, records `J` and `R` | `R` only | nothing from `J` |

So no board gets more than its own record gives. The board folder itself stays readable by both spellings (`isPathInside(boardRoot)` or
`isPathInside(realRoot)`), as today.

### What "consumers hold the new snapshot" means (B9)

`BoardTrustService.publish` calls every listener synchronously, in the order of `subscribeBoardTrustConsumers`. A listener **applies** the
snapshot before it returns; the promise it returns is only for work that ends what the old snapshot allowed.

| Listener | Applies | Waits for |
|---|---|---|
| `boardFileAccess.onTrustSnapshot` | forgets session grants of removed roots | nothing (becomes fully synchronous with the B5 key) |
| `capabilityRegistry.replace` | synchronous | nothing |
| `moduleServiceSupervisor.applyBoardServiceTrustSnapshot` | must become synchronous (today it awaits `revokePrivateMcpEndpointsForBoard` in the middle of its first loop) | process stops, MCP session closes |
| `downloadService.setBrowserUrlMaskClaims` | synchronous | nothing |
| `boardSnapshotBroadcaster.publish` | synchronous | nothing |

`onBoardAccessChanged` listeners (board watches, browser sessions) are not snapshot listeners; they stay awaited inside the queue.

`recheckBoardAt` callers rely on: `this.snapshot` (`serveBoardFile`, `mayExecute`, `openTerminal`, `BoardBrowserSessions.readScript`) and the
supervisor's trust directory and records (`start`). Both are set when `publish` returns its promise.

**Design:** the queue task ends when `publish` has returned; the caller of `setTrust`, `moveTrust`, `refresh` and `setDisabledBundledBoards` then waits
for the stops **outside** the queue. So these four still wait for both, and `queue.drain()` means "every consumer holds the snapshot". (Keeping the
queue held and adding a second gate was rejected: a change queued behind a slow stop would not be applied, while the recheck passed.)

**Security walk-through** (the promise of `recheckBoardAt`: no old permission is used after a change):

- *Removal* (`setTrust(false)`): records saved, `dropFromSnapshot`, rebuild, then `publish`: session grants forgotten, capabilities replaced, the
  service's record deleted and `process.end` run (channels closed, leases lost, pending requests failed, private MCP endpoints revoked). Only then
  does the queue end. A recheck finds no record, and `getGrant` returns nothing.
- *Reduction*: `rebuild` sets `this.snapshot` and re-checks watches and browser sessions; `publish` sets the supervisor's directory and
  `canStartService`, closes the channels, revokes MCP endpoints (`revokePrivateMcpEndpointsForBoard` deletes the grants before its first `await`).
- *A service that is still stopping*: `stopRecord` has already run `process.end`, so `record.current` is unset. `ModuleServiceProcess.dispatch`
  ignores every message of it, and no request or channel reaches it. It keeps running as an operating system process for up to 2 s, exactly as today.

**New effect to handle:** today the held queue also stopped a re-trust from starting a second process while the old one stops. The supervisor must
do that itself (step 4).

## Implementation plan

### 1. B4 and B5: `src/main/board/board-file-access.ts`

- [x] `resolve`: pass the caller's root for grants.

  ```ts
  // before
  const grants = await boardTrustService.getFileAccessGrants(root);
  await this.verifyFileGrantIdentity(candidate, intent, grants.fileGrants);
  if (!this.allowedByScope(root, candidate, grant, intent, grants)) throw BoardGrant.deny("fileSystem");
  // after
  const grants = await boardTrustService.getFileAccessGrants(boardRoot);
  await this.verifyFileGrantIdentity(candidate, intent, grants.fileGrants);
  if (!this.allowedByScope(boardRoot, root, candidate, grant, intent, grants)) throw BoardGrant.deny("fileSystem");
  ```

- [x] `allowedByScope(boardRoot, realRoot, candidate, grant, intent, grants)`: `const key = BoardRoot.from(boardRoot).key` for `sourceReads`,
  `deliveredSources` and `picks`; `isPathInside(realRoot, candidate)` for the board folder. Add a one line comment with the rule.
- [x] `spellingInScope`: replace the loop over `[boardRoot, root]`:

  ```ts
  if (isPathInside(boardRoot, target) || isPathInside(root, target)) return true;
  const grants = await boardTrustService.getFileAccessGrants(boardRoot);
  return this.allowedByScope(boardRoot, root, target, grant, intent, grants);
  ```

- [x] `mayContact`: `this.deliveredSources.get(BoardRoot.from(boardRoot).key)`.
- [x] `isDeliveredSourceFile` and `isDialogPickedPath`: key from `boardRoot`; remove the now unused `realpathNative(boardRoot)`.
- [x] `resolveUserPicked`: rename the root parameter use so that `getFileAccessGrants(boardRoot)` gets the caller's root.
- [x] B4, one small private helper `entryOf(map, key, create)` (get or insert). The target collection is taken **before the first `await`**:

  ```ts
  // recordSourceReads
  const key = BoardRoot.from(boardRoot).key;
  const delivered = entryOf(this.deliveredSources, key, () => new Set<string>());
  const context = entryOf(this.sourceReads, key, () => new Set<string>());
  const root = await realpathNative(boardRoot);
  // ... add to the sets as today; delete the two `if (size) this.x.set(...)` lines

  // recordPickedPaths, after the permission check and the `values === undefined` return
  const target = entryOf(this.picks, BoardRoot.from(boardRoot).key, (): PickedPath[] => []);
  const found: PickedPath[] = [];
  // ... fill `found` as `recorded` is filled today
  target.push(...found);
  ```

  A `forgetKey` during a running record removes the map entry, so the late result goes into a collection that nothing reads. The grants do not come
  back. `grantSourceReads` calls `recordSourceReads` right after `await getGrant`, with no macrotask in between, so a removal cannot slip in between.
- [x] `onTrustSnapshot` becomes synchronous (`void`): delete the second pass over `realpathNative(root)`. Keys now come from the caller's root only.

### 2. B9: `src/main/board/board-trust-service.ts`

- [x] Comment on `onSnapshot` / `publish`: a listener applies the snapshot before it returns; the promise is for stops.
- [x] Add:

  ```ts
  /** Rebuild and hand the snapshot to every consumer. The queue is free again once they hold it; `settled` is the stops. */
  private apply(before?: () => void): Promise<{ settled: Promise<void> }> {
      return this.queue.run(async () => {
          before?.();
          return { settled: this.publish(await this.rebuild()) };
      });
  }

  async refresh(): Promise<void> {
      await this.ready();
      await (await this.apply()).settled;
  }
  ```

  `settled` stays a property of an object, so the queue does not adopt the promise.
- [x] `setDisabledBundledBoards`: `await (await this.apply(() => { this.disabledBundledBoards = new Set(...); })).settled`.
- [x] `setTrust` and `moveTrust`: the `change` task returns `{ paths: [...this.paths], settled: applied }` where it now awaits `applied`; keep
  `applied.catch(...)` and the awaited `notifyBoardAccessChanged` inside. After `change`: `await settled; return paths;`. The early return of
  `moveTrust` returns `settled: Promise.resolve()`.
- [x] `recheckBoardAt`: replace `await this.refresh()` with

  ```ts
  const { settled } = await this.apply();
  settled.catch((error: unknown) => console.error("[BoardTrustService] Failed to stop what the old trust allowed", error));
  ```

  Change its comment: the drain waits until consumers hold the new snapshot, not for process stops.
- [x] `init`, `list.published` and `publishFileAccessChange` stay as they are (no service can be running at init; a file access change skips the
  service consumers).

### 3. B9 and small item: `rebuild()` names newly unreadable roots

- [x] In `rebuild`, replace the `unreadableRoots` assignment and the notify condition:

  ```ts
  const unreadable = trustedSources.filter(({ manifest }) => !manifest)
      .map(({ root }) => ({ root, key: BoardRoot.from(root).key }));
  const newlyUnreadable = unreadable.filter(({ key }) => !this.unreadableRoots.has(key)).map(({ root }) => root);
  this.unreadableRoots = new Set(unreadable.map(({ key }) => key));
  const changed = build.reductions.length > 0 || build.ended.length > 0
      ? [...build.ended, ...this.grants.map(({ root }) => root)]
      : newlyUnreadable;
  if (changed.length) await this.notifyBoardAccessChanged(changed);
  ```

  `recheckBoardWatches` then ends the watches (`revoked`) and `BoardBrowserSessions.recheck` closes the sessions of a board whose manifest broke.

### 4. B9: `src/main/module-service/module-service-supervisor.ts`

- [x] `applyBoardServiceTrustSnapshot`: no `await` before the last line. Replace
  `await revokePrivateMcpEndpointsForBoard(existing.boardRoot);` with `stopPromises.push(revokePrivateMcpEndpointsForBoard(existing.boardRoot));`.
  Doc comment: applies before it returns; the promise is the stops.
- [x] New field `private readonly ending = new Map<string, Promise<void>>();` (stops in progress by board key, also after the record was deleted).
- [x] `stopRecord`: when `process || record.startPromise`, `this.ending.set(record.key, stopPromise)`; in the `finally`, delete the entry when it is
  still this promise.
- [x] `start`: replace the `record.stopPromise` block (`let record`):

  ```ts
  const ending = record.stopPromise ?? this.ending.get(record.key);
  if (ending) {
      await ending;
      record = this.requireRecord(boardRoot); // the snapshot may have replaced or removed it
      if (record.startPromise) return record.startPromise;
  }
  ```

- [x] `emit`: send nothing for a record that another record replaced, so a late "stopped" of the old one does not overwrite the new status:
  `const current = this.records.get(record.key); if (current && current !== record) return;`
- [x] `disposeAll`: also await `this.ending.values()`.
- [x] `src/main/board/board-trust-subscribers.ts`: the comment says that each consumer applies before it returns (order unchanged).

### 5. B6: `src/renderer/api/module-service/module-service.ts`

- [x] `ProviderWatchIntent`: add `missedChanges: boolean` (set `false` in `subscribeProvider`).
- [x] `loseLease`, in the watch loop: `if (intent.acknowledged) intent.missedChanges = true; intent.acknowledged = false;`
- [x] `sendWatchIntent`, after `current.acknowledged = isAcknowledged(...)`:

  ```ts
  if (!current.acknowledged) return;
  const missed = current.missedChanges;
  current.missedChanges = false;
  // A tree watch lists again on every acknowledgement; a content watch is told once that it may have missed a change.
  if (current.onAcknowledged) current.onAcknowledged();
  else if (missed) current.callback("change");
  ```

  Wrap the callback in the same `try` / `console.error` as in `handleMessage`.
- [x] New function, and in the status subscription of `getClient`:

  ```ts
  /** The service runs again: watches and status intents get a lease without waiting for a request. */
  function resumeLease(client: ServiceLeaseClient): void {
      if (client.disposed || client.state === "attached" || client.acquisition) return;
      if (client.watchIntents.size === 0 && client.statusIntents.size === 0) return;
      void acquire(client.boardRoot).catch((): void => undefined);
  }

  if (code) loseLease(createdClient, code);
  else if (status.state === "running") resumeLease(createdClient);
  ```

- No loop: only a `running` event starts an acquisition, and it asks for a port of a running service. A service that crashes at every start is
  restarted by the supervisor's own budget and ends in `failed`; a lost trust gives `stopped` / `untrusted`. Neither produces `running`. A status
  intent still never starts a service (one narrow exception: the service is stopped in the moment between the event and the port request; every
  request has that window today).
- The document: the `change` event reaches `watchPipeSource` -> `SourceSync.onSourceChanged`, which reads again when the document has no edits and
  the stamps do not prove that nothing changed; with edits it keeps them. No change in `ProxyProvider.ts`.

### 6. Small items

| Item | Verdict | Action |
|---|---|---|
| Job id `b_<counter>_<time>` (`src/board-shim/execute-api.ts`) | real | `const jobId = \`b_${crypto.randomUUID()}\``; delete `idCounter`. Nobody parses the id (`events.ts` checks `typeof string`, `command-runner.ts` uses it as a map key); `board://` is a secure scheme, and `capability-api.ts` already uses `randomUUID` |
| Unreadable manifest keeps watches and browser sessions | real | step 3 |
| `ENOENT` -> `not-found` branch in `rpc/errors.ts` | dead code | delete the branch only: `const code = errMessage(error).startsWith("permission-denied:") ? "permission-denied" : "io-error";`. Do **not** change the code a board gets: the guides promise `ENOENT` for `readFile` |
| `ownerWindow` falls back to any window (`rpc/context.ts`) | safe to change | every board host is the `webContents` of an app window, so the fallback is used only when that window is gone. `ownerWindow` returns `BrowserWindow.fromWebContents(host) ?? undefined`. Add `requireOwnerWindow(host)` that throws `BoardRpcError("cancelled", "The board window was closed.")`, and use it in the five dialog calls (`app.ts` open file / save / folder, `files.ts` two remember questions). `focus()` and `notify` keep `ownerWindow` (no window: nothing happens) |
| Unused types and re-exports | real (grep) | delete `ServiceTrustDirectory.entryByKey` and `providerKeyForRoot`; `ServiceChannelWireMessage`, `ServiceChannelMainMessage` (`ipc/module-service-channels.ts`); `ModuleServicePortTransferMetadata` (`ipc/contracts/module-services.ts`); `BoardPortTransferMetadata` (`ipc/contracts/boards.ts`); `BoardDialogXhrResult` (`ipc/board-bridge/origin-routes.ts`); the line `export { isValidBoardTreePath as isValidTreePath }` in `module-service-host/tree-provider-dispatch.ts`; `manifestChanged` and `manifestUses` on `TrustedBoardGrant` in `board-trust-store.ts` only (the snapshot and entry types keep them) |
| Five "Permission denied" answers (`ipc/main/capability-handlers.ts`) | real | `const denied = () => codedError("permission-denied", "Permission denied.");` used by the five entries (`capabilityList/Providers/Get/Invoke` inside `capabilityResult`, `capabilityCancel` returns it) |
| Cut comments | real | `board-protocol-service.ts` `buildBootScript`: "... replaces the old `getContext` IPC). Provides the initial theme and tokens and the host renderer origin for the handshake check." `logBoardDocMissing`: remove "mode A)." and the dangling comma. `command-runner.ts` header: "front-end reaches this single owner, which keeps the process registry and the tree kill in one place." `module-service-channels.ts` header: "... no renderer or main implementation imports, so that the service adapter can use the same wire contract." |

`CaptureSourcePool` belongs to US-2607 and `ensureHost` to US-2601. Backlog rows for PLAT2-3 and PLAT-3, 4, 6 to 10 are written
(`doc/tasks/backlog.md`, "Follow-ups from EPIC-280 (board platform, US-2608)").

### 7. Tests (write them first and run them on the unfixed code)

All need `requires: ["launch"]`.

1. `integration-test/tests/boards/permissions/permissions.test.mjs`: **"a board behind a junction reads the folder remembered on its own record"**.
   Junction `ctx.fixture("us2608-junction/board")` -> `fixtureBoard(ctx, "permissions/widen-board")` with `fs.symlinkSync(target, link, "junction")`
   (set `fileSystem: "board"` in the manifest first). Trust the junction path, seed with `seedRemembered(ctx, link, ...)` (from `boards/helpers.mjs`),
   open the board by the junction path and `readFromBoard` the file in the remembered folder. Fails today: `permission-denied`.
2. Same file: **"a board behind a junction gets nothing remembered for the real folder"**. Trust both the junction and the real path; with
   `editTrustFile` put a `folderGrants` entry (a made-up folder outside the board) only on the **real** record; open the junction board and read a
   file there. Expect `permission-denied`. Fails today: the file is read.
   Cleanup of both: close pages, untrust both roots, remove the link with `fs.unlinkSync` (never a recursive delete through it).
3. `boards/permissions/permission-change.test.mjs`: **"an unreadable manifest ends the board's watch"**. Board with `fileSystem: "board"`; in the
   frame watch `"."` and collect the batches. Write `{ broken` to `board-manifest.json`, then run one `persephone.execute('node -v')` in the frame and
   ignore its error (the recheck rebuilds). Wait for a batch with `ended`. Restore the manifest in `finally`. Fails today: no batch has `ended`.
4. `capabilities/module-service/module-service.test.mjs`: **"an open provider document is watched again after its service crashes"**. Extend
   `integration-test/fixtures/boards/module-service/watch-board/scripts/service.mjs`: `readBinary` returns the text of `watched-text.txt` in
   `PERSEPHONE_BOARD_ROOT` when it exists, else the text of today; a new request `crash` answers and then calls `process.exit(1)` after 100 ms.
   Steps: delete `watched-text.txt`; open `us2504watch://fixture/item.txt`; wait for the content and for `watches >= 1`
   (`ctx.app.boards.requestService(root, { op: "watch-stats" })`); write `watched-text.txt`; request `crash`; wait for the page content to be the
   new text and `watches >= 1` again. Fails today: the content stays old. The first test of the module must stay green.
5. Same module: **"a slow service stop does not hold up another board"**. New fixture `module-service/slow-stop-board` (permission `service`;
   `scripts/service.mjs`: a request answers `{ pid: process.pid }`; `persephone.service.onShutdown` writes `shutdown.started` into
   `PERSEPHONE_BOARD_ROOT` and returns a promise that never resolves, so the process is killed after 2 s). Steps: trust it and the round trip board;
   open the round trip board; request the slow one and keep its pid. Change the `name` in the slow board's manifest, call
   `ctx.app.boards.startService(slowRoot)` without awaiting it (catch its error), and wait until the marker file exists. Then await
   `persephone.execute('node scripts/environment.mjs').getJson(...)` in the round trip board and expect `process.kill(pid, 0)` in the test host not to
   throw. Fails today: execute returns only after the old process is gone. Then restore the manifest, trust again, request the slow board and expect
   the old pid to be gone when the answer arrives (covers step 4; delete the marker before and after).

No test for **B4**: it is a timing race between two frame loads and a user-level test would pass by chance; the script above reproduces it, and the
fix is that the collection is taken before the first `await`. No tests for the small items (no behavior a user sees, or a window closing mid call).

Smoke check in the dev app: open and close a board with a service, disable and enable a bundled board, `npm run typecheck`, `npm run lint`.

#### Results on the unfixed code (2026-12-24, dev build, 0 skipped)

| Test | Result on unfixed code |
|---|---|
| "a board behind a junction reads the folder remembered on its own record" | fails: `permission-denied` for the remembered file (the board's own `app.js` is read) |
| "a board behind a junction gets nothing remembered for the real folder" | fails: the file of the other record is read |
| "permission change: an unreadable manifest ends the board's watch" | fails: no batch with `ended` in 10 s |
| "an open provider document is watched again after its service crashes" | fails: the service restarts, the content stays old after 15 s |
| "a slow service stop does not hold up another board" | fails: the old process is already gone when `execute` returns |
| "the first watch on a board provider is subscribed once" (existing, fixture changed) | passes |

Differences from the plan above:

- Trusting the real folder after the junction shows a second dialog ("Environment variables namespace already registered") after the trust
  dialog; the test answers it.
- The rebuild reloads the board frame, so the watch test keeps `ended` in the frame's `sessionStorage` (it survives the reload).
- The second half of the slow stop test (trust again while the stop runs) covers step 4 only when trusting is faster than the 2 s stop.

#### Differences in the implementation

- `start` waits for a stop in a loop and checks "running" and "start in progress" again after each wait (the plan had one `if`).
- The comment in `src/main/processes/command-runner.ts` is not changed here: the file belongs to US-2606.
- `board-watch` code (`board-host/rpc/watch.ts`) is not changed here (US-2605).

### 8. Documents

- [x] `doc/architecture/boards.md`, "Entry checks": the recheck waits until consumers hold the new snapshot; stops finish outside the queue; a
  snapshot listener applies before it returns; a start waits for a stop of the same board.
- [x] `doc/architecture/board-bridge.md`, the paragraph about paths on other computers: remembered paths, picks and delivered sources belong to the
  root the board was opened by; real paths only compare files.
- [x] `assets/guides/agents/boards/services.md`: content watches too are subscribed again after a restart, and the open document is read again.
- [x] `assets/guides/agents/boards/files-and-app-access.md`, watch: an unreadable manifest ends watches with `ended: "revoked"`.
- [x] `src/shared/board-bridge-version.ts`: **no bump here.** US-2607 has the one bump (1.90.0). Its history text needs this addition:
  "a content provider's watch is subscribed again after its service restarts and the open document is read again; a board whose manifest becomes
  unreadable loses its watches and browser sessions; window.persephone is unchanged by this."
- Key-files pages: no new file, no change.

### No new messages

No UI text is added. The `cancelled` error of `requireOwnerWindow` is a board-facing code like the ones beside it, not a translated message.

## Contracts that stay

- Board error codes (`ENOENT`, `permission-denied`, `not-found`, `cancelled`).
- `setTrust`, `moveTrust`, `refresh` and `setDisabledBundledBoards` resolve after the consumers applied **and** the stops finished.
- The order of the snapshot consumers.
- Session grants end with trust.

## Files that need no change

`board-protocol-service.ts` (only the comments), `board-host/rpc/events.ts`, `watch.ts`, `terminal.ts`, `BoardBrowserSessions.ts`,
`capability-registry.ts`, `download-service.ts`, `module-service/process.ts`, `renderer/content/providers/ProxyProvider.ts`, `SourceSync.ts`,
`board-tree-watches.ts`, `command-runner.ts` (only the comment), `src/ipc/runner-channels.ts`.

## Concerns

1. A change queued behind a slow stop now runs at once. All consumers are safe to call again while stops run; the supervisor is the one with state,
   handled in step 4.
2. A board behind a junction that relied on the record of its real folder loses that access. This is the intent.
3. Picks and delivered sources of a junction board and of the real folder are now separate. Each session grant goes to the board that got it.

## Acceptance criteria

- [ ] A junction board uses its own remembered paths and none of another record.
- [ ] Two parallel source grants both hold; a removal during a record does not bring grants back.
- [ ] While a service takes its 2 s to stop, another board can load files and run programs; the old permission is refused everywhere.
- [ ] A re-trust during a stop never runs two processes of one board.
- [ ] After a service crash or restart, an open provider document shows the current text without any other action.
- [ ] A broken manifest ends watches and browser sessions of that board.
- [ ] `npm run typecheck` and `npm run lint` pass; tests 1 to 5 pass with 0 skipped.

## Files changed

| File | Change |
|---|---|
| `src/main/board/board-file-access.ts` | one rule for roots; grant collections taken before the first await |
| `src/main/board/board-trust-service.ts` | queue ends at apply; newly unreadable roots are named |
| `src/main/board/board-trust-subscribers.ts` | comment |
| `src/main/board/board-trust-store.ts` | two unused fields |
| `src/main/module-service/module-service-supervisor.ts` | apply without await; `ending`; emit guard |
| `src/main/module-service/trust-directory.ts` | two unused methods |
| `src/renderer/api/module-service/module-service.ts` | resume the lease, signal missed changes |
| `src/board-shim/execute-api.ts` | random job id |
| `src/main/board-host/rpc/{context,errors,app,files}.ts` | owner window, dead branch |
| `src/ipc/main/capability-handlers.ts` | one `denied` |
| `src/ipc/{module-service-channels.ts,contracts/module-services.ts,contracts/boards.ts,board-bridge/origin-routes.ts}`, `src/module-service-host/tree-provider-dispatch.ts` | unused types |
| `src/main/board/board-protocol-service.ts`, `src/main/processes/command-runner.ts` | comments |
| `integration-test/tests/boards/permissions/{permissions,permission-change}.test.mjs`, `tests/capabilities/module-service/module-service.test.mjs`, `fixtures/boards/module-service/{watch-board,slow-stop-board}` | tests |
| `doc/architecture/{boards,board-bridge}.md`, `assets/guides/agents/boards/{services,files-and-app-access}.md` | documents |
