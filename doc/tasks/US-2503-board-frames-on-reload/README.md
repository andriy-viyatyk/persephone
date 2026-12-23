# US-2503: A window reload ends its old board frames

Epic: [EPIC-264](../../epics/EPIC-264.md). Findings: PLAT-B3, PLAT-B15
([02-board-platform.md](../../reviews/code-review-2026-12-21/02-board-platform.md)). Order: after US-2501 and US-2502.

## Goal

When a window's document is replaced (language change, dev reload), main ends everything that belonged to the old board
frames and keeps what belongs to the page: a busy board's jobs and the sessions of resumable channels.

## Differences from the epic design

The design covers main only. Two things it does not say, each needed for its own goal:

1. **The renderer forgets "busy" on a reload.** `BoardEditorModel.restore()` clears `busy` unless
   `purpose === "move"`, and `boardModule.restoreFromDescriptor` (`editors/board/index.ts`) drops a hidden (non-main)
   busy board unless it is a move. Main keeping the owner is then not enough: `getBoardBusy()` says `false`,
   `setBoardBusy(false)` is a no-op (`setBusy` returns early), and closing the page no longer kills a hidden board's
   job. Proposal: restore asks main (`isBoardOwnerBusy`). Main is the only owner of the fact, so this also replaces the
   `purpose: "move"` special case (after an app restart main answers `false`, as today).
2. **More than connections outlives the document**: `BoardFrameRegistry` entries (with their dialogs and CDP state),
   the `board://` host reference counts (`board-protocol-service.ts` `hostRefCount`), and `BoardPipeService` owners
   with their pending reads, which have no timeout and are never answered.

## Known limit

An owner whose page does not come back after a reload lives until its window closes, as today: a private
(`sessionOnly`) page, a page that restores to nothing, a board-mode window (it saves no pages), a hidden board that is
not busy. Its busy jobs keep running and a resumable provider gets no `owner-released` until then. Releasing such owners
needs a list of held ids from the renderer; a wrong or early list would kill a live board's jobs, and the case is rare.

## Background

Read in today's code (line numbers omitted on purpose).

- `board-host/BoardBridgeConnections.ts` `ensureHostWired()` watches `destroyed` and `render-process-gone` only, and
  calls `reapHost()` (dispose the host's connections, release its owners). PLAT-B3 is confirmed.
- The renderer has no unload hook for boards. A port closed by the old document does not dispose its connection.
- `BoardBridgeConnection.dispose()` disposes its `BoardConnectionScope`; the first cleanup is
  `capabilities.dispose(detachedError())`. Watches, service channels, browser sessions, TS projects, folder cursors and
  the handshake watchdog are in the same scope.
- `BoardJobRetention.disposeSink()` reaps the frame's jobs unless the owner is busy. `BoardOwnerLifetime.release()`
  runs the owner scope (all sinks, resumable owner notifiers).
- The owner id is the board editor id. It is persisted in the page descriptor and restore builds the model with
  `descriptor.id` (`createBoardEditor`, kind `restore`), so **the owner id is the same after a reload**, and so is the
  resume key (`PageChannelOwners.ownerFor` hashes the owner id with a per-app-run secret).
- The language reload is `eReloadForLanguage` → `saveWindowStateForShutdown()` → `window.location.reload()`
  (`RendererEventsService.handleReloadForLanguage`).
- A `board://` iframe navigation emits no `did-navigate`; only the window's main frame does.

### Order at `did-navigate`

`open-window.ts` registers its own `did-navigate` listener at window creation (`readiness.documentReplaced()`, then
`closing.documentReplaced()`), so it runs first. All `onWebContentsGone` subscribers then run from one native listener
in subscription order: `renderer-rpc` (fails pending requests), the window's `CapabilityClient` (aborts window calls),
command runner (window jobs), leases (`superseded`), search, tor, recording, workers, router watches, and the board
reap, in whatever order each was first wired. No subscriber shares state with the board reap, so the order does not
matter once the router stops watching for board pages (below).

- **New document against the reap:** `reapHostFrames` is synchronous inside the event. The new document's
  `requestBoardPort` is a later main-process task, and frame session ids are random. It cannot create a port first.
- **Late IPC of the old document** (`createBoardPort`, `setBoardBusy`, `disposeBoardPort` after `did-navigate`): the
  old document sends nothing while unloading (no unload hook). Messages it sent before the commit are expected to arrive
  before `did-navigate` (Electron IPC is ordered with the navigation commit; this is platform behaviour, not something
  the code proves). If one arrived late: `disposeBoardPort` of an unknown id is a no-op; `setBoardBusy` sets the flag
  of the same owner id that the new page restores; a port would be delivered to a document with no listener and end
  with the window. No guard is added.
- **Releasing TypeScript projects** (`rpc/app.ts`) sends a request to the window when a connection is disposed. It now
  reaches the new document after it is ready and releases an unknown owner, which is harmless.

## What each end does

"Kept (busy)" = only while the owner is busy, otherwise killed. A resumable channel is a `resumable: true` channel of a
board page. **Bold** = changed by this task.

| End | Connections | Owner | Busy state | Jobs | Watches | Browser sessions | Resumable channel |
|---|---|---|---|---|---|---|---|
| Frame close (reload board, grant change, navigate away) | disposed | kept until the renderer disposes the editor | kept | kept (busy) | ended | closed | detached |
| Page close | disposed | released (`reapBoardOwner`) | cleared | killed | ended | closed | detached, then owner released |
| Page move | source disposed | in transit, then rebound to the target; released if the move fails to both windows | kept | kept (busy) | ended | closed | detached, released only if the move loses the page |
| Source window reloads during a move, before | stay alive | in transit | kept | keep running | keep running | stay open | provider may see a normal close |
| Source window reloads during a move, after | **disposed** | in transit (never released by the reload) | kept | **kept (busy)** | **ended** | **closed** | **detached** |
| Target window reloads during a move | **disposed** (before: alive) | `confirm(target, boardOwnerIds(page))` as today | kept | kept (busy) | **ended** | **closed** | **detached** |
| Window reload, before | stay alive | kept | main keeps it, renderer drops it | all keep running | keep running, count to 64 | stay open | `cancelled` or detach, by a race |
| Window reload, after | **disposed** | kept | **kept in main and renderer** | **kept (busy)** | **ended** | **closed** | **detached** |
| Renderer crash | disposed | released (in transit: kept for the move) | cleared | killed | ended | closed | detached, then released |
| Window close | disposed | released | cleared | killed | ended | closed | detached, then released |
| Quit | disposed (`app-quit`) | all released | cleared | killed | ended | closed (`app-quit`) | ended with the app |

A window reload also now drops: the old frame registrations (dialogs cancelled, CDP state cleared), the window's
`board://` host registrations and its board pipe owners.

## PLAT-B15: a board page's call always ends with its connection

Proof from the code:

1. The only place a `board-page` caller is made is the `CapabilityClient` of a `BoardBridgeConnection`, and its only
   entry is `rpc/capabilities.ts` (`capabilityInvoke`, `liveFrameOnly`). Board pages cannot send a `parentRequestId`
   (the route has no `context`).
2. `CapabilityClient.invoke` runs synchronously up to `this.active.set(requestId, controller)`, so no call can be added
   after the client was disposed.
3. A `call` or `open` stays in `active` until it returns. An open channel stays too (`retainChannelRequests: true`)
   until the channel's `onClose`.
4. `dispose()` aborts every entry, and `createInvocationContext` passes the abort reason on to the invocation
   controller, so the backend sees `detachedError()`.
5. A connection ends on: frame dispose and replace (`disposeBoardPort`), host destroyed or crashed (`reapHost`), host
   reload (`reapHostFrames`, new), quit (`disposeAllBoardPorts`). `ensureHostWired` runs inside `createBoardPort`,
   before the port can deliver a message.

So the router needs no window watch for a `board-page` caller. On reload the only abort is then the connection's, and
`shouldDetach` (`terminal-service`) and `deliveredDetach` (`channel-broker`) get the detach reason. A consumer port
that closes first gives the same result (`consumerGone(detachable)` in the broker; a channel peer gone in
`terminal-host/session.ts`).

## Other owner watches without `did-navigate`

| Where | For | Verdict |
|---|---|---|
| `browser-session/BrowserSessionService.ts` `stopOwnerWatch` | close a session when its host window dies | Right. Every session belongs to a board connection (`BoardBrowserSessions.open`, scope key `browser-sessions`), which now ends on reload; an open in flight is closed by the `isCurrent()` check. |
| `board-dialog-service.ts` | cancel board dialogs | Right. `did-start-navigation` covers reload. |
| `board-pipe-service.ts` `wireWebContents` | drop pipe owners, fail pending reads | **Wrong**: fix (use the default events). |
| `browser/BrowserPopupRegistry.ts` (three, `destroyed`) | popup, opener guest, sender window | Right for reload: the guest opener is destroyed with its webview. Not exercised live. |
| `module-service-supervisor.ts` `waitOnWebContents` | waits for a loading window's `did-finish-load` | Right: a reload ends the wait by loading. |
| `terminal-service.ts` `goneEvents` | terminal channel delivery window | Right: a board channel ends through its connection; a platform renderer channel through the router's watch. |

## Implementation plan

### 1. Reap the frames (owner: `BoardBridgeConnections`)
- [x] `BoardBridgeConnections`: add `releaseHostDocument(hostWebContentsId)` to the options and:

```ts
/** The host's document is gone (reload): its frames end, the page's owners stay. */
public reapHostFrames(hostId: number): void {
    for (const [id, connection] of [...this.connections]) {
        if (connection.hostWebContents.id === hostId) this.disposeBoardPort(id, "host-gone");
    }
    this.options.releaseHostDocument(hostId);
}
public reapHost(hostId: number): void {
    this.reapHostFrames(hostId);
    this.options.releaseHostOwners(hostId);
}
```

- [x] `ensureHostWired`:

```ts
// before
onWebContentsGone(hostWebContents, () => this.reapHost(hostWebContents.id), {
    events: ["destroyed", "render-process-gone"], repeat: true,
});
// after
const hostId = hostWebContents.id;
onWebContentsGone(hostWebContents, (event) => {
    if (event === "did-navigate") { this.reapHostFrames(hostId); return; }
    this.reapHost(hostId);
    if (event === "destroyed") this.wiredHosts.delete(hostId);
}, { repeat: true });
```

  `reapHost` no longer deletes from `wiredHosts`: the subscription survives a crash, and deleting let the next board
  mount stack a second one (and a second `did-fail-load` listener). `disposeAllBoardPorts` keeps its `clear()`.
- [x] `board-bridge.ts`, option:

```ts
releaseHostDocument: (hostId) => {
    releaseBoardRegistrations(hostId);
    for (const key of boardFrameRegistry.unregisterHost(hostId)) {
        cancelBoardDialogs(key);
        clearCdpTargetState(key);
    }
},
```

- [x] `BoardFrameRegistry.unregisterHost(hostId): BoardFrameKey[]`: every registration whose `host.id` matches, removed
  through the same code as `unregister` (change listeners notified).
- [x] `board-protocol-service.ts`: `hostRefCount` becomes `Map<host, Map<windowId, count>>`; `registerBoard(...,
  windowId)`, `unregisterBoard(host, windowId)`, new `releaseBoardRegistrations(windowId)`; a host with no window left
  is removed as today. The snapshot's `refCount` is the sum. `BoardHostService.mount/unregisterBoard` and the
  `unregisterBoard` handler in `ipc/main/board-handlers.ts` pass `sender.id`.
- [x] `board-pipe-service.ts` `wireWebContents`: remove the `events` option. The first event ends the subscription and
  `removeWebContents` deletes the `wiredWebContents` entry, so the next registration wires again.

### 2. Router (change against `CapabilityInvocation` of US-2502)

US-2502 ([task](../US-2502-capability-invocation/README.md)) puts every owner watch of the router into
`CapabilityInvocation.watchOwner` (creation-time watch, `open`'s non-target owner, `channel`). This task changes that
one method; `capability-router.ts` only passes the fact in.

- [x] `src/main/capability-invocation.ts`:

```ts
// CapabilityInvocationInit, new field
/** A board page's call ends with its board connection, which gives the detach reason. */
connectionOwned: boolean;

// before
watchOwner(contents: WebContents | undefined): void {
    if (!contents) return;
// after
watchOwner(contents: WebContents | undefined): void {
    if (!contents || this.connectionOwned) return;
```

  The constructor stores `connectionOwned` before it calls `watchOwner`.
- [x] `capability-router.ts` `createInvocationContext`: both `new CapabilityInvocation(...)` paths pass
  `connectionOwned: bound.caller.kind === "board-page"`. Use `bound.caller`, not the identity `caller.kind`: a nested
  call inherits its parent's identity, so a window's nested call can be labelled `board-page` without belonging to a
  connection.
- Keep: `watchTarget` (it watches the window that does the open), the `assertLive(owner)` checks, the registry
  re-authorization, and every watch for `platform`, `agent` and `board-service` callers. The constructor's abort must
  keep passing `signal.reason` on.
- If US-2502 has not landed, stop and do it first.

### 3. Main: one question from the renderer
- [x] `BoardJobRetention.isBusy(ownerId): boolean` (`busyOwners.has`).
- [x] `board-bridge.ts`, `BoardHostService`, `ipc/contracts/boards.ts`, `ipc/main/board-handlers.ts`:
  `isBoardOwnerBusy(ownerId): Promise<boolean>`.

### 4. Renderer
- [x] `api/boards/busy-boards.ts`, the one place that asks main, used by both restore paths:

```ts
/** Main owns the busy fact. A failed question (window closing) is "not busy" and never fails a restore. */
export function queryBoardOwnerBusy(ownerId: BoardOwnerId): Promise<boolean> {
    return api.isBoardOwnerBusy(ownerId).catch(() => false);
}
```

- [x] `editors/board/index.ts` `restoreFromDescriptor`:

```ts
// before
descriptor.id !== context.mainEditorId &&
!(context.purpose === "move" && descriptor.state.busy === true)
// after: a hidden handle stays while main holds its owner busy (move, window reload)
descriptor.id !== context.mainEditorId &&
!(await queryBoardOwnerBusy(descriptor.id))
```

  Keep the `boardView` / `draw-view` condition around it, so the IPC is asked only for a hidden board.
- [x] `BoardEditorModel.restore`:

```ts
// before
const keepBusy = s.busy === true && options?.purpose === "move";
if (s.busy && !keepBusy) this.state.update((st) => { st.busy = false; });
// after: main owns the fact; after an app restart it holds no busy owner
const busy = await queryBoardOwnerBusy(s.id);
if (!!s.busy !== busy) this.state.update((st) => { st.busy = busy; });
```

  and `if (busy) markBoardBusy(...)` at the end.
- [x] `purpose` then has no reader: remove `EditorRestorePurpose` / `purpose` from `editorRegistry.ts`,
  `EditorModel.ts` (`EditorRestoreOptions`), `PagesPersistenceModel.ts` (`PageRestoreOptions` and its doc comment) and
  the two `{ purpose: "move" }` arguments in `PageTransfer.ts`. `npm run typecheck` finds any other use.

**What `isBoardOwnerBusy` answers.** The flag is `BoardJobRetention.busyOwners`, in memory, removed only by
`releaseOwner` (owner release) or `clearBusy` (quit).

| Asker | Answer and the code that gives it |
|---|---|
| Target during a move (`movePageIn`, owner in transit) | `true`: `beginTransfer` does not touch `busyOwners`; the source's `reapBoardOwner` is ignored in transit (`BoardOwnerLifetime.reapFrom`); its frame disposal keeps a busy owner (`disposeSink`); a `setBoardBusy(false)` from the target is deferred (`applyFrom`). |
| Source at a roll-back (`takeBack`) | `true`: `page-move.ts` calls `rollBack()` before `settleSource`, and `rollBackTransfer` does not touch `busyOwners`. |
| Source crashed during the move | A crash alone releases nothing in transit (`releaseHost` skips it), so a delivered page keeps `true`. If delivery fails and the source is still crashed, `rollBack` in `page-move.ts` calls `transfer.fail()`: the owner is released, its jobs killed, and whoever restores the page later (`settleSource`, `keepElsewhere`) gets `false`. |
| Duplicate page | `false`: `PageTransfer.duplicate` gives every editor a new id, and every restore branch of `createBoardEditor` sets `id: descriptor.id` over the copied state. |
| App restart | `false`: `busyOwners` starts empty. |
| Reopen a closed tab | No such feature; an owner released by page close would answer `false`. |

### 5. Docs
- [x] `doc/architecture/capabilities.md` (resumable channels): a board page's call belongs to its connection; a window
  reload detaches. `assets/guides/boards/bridge-state.md` line on `getBoardBusy()`: the flag also survives a window
  reload (at completion, `/userdoc`). No `window.persephone` change, so no bridge version bump.

## Tests

New module `integration-test/tests/boards/window-reload/window-reload.test.mjs`.
Fixtures: `integration-test/fixtures/boards/window-reload/reload-board/` (manifest `minBridgeVersion` `1.72.0`,
`permissions.execute`, `fileSystem: "board"`, `browserSessions` as in the sessions fixture, `uses` for `terminal@1` and
`fixture.reload-echo@1`; `scripts/heartbeat.js` appends to a file under `data/` every 100 ms and exits by itself after
60 s; `site/session.js`) and `.../echo-provider/` (service with a `resumable: true` channel `open` and a `call` `log`
that returns what the service saw: channel open, `channel.onClose` reason code, `onOwnerReleased`).

Reload helper, the product path: set `window.__beforeReload = true` through `ctx.app.window.screen.evaluate`, run
`openWindows.send("eReloadForLanguage", undefined)` with `inMain`, then `ctx.waitFor` (`retryErrors`) until the marker
is gone and the board page's `frameReady` is `true`. Every test waits on an observed state, never on a fixed delay
alone; "stopped" means the file size or ping count did not change for 1.5 s (as `sessions.test.mjs` does).

| Test | User actions | Observed | On today's code |
|---|---|---|---|
| a reload ends the old frame's watches | board starts 64 watches on one data file; reload | a new `persephone.watch` resolves; `inMain("return boardProtocol.getRegistrations()")` shows `refCount` 1 for the board | `too-many-watches`; `refCount` 2 |
| a reload ends a job of a board that is not busy | `persephone.execute("node scripts/heartbeat.js data/a.txt")` without awaiting; reload | file stops growing (`ctx.app.fs.read`) | keeps growing |
| a busy board keeps its job and stays busy | same with `{ name: "beat" }` and `setBoardBusy(true)`; reload | file grows, `getBoardBusy()` true, `getJobs()` lists `beat`; close page, file stops | `getBoardBusy()` false |
| a hidden busy board keeps its job until its page closes | busy job; `ctx.app.pages.navigatePageTo(id, textFile)`; reload; close the page | file grows after the reload, stops after the close | keeps growing after the close |
| a reload closes the frame's browser session (`requires: ["windows"]`) | open a hidden session on a loopback server on port 80 whose page pings; reload | pings stop | pings continue |
| a resumable provider sees a detach and the page attaches again | open the echo channel; reload; open again, read `log()` | first close code `channel-detached`, no `owner-released` | race (see below): may already pass |
| a terminal session survives a reload | `getCapability("terminal")`, `open`, keep `sessionId`; reload; `sessions()`, `attach` | the session is listed; `opened.resumed` true | guard: expected to pass |

- The detach test cannot be made deterministic on today's code: whether the closed port or `did-navigate` reaches main
  first is not controllable from outside. A faked `did-navigate` would also mark the window not ready. Run it once and
  record what it did; after the fix there is one outcome.
- Window moves during a reload are not tested: the moment of the reload cannot be held from outside without stubbing the
  move. The behaviour is covered by the unchanged transfer rules.
- Each test closes its pages (which ends busy jobs) and untrusts its boards. Requirements: `["launch"]`, plus
  `"windows"` where noted.
- Run only: `npm run test:ui -- --area boards/window-reload` (check the exact id form in `integration-test/run.mjs`).

## Concerns (resolved)

- **The same owner after restore?** Yes, see Background.
- **A non-resumable channel on reload** now gets the reason of a frame disposal (`channel-detached` code from the
  connection), as it already does on a board reload or a tab close. Not changed here.
- **US-2507** also ends video sessions with the window document. The pipe-owner removal here only unregisters the
  pipe resource; `unregisterResource` afterwards finds no owner and returns.
- **US-2504** also reads `board-host/`; this task touches `rpc/` in no file.
- **Browser session events** emitted while the reaped sessions close reach a loading window and are dropped.

## Acceptance criteria

- After a window reload main holds no connection, watch, browser session, frame registration, host registration or pipe
  owner of the old document.
- A busy board keeps its jobs and reads `getBoardBusy() === true`, main-slot or hidden; a board that is not busy loses
  its jobs.
- A resumable channel is detached, not closed, and the page can attach again.
- A crash, a window close, quit and a page move behave as before.
- The router starts no caller window watch for a `board-page` caller.
- `npm run typecheck` and `npm run lint` pass; the new tests pass.

## Test results

`npm run test:ui -- --area boards/window-reload`

| Test | Before the fix | After |
|---|---|---|
| a reload ends the old frame's watches and its host registration | failed: `too-many-watches` | passed |
| a reload ends a job of a board that is not busy | failed: the file keeps growing | passed |
| a busy board keeps its job and stays busy over a reload | failed: `getBoardBusy()` false | passed |
| a hidden busy board keeps its job until its page closes | failed: grows after the close | passed |
| a reload closes the frame's browser session | failed: pings continue | passed |
| a resumable provider sees a detach and the page attaches again | passed (a race, not a proof) | passed |
| a terminal session survives a reload (guard) | passed | passed |

`npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/main/board-host/BoardBridgeConnections.ts` | `reapHostFrames`, `did-navigate`, wiring |
| `src/main/board-bridge.ts` | `releaseHostDocument`, busy query |
| `src/main/board-host/BoardFrameRegistry.ts` | `unregisterHost` |
| `src/main/board-host/BoardHostService.ts` | window id for registrations, one pass-through |
| `src/main/board-host/BoardJobRetention.ts` | `isBusy` |
| `src/main/board-protocol-service.ts` | per-window reference counts |
| `src/main/board-pipe-service.ts` | reload drops owners and pending reads |
| `src/main/capability-invocation.ts`, `capability-router.ts` | no caller watch for `board-page` |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | one endpoint, sender id |
| `src/renderer/editors/board/index.ts`, `BoardEditorModel.ts`, `BoardContentEditorModel.ts` | busy from main |
| `src/renderer/editors/base/editorRegistry.ts`, `EditorModel.ts` | `purpose` removed |
| `src/renderer/api/boards/busy-boards.ts` | `queryBoardOwnerBusy` |
| `src/renderer/api/pages/PagesPersistenceModel.ts`, `PageTransfer.ts` | `purpose` removed |
| `doc/architecture/capabilities.md`, `folder-structure.md` | resumable channels on reload |
| `integration-test/tests/boards/window-reload/`, `integration-test/fixtures/boards/window-reload/` | new |

## Files that need no change

`BoardBridgeConnection.ts`, `BoardConnectionScope.ts`, `BoardOwnerScope.ts`, `BoardScope.ts`, `BoardOwnerLifetime.ts`,
`page-move.ts`, `app-startup.ts`, `BoardBrowserSessions.ts`,
`BrowserSessionService.ts`, `webcontents-lifetime.ts`, `capability-client.ts`, `capability-resume/*`,
`module-service/channel-broker.ts`, `terminal-service.ts`, `src/terminal-host/*`, `command-runner.ts` (board jobs are
reaped by sink through `BoardJobRetention`; its own window watch already includes `did-navigate`), `board-shim/*`,
`BoardFrameSession.ts`.
