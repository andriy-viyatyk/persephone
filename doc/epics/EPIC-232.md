# EPIC-232: Board processes and sessions survive a page move

## Status

**Status:** Completed
**Created:** 2026-12-08
**Started:** 2026-12-09
**Completed:** 2026-12-09

## Overview

Moving a board page to another Persephone window ends everything the board started. Two kinds of boards lose work
today:

- **Boards that run processes** through `persephone.execute` and keep them with `persephone.setBoardBusy(true)`, for
  example a local-services board that starts and stops dev servers. Busy retention already keeps those processes
  through a board reload, and the board finds them again with `persephone.getJobs()`, but a move to another window
  kills them.
- **Boards that hold terminal sessions** through `terminal@1` (the Terminal board, and the SSH and Kudu boards as
  providers). The page comes back in the target window with every tab ended ("Restored tab. Choose Restart…") and
  the history gone.

Moving a page between windows is ordinary use. This epic makes a board's processes and sessions belong to its
**page**, not to the window or the board frame: they survive a move to another window and a board reload, and they
end when the page closes. The rule is general, so a board that already uses busy retention gets it without changes.
A full Persephone restart stays out of scope: the processes are children of Persephone and end with it.

## Goals

- A busy board's `persephone.execute` processes survive a move to another window. A board that already
  re-associates its jobs with `getJobs()` after a reload needs no change.
- A Terminal page moved to another window keeps its running shells, screen and scrollback; nothing to restart.
  A board reload reconnects the same way.
- Closing the page (not moving it) still ends its processes and sessions, as today.
- Only the same page of the same board can reconnect to a kept session.
- The SSH and Kudu boards' `terminal@1` providers support the same reconnect.

## Background (verified 2026-12-09)

- **One owner id already exists.** A board page's owner id is its `BoardEditorModel` id. Main keys execute-job
  retention by it (`src/main/board-host/BoardJobRetention.ts`: `ownerSinks`, `busyOwners`, `reapBoardOwner`,
  `reapHostOwners`). A move keeps the id: main captures the page descriptor before the move
  (`movePageToWindow`, `src/main/open-windows.ts:470`) and the target restores it as is
  (`PagesLifecycleModel.movePageIn`, `src/renderer/api/pages/PagesLifecycleModel.ts:484`), unlike
  `duplicatePage`, which mints fresh ids.
- **Why a move kills a busy board's jobs.** `movePageOut` (`PagesLifecycleModel.ts:516`) disposes the page's
  keep-alive editors (comment at line 536, "the documented limitation"). `BoardEditorModel.dispose`
  (`src/renderer/editors/board/BoardEditorModel.ts:883`) calls `api.reapBoardOwner(this.id)`, which tree-kills the
  jobs. When the moved page was the window's last one, the window closes and `BoardBridgeConnections.reapHost`
  reaps by host webContents instead (`src/main/board-host/BoardBridgeConnections.ts:104`). The busy flag is
  transient and cleared on restore (`BoardEditorModel.ts:85`).
- **Why a move ends terminal sessions.** `terminal-service.ts` ties each channel to the delivery target: the
  window webContents for a page, the service process for a board service (`terminal-service.ts:106`). The window
  survives a move, so main does not kill the session; the Terminal board closes its channels itself on `pagehide`
  (`teardownAll` in `persephone-boards/boards/terminal/terminal-tab.js`), and closing a channel is the kill
  request in `terminal@1`. A board-frame channel delivery carries the frame's `boardId`
  (`src/main/channel-delivery.ts`), and the frame's bridge connection carries the owner id
  (`BoardBridgeConnection.ownerId`).
- **Board services** hold per-window renderer leases (`src/main/module-service/leases.ts`), not per-page ones. The
  SSH and Kudu providers run in their boards' services, which outlive a page move.
- The board's page state stores only binding identity, shell ids, titles, order, selection and panel width, never
  output (`persephone-boards/boards/terminal/CLAUDE.md`, "Lifecycle and state").

## Design

### 1. Page-owned lifetime in main, with a move hand-off

A new main-side collaborator owns **board owner lifetime**: which window an owner id lives in, whether it is in
transit between windows, and who to tell when it is released. Execute-job retention and terminal sessions register
with it instead of each watching webContents on their own.

- `movePageToWindow` marks the page's board owner ids **in transit** before it sends `eMovePageOut`.
- While an owner is in transit, `reapBoardOwner` from the source and the source window's death do not release it.
- The target renderer confirms the page after `movePageIn` restores it. The owner then belongs to the target
  window, and a later `reapHost` of the source no longer touches it.
- If the target fails to restore the page, or never confirms within a safety timeout (about 30 s), the owner is
  released, as a close would.
- `movePageOut` keeps disposing the source's keep-alive editor models (the model must not leak), but the dispose no
  longer reaps an owner in transit.
- The busy flag travels with a move (restore still clears it after an app restart).

Result: Local-services-style boards keep their processes across a move with no board change, because they already
find their jobs by name with `getJobs()` after a load.

### 2. Resumable channels in the capability contract

A channel opened from a board page becomes **page-owned**: the platform passes the provider an opaque owner key for
the calling page (never the editor id itself), and tells the provider apart:

- **closed**: the consumer called `close()`. The session ends, as today.
- **detached**: the consumer's frame went away without closing (page move, board reload). The provider keeps the
  session.
- **owner released**: the page closed, or a move failed. The provider ends every session of that owner.

A provider that supports resume lists the owner's detached sessions and re-attaches one to a new channel. The
change goes through `src/shared/capability-contract.ts` with its version rules and uses the existing service
channel primitives (no new protocol code). Any board-facing addition bumps `BOARD_BRIDGE_VERSION` with a history
line. A provider that does not support resume keeps today's behaviour: a detach is a close.

### 3. Resume in `terminal@1`

- `terminal@1` gains `sessions()` (the calling page's detached sessions) and `attach(sessionId)` (a channel plus
  the serialized screen). The platform provider and the board providers implement both.
- The terminal host keeps a headless xterm per session (`@xterm/headless` + the serialize addon), so a reconnecting
  page gets the exact screen and scrollback, including full-screen programs, not a raw output replay.
- The SSH and Kudu providers keep their own mirror in the board service and keep their lease on the shared
  connection while a session is detached.

### 4. Terminal board

The Terminal board stops closing its channels on `pagehide`, saves each tab's session id in page state (never
output), and on load re-attaches the sessions `sessions()` lists before falling back to the ended/Restart state.
Sessions the board no longer has a tab for are closed.

## Decisions

- **Hand-off over grace timer.** Main runs the move, so it knows both windows and decides; the timeout only guards
  a target that never confirms.
- **Page-owned, not frame-owned.** A board reload (Reload button, an edited board file) reconnects the same way as
  a move. Ending sessions stays tied to page close, which is already the rule for busy jobs.
- **Window reload and renderer crash: out of scope.** Both restart the whole renderer, and main's `reapHost`
  backstop stays as it is.
- **Re-associated execute jobs stay control-only** (`kill()` works; no output or exit streaming), as today. Boards
  that need the output write it to a file. Streaming re-attach is a possible later task, not part of this epic.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| US-2311 | Board owner lifetime in main and the page-move hand-off (execute jobs) | Done |
| US-2312 | Resumable capability channels (detach, owner release, re-attach) | Done |
| US-2313 | `terminal@1` resume: session list, attach, headless screen mirror | Done |
| BT-127 | Terminal board: keep sessions on `pagehide`, re-attach on load | Done |
| BT-128 | SSH and Kudu providers: detach and re-attach | Done |

## Notes

### 2026-12-09
- Closed. Verified live with the platform provider: a board reload and a page move to another window keep the shell with
  its screen and scrollback, and typing works after re-attach. Fixed after the first live test: the board shim closed
  resumable channels on `pagehide`. `/review` found nothing; `/document` and `/userdoc` updated the capability and
  page docs, the board guides and What's New. Not verified live: SSH and Kudu resume, execute jobs across a move.
  Also added at the user's request: the Terminal board's tab panel opens collapsed and new pages reuse the last width.
- All five tasks implemented by Sonnet agents (plans reviewed), staged in both repos, not committed. typecheck,
  lint and build-prod pass; nothing has run live yet. Review changes: every board owner of a moved page is in transit, busy
  or not (so a Terminal page keeps its owner), while execute jobs survive only while busy;
  one bridge version `1.72.0` covers the whole epic; the terminal host mirrors only sessions that have an owner key.
- Started. The user asked for the general version: any board with running processes should benefit, ideally
  without board changes. The epic was widened from Terminal sessions to page-owned processes and sessions.
- Answers to the earlier open questions: the move uses an explicit hand-off with a safety timeout; a board reload
  reconnects; window reload and crash stay out of scope; the SSH and Kudu providers keep the session and its
  mirror in their board services.

### 2026-12-08
- Raised while working on EPIC-231: a page move to another window and a Persephone restart both leave Terminal tabs
  ended. The user chose to keep the current behaviour for now and plan this epic for moves. Two alternatives were
  set aside: restoring scrollback after a restart (opt-in, since output can hold secrets) and a confirmation before
  moving a page with live processes.
