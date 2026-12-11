# US-2372: Board connection and owner scopes (`BoardConnectionScope`, `BoardOwnerScope`)

**Epic:** [EPIC-243](../../epics/EPIC-243.md) · **Finding:** BRT-1 ([03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md)) ·
**Roadmap:** item 3.1 of the [2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (§3.5; guardrails 3, 5, 11 apply) ·
**Runs after:** US-2371 (browser-session record; it restructures per-session state in `BoardBrowserSessions` /
`BrowserSessionService` / `BrowserSessionSiteScripts` but does not touch connection teardown) · **Before:** US-2373 (id renames; this task
does NOT rename `boardId` / `ownerId`).

## Goal

Board resources in main register their own disposal with the scope that owns them: a `BoardConnectionScope` (one board frame, one
`BoardBridgeConnection`) or a `BoardOwnerScope` (one board editor, which survives reload and window moves), each backed by a
`DisposableStore`. `BoardBridgeConnectionOptions` loses its three teardown callbacks, `createBoardRpcHandlers` returns only the handler
table, and a scope table in the code says which resource lives where.

## Background

### Current state (verified in code, 2026-12-11; line numbers drift, search by symbol)

**Connection teardown** is a hand-kept list in `BoardBridgeConnection.dispose` (`src/main/board-host/BoardBridgeConnection.ts`):
`capabilities.dispose(detachedError())` -> `options.closeServiceChannels(boardId)` -> `options.closeBrowserSessions(boardId)` -> clear
`watchdog` -> `removeWatchInternal` for each watch -> `port.close()` -> release TS projects (only when `tsProjectRoots.size` and the host
webContents is alive; one owner-wide `hostRequest(connection, "releaseTsProjects", { owner: boardId })`) -> clear `tsProjectRoots` and
`folderCursors`. The three callbacks are lambdas in `createBoardPort` (`src/main/board-bridge.ts`); `closeBrowserSessions` is threaded
back out of `createBoardRpcHandlers` (`rpc/table.ts` -> `createBrowserSessionHandlers` -> `BoardBrowserSessions.closeAll`) through the
`rpcComposition` object, as are `recheckBoardWatches` and `recheckBrowserSessions`.

**Where each connection-scoped resource is created today**

| Resource | Created in | Disposed by |
|---|---|---|
| watches | `BoardBridgeConnection.addWatch`, called by `startBoardWatch` in `rpc/watch.ts` | the `for` loop in `dispose` (`record.dispose()` = path-watch subscription dispose) |
| service channels | `moduleServiceSupervisor.openChannel` (`rpc/services.ts` `serviceOpenChannel`) and `connectServiceChannel` (`servicesConnect`), both keyed by `entry.boardId` in `ServiceRecord.channels` | `moduleServiceSupervisor.closeBoardChannels(boardId, reason)` -> `ServiceChannelBroker.closeBoardChannels` (closes by `owner.boardId`) |
| browser sessions | `BoardBrowserSessions.open` (owner id = `entry.boardId`) | today `BoardBrowserSessions.closeAll(boardId)` -> `browserSessions.closeOwned(boardId, "owner")`; after: `addOnce("browser-sessions")` registered in `open` |
| TS projects | `registerTypeScriptProject` in `rpc/app.ts` (`entry.tsProjectRoots.add`) | `releaseTsProjects` option (owner-wide) |
| folder cursors | `rpc/files.ts` (`entry.folderCursors.set`) | `folderCursors.clear()` in `dispose` |
| handshake watchdog | `BoardBridgeConnection.startWatchdog`; also cleared by `rpc/events.ts` on the `connected` event | `dispose` |
| capability channels | `CapabilityClient` (constructed in the connection) | `capabilities.dispose(detachedError())`, first in `dispose` |
| board port | `createBoardPort` | `port.close()` in `dispose` |

**Owner lifetime** (`BoardOwnerLifetime`): owner records (`owners`), a separate `listeners: Map<ownerId, Set<ReleaseListener>>` that does
not require a record, `onRelease(ownerId, listener)` returning an unsubscribe, `release(ownerId)` (delete record, take and delete the
listener set, call each listener, no error isolation), `releaseHost`, `releaseAll` (covers `owners.keys()` UNION `listeners.keys()`),
transfer/deferred logic. Two subscribers only (grep `onRelease`): `BoardJobRetention.indexOwnerSink` (once per owner; its
`releaseOwner` calls `removeOwnerWatches`, reaps all sink jobs, calls its own unsubscribe, deletes the busy flag) and
`PageChannelOwners.onReleased` (lazily, once per owner while it has notifiers; guarded by `lifetime.isBound`, which fires the listener
from a microtask when the owner is already released; its unsubscribe `stop()` runs when the last notifier is removed).

**`setBoardBusy`** in `board-bridge.ts`: `busy === true` always allowed; clearing goes through
`boardOwnerLifetime.applyFrom(senderId, ownerId, () => jobRetention.setBoardBusy(ownerId, false))` (host-bound; deferred during a
move); `BoardJobRetention.setBoardBusy(ownerId, false)` then deletes the busy flag and releases the owner when `hasLivePort(ownerId)`
is false.

**Trust re-checks:** `board-trust-subscribers.ts` imports `recheckBoardWatches` / `recheckBrowserSessions` from `board-bridge.ts`, which
forwards to the `rpcComposition` return value. `board-trust-service.ts` (`rebuild`, ~line 233) comments that the snapshot is published
before access notifications because `recheckBoardWatches` reads it synchronously.

### Design decisions (resolved here; the epic owner fixed the first six)

1. **`DisposableStore` moves to `src/shared/disposable-store.ts`**, no re-export wrapper. It is pure TypeScript (no imports), so it passes
   `sharedBoundary` and the strict list (`src/shared` is in `scripts/typecheck-strict.mjs`; `src/renderer/core`, where it lives now, is
   strict too and the file already passes).
2. **Error policy for a throwing cleanup: log and continue, in `BoardScope.add`.** Every registered cleanup is wrapped in `runGuarded`
   (try/catch with a `console.warn` carrying the resource label), so the underlying store's `dispose` never throws for a board scope and
   teardown never stops half-way. `DisposableStore` moves UNCHANGED (no `onError` parameter). The policy lives in the one shared base
   class below, not in each scope.
3. **One base class, two named scopes.** The two scopes have identical mechanics (guardrail 9: extract on the second copy), so
   `src/main/board-host/BoardScope.ts` holds an abstract `BoardScope` (store, disposed flag, `add`, `addOnce`, `dispose`) and
   `BoardConnectionScope` / `BoardOwnerScope` are thin subclasses that carry their own identity (`boardId` / `ownerId`, which also makes
   them non-interchangeable types) and the scope-table doc.
4. **Registration API (`BoardScope`):**
   - `add(cleanup, what): Cleanup` registers a cleanup and returns an idempotent release handle that unregisters it WITHOUT running it
     (the `DisposableStore.add` handle). `what` is a short label used in the log line when the cleanup throws.
   - `addOnce(key, cleanup): void` registers at most one cleanup per key per scope (for resources whose teardown is one scope-wide call).
   - Registering on an already-disposed scope runs the cleanup immediately (guarded) instead of throwing (the raw store throws). This
     is what makes an async resource that finishes after its frame went away clean itself up.
   - `dispose()` is once-only, sets the disposed flag first, runs cleanups in registration order, and logs a thrown cleanup with
     `console.warn` (`errMessage`) and carries on.
5. **Teardown order.** Only one ordering constraint exists: capabilities detach FIRST. The connection constructor registers it before
   anything else, so it is always first. Everything else is registered by creation order and was verified order-independent:
   - service channels vs browser sessions: `closeBoardChannels` posts `channel-close` to the service process (`ServiceRecord.channels`);
     `browserSessions.closeOwned`/`close` touches only `BrowserSessionService` records and fires fire-and-forget. They share no state.
     Creation order may now put a session before the service channel cleanup; that is fine.
   - the port is NOT a scope resource: `dispose()` runs `this.scope.dispose()` and then `try { this.port.close(); } catch { /* already closed */ }`,
     so the port still closes after everything else, as today.
   - watchdog, folder cursors: independent.
   `resumeOwner` stays a `BoardBridgeConnectionOptions` entry: it is a lookup of the owner-scoped `PageChannelOwners`, not a teardown step,
   and keeping it as an injected function keeps the connection independent of `capability-resume/`.
6. **Per-resource vs once-per-connection, decided per kind:**
   - capabilities, folder cursors, watchdog: registered by the connection itself (it creates them). The port is closed by `dispose()`
     after the scope (not registered).
   - watches: `BoardBridgeConnection.addWatch` is the single insert point of the `watches` map, so it registers there and keeps the
     release handle on the record (`record.leaveScope`), so an individually removed watch (`unwatch`, `batch.ended`) leaves the scope
     and a long-lived frame does not accumulate closures. `rpc/watch.ts` needs no change.
   - browser sessions: ONCE per connection (`addOnce("browser-sessions")`) in `BoardBrowserSessions.open`, before its first `await`. US-2371
     removed the board-side session map (`BoardBrowserSessions` passes an opaque `BoardSessionContext` and a `readSiteScript` reader to
     `browserSessions.open`; `recheck` uses `browserSessions.listWithContext()`; `onSessionEvent` has no close branch), so there is no
     per-session record to hold a release handle. The cleanup is today's `closeAll` body: `browserSessions.closeOwned(entry.boardId, "owner")`,
     fire and forget, `console.warn` on failure.
   - TS projects: ONCE per connection (`addOnce("ts-projects")`) in `registerTypeScriptProject`, because the release is one owner-wide
     renderer request (`releaseTsProjects { owner }`) and the cleanup decides at run time (`tsProjectRoots.size > 0` and host alive), which
     keeps today's exact rule and survives register/unregister/register without a second request.
   - service channels: ONCE per connection (`addOnce("service-channels")`) in `rpc/services.ts`. Per-channel registration is not possible
     cheaply: `ServiceChannelBroker.closeChannel` needs the `ServiceRecord` (the supervisor returns only a `channelId`), and there is no
     channel-end hook for a scope handle to hang on (`channelEnded` only deletes from the record), so per-channel closures would leak.
     Close stays by `boardId` through the existing `closeBoardChannels`.
   - NO `BoardBridgeConnections.onConnectionAdded` hook: `addOnce` at first use does the same job where the resource is created, and it
     avoids registering cleanups for features a board never used.
7. **`removeOwnerWatches` is dropped from `BoardJobRetention`; `hasLivePort` stays.** Trace of every path that calls `release(ownerId)`:
   - `setBoardBusy(false)` and `reapFrom` with no record: `hasLivePort` is false or no frame exists -> no watches to remove.
   - `reapBoardOwner` from the editor `dispose()` (`BoardEditorModel.dispose` calls `api.reapBoardOwner`; the frame session's retire calls
     `api.disposeBoardPort`): the connection is disposed by its own `disposeBoardPort` at the same time, and `dispose` removes all its
     watches. At worst `release` ran a few ms before the port dispose.
   - `releaseHost`: `BoardBridgeConnections.reapHost` disposes every connection of that host first, then `releaseHostOwners`.
   - `releaseAll` (quit): `disposeAllBoardPorts` disposes all ports first.
   - `completeTransfer` fail/expire: the source frames were already disposed by `eMovePageOut`. Only if the 30 s deadline expires after
     a target frame for the same owner has already connected would a live connection lose its watches today; dropping the callback leaves
     that (late, rare) frame's watches alone, which is the more correct result (the board is alive in the target). This is the one
     intentional behaviour difference; see Concerns.
   `hasLivePort` is still needed by the busy-clear rule (release the owner only if no frame of it exists), so it remains the one callback.
8. **uikit import-zone exception (DECIDED by the epic owner: confirmed).** `uikitZone` (`eslint.config.mjs`, Rule 6 in
   `doc/architecture/overview.md`) forbids non-story `uikit/` from importing `src/shared/`. Four uikit files import `DisposableStore` from
   `core/utils` today (`shared/vanilla-view.ts`, `DataGrid/cell-tooltip.ts`, `PathInput/PathInputModel.ts`,
   `TruncatedText/TruncatedTextView.ts`). After the move they would break the zone. Guardrail 5 forbids a wrapper module and a dodge, so
   the plan adds ONE named exception for the single dependency-free file, with its reason in the config and in `overview.md` Rule 6.

## Implementation plan

Work in this order; each step compiles on its own if done together with its callers.

### Step 1: Move `DisposableStore` to `src/shared/disposable-store.ts` (mechanical)

- [x] `git mv src/renderer/core/utils/DisposableStore.ts src/shared/disposable-store.ts` (history kept). Content unchanged.
- [x] Re-point every import (21 files; paths are relative to each file; `type`-only imports stay `import type`):

| File | Old specifier | New specifier |
|---|---|---|
| `src/renderer/api/boards/board-editor-source.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/api/pages/PageModel.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/components/file-search/FileSearchView.ts` (type `Cleanup`) | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/components/page-manager/AppPageManagerView.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/components/page-manager/PageManagerView.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/content/tree-providers/ProxyTreeProvider.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/core/state/model.ts` | `../utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/core/utils/scheduling.ts` (`DisposableStore, type Cleanup`) | `./DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/browser/BrowserBookmarks.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/browser/BrowserBookmarksModel.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/browser/BrowserPanelHost.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/browser/BrowserProfileNetworkModel.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/browser/BrowserTorModel.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/content-host/TextFileIOModel.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/explorer/ExplorerSecondaryView.ts` (type `Cleanup`) | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/markdown/MarkdownBodyModel.ts` (type `Cleanup`) | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/editors/markdown/MarkdownBodyView.ts` (type `Cleanup`) | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/uikit/DataGrid/cell-tooltip.ts` (`DisposableStore, type Cleanup, type IDisposable`) | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/uikit/PathInput/PathInputModel.ts` (type `Cleanup`) | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/uikit/TruncatedText/TruncatedTextView.ts` (type `Cleanup`) | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` |
| `src/renderer/uikit/shared/vanilla-view.ts` | `../../core/utils/DisposableStore` | `../../../shared/disposable-store` (this `shared` is `src/shared`, not `uikit/shared`) |

      Verify with `grep -rn "DisposableStore\"" src` (no remaining `core/utils/DisposableStore`) and that no
      `src/renderer/core/utils/DisposableStore.ts` remains. Comments that mention the file path (`custom-editor-registry.ts` ~line 640
      mentions "DisposableStore" only as a word; no change) need no edit.
- [x] `eslint.config.mjs`: add the exception to `uikitZone` and state the reason in the config:
      ```js
      // Before
      const uikitZone = { target: "./src/renderer/uikit", from: "./src",
          except: ["renderer/uikit", "renderer/core", "renderer/theme"],
          message: "Rule 6: uikit/ imports only core/, theme/, and itself." };
      // After
      const uikitZone = { target: "./src/renderer/uikit", from: "./src",
          // shared/disposable-store.ts: the one dependency-free cleanup primitive that VanillaView and three models own (moved from
          // core/utils so main can use it, US-2372). Copying the file is all a standalone uikit package needs.
          except: ["renderer/uikit", "renderer/core", "renderer/theme", "shared/disposable-store.ts"],
          message: "Rule 6: uikit/ imports only core/, theme/, itself and shared/disposable-store.ts." };
      ```
      (Confirm the exact `except` path semantics against the zone: entries are relative to `from`, as in the other entries, so
      `shared/disposable-store.ts` under `./src`.) Run `npm run lint` to prove the zone is satisfied.
- [x] Docs naming the old path: `doc/architecture/key-files.md` (~line 161), `doc/architecture/folder-structure.md` (~line 1110,
      remove from the `core/utils` tree, add under `shared/`), `doc/architecture/state-management.md` (~lines 361-362), and
      `doc/architecture/overview.md` Rule 6 (~line 350: "...and itself, plus the one file `shared/disposable-store.ts`"). Rule 3 / `sharedBoundary`
      need no change.

### Step 2 (was step 3; the `DisposableStore.dispose(onError?)` change was dropped, the store moves unchanged): `BoardScope`, `BoardConnectionScope`, `BoardOwnerScope` (new, `src/main/board-host/`)

- [x] `BoardScope.ts`:
```ts
import { DisposableStore, type Cleanup } from "../../shared/disposable-store";
import { errMessage } from "../../shared/utils";

/**
 * Resource lifetimes in main for a board. Every resource registers its own disposal with the scope that owns it; no teardown list
 * lives anywhere else. A new resource MUST add a row here.
 *
 * | Scope                 | Ends when                                   | Resources                                                              |
 * |-----------------------|---------------------------------------------|------------------------------------------------------------------------|
 * | BoardConnectionScope  | the frame's port is disposed (reload, tab   | capability channels (detached), watches, service channels, browser     |
 * | (one board frame)     | close, page move, host loss, quit)          | sessions, TS projects, folder cursors, handshake watchdog              |
 * | BoardOwnerScope       | BoardOwnerLifetime.release(ownerId): page   | process jobs and sinks (BoardJobRetention), resumable channel owner    |
 * | (one board editor)    | close, move failure, host loss, quit, busy  | notifiers (PageChannelOwners)                                          |
 * |                       | cleared with no frame                       |                                                                        |
 */
export abstract class BoardScope {
    private readonly store = new DisposableStore();
    private readonly keys = new Set<string>();
    private disposed = false;

    protected constructor(private readonly scopeName: string) {}

    public get isDisposed(): boolean { return this.disposed; }

    /** Registers `cleanup`; the returned handle unregisters it without running it. On a disposed scope it runs now. */
    public add(cleanup: Cleanup, what: string): Cleanup {
        if (this.disposed) { this.runGuarded(cleanup, what); return () => undefined; }
        // Every stored cleanup is guarded, so store.dispose() never throws and teardown never stops half-way.
        return this.store.add(() => this.runGuarded(cleanup, what));
    }

    /** One cleanup per key per scope, for resources whose teardown is a single scope-wide call. */
    public addOnce(key: string, cleanup: Cleanup): void {
        if (this.keys.has(key)) return;
        this.keys.add(key);
        this.add(cleanup, key);
    }

    /** Runs the cleanups in registration order, once; a throwing cleanup is logged and the rest still run. */
    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.store.dispose();
    }

    private runGuarded(cleanup: Cleanup, what: string): void {
        try { cleanup(); } catch (error: unknown) { console.warn(`[${this.scopeName}] ${what} cleanup failed: ${errMessage(error)}`); }
    }
}
```
- [x] `BoardConnectionScope.ts`: `export class BoardConnectionScope extends BoardScope { constructor(public readonly boardId: string) { super(\`board-connection ${boardId}\`); } }`
      with a one-paragraph class comment pointing at the scope table. `boardId` here is the per-frame id (US-2373 renames it).
- [x] `BoardOwnerScope.ts`: same with `ownerId`, comment: "created and released only by `BoardOwnerLifetime`; never hold a reference
      past `release` — a late `add` runs immediately".

### Step 4: `BoardBridgeConnection` owns a `BoardConnectionScope`

```ts
// Before (options) ...
    closeServiceChannels: (boardId: string) => void;
    closeBrowserSessions: (boardId: string) => void;
    releaseTsProjects: (connection: BoardBridgeConnection) => Promise<void>;
    resumeOwner: (connection: BoardBridgeConnection, bound: BoundCapability) => ResumeOwner | undefined;
// After
    resumeOwner: (connection: BoardBridgeConnection, bound: BoundCapability) => ResumeOwner | undefined;
```
```ts
// Before: dispose
public dispose(_reason: string): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hostedFilePath = null;
    this.token = "";
    this.capabilities.dispose(detachedError());
    this.options.closeServiceChannels(this.boardId);
    this.options.closeBrowserSessions(this.boardId);
    if (this.watchdog) { clearTimeout(this.watchdog); this.watchdog = undefined; }
    for (const record of [...this.watches.values()]) this.removeWatchInternal(record, true);
    try { this.port.close(); } catch { /* already closed */ }
    if (this.tsProjectRoots.size && !this.hostWebContents.isDestroyed()) { void this.options.releaseTsProjects(this).catch(...); }
    this.tsProjectRoots.clear();
    this.folderCursors.clear();
}
// After
public dispose(_reason: string): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hostedFilePath = null;
    this.token = "";
    this.scope.dispose();   // each resource registered its own cleanup; see BoardScope's scope table
    try { this.port.close(); } catch { /* already closed */ }   // the port closes after everything else, as before
}
```
- [x] New `public readonly scope: BoardConnectionScope;` created in the constructor. Register in the constructor, in this order, right after
      `this.capabilities` is built:
      1. `this.scope.add(() => this.capabilities.dispose(detachedError()), "capabilities");` with the comment "first: every disposal reason is a
         detach for resumable channels; keep this registration first" (the existing explanatory comment moves here).
      2. `this.scope.add(() => this.folderCursors.clear(), "folder cursors");` (`tsProjectRoots` is cleared by the TS cleanup in step 6).
- [x] `startWatchdog`: after `this.watchdog = setTimeout(...)` add
      `this.scope.add(() => { if (this.watchdog) { clearTimeout(this.watchdog); this.watchdog = undefined; } }, "handshake watchdog");`
      (`rpc/events.ts` still clears `entry.watchdog` on `connected`; that stays and the cleanup is then a no-op.)
- [x] `addWatch` / `removeWatchInternal`:
```ts
// Before
public addWatch(record: BoardWatchRecord): void { this.watches.set(record.watchId, record); }
private removeWatchInternal(record, disposeService) {
    if (this.watches.get(record.watchId) !== record) return;
    this.watches.delete(record.watchId);
    if (disposeService) record.dispose();
}
// After
public addWatch(record: BoardWatchRecord): void {
    this.watches.set(record.watchId, record);
    record.leaveScope = this.scope.add(() => this.removeWatchInternal(record, true), `watch ${record.watchId}`);
}
private removeWatchInternal(record, disposeService) {
    if (this.watches.get(record.watchId) !== record) return;
    this.watches.delete(record.watchId);
    record.leaveScope?.();   // an individually removed watch must not stay registered
    if (disposeService) record.dispose();
}
```
      and `BoardWatchRecord` gets `leaveScope?: () => void;` ("set by `addWatch`"). `rpc/watch.ts` builds the record without it.
- [x] Remove now-unused imports (`detachedError` stays; `errMessage` goes if unused).

### Step 5: Browser sessions register once per connection (`BoardBrowserSessions`, after US-2371)

US-2371 is implemented: there is no board-side session map. Read the current `BoardBrowserSessions.ts` first (it passes a
`BoardSessionContext` and `readSiteScript` to `browserSessions.open`; `recheck` iterates `browserSessions.listWithContext()`;
`onSessionEvent` has no close branch). Nothing about that changes here.

```ts
// Before (open): nothing registers; teardown is the closeAll lambda wired through createBoardPort
// After: first statements of open(), before the first await
entry.scope.addOnce("browser-sessions", () => this.closeOwnedBy(entry.boardId));
```
```ts
// Before (public)
closeAll(boardId: string): void {
    void browserSessions.closeOwned(boardId, "owner")
        .catch((error: unknown) => console.warn(`[browser-session] closing board sessions failed: ${errMessage(error)}`));
}
// After (private; the body is unchanged, only the name and visibility)
/** Connection scope cleanup: ends every session of the closing frame (fire and forget; the service snapshots the ids synchronously). */
private closeOwnedBy(boardId: string): void {
    void browserSessions.closeOwned(boardId, "owner")
        .catch((error: unknown) => console.warn(`[browser-session] closing board sessions failed: ${errMessage(error)}`));
}
```
- [x] Keep the existing `entry.isCurrent()` check after the open. A frame that dies while `browserSessions.open` is awaited was already
      covered by the registration made before the first `await`, and the check still cancels the late session.
- [x] `closeAll` is no longer a public method; `browserSessions.closeOwned` stays in use. In `rpc/browser-session.ts` `createBrowserSessionHandlers` returns just `handlers` (rename the returned value
      accordingly) and drops `closeBrowserSessions` / `recheckBrowserSessions`.
- [x] Trust re-check wiring: `BoardBrowserSessions`' constructor already subscribes to `browserSessions`; add next to it
      `boardTrustService.onBoardAccessChanged((boardRoot) => this.recheck(boardRoot));` (the class already imports `boardTrustService`).

### Step 6: TS projects and service channels (`rpc/app.ts`, `rpc/services.ts`)

```ts
// rpc/app.ts, in createAppHandlers: replaces the releaseTsProjects lambda in createBoardPort
function releaseTsProjects(entry: BoardBridgeConnection): void {
    const hadProjects = entry.tsProjectRoots.size > 0;
    entry.tsProjectRoots.clear();
    if (!hadProjects || entry.hostWebContents.isDestroyed()) return;
    void dependencies.hostRequest(entry, "releaseTsProjects", { owner: entry.boardId })
        .catch((error: unknown) => console.warn(`Releasing TypeScript projects failed: ${errMessage(error)}`));
}
// registerTypeScriptProject, after the successful hostRequest:
entry.scope.addOnce("ts-projects", () => releaseTsProjects(entry));
entry.tsProjectRoots.add(key);
```
```ts
// rpc/services.ts
const BOARD_CLOSED = { code: "renderer-reloaded", message: "The board page closed or was reloaded." };
/** Channels are keyed by the frame id in the supervisor; close them all when the frame goes (see the scope table). */
function closeChannelsWithFrame(entry: BoardBridgeConnection): void {
    entry.scope.addOnce("service-channels", () => moduleServiceSupervisor.closeBoardChannels(entry.boardId, BOARD_CLOSED));
}
// serviceOpenChannel and servicesConnect: call closeChannelsWithFrame(entry) first (before any await); serviceOpenChannel becomes a block body.
```

### Step 7: `createBoardRpcHandlers` returns the handler table; trust re-check for watches

- [x] `rpc/table.ts`: signature `export function createBoardRpcHandlers(dependencies: {...}): BoardRpcHandlerTable`; drop
      `closeBoardBrowserSessions`/`recheck*` fields and the `watchDomain` / `sessionDomain` locals (use `createWatchHandlers(...)` and
      `createBrowserSessionHandlers(...)` results directly in the `merge` chain).
- [x] `rpc/watch.ts`: `createWatchHandlers(connections)` returns `handlers` only, and registers
      `boardTrustService.onBoardAccessChanged((boardRoot) => recheckBoardWatches(connections, boardRoot));` (`boardTrustService` is already
      imported). `recheckBoardWatches` stays exported from `watch.ts` only if something else needs it (grep: nothing does) — make it
      module-private.
- [x] `src/main/board-trust-subscribers.ts`: remove the `recheckBoardWatches, recheckBrowserSessions` import and the two
      `onBoardAccessChanged` lines; add one comment line there ("Board resource owners re-check their live resources themselves:
      `createWatchHandlers` and `BoardBrowserSessions` subscribe to `onBoardAccessChanged`").
- [x] `src/main/board-trust-service.ts` (~line 233): keep the comment true and name both owners:
      "Publish the current snapshot before access notifications; `recheckBoardWatches` and `BoardBrowserSessions.recheck` read it synchronously."
      Ordering note: the two listeners now subscribe when `board-bridge.ts` is first imported (earlier than `subscribeBoardTrustConsumers`);
      they only touch live connections, so an earlier subscription is harmless, and they are independent of each other and of the
      snapshot consumers (`onSnapshot`, a separate list).

### Step 8: `BoardOwnerLifetime` owns `BoardOwnerScope`; `BoardJobRetention` and `PageChannelOwners` register with it

```ts
// BoardOwnerLifetime: before
private readonly listeners = new Map<string, Set<ReleaseListener>>();
public onRelease(ownerId, listener): () => void { ...set add / unsubscribe... }
public release(ownerId: string): void {
    this.owners.delete(ownerId);
    const set = this.listeners.get(ownerId);
    this.listeners.delete(ownerId);
    if (!set) return;
    for (const listener of [...set]) listener();
}
releaseAll: const ownerIds = new Set([...this.owners.keys(), ...this.listeners.keys()]);

// after
private readonly scopes = new Map<string, BoardOwnerScope>();
/** The scope of the owner's current lifetime. Created on first use, record or not (jobs may index before a bind); a later release
 *  ends it, and the next call starts a new lifetime's scope. */
public scopeOf(ownerId: string): BoardOwnerScope {
    let scope = this.scopes.get(ownerId);
    if (!scope) { scope = new BoardOwnerScope(ownerId); this.scopes.set(ownerId, scope); }
    return scope;
}
public release(ownerId: string): void {
    this.owners.delete(ownerId);
    const scope = this.scopes.get(ownerId);
    this.scopes.delete(ownerId);   // before dispose: a cleanup that calls release/scopeOf sees a clean slate
    scope?.dispose();
}
releaseAll: const ownerIds = new Set([...this.owners.keys(), ...this.scopes.keys()]);
```
- [x] Remove `ReleaseListener` and `onRelease`. Everything else in the file (`bind`, `isBound`, `beginTransfer`, `completeTransfer`,
      `reapFrom`, `applyFrom`, `releaseHost`, `BoardOwnerTransfer`) is untouched. Update the class comment: "An owner's `BoardOwnerScope`
      holds what ends with the owner; the scope table is on `BoardScope`" and delete "and later channel owners".
- [x] `BoardJobRetention`:
```ts
// before
interface OwnerSinks { sinkIds: Set<string>; unsubscribe: () => void; }
export interface BoardJobRetentionCallbacks { hasLivePort(ownerId: string): boolean; removeOwnerWatches(ownerId: string): void; }
indexOwnerSink: entry = { sinkIds: new Set(), unsubscribe: this.lifetime.onRelease(ownerId, () => this.releaseOwner(ownerId)) };
setBoardBusy(ownerId, busy) { if (busy) {...add; return;} busyOwners.delete; if (!hasLivePort) lifetime.release(ownerId); }
releaseOwner: this.callbacks.removeOwnerWatches(ownerId); ...reap...; entry.unsubscribe(); ...

// after
interface OwnerSinks { sinkIds: Set<string>; }
export interface BoardJobRetentionCallbacks { hasLivePort(ownerId: string): boolean; }
indexOwnerSink: entry = { sinkIds: new Set() };
                this.ownerSinks.set(ownerId, entry);
                this.lifetime.scopeOf(ownerId).add(() => this.releaseOwner(ownerId), "board jobs");
/** Setting busy is always allowed; clearing it (which may release the owner) only from the owner's bound host window. */
public setBoardBusy(senderId: number, ownerId: string, busy: boolean): void {
    if (busy) { this.busyOwners.add(ownerId); return; }
    this.lifetime.applyFrom(senderId, ownerId, () => {
        this.busyOwners.delete(ownerId);
        if (!this.callbacks.hasLivePort(ownerId)) this.lifetime.release(ownerId);
    });
}
releaseOwner: reap sinks; this.ownerSinks.delete(ownerId); this.busyOwners.delete(ownerId);   // no removeOwnerWatches, no unsubscribe
```
      Keep the existing `lifetime.applyFrom` semantics exactly (`applyFrom` runs the apply when the sender is the bound host, defers it
      during a move, and runs it immediately when there is no record). `disposeSink` and `clearBusy` are untouched.
- [x] `PageChannelOwners`: constructor type becomes `Pick<BoardOwnerLifetime, "scopeOf" | "isBound">`; in `onReleased`
      `created.stop = this.lifetime.onRelease(ownerId, () => this.fire(ownerId, created));` becomes
      `created.stop = this.lifetime.scopeOf(ownerId).add(() => this.fire(ownerId, created), "page channel owners");`.
      The `isBound` guard, the microtask notification for an already-released owner, `fire`, `runListener` (keep it: it isolates each
      provider listener) and the unsubscribe call in the returned handle stay. `stop()` is the scope's release handle (unregister
      without running), the same meaning `onRelease`'s unsubscribe had.

### Step 9: `board-bridge.ts` shrinks

```ts
// Before (excerpts)
const jobRetention = new BoardJobRetention({
    hasLivePort: (ownerId) => [...boardConnections.values()].some((entry) => entry.ownerId === ownerId),
    removeOwnerWatches: (ownerId) => { for (const record of boardConnections.liveWatches()) { ... } },
}, boardOwnerLifetime);
const rpcComposition = createBoardRpcHandlers({...});
export function recheckBoardWatches(...) {...}
export function recheckBrowserSessions(...) {...}
export function setBoardBusy(senderId, ownerId, busy) { if (busy) {...} boardOwnerLifetime.applyFrom(...) }
... new BoardBridgeConnection({ ..., closeServiceChannels: ..., closeBrowserSessions: ..., releaseTsProjects: ..., resumeOwner: ... });

// After
const jobRetention = new BoardJobRetention({
    hasLivePort: (ownerId) => [...boardConnections.values()].some((entry) => entry.ownerId === ownerId),
}, boardOwnerLifetime);
const rpcHandlers = createBoardRpcHandlers({ connections: boardConnections, retention: jobRetention, currentTimeout: () => boardConnections.currentTimeout() });
// dispatchBoardMessage uses rpcHandlers
export function setBoardBusy(senderId: number, ownerId: string, busy: boolean): void {
    jobRetention.setBoardBusy(senderId, ownerId, busy);
}
... new BoardBridgeConnection({ boardId, port, root, host, ownerId, hostWebContents, hostedFilePath, token, dispatchMessage, isCurrent,
    reportLoadFailure, liveWatchCount, pendingWatchCount, reserveWatch, releaseWatch, resumeOwner });
```
- [x] Remove the imports `moduleServiceSupervisor` and `hostRequest` and the two `recheck*` exports. Net: about 30 fewer lines. No other
      file imports `recheckBoardWatches`/`recheckBrowserSessions` from `board-bridge` (grep confirms only `board-trust-subscribers.ts`).
- [x] `BoardHostService.setBoardBusy` pass-through is unchanged (same signature).

### Step 10: Docs (done by this task, not left to `/document`)

- [x] `doc/architecture/key-files.md` (~lines 875-877): add `BoardScope.ts` / `BoardConnectionScope.ts` / `BoardOwnerScope.ts` and the
      new `shared/disposable-store.ts` path; `doc/architecture/folder-structure.md` (~lines 1301-1304) update the one-line descriptions;
      `doc/architecture/capabilities.md` line ~171 mention that release now runs the owner's scope.

## Files Changed

| File | Change |
|---|---|
| `src/shared/disposable-store.ts` | MOVED unchanged from `src/renderer/core/utils/DisposableStore.ts` |
| 21 renderer importers (table in step 1) | import path re-pointed |
| `eslint.config.mjs` | `uikitZone` exception for `shared/disposable-store.ts`, reason stated |
| `src/main/board-host/BoardScope.ts`, `BoardConnectionScope.ts`, `BoardOwnerScope.ts` | NEW; base class carries the scope table |
| `src/main/board-host/BoardBridgeConnection.ts` | owns `scope`; options lose 3 callbacks; `dispose` = `scope.dispose()`; `addWatch`/`removeWatchInternal`, `startWatchdog` register; `BoardWatchRecord.leaveScope` |
| `src/main/board-host/BoardBrowserSessions.ts` | `addOnce("browser-sessions")` in `open`, `closeAll` becomes private `closeOwnedBy`, trust re-check subscribed here |
| `src/main/board-host/rpc/browser-session.ts` | returns handlers only |
| `src/main/board-host/rpc/watch.ts` | returns handlers only; self-subscribes the trust re-check; `recheckBoardWatches` private |
| `src/main/board-host/rpc/table.ts` | returns the handler table |
| `src/main/board-host/rpc/app.ts` | `addOnce("ts-projects")` + `releaseTsProjects` helper |
| `src/main/board-host/rpc/services.ts` | `addOnce("service-channels")` helper |
| `src/main/board-host/BoardOwnerLifetime.ts` | `scopes` + `scopeOf`; `onRelease`/listener map removed; `release`/`releaseAll` use scopes |
| `src/main/board-host/BoardJobRetention.ts` | registers with the owner scope; `removeOwnerWatches` and `unsubscribe` gone; `setBoardBusy(senderId, ownerId, busy)` owns the host-bound clear rule |
| `src/main/capability-resume/PageChannelOwners.ts` | `scopeOf(...).add` instead of `onRelease` |
| `src/main/board-bridge.ts` | smaller: lambdas, `rpcComposition`, two `recheck*` exports, busy rule removed |
| `src/main/board-trust-subscribers.ts` | two lines + import removed; one comment line |
| `src/main/board-trust-service.ts` | ordering comment names both re-check owners |
| `doc/architecture/{key-files,folder-structure,state-management,overview,capabilities}.md` | paths, Rule 6 exception, new classes |

## Files that need NO change

`src/main/board-host/BoardOwnerLifetime.ts` transfer/deferred/`reapFrom`/`applyFrom`/`releaseHost` logic and `BoardOwnerTransfer`;
`BoardPageMove.ts`; `BoardHostService.ts`; `BoardBridgeConnections.ts` (`disposeBoardPort`, `reapHost`, `disposeAllBoardPorts`,
`liveWatches`, `removeWatch`, watch counters); `rpc/events.ts` (still clears `entry.watchdog`); `rpc/files.ts` (cursors still live on the
connection); `rpc/dispatch.ts`; `rpc/context.ts`; `src/main/capability-client.ts`; `src/main/module-service-supervisor.ts` and
`module-service/channel-broker.ts` (`closeBoardChannels` is reused as is); `BrowserSessionService.ts` (`closeOwned` becomes unused by
boards but other callers are not in scope; leave it, US-2371 owns that file); `src/ipc/**` and all renderer board code
(`BoardFrameSession`, `BoardEditorModel`); `BOARD_BRIDGE_VERSION` (no `window.persephone` change).

## Concerns / open questions

1. **uikit zone exception (DECIDED, confirmed by the epic owner).** Moving `DisposableStore` to `src/shared/` makes four uikit files violate
   Rule 6. The plan adds one named, reasoned exception (guardrail 5 allows that, a wrapper would not). The alternative is to keep a
   renderer-only copy for uikit, which duplicates the class and is rejected. If the owner prefers not to widen uikit, the move must be
   dropped and main gets its own store, which contradicts the epic design.
2. **Behaviour difference (intentional, tiny):** an owner release no longer removes the watches of a still-live connection of that
   owner (design decision 7). It can only matter when a page move's 30 s deadline expires after the target frame already connected.
3. **A throwing cleanup no longer aborts teardown** (log and continue). Previously a throw in `capabilities.dispose` or a watch
   `dispose()` skipped the rest of `BoardBridgeConnection.dispose`; and a throwing `onRelease` listener skipped the later listeners.
4. **Pre-existing, left as is:** a service channel opened by a handler still awaiting `moduleServiceSupervisor.start` when its frame
   dies is created after the scope ran, so it is not closed by it (same as the old `closeBoardChannels`). Fixing it needs a post-await
   `isCurrent()` check in `rpc/services.ts`; out of scope, mention it to the reviewer.
5. **US-2371 is implemented:** step 5 is written against its result (no board-side session map, `closeOwned` per connection). Re-read
   `BoardBrowserSessions.ts` before editing; do not add a session map.
6. **Scope growth for stale owners:** a `BoardOwnerScope` exists until `release`, like the owner record. `scopeOf` is only called after
   `bind` (`indexOwnerSink`) or behind the `isBound` guard (`PageChannelOwners`), so no scope is created for an owner that is never
   released.
7. **Delegation note:** this plan touches `board-bridge.ts` (a god file; it shrinks) and adds no new protocol. Guardrail 6 does not apply.

## EPIC-232 behaviour: how the plan keeps it

- **Reload:** the frame session retires -> `disposeBoardPort(boardId)` -> `connection.dispose()` -> only the CONNECTION scope runs
  (capabilities detach, service channels, sessions, watches, TS, cursors, port). `disposeSink` keeps jobs while busy. The OWNER scope
  is not touched, so jobs and resumable channels survive; the new frame binds the same `ownerId` and `indexOwnerSink` finds the existing
  entry (no second registration).
- **Open in New Window:** `beginTransfer` marks the owners before `eMovePageOut`; the source frames dispose (connection scopes only);
  owner records are in transit so `reapFrom`/`releaseHost` ignore them; the target `createBoardPort` -> `bind` returns early while in
  transit; `confirm` rebinds and `deferred` calls run. All of that code is untouched; `release` is reached only by the same callers as
  before, and `PageChannelOwners` notifiers stay in the owner scope across the move.
- **Resumable channels:** the connection scope's first cleanup is still `capabilities.dispose(detachedError())`, so channels detach
  (not close) on every disposal reason; the release signal reaches providers only through `BoardOwnerScope` -> `PageChannelOwners.fire`.

## Acceptance criteria

- [ ] `grep -rn "core/utils/DisposableStore" src` returns nothing; `src/shared/disposable-store.ts` exists; `npm run lint` (all import
      zones incl. the new uikit exception) and `npm run typecheck` pass.
- [ ] `BoardBridgeConnectionOptions` has no `closeServiceChannels`, `closeBrowserSessions` or `releaseTsProjects`; `createBoardRpcHandlers`
      returns the table; `board-bridge.ts` has no `moduleServiceSupervisor`, `hostRequest`, `recheck*` or busy-rule code and is shorter.
- [ ] `BoardOwnerLifetime` has no `onRelease`/listener map; `BoardJobRetention` and `PageChannelOwners` register through `scopeOf`;
      `BoardJobRetention.setBoardBusy` takes `senderId` and owns the host-bound clear rule.
- [ ] The scope table is in `BoardScope.ts`; `doc/architecture` paths updated; the ordering comment in `board-trust-service.ts` is true.
- [ ] Live (dev Persephone, one thing at a time; use the Demo board, the Terminal board and a test board that declares a browser session,
      a `persephone.watch` and a service):
  - [ ] Reload the board frame (Reload board): its watches stop emitting, service channels close with `renderer-reloaded`, browser session
        windows close (Browser Sessions popover shows none), and no `[board-connection ...] cleanup failed` warnings appear in the main log.
  - [ ] Close the board tab: the same, plus jobs started with `setBoardBusy(true)` are reaped (page close overrides busy).
  - [ ] Terminal board / Agent Chat / Demo board: "Open in New Window" keeps terminal sessions, jobs and resumable channels alive and the
        board reattaches; the new window's board registers watches and a TS project fine; closing the new window then ends the owner.
  - [ ] Revoke a trusted board's `browserSession` / filesystem grant while sessions and watches are live: sessions close, watches end
        with `revoked` (the trust re-check still fires through the self-subscriptions).
  - [ ] After closing boards, no leaks: `pathWatchService` has no board subscription, `browserSessions.list()` is empty, and
        `moduleServiceSupervisor` channel counts return to 0.
- [ ] Scripted suite (`npm start`, then `npm run test:ui -- --area boards` and `--area capabilities`; see
      `doc/standards/integration-tests.md`; per the ui-tests skill): `integration-test/tests/boards/lifecycle/lifecycle.test.mjs`
      (reload, rename, open, openBoardWindow), `integration-test/tests/boards/bridge/bridge-state.test.mjs`,
      `integration-test/tests/boards/extensions/services.test.mjs`, `integration-test/tests/capabilities/terminal/terminal.test.mjs`,
      `integration-test/tests/capabilities/module-service/module-service.test.mjs` all pass. No existing test covers watch/session
      teardown on reload or a board page move to a new window; adding one is optional (ui-tests skill, Codex writes it) and not required
      for this task.
