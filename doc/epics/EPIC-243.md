# EPIC-243: Board resource scopes

## Status

**Status:** Completed
**Created:** 2026-12-11
**Completed:** 2026-12-11

## Overview

Roadmap item **3.1** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.5). Board
resources in main live at two scopes that nothing declares: the **connection** (one board frame, one port: watches,
service channels, browser sessions, TS projects) and the **owner** (one board editor, which can move between windows:
jobs and resumable channels). Each new resource picks a scope by copying a neighbour and wires its teardown through
three files (`BoardBridgeConnectionOptions`, `BoardBridgeConnection.dispose`, the lambdas in `createBoardPort`, plus a
return value threaded out of `createBoardRpcHandlers`). The ids that name the scopes cross over between APIs:
"boardId" is the editor id in `registerBoardFrame` and the per-frame nonce in `createBoardPort`; "pageId" is a page id
in `BoardFrameRegistration` and an editor id in `BrowserSessionOwner`. Frame keys are built by string concatenation and
parsed by suffix in two other modules. One board browser session's facts are kept in three maps, each cleaned by a
close listener, and six window-owned session endpoints have no caller.

Findings: BRT-1, BRT-2, BRT-4, BRT-6, BRT-7, BRT-10 (area report
[03](../reviews/archive/refactoring-2026-12/03-board-runtime.md)). BRT-3, BRT-8 and BRT-9 were done by EPIC-237; BRT-5 (window
choice and reveal) belongs to epic 3.3 and is out of scope.

## Goals

- Two explicit scope objects in `src/main/board-host/`: `BoardConnectionScope` (one board frame) and `BoardOwnerScope`
  (one board editor across windows). Each owns a `DisposableStore`; every resource registers its own disposal with the
  scope that owns it (guardrail 11). `BoardBridgeConnectionOptions` loses its teardown callbacks;
  `createBoardRpcHandlers` returns only the handler table.
- One id vocabulary for board-host contracts (`BoardOwnerId`, `BoardFrameSessionId`, `PageId` named once in
  `src/shared/board/`), and frame keys from one typed constructor and parser. No module parses a key by suffix.
- One record per board browser session; the six window-owned endpoints are deleted (D5).
- The generic page move leaves `board-host/` (BRT-6); board env-var requests get a per-method policy table and one
  shared parser (BRT-7); the small duplicated predicates get one name each (BRT-10).

## Design (shared by all tasks)

**Owners.**

- `src/shared/disposable-store.ts`: `DisposableStore` moves here from `src/renderer/core/utils/` so main can use it
  (pure TypeScript, no renderer dependency). Renderer imports are re-pointed; no re-export wrapper (guardrail 5).
- `src/main/board-host/BoardConnectionScope.ts` / `BoardOwnerScope.ts` (US-2372): the two scopes. The connection scope
  is created with the `BoardBridgeConnection`; the owner scope is created and released by `BoardOwnerLifetime`.
- `src/shared/board/board-ids.ts` (US-2373): the id aliases and the frame-key constructor, used by main and
  renderer. The frame registry stores `ownerId` and `tab` as fields, so no module parses a key (no parser).
- `BoardBrowserSessions` (US-2371): the one owner of board-session facts (`boardRoot`, declaration, script reader).

**Unchanged contracts.** Board-facing `persephone.*` APIs and error codes; browser sessions still close on reload, tab
close, page move and trust narrowing; teardown order on connection dispose stays: capabilities detach first
(`detachedError`), then service channels (code `renderer-reloaded`), then browser sessions; jobs and resumable channels
still survive a reload and "Open in New Window" (EPIC-232); the CDP target key string `<editorId>/<tab>` stays
byte-identical (agent-visible); the page-move order (mark owners before `eMovePageOut`, the 30 s deadline covers target
readiness, wire the target host before `confirm`); service-visible board-var codes `board-vars-declined`,
`board-vars-unavailable`, `window-unavailable`. IPC parameters are positional, so renames are source-only.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2371](../tasks/US-2371-browser-session-record/README.md) | One record per board browser session; delete the window-owned session API | BRT-4, D5 | Done |
| [US-2372](../tasks/US-2372-board-resource-scopes/README.md) | Board connection and owner scopes | BRT-1 | Done |
| [US-2373](../tasks/US-2373-board-id-vocabulary/README.md) | One board id vocabulary and typed frame keys | BRT-2 | Done |
| [US-2374](../tasks/US-2374-board-var-request-policy/README.md) | Board env-var request policy and one parser | BRT-7 | Done |
| [US-2375](../tasks/US-2375-page-move-and-predicates/README.md) | Page move out of board-host; small board predicates | BRT-6, BRT-10 | Done |

Order: US-2371 → US-2372 → US-2373 → US-2374 → US-2375. US-2371 shrinks the session owner model before US-2372 makes
sessions register with the connection scope; US-2373 renames ids across the code the first two reshaped. US-2374 and
US-2375 touch separate files.

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- D5 (decided 2026-12-10): delete the six window-owned browser-session endpoints.
- **Decision (US-2371): the service keeps the open-time host check, tightened.** `BrowserSessionService.validateOpen` now
  refuses any open URL off the declared hosts, visible or hidden (the looser "visible may be off-host" branch served only
  the deleted window path). The board parser still checks first, so board-visible error order is unchanged; both call
  `isUrlWithinSessionHosts`. The navigation lock does not check the initial load, so this check is its only guard.
- **Decision (US-2371): one record per session.** The service record carries an opaque `readSiteScript` reader and an
  opaque owner `context` (the board's declaration and root), dropped with the record; `BrowserSessionSiteScripts` and the
  board-side `tracked` map are gone.
- **US-2371 verified:** typecheck and lint pass; live with an agent-built test board declaring a session on
  `example.com`: open (hidden), site-script call (`title()` answered), show, hide, an off-host `open` refused with
  `off-hosts`, board reload closed the session window (renderer and webview processes gone), `close()` fired
  `onClose({ reason: "owner" })`. Not verified live: the trust-narrowing recheck (the manifest change is picked up only
  on reload, which closes sessions anyway).
- **Decision (US-2375): "Open in browser tab" refuses an unknown profile** (`profile-unknown`), like the session open
  already does: one `sessionBrowserOptions` serves both. Only a profile deleted while its session runs behaves differently
  (it was silently recreated before).
- **Decision (US-2372): connection resources register lazily and once** (`BoardScope.addOnce`): service channels on the
  first channel open, browser sessions on the first `open` (before its first await), TypeScript projects on the first
  registration. The port itself is closed last, outside the scope. `DisposableStore` moved unchanged to
  `src/shared/disposable-store.ts`; the uikit import zone names it as its one exception.
- **US-2372 verified:** typecheck and lint pass; live: a board with 40 watches, a service channel and a browser session
  was reloaded (channel closed, session window gone, 40 new watches fit) and closed (channel closed, session gone, a
  reopened board fit all 64 watches); a Terminal board moved with "Open in New Window" kept its shell and replayed its
  screen.
- **US-2374 verified:** typecheck and lint pass (no live path changes: the policy table keeps every deadline and code).
- **Decision (US-2373): no frame-key parser.** The registry stores `ownerId` and `tab` as fields; nothing splits a key.
  `BoardFrameSession` keeps `isMain ? BOARD_CDP_TAB : boardSecondaryPanelId(view)` (a secondary view named `main` must
  not change its tab). `BoardFrameRegistry.unregister` returns the key so dialog and CDP cleanup still run when nothing was
  registered. The module-service protocol keeps `boardId` (service-visible); only the board call sites pass the frame id.
- **US-2373 verified:** typecheck and lint pass; live: board bridge, a main-frame and a secondary-frame `confirm()` each
  routed to their own frame (keys `<editorId>/main`, `<editorId>/board-secondary:shared-state`, unchanged), a browser
  session showed its button only on its board's tab and disappeared on reload, and `editor.snapshot()` works.
- **Decision (US-2375, at review):** `sessionBrowserOptions` lives in `src/renderer/api/browser-sessions/` (it needs only
  `api/` modules), so `session-rpc.ts` imports it statically instead of through `await import()`; `isPlainBoardPage`
  checks only file and folder (callers already test the board root), so every call site is equivalent by construction.
- **US-2375 verified:** typecheck and lint pass; live: "Open in New Window" on the Demo board (now `src/main/page-move.ts`)
  moved the page with its manifest title and a ready frame.
- **Epic verification:** `npm run build-prod` passed; UI tests boards/bridge, boards/lifecycle, boards/extensions,
  capabilities/module-service, capabilities/terminal: 68 passed, 1 failed (the pre-existing US-2324 terminal "Not a
  folder" warning); boards/trees: 33 passed. No UI test covers browser sessions or the page move; both were checked live.
- **Completion skills (Sonnet agents):** /review found no issues; /document updated folder-structure, key-files and
  overview; /userdoc needed no change (the guides already state the session host rule and lifetimes). No catalog
  messages changed, so no translations.
