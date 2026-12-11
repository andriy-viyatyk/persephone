# US-2373: One board id vocabulary and typed frame keys

**Epic:** [EPIC-243](../../epics/EPIC-243.md) · **Finding:** BRT-2 ([03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md)) ·
**Roadmap:** item 3.1 of the [2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (guardrails 4 and 8 apply) ·
**Runs after:** US-2371 and US-2372 (third in the epic), **before** US-2374 and US-2375.

## Goal

Three ids (board owner, frame session, page) are each named once in `src/shared/board/board-ids.ts` and every board-host API uses
the name that matches what it receives. Frame keys (`<ownerId>/<tab>`) come from one constructor, `BoardFrameRegistration` stores
`ownerId` and `tab` as fields, and no module parses a key (the registry builds it, everyone else reads fields or
calls `boardFrameKey`; there is deliberately no parser).

## Background

### The three identities (verified in code, 2026-12-11)

| Identity | Made by | Lifetime | Today's names |
|----------|---------|----------|---------------|
| Board **owner** (the board editor) | `model.id` | survives reload and page move | `ownerId` (`createBoardPort`, `BoardOwnerLifetime`, `BoardJobRetention`, `BoardBridgeConnection.ownerId`); **`boardId`** in `registerBoardFrame` / `unregisterBoardFrame`; **`pageId`** in `BrowserSessionOwner` |
| **Frame session** (one `BoardFrameSession`: one port per load, one nonce) | `` `board_${Math.random()...}` `` in `src/renderer/editors/board/frame/BoardFrameSession.ts:78` (`readonly boardId`) | one `BoardFrameSession`; `createBoardPort` replaces the port of the same nonce on reload | **`boardId`** in `requestBoardPort` / `disposeBoardPort` / `updateBoardHostedPath` / `BoardBridgeConnection.boardId` / `BrowserSessionOwner.id`; `frameNonce` in `registerBoardFrame` / `BoardFrameRegistration`; `nonce` in `resolveDialogFrame`; `v=` in the frame URL |
| **Page** (tab) | `model.page?.id` | the tab | `pageId` in `registerBoardFrame` / `BoardFrameRegistration.pageId` (correct); `BrowserSessionOwner.pageId` and `BrowserSessionState.ownerPageId` hold the **editor** id (wrong) |

Two readers pay for the crossing: `tabBrowserSessions` (`src/renderer/api/pages/page-tab-state.ts:124`) matches the page id and every
editor id of the page to compensate, and `BoardBrowserSessions` has to know that `entry.boardId` dies on reload and `entry.ownerId`
does not.

### Frame keys today

- Built: `` `${boardId}/${tab}` `` in `BoardHostService.registerBoardFrame` / `unregisterBoardFrame` (`boardId` here is the owner id).
- Parsed by suffix: `BoardFrameRegistry.resolveDialogFrame` (`key.endsWith("/" + tab)`, with its own
  `view === "main" ? "main" : "board-secondary:" + view`) and `src/main/board-link-window-router.ts` `livePages` (`key.endsWith("/main")`).
- Re-spelled in the renderer (same string, agent-visible as the CDP target key): `BoardTargetModel.cdp()` (`BoardTargetModel.ts:42`),
  `board-dialogs.ts:7` (`` `${editorId}/${tabId}` ``), `board-frame-composition.ts:57` (`releaseAutomationInputs`).
- Consumed opaque (no change): `cdp-service.ts` and `cdp/cdp-waits.ts` call `boardFrameRegistry.get(key)` / `onRegistrationChanged`
  with the key they were given; `board-dialog-service.ts` compares `record.key === key`.
- The tab vocabulary: `BOARD_CDP_TAB = "main"` (`src/ipc/api-types.ts:29`) and `boardSecondaryPanelId(viewId)` =
  `"board-secondary:" + viewId` (`src/renderer/editors/board/board-secondary.ts`). The `view === "main" ? BOARD_CDP_TAB :
  boardSecondaryPanelId(view)` rule is written three times: `BoardFrameSession.ts:110` (as `isMain ?`), `BoardAiVisionChannel.ts:256`
  and `BoardFrameRegistry.resolveDialogFrame`.

### `BrowserSessionState.ownerPageId` is not internal

The finding says `toBoardSessionState` strips it. That is true for the **board-facing** state (`src/shared/board/board-browser-session-api.ts:42`
copies only `visible`, `url`, `attention`). But `BrowserSessionState` is also sent to the renderer: `browserSessionUserList` and the
session events feed `src/renderer/api/browser-sessions/session-store.ts`, and `tabBrowserSessions` reads `session.ownerPageId`. So the
field is renderer-visible (never board-visible). Changing its content to a real page id is an app-internal change (no board-facing
payload, no persistence).

### Existing PageId type

None. `grep "type PageId"` in `src` finds only unrelated aliases (`TextHostPageId`, `StandalonePageId` in `standalone-pages.ts`).
`board-editor-id.ts` is about editor **type** ids (`board-editor:<root>`), not instance ids.

## Design

### `src/shared/board/board-ids.ts` (new, pure TypeScript)

```ts
import { BOARD_CDP_TAB } from "../../ipc/api-types";   // shared/ may import ipc/ (sharedBoundary in eslint.config.mjs)

/** The board editor instance (`BoardEditorModel.id`). Survives reload and page move; the owner scope of jobs and resumable channels. */
export type BoardOwnerId = string;
/** One `BoardFrameSession` (`board_<random>`): one frame, one port per load. The connection scope; also the `v=` of the frame URL. */
export type BoardFrameSessionId = string;
/** A page (tab) id, `PageModel.id`. Never an editor id. */
export type PageId = string;
/** `main`, or `board-secondary:<viewId>`. */
export type BoardFrameTab = string;
/** The CDP target key. Agent-visible; byte-identical to the pre-US-2373 `<editorId>/<tab>`. */
export type BoardFrameKey = string;

export const BOARD_SECONDARY_PREFIX = "board-secondary:";
export function boardSecondaryPanelId(viewId: string): BoardFrameTab { return BOARD_SECONDARY_PREFIX + viewId; }
/** The frame tab of a board view id (`main` for the main view). One rule for the session, the AI-vision channel and dialog routing. */
export function boardTabOfView(view: string): BoardFrameTab { return view === "main" ? BOARD_CDP_TAB : boardSecondaryPanelId(view); }
export function boardFrameKey(ownerId: BoardOwnerId, tab: BoardFrameTab): BoardFrameKey { return `${ownerId}/${tab}`; }
```

Decisions:

1. **No `parseBoardFrameKey`.** The finding suggests a parser, but once the registration stores `ownerId` and `tab` as fields (step 4),
   no caller has a key to split: cdp-service, cdp-waits and the dialog service treat the key as opaque. A parser with no consumer is dead
   code, and a future one would have to split at the first `/` (the owner id has none; a tab can). Add one only when a consumer appears.
2. **The secondary-tab rule moves to `shared/board/`** because main now needs it (`resolveDialogFrame` re-spelled it) and `shared/`
   must not import the renderer. `BOARD_SECONDARY_PREFIX` and `boardSecondaryPanelId` move to `board-ids.ts`; `board-secondary.ts` keeps
   `isBoardSecondaryPanelId` / `parseBoardSecondaryPanelId` (renderer panel-id helpers) and imports the prefix. No re-export wrapper
   (guardrail 5): the renderer importers are re-pointed (listed in step 1). `BOARD_CDP_TAB` stays in `ipc/api-types.ts`.
3. `BoardFrameKey` is a documented `string` alias, not a template-literal type, so `CdpSession(key: string)` and the dialog records
   need no change.

## Implementation plan

Order: vocabulary file, then IPC contract and main, then the registry, sessions, host-RPC messages, then the renderer. Run
`npm run typecheck` after each step. IPC parameters are positional, so a rename in the contract and handler is source-only.

### 1. Create `src/shared/board/board-ids.ts` (above)

- [x] Add the file.
- [x] `src/renderer/editors/board/board-secondary.ts`: delete `boardSecondaryPanelId`, import `BOARD_SECONDARY_PREFIX` from `board-ids.ts`
  instead of declaring it; fix the header comment.
- [x] Re-point `boardSecondaryPanelId` imports to `src/shared/board/board-ids`: `BoardEditorModel.ts:54`, `BoardTargetModel.ts:6`
  (keeps `parseBoardSecondaryPanelId` from `./board-secondary`), `frame/BoardFrameSession.ts:25`, `model/BoardAiVisionChannel.ts:12`,
  `scripting/api-wrapper/BoardEditorFacade.ts:27`. `editors/register-editors.ts:10` imports `BOARD_SECONDARY_PREFIX` from `board-ids.ts`.
  `BoardSecondaryView.ts` and `scripting/ai-vision/page-panels.ts` use only `parseBoardSecondaryPanelId` (no change).
- [x] `BoardFrameSession.ts:110`: `this.tabId = this.isMain ? BOARD_CDP_TAB : boardSecondaryPanelId(this.view)` becomes
  `boardTabOfView(this.view)` only if `isMain` equals `view === "main"` at every construction site (`BoardWebview` /
  `BoardSecondaryView`). If `isMain` can be true for a non-`main` view, leave this line as is.
- [x] `BoardAiVisionChannel.ts:256`: `const tabId = view === "main" ? BOARD_CDP_TAB : boardSecondaryPanelId(view)` becomes
  `boardTabOfView(view)`; keep the `BOARD_CDP_TAB` import (still used at `:80`, `:105`, `:319`); drop `boardSecondaryPanelId` only if no other use remains (`:237`, `:308` still use it, so re-point it).

### 2. IPC contract, handlers and `BoardHostService` (names only)

`src/ipc/contracts/boards.ts` (`BoardsApi`):

```ts
// before
requestBoardPort: (boardId: string, host: string, ownerId: string, hostedPath: string | null, token: string) => Promise<void>;
updateBoardHostedPath: (boardId: string, token: string, hostedPath: string | null) => Promise<boolean>;
disposeBoardPort: (boardId: string) => Promise<void>;
registerBoardFrame: (boardId: string, boardHost: string, frameNonce?: string, tab?: string, title?: string, pageId?: string) => Promise<void>;
unregisterBoardFrame: (boardId: string, tab?: string, frameNonce?: string) => Promise<void>;
// after
requestBoardPort: (frameSessionId: BoardFrameSessionId, host: string, ownerId: BoardOwnerId, hostedPath: string | null, token: string) => Promise<void>;
updateBoardHostedPath: (frameSessionId: BoardFrameSessionId, token: string, hostedPath: string | null) => Promise<boolean>;
disposeBoardPort: (frameSessionId: BoardFrameSessionId) => Promise<void>;
registerBoardFrame: (ownerId: BoardOwnerId, boardHost: string, frameSessionId?: BoardFrameSessionId, tab?: BoardFrameTab, title?: string, pageId?: PageId) => Promise<void>;
unregisterBoardFrame: (ownerId: BoardOwnerId, tab?: BoardFrameTab, frameSessionId?: BoardFrameSessionId) => Promise<void>;
```

Also `setBoardBusy(ownerId: BoardOwnerId, ...)` and `reapBoardOwner(ownerId: BoardOwnerId)` (type only).
`BoardPortTransferMetadata.eBoardPort.payload` goes from `{ boardId: string }` to `{ frameSessionId: BoardFrameSessionId }`.

- [x] `src/ipc/main/board-handlers.ts` (lines ~66-119): rename the handler parameters to match, same positions. The `BOARD_CDP_TAB` default stays.
- [x] `src/main/board-host/BoardHostService.ts`: rename parameters (`requestBoardPort(sender, frameSessionId, host, ownerId, ...)`,
  `updateBoardHostedPath`, `disposeBoardPort`, `registerBoardFrame(sender, ownerId, boardHost, frameSessionId?, tab, title?, pageId?)`,
  `unregisterBoardFrame(ownerId, tab, frameSessionId?)`). Key handling moves to the registry (step 4):

```ts
// before
const key = `${boardId}/${tab}`;
const previous = boardFrameRegistry.register(key, sender, boardHost, frameNonce, title, pageId);
if (previous && (previous.host !== sender || previous.boardHost !== boardHost || previous.frameNonce !== frameNonce)) cancelBoardDialogs(key);
// after
const { registration, previous } = boardFrameRegistry.register(ownerId, tab, sender, boardHost, frameSessionId, title, pageId);
if (previous && (previous.host !== sender || previous.boardHost !== boardHost || previous.frameSessionId !== frameSessionId)) cancelBoardDialogs(registration.key);
// unregister, before
const key = `${boardId}/${tab}`;
if (boardFrameRegistry.unregister(key, frameNonce)) { cancelBoardDialogs(key); clearCdpTargetState(key); }
// after
const removed = boardFrameRegistry.unregister(ownerId, tab, frameSessionId);
if (removed) { cancelBoardDialogs(removed.key); clearCdpTargetState(removed.key); }
```

- [x] `src/main/board-bridge.ts`: `createBoardPort(hostWebContents, frameSessionId, host, ownerId, hostedPath, token)`;
  `updateBoardHostedPath(hostWebContents, frameSessionId, ...)`; `disposeBoardPort(frameSessionId)`;
  `setBoardBusy` / `reapBoardOwner` `ownerId: BoardOwnerId`; the `disposeSink: (ownerId, boardId)` lambda (line 37) becomes
  `(ownerId, frameSessionId)`; `jobRetention.indexOwnerSink(ownerId, frameSessionId)` (line 120);
  `postMessage("eBoardPort", { frameSessionId }, [port1])` (line 124).
  **US-2372 note:** it removes `closeServiceChannels` / `closeBrowserSessions` (the `(id) =>` lambdas, lines 108-112) and may move the
  `releaseTsProjects` lambda (line 113, `{ owner: connection.boardId }`) into a scope. Apply the rename wherever the frame id is
  read after that task (including any new `BoardConnectionScope.ts` / `BoardOwnerScope.ts` in `src/main/board-host/`: rename `boardId`
  to `frameSessionId` and `ownerId` typing to `BoardOwnerId` there); do not re-add any callback.

### 3. `BoardBridgeConnection.boardId` becomes `frameSessionId` (all reads)

| File | Site | Change |
|------|------|--------|
| `main/board-host/BoardBridgeConnection.ts` | `BoardFolderCursor.boardId`, `BoardWatchRecord.boardId`, `BoardBridgeConnectionOptions.boardId`, `readonly boardId`, constructor assign, `closeServiceChannels(this.boardId)` / `closeBrowserSessions(this.boardId)` in `dispose` | `frameSessionId: BoardFrameSessionId` everywhere; `ownerId: BoardOwnerId`. (US-2372 deletes the two callbacks and their parameter names.) |
| `main/board-host/BoardBridgeConnections.ts` | `disposeSink` option type, `get(boardId)`, `add` (`connections.set(connection.boardId, ...)`), `isCurrent`, `disposeBoardPort(boardId, reason)`, `disposeAll`, host-gone loop | rename to `frameSessionId`; the map is keyed by frame session id (one-line comment) |
| `main/board-host/rpc/files.ts` | `:86` cursor check, `:141` cursor creation | `cursor.frameSessionId !== entry.frameSessionId`; message "belongs to another board frame" unchanged |
| `main/board-host/rpc/watch.ts` | `:176` watch record | `frameSessionId: entry.frameSessionId` |
| `main/board-host/rpc/app.ts` | `:52` `const boardId = entry.boardId` (boardThemes / boardCall payload), `:201`, `:209` TS-project `owner` | `const frameSessionId = entry.frameSessionId`; payload key becomes `frameSessionId` (step 6); TS-project `{ owner: entry.frameSessionId }` keeps the `owner` key |
| `main/board-host/rpc/events.ts` | `:15,17,19,50-110` handler param `boardId` and `portSink(entry, boardId)` (`JobSink.id`) | rename the param to `frameSessionId` (the sink id is the frame session id). `BoardJobRetention` keeps its generic `sinkId` naming |
| `main/board-host/rpc/capabilities.ts` | `:11` delivery `boardId: entry.boardId` | `frameSessionId: entry.frameSessionId` |
| `main/board-host/rpc/services.ts` | `:12`, `:27` pass `entry.boardId` to `moduleServiceSupervisor` | pass `entry.frameSessionId`; the supervisor's parameter keeps its name (below) |
| `main/board-host/rpc/browser-session.ts`, `rpc/table.ts` | `closeBrowserSessions: (boardId: string)` | rename the parameter (or gone with US-2372) |
| `main/board-host/BoardBrowserSessions.ts` | `owner.id: entry.boardId`, `show/hide/close/openInBrowserTab/requestPage(entry.boardId, ...)`, `closeAll(boardId)`, `onSessionEvent` `connections.get(state.ownerId)` | step 5 |
| `main/channel-delivery.ts` | `{ kind: "board-frame"; boardId }` and the `ServiceChannelTarget` it builds (`:11`, `:24`) | `frameSessionId` |
| `shared/service-channel-target.ts` | `{ kind: "board-frame"; boardId }`, `isServiceChannelTarget` | `frameSessionId` (payload of `eBoardServiceChannel`; typed on both sides, never persisted) |
| `ipc/renderer/api.ts` | `onBoardPort(boardId, cb)` and `(payload as { boardId?: unknown }).boardId` | `onBoardPort(frameSessionId, cb)`, key `frameSessionId` (must match the `postMessage` payload in `board-bridge.ts` and `BoardPortTransferMetadata`) |
| `renderer/api/ts-project-registry.ts:20` | comment `BoardPortEntry.boardId` | comment: frame session ids |

**What stays `boardId`** (and why):

- Module-service layer (`module-service-supervisor.ts` `openChannel` / `connectServiceChannel` / `closeBoardChannels`,
  `module-service/channel-broker.ts`, `module-service/record.ts` `ServiceChannelOwner.boardId`, `module-service-host/validation.ts`):
  the value is also a non-board consumer key (`` `${ownerLabel}:${windowId}` `` for window callers, a relay `consumer`), and it is sent
  to the **service process** as `channel-open { boardId, info: { page: { boardId } } }`, which service authors see. Renaming is a service
  protocol change and out of scope. Only the board call sites change the **argument** they pass.
- The git-catalog `boardId` (`GitBoardRequest.boardId`, `board-checkout`, `board-publish`, `board-release`, `board-location`,
  `host-pull-request`, `BoardPublishModel`, install UI): a catalog board id, unrelated to the three identities.
- `?v=<nonce>` in the frame URL (`BoardFrameSession.createFrame`; `board-protocol-service.ts:273` checks it against `data.nonce` of the
  dialog XHR, which the board shim sends): board-facing URL and shim contract. The value is the frame session id; the name stays.
  The dialog route keeps `nonce`.

### 4. Frame registry owns the key

`src/main/board-host/BoardFrameRegistry.ts`:

```ts
// before
export interface BoardFrameRegistration { key: string; host; boardHost: string; frameNonce?: string; title?: string; pageId?: string; sessionId?: string }
register(key, host, boardHost, frameNonce?, title?, pageId?): BoardFrameRegistration | undefined   // returns previous
unregister(key, frameNonce?): boolean
resolveDialogFrame(boardHost, frameNonce, view) { const tab = ...; ...filter(([key, r]) => key.endsWith(`/${tab}`) && ...) }
// after
export interface BoardFrameRegistration {
    key: BoardFrameKey;
    ownerId: BoardOwnerId;
    tab: BoardFrameTab;
    host: WebContents;
    boardHost: string;
    frameSessionId?: BoardFrameSessionId;
    title?: string;
    pageId?: PageId;
    sessionId?: string;      // unchanged (the CDP session)
}
register(ownerId, tab, host, boardHost, frameSessionId?, title?, pageId?): { registration: BoardFrameRegistration; previous: BoardFrameRegistration | undefined }
unregister(ownerId, tab, frameSessionId?): BoardFrameRegistration | undefined      // the removed registration
get(key): BoardFrameRegistration | undefined                                        // unchanged: cdp-service's opaque key
mainFrames(boardHost: string): BoardFrameRegistration[]                             // tab === BOARD_CDP_TAB, same boardHost
findFrame(boardHost, frameSessionId, tab): BoardFrameRegistration | undefined       // exactly one live match, else undefined
findByFrameSession(frameSessionId): BoardFrameRegistration | undefined              // step 5
```

- [x] `register` / `unregister` build the key with `boardFrameKey(ownerId, tab)` (the only main-side spelling). The
  `onRegistrationChanged` listener signature `(key, registration, previous)` is unchanged (cdp-service, cdp-waits).
- [x] `findFrame` keeps `resolveDialogFrame`'s semantics: match `boardHost`, `frameSessionId`, `tab` and `!host.isDestroyed()`; return it only when
  exactly one matches. In `board-protocol-service.ts:274` replace `resolveDialogFrame(host, data.nonce, data.view)` with
  `findFrame(host, data.nonce, boardTabOfView(data.view))` and build `{ key, host, title: title ?? "Board", pageId: pageId ?? "" }` from the
  registration at that call site; delete `resolveDialogFrame`.
- [x] `src/main/board-link-window-router.ts` `livePages`: iterate `boardFrameRegistry.mainFrames(host)` and skip registrations without
  `pageId`. Delete `entries()` from the registry if nothing else uses it (only the router and `resolveDialogFrame` do today). Window
  choice rules (BRT-5, epic 3.3) are untouched.
- [x] `BoardEditorModel.ts:909` `api.unregisterBoardFrame(this.id)` (no tab, no nonce: unconditional removal of the `main` frame) needs no edit.

### 5. Sessions carry the real page id; `tabBrowserSessions` matches it only

Today the page id reaches main only through the registry: `BoardFrameSession` passes `model.page?.id` to `registerBoardFrame` (at
`createFrame`, `:283`, and again on each load, `:318`), so `BoardFrameRegistration.pageId` is a real page id. `createBoardPort` does
**not** receive it. Decision: do **not** add a `requestBoardPort` parameter. `BoardBrowserSessions.open` reads the id from the registry,
which already owns it and refreshes it on every load:

```ts
// BoardBrowserSessions.open, before (current code, US-2371 staged)
const owner: BrowserSessionOwner = {
    id: entry.boardId,
    label: boardLabel,
    hostWebContentsId: entry.hostWebContents.id,
    pageId: entry.ownerId,   // the board editor's id (BoardFrameSession passes model.id); US-2275 matches page and editor ids
};
const state = await browserSessions.open(owner, { url, profile, hosts, visible, message }, {
    readSiteScript: () => this.readScript(entry.root, id),
    context: new BoardSessionContext(entry.root, declaration),
});
try { await browserSessions.requestPage(owner.id, state.id, "browserSessionAttachScript", { hosts: declaration.hosts, name: `${boardLabel} · ${id}` }); ... }
catch { await browserSessions.close(owner.id, state.id)...; throw error; }
return { sessionId: state.id, state: toBoardSessionState(browserSessions.get(owner.id, state.id)) };
// after
const owner: BrowserSessionOwner = {
    frameSessionId: entry.frameSessionId,
    pageId: boardFrameRegistry.findByFrameSession(entry.frameSessionId)?.pageId,
    label: boardLabel,
    hostWebContentsId: entry.hostWebContents.id,
};
// ... same open(owner, options, attachment) call; owner.id reads become owner.frameSessionId
```

`findByFrameSession` scans the few registrations; the nonce is unique, so it returns the registration of whichever tab (main or
secondary) this frame is. `registerBoardFrame` is awaited before `iframe.src` is set, so the registration exists before a board can
open a session. A board editor with no page (`model.page` undefined) gets `pageId: undefined` and no tab button, as today
(`page.editors` can only contain the editor when it has a page).

`src/shared/browser-session/browser-session-types.ts`:

```ts
// before (current code)
export interface BrowserSessionOwner { id: string; label: string; hostWebContentsId: number; pageId?: string /* page or editor id */ }
export interface BrowserSessionState { id: string; ownerId: string; ownerPageId?: string; ownerLabel?: string; ... }
// after
export interface BrowserSessionOwner {
    frameSessionId: BoardFrameSessionId;   // the connection that opened it; the session closes with it
    pageId?: PageId;                       // the page (tab) that shows the session; absent without a page
    label: string;
    hostWebContentsId: number;
}
export interface BrowserSessionState { id: string; frameSessionId: BoardFrameSessionId; pageId?: PageId; ownerLabel?: string; ... }
```

No `ownerEditorId`: nothing reads it (the editor id is never needed once the page id is real).

- [x] `BrowserSessionService.ts`: `open(owner, options, attachment)` writes `frameSessionId` and `pageId` into the state; every
  `record.owner.id` read becomes `record.owner.frameSessionId`; the `ownerId` parameter of
  `show/hide/close/closeOwned/get/list/openInBrowserTab/requestPage/require` becomes `frameSessionId`. (`BrowserSessionSiteScripts.ts` is
  already gone after US-2371; there is nothing to rename there. `window:<id>` owners and `ownerOf(event)` are gone too, so
  `frameSessionId` is accurate for every session.)
- [x] `BoardBrowserSessions.ts`: `show/hide/close/openInBrowserTab/call` pass `entry.frameSessionId`; `owner.id` reads in `open` become
  `owner.frameSessionId`; `closeAll(frameSessionId)`; `onSessionEvent` does `connections.get(state.frameSessionId)`. `recheck` (now
  built on `browserSessions.listWithContext()` and the private `BoardSessionContext`) closes with `state.frameSessionId` instead of
  `state.ownerId`. Add the `boardFrameRegistry` import.
- [x] `src/renderer/api/pages/page-tab-state.ts:123-128`:

```ts
// before
/** The sessions whose owner page is this page or one of its editors (a board passes its editor id). */
const ids = new Set<string>([page.id, ...page.editors.map((editor) => editor.id)]);
const sessions = all.filter((session) => session.ownerPageId !== undefined && ids.has(session.ownerPageId));
// after
/** The sessions shown on this page's tab. */
const sessions = all.filter((session) => session.pageId === page.id);
```

- [x] `shared/board/board-browser-session-api.ts` `toBoardSessionState` is unchanged (still copies only `visible`, `url`, `attention`).
- [x] Replace the stale comment on `BrowserSessionOwner` ("US-2274 passes BoardBridgeConnection.boardId") with the field docs above.

### 6. Host-RPC messages that carry the frame id

`src/ipc/renderer-rpc.ts` (typed `RendererRpcMethods`; both ends in this repo, nothing persisted):

```ts
boardCall:   { params: { ownerId: BoardOwnerId; frameSessionId: BoardFrameSessionId; request: BoardCallRequest }; result: unknown };
boardThemes: { params: { ownerId: BoardOwnerId; frameSessionId: BoardFrameSessionId; method: string; args: unknown[]; value?: unknown }; result: unknown };
```

- [x] `rpc/app.ts` builds both with `frameSessionId`; `renderer/api/boards/board-host-rpc.ts:178-179` reads `params.frameSessionId`;
  `recordBoardThemePreview(frameSessionId, generation)` in `board-host-editor.ts:10`, `BoardEditorModel.ts:208` and `model/BoardFrameChrome.ts:213-219`
  (also `takeBoardThemePreviewGeneration` and the `boardThemePreviewGenerations` map key); the reader in `frame/board-host-events.ts:39`
  uses `this.session.frameSessionId`. `resolveBoardHost(ownerId)` in `board-host-rpc.ts` already says `ownerId` (type it `BoardOwnerId`).
- [x] TS-project requests keep `{ root, owner }` (a generic key; document it as the frame session id at `rpc/app.ts` and `ts-project-registry.ts`).

### 7. Renderer: `BoardFrameSession` and key sites

- [x] `BoardFrameSession.ts`: `readonly boardId` becomes `readonly frameSessionId: BoardFrameSessionId` (line 78); update lines 156, 166
  (`target.frameSessionId !== this.frameSessionId`), 257, 258, 286, 292 (`?v=${this.frameSessionId}`; the query name is unchanged), 317, 318, 321.
  The `model.id` arguments are the owner id (value unchanged).
- [x] `frame/content-host-bridge.ts:33`: `this.session.frameSessionId`.
- [x] Key sites call `boardFrameKey`:
  - `BoardTargetModel.ts:42`: `return new CdpSession(boardFrameKey(this.model.id, tabId ?? this.registry.activeTabId));` (drop the "shape matches cdp-service" comment).
  - `board-dialogs.ts:7`: `records.filter(record => record.key === boardFrameKey(editorId, tabId))`; rename the parameter to `ownerId` in both functions.
  - `frame/board-frame-composition.ts:57`: `releaseAutomationInputs([boardFrameKey(model.id, session.tabId)])`.
- [x] Guardrail 8 check: `grep -rnE '\$\{[^}]*\}/\$\{[^}]*[tT]ab' src` finds no board-frame key spelled outside `board-ids.ts`, and
  `grep -rn 'endsWith("/main")\|endsWith(`/' src/main` finds no key suffix test. (Browser editors build their own `${editorId}/${tabId}` guest keys in
  `BrowserGuestChannel` / `BrowserPopupRegistry` / `BrowserGuestRegistry`: a different registry, out of scope.)

### 8. Type annotations (`BoardOwnerId`, `PageId`)

Adopt the aliases where a value of that identity is declared in board-host code: `BoardOwnerLifetime.ts`, `BoardJobRetention.ts`,
`BoardPageMove.ts` (where `ownerId` is declared as `string`), `capability-resume/PageChannelOwners.ts` (`ownerFor({ ownerId })`),
`BoardBridgeConnection.ownerId`, `board-handlers.ts`, and `BoardDialogRecord.pageId` (`ipc/board-dialog-ipc.ts`). Do not chase every
`string` in unrelated services (`clipboard-service`, `recording-service`, `download-service`, `drag-model`).

### 9. Bridge version and docs

- **`BOARD_BRIDGE_VERSION` does not bump.** Nothing board-facing changes: `window.persephone` payloads, board RPC messages
  (`BoardToMain` / frame protocol), the `?v=` URL and the module-service `channel-open` message are untouched. The renamed fields are IPC
  positional arguments, the host-only `eBoardPort` / `eBoardServiceChannel` payload keys, and the `boardCall` / `boardThemes` host
  requests, all typed and shipped together. `toBoardSessionState` still strips the session identity from board-facing state.
- [ ] For `/document` later: `doc/architecture/key-files.md` (row for `shared/board/board-ids.ts`), and the board-host section of
  `doc/architecture/overview.md` or `capabilities.md` (the three ids and the frame-key owner).

## Concerns / decisions

- **No parser** (see Design). The roadmap's "constructor and parser" is met as "no module parses a key".
- **`ownerPageId` is renderer-visible**, contrary to the finding's "internal" (see Background). The change is safe: the state is not
  persisted and not board-facing. Readers: `grep -rn ownerPageId src` must show only `page-tab-state.ts`, the type and `BrowserSessionService.ts` before the edit.
- **Page id staleness.** The registry's `pageId` is refreshed on each frame load, not on a page change in between. A page id changes
  only with a page move or reload (sessions close on both); grouping keeps ids. Residual: an editor that gains a page while a session is
  open would lack the tab button until reload. Before, editor-id matching depended on `page.editors` the same way.
- **The renamed wire keys never reach the board frame or the shim** (checked 2026-12-11). Greps run:
  `grep -rnE "eBoardPort|board-frame\"|boardThemes|boardCall|onBoardPort|ServiceChannelTarget|onBoardServiceChannel" src --include=*.ts`
  (only main, `ipc/renderer/api.ts`, `service-channel-ports.ts`, `board-host-rpc.ts` and `BoardFrameSession.ts` appear) and
  `grep -rn "frameSession\|boardId" src/board-shim`  (no match). `BoardFrameSession` reads the `eBoardPort` payload and the service-channel `target`
  itself and forwards to the iframe only `frameEvent("service.channelPort", { channelId })` and the `BoardPortInitMsg` (`pageId`, `busy`, `filePath`,
  ... no frame id), each with the port. `boardCall` / `boardThemes` are main-to-app-renderer host requests; the board only sees their result.
  So no key must keep its name for board compatibility.
- **Wire renames are typed and in-repo.** The riskiest is the `eBoardPort` payload key (the renderer filters on it; a mismatch silently
  drops the port and the board never connects, so every board UI test catches it) and `ServiceChannelTarget`.
- **US-2371 / US-2372 overlap** is on the same lines (`BoardBrowserSessions.open`, `BoardBridgeConnection` options, `board-bridge.ts`
  lambdas). Land the rename after both; do not undo their deletions.

## Acceptance criteria

- [x] `npm run typecheck` and `npm run lint` pass (the shared-boundary zone accepts `shared/board/board-ids.ts` importing `ipc/api-types`).
- [x] `grep -rn "boardId" src/main/board-host src/main/board-bridge.ts src/ipc/contracts/boards.ts src/ipc/main/board-handlers.ts` finds nothing
  (module-service and git-catalog code excluded, see "What stays").
- [x] No `endsWith` test on a frame key and no board-frame `${...}/${tab}` outside `board-ids.ts`; `BoardFrameRegistry` has no `entries()` / `resolveDialogFrame`.
- [ ] Live (dev Persephone via MCP, one check at a time):
  - a board loads and its bridge connects (Demo board or a created board; `persephone.call` works);
  - a `persephone` dialog (`alert` / `confirm` from the board page) resolves to the **right** frame, for the main view and for a secondary
    view; with two boards open the dialog belongs to the asker;
  - a link-handler link routes to the board's main frame in the window that shows the board (other window, board-mode window);
  - a declared browser session opened by a board appears in the sessions popover under **that board's tab** (and not another's), and closes on reload;
  - an agent `call` on a board page: `pages[i].editor.snapshot()` still works, as do `dialogs()` and a click;
  - the automation key is unchanged: the main frame target is `<editorId>/main`, a secondary view `<editorId>/board-secondary:<viewId>`.

### UI tests that cover this (`npm run test:ui`, subset selection per `integration-test/README.md`)

- `integration-test/tests/boards/lifecycle/lifecycle.test.mjs`: board open, reload, window open (port delivery, frame registration).
- `integration-test/tests/boards/extensions/link-handlers.test.mjs`: "a link focuses the board page that is open in another window", "the caller window wins when it already shows the board",
  "a link reaches the board page in a board-mode window", "a minimized window holding the board is restored by a link" (the router's `mainFrames` path).
- `integration-test/tests/boards/bridge/bridge.test.mjs` and `bridge-state.test.mjs`: port, call, file cursors, `executeNode` (job sinks), board variables.
- `integration-test/tests/boards/extensions/services.test.mjs`: service channels (the `frameSessionId` passed to the supervisor and the `board-frame` delivery target).
- `integration-test/tests/boards/rest-client/rest-client.test.mjs` (`editor.snapshot()` on a board page) and the forced-hover test in `bridge.test.mjs`: CDP target key.
- **No UI test covers** a board-frame dialog or the browser-sessions popover: verify those two by hand (above). Adding tests is optional; a browser-session test needs a board
  with a declared session and a fixture site.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/board/board-ids.ts` | **New**: `BoardOwnerId`, `BoardFrameSessionId`, `PageId`, `BoardFrameTab`, `BoardFrameKey`, `BOARD_SECONDARY_PREFIX`, `boardSecondaryPanelId`, `boardTabOfView`, `boardFrameKey` |
| `src/renderer/editors/board/board-secondary.ts` | Drop `boardSecondaryPanelId`; import the prefix |
| `src/renderer/editors/board/BoardEditorModel.ts`, `BoardTargetModel.ts`, `frame/BoardFrameSession.ts`, `model/BoardAiVisionChannel.ts`; `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts`; `src/renderer/editors/register-editors.ts` | Re-point imports; `boardTabOfView` / `boardFrameKey`; `frameSessionId` rename |
| `src/renderer/editors/board/board-dialogs.ts`, `frame/board-frame-composition.ts`, `frame/content-host-bridge.ts`, `frame/board-host-events.ts`, `model/BoardFrameChrome.ts` | `boardFrameKey` / `frameSessionId` |
| `src/renderer/api/boards/board-host-rpc.ts`, `board-host-editor.ts`, `src/renderer/api/ts-project-registry.ts` | `frameSessionId` params, comment |
| `src/renderer/api/pages/page-tab-state.ts` | `tabBrowserSessions` matches `session.pageId === page.id` |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts`, `src/ipc/renderer/api.ts`, `src/ipc/renderer-rpc.ts`, `src/ipc/board-dialog-ipc.ts` | Renamed parameters and keys, id aliases |
| `src/main/board-bridge.ts`; `src/main/board-host/`: `BoardHostService.ts`, `BoardBridgeConnection.ts`, `BoardBridgeConnections.ts`, `BoardFrameRegistry.ts`, `BoardBrowserSessions.ts`, `BoardOwnerLifetime.ts`, `BoardJobRetention.ts`; `BoardConnectionScope.ts` / `BoardOwnerScope.ts` where US-2372 created them | Rename; the registry owns the key, `mainFrames`, `findFrame`, `findByFrameSession` |
| `src/main/board-host/rpc/app.ts`, `events.ts`, `files.ts`, `watch.ts`, `services.ts`, `capabilities.ts`, `browser-session.ts`, `table.ts` | `entry.frameSessionId` |
| `src/main/board-link-window-router.ts`, `src/main/board-protocol-service.ts` | `mainFrames`; `findFrame(..., boardTabOfView(view))` |
| `src/main/channel-delivery.ts`, `src/shared/service-channel-target.ts` | `board-frame` target key `frameSessionId` |
| `src/shared/browser-session/browser-session-types.ts`, `src/main/browser-session/BrowserSessionService.ts` | Owner and state: `frameSessionId`, real `pageId` |

## Files that need NO change

- `src/shared/board-bridge-version.ts` (no bump), `src/board-shim/**`, `src/board-shim.ts`, `src/ipc/board-bridge/**` (`port-protocol`, `frame-protocol`, `boot`, `origin-routes`): board-facing.
- `src/main/cdp-service.ts`, `src/main/cdp/cdp-waits.ts`, `src/main/board-dialog-service.ts`: the key is opaque; `get(key)` and the listener signature are unchanged.
- `src/main/module-service-supervisor.ts`, `src/main/module-service/**`, `src/module-service-host/validation.ts`: the service-process protocol keeps `boardId`.
- `src/main/board-catalog/**`, `src/shared/board/board-checkout.ts`, `board-publish.ts`, `board-offer.ts`, `src/renderer/api/boards/board-git-*.ts`, `src/renderer/editors/board-info/**`: catalog `boardId`.
- `src/shared/board/board-browser-session-api.ts`, `src/board-shim/browser-session-api.ts`: board-facing session state.
- `src/main/browser/**`, `BrowserGuestChannel.ts`, `BrowserPopupRegistry.ts`: browser editors' own `<editorId>/<id>` keys.
- `src/renderer/editors/board/BoardSecondaryView.ts`, `src/renderer/scripting/ai-vision/page-panels.ts`: use only `parseBoardSecondaryPanelId`.
- `src/main/clipboard-service.ts`, `recording-service.ts`, `download-service.ts`, `drag-model.ts`, `board-log.ts`, `board-process-environment.ts`: unrelated `ownerId` / `boardId` meanings.
- `BoardPageMove.ts`, `BoardOwnerLifetime.ts` logic: already `ownerId`; type annotations only.
