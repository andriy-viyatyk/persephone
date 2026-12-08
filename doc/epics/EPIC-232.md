# EPIC-232: Terminal sessions survive a page move to another window

## Status

**Status:** Planned
**Created:** 2026-12-08

## Overview

Moving a Terminal page to another Persephone window ends its shells today: the page is re-created in the target
window from its saved state, its tabs come back ended ("Restored tab. Choose Restart…"), and the history is gone.
Moving a page between windows is ordinary use, so a live terminal should survive it. This epic keeps each session
running while its page moves and reconnects the new page to it silently, with its screen and scrollback, the way
VS Code reconnects terminals after a window reload. A full Persephone restart is out of scope: the shells are child
processes of Persephone and end with it.

## Goals

- A Terminal page moved to another window keeps its running shells, screen and scrollback; nothing to restart.
- Closing the page (not moving it) still ends its shells, as today.
- Only the same page of the same board can reconnect to a kept session.
- The SSH board's `terminal@1` provider supports the same reconnect.

## Background (from the EPIC-231 investigation, 2026-12-08)

- The local shell runs in the terminal-host utility process (`src/terminal-host/`), managed by
  `src/main/terminal-service.ts`. Each channel is tied to the window renderer that opened it and is closed (session
  killed) when that webContents is destroyed or its render process is gone (`terminal-service.ts:107`).
- A cross-window move does not transfer the board frame. `PagesLifecycleModel.movePageOut`
  (`src/renderer/api/pages/PagesLifecycleModel.ts:516`) saves the page state, removes the page and disposes its
  keep-alive editors; the comment at line 536 records that a move kills a busy board's processes as a known
  limitation. The target window re-creates the page from its descriptor.
- The Terminal board also closes its channels itself on `pagehide` (`teardownAll` in
  `persephone-boards/boards/terminal/terminal-tab.js`); closing a channel is the kill request in `terminal@1`.
- The board's page state stores only binding identity, shell IDs, titles, order, selection and panel width, never
  output (`persephone-boards/boards/terminal/CLAUDE.md`, "Lifecycle and state").

## Design direction (to confirm in planning)

- **Detach instead of kill.** When a channel's owner goes away without an explicit close, the service keeps the
  session for a grace period (for example 30 s) under a resume token instead of ending it. Page close sends an
  explicit close, which still ends the shell.
- **Screen mirror.** The terminal host keeps a headless xterm per session (`@xterm/headless` + serialize addon), so
  a reconnecting page gets the exact screen and scrollback, including full-screen programs, not a raw output replay.
- **Reconnect in the contract.** `terminal@1` gains a reconnect step (for example `attach(token)` returning a channel
  plus the serialized state); the change goes through `src/shared/capability-contract.ts` with its version rules,
  and a board-facing change bumps `BOARD_BRIDGE_VERSION`.
- **Who may reconnect.** The resume token is bound to the board root and page id; the grant check runs again.
- **Board side.** The Terminal board saves each tab's resume token in page state (not the output) and reconnects
  on load before falling back to the ended/Restart state.
- **Move vs close.** Persephone must tell the service which one happened, or the grace period alone decides.

## Open questions

- Grace period length, and what happens when the target window never reconnects (the page was moved, then the
  target window closed).
- Whether the move path (`movePageOut`) should hand the token over explicitly instead of relying on a timeout.
- The SSH board's provider lives in a board service: whether its session (and lease on the shared SSH connection)
  can be kept through the same detach/attach, and where its screen mirror lives.
- Whether a renderer reload (dev HMR, window crash) should reconnect the same way.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| — | Not split into tasks yet | Planned |

## Notes

### 2026-12-08
- Raised while working on EPIC-231: a page move to another window and a Persephone restart both leave Terminal tabs
  ended. The user chose to keep the current behaviour for now and plan this epic for moves. Two alternatives were
  set aside: restoring scrollback after a restart (opt-in, since output can hold secrets) and a confirmation before
  moving a page with live processes.
