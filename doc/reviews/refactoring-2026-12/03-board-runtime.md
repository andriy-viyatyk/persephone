> Part of the [2026-12 refactoring review](../refactoring-review-2026-12.md). Reviewed at commit `37d0cde3` (2026-12-10); line numbers drift, so search by symbol when they no longer match.

# 03 Board runtime additions: refactoring review

## Summary

Scope: browser sessions (EPIC-221), link handlers (EPIC-222), the board page title and footer badge (EPIC-231), `terminal@1` and the terminal host (EPIC-231/232), owner lifetime and page move (EPIC-232), and board env vars in services (EPIC-219). Most of this work kept the shapes the last round set. RPC handlers are domain slices with declared permissions (`rpc/browser-session.ts`). The page-title and notification features each got a collaborator class instead of more code in `BoardEditorModel`. The terminal host uses `PendingRequests` and the wire error. Link-handler claims got their own module beside the custom-editor registry. No new correlator, ack window or error envelope was found. `BOARD_BRIDGE_VERSION` was bumped for each `window.persephone` change (1.69 to 1.72).

The drift is in lifetime and identity. Main now has two lifetimes for board-owned resources: the connection (one board frame) and the owner (one board editor, which can move between windows). Each new resource picks one of them ad hoc and wires its teardown through three files. The ids that name these things ("boardId", "ownerId", "pageId") mean different things in different APIs. The second main-owned platform capability backend (`TerminalService`) is a copy of the first (`AudioService`), not a reuse of it.

**The three biggest problems:**
1. **Board resource teardown is a hand-kept callback list, and nothing says which resource lives at which scope** (BRT-1).
2. **Board identity words are overloaded.** "boardId" is an editor id in one contract and a per-frame nonce in another, and "pageId" is a page id in one record and an editor id in another. Frame keys are built by string concatenation and parsed by suffix (BRT-2).
3. **`TerminalService` re-implements `AudioService`'s channel lifecycle**: abort race, channel records, per-board quota, re-authorization, and the "board uses capability X" check, which is written three times (BRT-3).

## Findings

### BRT-1: Board resource teardown is threaded as callbacks, with two undeclared lifetimes
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Option list: `src/main/board-host/BoardBridgeConnection.ts:53-56` (`closeServiceChannels`, `closeBrowserSessions`, `releaseTsProjects`, `resumeOwner`); teardown order in `dispose`, `:119-144`
  - Wiring: `src/main/board-bridge.ts:108-117`; `src/main/board-host/rpc/table.ts:21-49` returns `closeBrowserSessions` / `recheckBrowserSessions` so `board-bridge.ts` can hand them back to the connection; `src/main/board-host/rpc/browser-session.ts:27-31`
  - Owner-scoped resources: `BoardJobRetention` subscribes to `boardOwnerLifetime.onRelease` (`BoardJobRetention.ts:27-66`); `PageChannelOwners` subscribes the same way (`capability-resume/PageChannelOwners.ts:41-46`)
  - Connection-scoped resources: watches, service channels, TS projects and browser sessions (`BoardBrowserSessions.closeAll`, `:141-144`, keyed by the per-frame `boardId`)
  - Busy policy written in the wiring file: `board-bridge.ts:64-70` (`setBoardBusy`: set is always allowed, clear only from the bound host)
- **Problem:** EPIC-232 made `BoardOwnerLifetime` the clean owner of "this board editor is gone" with a subscriber API. Connection teardown did not get the same shape. Each feature adds a field to `BoardBridgeConnectionOptions`, a line in `dispose`, a lambda in `createBoardPort`, and (for RPC domains) a return value threaded out of `createBoardRpcHandlers`. The last round named this pattern as the main source of drift in the renderer (05-board-editor BRD-1, "five hand-maintained teardown lists"). It is now growing in main. The scope choice is also implicit: jobs and resumable channels survive a reload and a page move, but browser sessions, service channels, watches and TS projects end with the frame. The browser-session choice is documented for boards (`assets/guides/agents/boards/browser-sessions.md:162`), but nothing in main says it. The next board-owned resource will pick a scope by copying whichever neighbour it looks at.
- **Refactor:**
  - Give `BoardBridgeConnection` an `onDispose(listener)` (fired once, in registration order, before `port.close()`). `BoardBrowserSessions`, the service-channel close and the TS-project release subscribe themselves when a connection is added. Use a `BoardBridgeConnections.onConnectionAdded` hook or have each domain subscribe on its first use. `BoardBridgeConnectionOptions` keeps only identity and the watch counters.
  - `createBoardRpcHandlers` returns just the handler table. `recheckBrowserSessions` goes straight into `board-trust-subscribers.ts` from `BoardBrowserSessions`, as `recheckBoardWatches` does.
  - Move the "clearing busy needs the bound host" rule from `board-bridge.ts` into `BoardJobRetention.setBoardBusy(senderId, ...)`, next to `lifetime.applyFrom`.
  - Add a short scope table to the `BoardOwnerLifetime` class comment (or `doc/architecture/capabilities.md`): owner-scoped = jobs, resumable channels; connection-scoped = watches, service channels, browser sessions, TS projects. A new resource must add a row.
- **Risk / contracts:** No behaviour change intended. Browser sessions must still close on reload, tab close and move, and on trust narrowing, as the guide says. Keep the teardown order: capabilities detach first (`detachedError`), then service channels, then sessions. Service channels close with code `renderer-reloaded`.

### BRT-2: "boardId", "ownerId" and "pageId" mean different things in different board-host APIs
- **Priority:** P2
- **Effort:** M
- **Where:**
  - `src/ipc/contracts/boards.ts:44-56`: `registerBoardFrame(boardId, …)` receives the editor id (`BoardFrameSession.ts:318` passes `model.id`). `disposeBoardPort(boardId)` and `createBoardPort(…, boardId, …, ownerId, …)` (`board-bridge.ts:81-92`) receive the per-frame nonce `board_<random>` (`BoardFrameSession.ts:78`) as `boardId` and the editor id as `ownerId`.
  - `src/shared/browser-session/browser-session-types.ts:12,29`: `BrowserSessionOwner.pageId` is "page or editor id"; a board passes its editor id (`BoardBrowserSessions.ts:71`). `BrowserSessionOwner.id` is the per-frame nonce (`:67`). `BoardFrameRegistration.pageId` is a real page id (`BoardFrameRegistry.ts:9`).
  - `src/renderer/api/pages/page-tab-state.ts:124-128`: `tabBrowserSessions` makes up for this by matching the page id and every editor id.
  - Frame keys: built as `${boardId}/${tab}` in `BoardHostService.ts:85,98`, parsed by suffix in `BoardFrameRegistry.resolveDialogFrame` (`:64-66`) and `board-link-window-router.ts:100` (`key.endsWith("/main")`).
- **Problem:** Three identities exist: the board editor (owner, survives reload and move), the frame session (one port, one load) and the page (tab). Their names cross over between APIs. A reader of `BoardBrowserSessions` has to know that `entry.boardId` dies on reload while `entry.ownerId` does not, and that "pageId" there is not a page id. The frame-key format is a private convention of `BoardHostService`, but two other modules depend on it. Any change to the tab naming breaks link routing without a type error.
- **Refactor:**
  - Name the three ids once in `src/shared/board/` (type aliases are enough: `BoardOwnerId`, `BoardFrameSessionId`, `PageId`). Rename parameters to match: `registerBoardFrame(ownerId, …)`; `BrowserSessionOwner.id` becomes `frameSessionId`; add a separate `ownerEditorId`, and send the real `pageId` (the frame already knows `model.page?.id`).
  - `BoardFrameRegistration` stores `ownerId` and `tab` as fields. `BoardFrameRegistry` builds the key itself and offers `mainFrames(boardHost)` and `findFrame(boardHost, nonce, tab)`. `board-link-window-router` and `resolveDialogFrame` stop parsing keys.
- **Risk / contracts:** IPC parameters are positional, so renames are source-only. `BrowserSessionState.ownerPageId` is internal: `toBoardSessionState` strips it from the board-facing state. CDP target keys (`<editorId>/<tab>`) are agent-visible in automation (`releaseAutomationInputs([`${model.id}/${session.tabId}`])` in `board-frame-composition.ts`). Keep the key string identical.

### BRT-3: `TerminalService` copies `AudioService`'s main-owned channel backend instead of sharing it
- **Priority:** P2
- **Effort:** M
- **Where:**
  - `withAbort`: `src/main/terminal-service.ts:36-49` and `src/main/audio-service.ts:47-61` (two slightly different copies)
  - Channel record with `closed`, `listeners`, `ports`, `removeOwnerListener` and the `onClose(listener)` idiom: `terminal-service.ts:19-34,146` and `audio-service.ts:27-44,279-282`
  - Per-board quota with reservations: `terminal-service.ts:95-101`, released twice with the same three lines (`:127-129` and `:150-152`); audio `pendingOpens` at `:121-130`, `:186-206`, `:232-244`
  - Re-authorize every channel on `capabilityRegistry.onChange`: `terminal-service.ts:64-69`, `audio-service.ts:88-93`
  - "Board caller uses capability X@1, and a service caller may run services": `terminal-service.ts:274-281`, `audio-service.ts:380-387`, and the general form in `capability-router.ts:218-222`
  - Owner-gone wiring (`delivery.process.onExit` or `onWebContentsGone`): `terminal-service.ts:118-124`
- **Problem:** Two platform backends now carry the same lifecycle machinery, each with small differences (audio's `withAbort` guards double settle, terminal's checks `aborted` twice). The grant rule "caller declared this use" lives in the router and is re-spelled with hard-coded ids in each backend. A third main-owned provider will copy one of the two. A fix to channel finishing, quota counting or re-authorization will land in one copy only.
- **Refactor:**
  - Move one `abortable(promise, signal)` into `src/shared/` next to `pending-requests.ts`.
  - Add a small `MainChannelTable<R>` in `src/main/` (one job: the live channel records of one backend). It covers add with quota reservation per caller key, `finish(record)` once with `onClose` listeners, the owner-gone watch from a `ChannelDelivery`, and the re-authorize loop on `capabilityRegistry.onChange`. `TerminalService` and `AudioService` keep only their process/window logic.
  - Export `assertCallerUses(bound)` from `capability-router.ts`, which already has the check at `:218-222`. The backends call it instead of re-checking with literal ids.
- **Risk / contracts:** Error codes and messages reach boards and agents (`busy` "Too many terminal sessions are open.", `permission-denied`, `handler-closed`). Limits (`MAX_SERVICE_CHANNELS_PER_BOARD/PER_SERVICE`) must count the same way. The resumable detach path (`shouldDetach`, `finish` without `close-session`) must stay distinct from a close.

### BRT-4: Per-session browser-session state lives in three maps, and the window-owned session API has no caller
- **Priority:** P2
- **Effort:** M
- **Where:**
  - `BrowserSessionService.records` (`src/main/browser-session/BrowserSessionService.ts:47`); `BoardBrowserSessions.tracked` (`src/main/board-host/BoardBrowserSessions.ts:51`, cleaned on `close` at `:192`); `BrowserSessionSiteScripts.readers` (`src/main/browser-session/BrowserSessionSiteScripts.ts:6-12`, cleaned on `close`)
  - Unused endpoints: `browserSessionOpen/Show/Hide/Close/OpenInBrowserTab/List` in `src/ipc/main/browser-session-handlers.ts:17-23`, `ownerOf` at `:11-13`, and the renderer client `src/renderer/api/browser-sessions.ts:11-16`. Only `browserSessions.user.*` and `onEvent` have callers (`BrowserSessionsPopoverView.ts:55,114`, `session-store.ts`).
  - Two off-host rules: the service allows a visible open off the declared hosts (`BrowserSessionService.ts:223`); the board parser never does (`src/shared/board/board-browser-session-api.ts:94`)
  - `isHttpUrl` written twice: `BrowserSessionService.ts:34-39`, `board-browser-session-api.ts:60-65`
- **Problem:** One board session's facts (declaration, script reader, board root) are spread over two main classes that each keep a map keyed by session id and clean it up by listening for close events. A missed event or a new close path leaves stale entries. The generic window-owner path (owner built from the sender, optional host, a looser off-host rule) exists only for an API no renderer code calls. It widens what an app window may do (open a hidden session window on any syntactically valid hosts) and shapes the service's owner model.
- **Refactor:**
  - Delete the six unused window-owner endpoints and their client methods. If a non-board caller is planned, keep them with a one-line reason in the contract.
  - `BoardBrowserSessions` owns one map `sessionId → { boardRoot, declaration }`. `BrowserSessionSiteScripts` then needs no map: the `browserSessionReadSiteScript` endpoint asks `BoardBrowserSessions` for the reader by session id. Or have the service record carry an opaque `readScript` set at open, so it is dropped with the record.
  - Use the one `isHttpUrl` from `shared/browser-session/session-hosts.ts`.
- **Risk / contracts:** The board API (`persephone.browserSession.*`), its error codes and the user endpoints (`browserSessionUser*`) stay. The script must still be re-read and re-checked on every injection (`readScript`).

### BRT-5: Window choice and reveal rules are re-derived outside `openWindows`
- **Priority:** P2
- **Effort:** S
- **Where:**
  - `src/main/board-link-window-router.ts:38-47` keeps its own `focusOrder` map. `src/main/open-windows.ts:140,199` keeps `lastFocusedNormalWindow` for normal windows.
  - Restore/show/focus written three times: `board-link-window-router.ts:63-70`, `BrowserSessionService.ts:188-194`, `BrowserSessionWindow.ts:84-89`.
  - `src/main/board-host/rpc/refresh-tree.ts:14-20` re-derives "live normal renderers" without the `rendererReady` check that `openWindows.getLastFocusedNormalRenderer` (`open-windows.ts:107-112`) applies.
- **Problem:** Focus history and "which windows are live app renderers" are window-registry facts. Each new feature that picks a window (link handlers, open in a browser tab, tree refresh) now writes its own filter or its own focus tracking. They already differ: the router counts board-mode windows, `openWindows` does not, and refresh-tree skips the ready check.
- **Refactor:** `openWindows` records focus order for all windows and exposes `byRecentFocus({ includeBoardMode })`, `liveRenderers({ includeBoardMode, readyOnly })` and `reveal(window)`. The router keeps only its cold-open reservation. `BrowserSessionService.openInBrowserTab` and `refreshBoardTrees` call the shared helpers.
- **Risk / contracts:** Link-handler routing order (caller's window if it shows the board, then most recently focused including board-mode windows, then the caller) is documented in EPIC-222. It must not change.

### BRT-6: The generic page move now lives in `board-host`
- **Priority:** P3
- **Effort:** S
- **Where:** `src/main/board-host/BoardPageMove.ts:18-63` (moved out of `open-windows.ts` in `3b63993c`); the only caller is `src/main/drag-model.ts:2,24`, for every page kind.
- **Problem:** Moving any page between windows is a window concern. Only the owner hand-off (`beginTransfer` / `confirm` / `fail`) is board-specific. Someone looking for the page-move flow will not look in `board-host/`. The module also reaches back into `board-bridge.ts` for `ensureHostWired`.
- **Refactor:** Put `movePageToWindow` in `src/main/page-move.ts` (or back on `openWindows`). It calls `boardOwnerLifetime.beginTransfer` directly, so no participant abstraction is needed for one user. `BoardPageMove.ts` keeps `boardOwnerIds(page)` or goes away.
- **Risk / contracts:** Keep the order: mark owners before `eMovePageOut`; the 30 s deadline covers target readiness; wire the target host before `confirm`.

### BRT-7: Board env vars in services: method-name special cases and validation in three places
- **Priority:** P2
- **Effort:** S
- **Where:**
  - `src/main/module-service/board-settings-adapter.ts:144-166`: `noDeadline = method === "serviceBoardVar"` drives four ternaries (deadline, error code twice, timeout), plus the startup fail-fast at `:153-158`.
  - Argument check in one compound boolean: `:88-99`. The operation is checked again in `src/renderer/api/board-service-vars.ts:11-13`, and the page path coerces with `String(...)` in `board-vars-bridge.ts:44-56`.
  - Ownership: the store is per renderer window (`BoardEnvStore`, `src/renderer/api/board-vars/BoardEnvStore.ts`). Main sends each service var call to whichever window `selectRenderer` picks.
- **Problem:** The request policy (no deadline, needs a started window, `window-unavailable` instead of `service-exited`) is a property of the method. It is spelled as `if method === …` inside a generic helper. The next request with a different policy adds another flag. The validation is hard to read and not shared with the renderer side, which checks less. The startup deadlock fixed in `0c50f436` came from this ownership split: a service needs a renderer to answer, and the renderer waits for that service. It will come back with any new "service asks the renderer" request.
- **Refactor:**
  - A per-method policy table in the adapter: `{ deadlineMs | "none", requireReadyWindow, unavailableCode }`. `requestRenderer` reads the policy instead of comparing the method name.
  - One `parseBoardVarRequest(operation, args)` in `src/shared/board/` used by the adapter and `board-service-vars.ts`.
  - Record (not fix here) that the var store is renderer-owned state that main depends on. Moving it to main (decrypt included) is a larger task to plan separately.
- **Risk / contracts:** Service-visible codes `board-vars-declined`, `board-vars-unavailable` and `window-unavailable`, and the shared decision for requests queued behind a declined prompt.

### BRT-8: "Is this open resumable" is decided in two backends
- **Priority:** P3
- **Effort:** S
- **Where:** `src/main/board-service-backend.ts:53-56` (`!!resume && registration.methods[method]?.resumable === true`) and `src/main/terminal-resume.ts:9-11` (`isResumableOpen`). Release registration also differs: per provider root at `board-service-backend.ts:56`, a fixed notifier id at `terminal-resume.ts:5,19-21`.
- **Problem:** The rule "a channel outlives its frame only for a board page with an owner key calling a method declared `resumable`" is the core of EPIC-232. It is written twice in main. Inside the router, `isResumeAwareCapability` (`capability-client.ts:131`) is a third related check.
- **Refactor:** Move `isResumableOpen` and `shouldDetach` into `src/main/capability-resume/` next to `ResumeOwner`. Both backends use it. `terminal-resume.ts` then holds only its notifier id, or folds into the terminal service.
- **Risk / contracts:** `channel-detached` and `owner-released` semantics for board providers (bridge 1.72.0).

### BRT-9: The terminal host session is a 288-line closure with two teardown paths
- **Priority:** P3
- **Effort:** M
- **Where:**
  - `src/terminal-host/session.ts:70-288` (`startTerminalSession`, about 15 mutable `let`s): `finish` (`:101-109`) and `close` (`:110-116`) end the session in different orders (`close` awaits `killPty` before `notifyClosed`, `finish` does not); `detach` (`:124-134`) and take-over in `attach` (`:164-173`) repeat the same unbind steps.
  - Size check repeated four times: `terminal-host/index.ts:23-25`, `session.ts:35`, `session.ts:150`, `terminal-service.ts:177`.
  - Main↔host messages are hand-paired `*-request`/`*-response` with `if` chains on both sides (`terminal-host/index.ts:33-87`, `terminal-service.ts:231-255`).
- **Problem:** State is a set of booleans (`closed`, `closingByHost`, `exited`, `openedSent`) instead of one state value. The two teardown functions differ without a comment saying the difference is intended. This is the same kind of drift BRD-1 found in the renderer.
- **Refactor:** A `TerminalSession` class with one state field (`starting | live | detached | exited | closed`), one `end(reason, { awaitKill })` and one `unbindChannel(notifyDetached)`. Export `isTerminalSize` from `terminal-messages.ts`. A typed method map for the two request kinds is optional; the protocol is small.
- **Risk / contracts:** In-band channel messages (`opened`, `exit`, `error` codes `spawn-failed`, `invalid-open`, `no-shell`, `busy`, `no-session`) and the replay order on attach (opened, then screen, then live output) are read by the Terminal board.

### BRT-10: Small duplicated predicates in the new code
- **Priority:** P3
- **Effort:** S
- **Where:**
  - "Plain board page" (`boardRoot` set, no file, no folder): `BoardPageTitle.ts:20,27,48`, `BoardEditorModel.ts:702,740`.
  - `isAcceptedBoardLinkHandler(target)` is read once but applied in three ternaries (`editor`, `reuseKey`, `inPlace`) in `src/renderer/api/boards/board-host-rpc.ts:200-209`. Built-in schemes are a literal list at `:76`.
  - Session profile to browser options: `src/renderer/api/browser-sessions/session-rpc.ts:9-18` and `src/renderer/editors/browser/session/open-session-page.ts:19-27`. Only the second checks for an unknown profile.
- **Problem:** Each is small, but each is a rule that will change in one copy only.
- **Refactor:** `BoardPageTitle.isPlainBoardPage()` used by the model. In `openRawLink`, build one options object for handler links (`{ editor: undefined, reuseKey: undefined, inPlace: false }`). One `sessionBrowserOptions(profile, url)` in `editors/browser/session/`, used by both.
- **Risk / contracts:** None beyond current behaviour.

## Bugs found in passing

- **`host-error` from the terminal host is ignored.** `src/terminal-host/index.ts:48,59` posts `{ type: "host-error" }` when the session port is missing. `TerminalService.onHostMessage` (`src/main/terminal-service.ts:231-255`) has no branch for it, so the channel record stays in `channels` until its owner goes away or the request aborts. In practice main always transfers the port, so impact is low.
- **Dead code in `BoardNotificationFocus.present`.** `src/renderer/editors/board/frame/board-notification-focus.ts:36-38`: the `.then(() => { if (!this.isCurrent(...)) return; })` does nothing. Harmless; remove it or give it the intended action.

## What is already good

- `BoardOwnerLifetime` is a clean single owner: one record per owner, a transfer handle with its own deadline, `applyFrom`/`reapFrom` sender checks, and release subscribers (`BoardJobRetention`, `PageChannelOwners`) instead of call-site reaping.
- RPC domains stay slices with declared `permission` and `liveFrameOnly` (`rpc/browser-session.ts`). Errors go through `asBoardRpcError` and `toWireError`.
- New renderer features went into collaborators, not the god classes: `BoardPageTitle`, `PageTitleBridge`, `BoardNotificationFocus`, `board-link-handler-registry.ts`. `BoardEditorModel` is down to 912 lines from 1,522 in the last round.
- `BrowserSessionWindow` and `BrowserSessionNavigationLock` each have one job and document their Electron pitfalls (the deferred stop inside `did-start-navigation`).
- Link-handler declarations are normalized once in `src/shared/board/board-link-handlers.ts`, and the claim is rechecked at resolve time.
- Every `window.persephone` change in this period bumped `BOARD_BRIDGE_VERSION` with a history line.
