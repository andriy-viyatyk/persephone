# EPIC-245: Window layer

## Status

**Status:** Completed (2026-12-11)
**Created:** 2026-12-11

## Overview

Roadmap item **3.3** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.6). In the main
process, "which window" and "reveal a window" have several owners: the link-handler router keeps its own focus order
and its own restore/show/focus, `BrowserSessionService.openInBrowserTab` writes a third reveal with `moveTop`, and
`refreshBoardTrees` re-derives "live normal renderers" without the ready check. Launch inputs reach windows by three
orderings (second instance, launcher pipe, startup row); EPIC-233 joined the first two in
`openWindows.dispatchLaunchInputs` (BUG-8) but left the startup row and the pipe's `BOARD` message, which still has its
own folder and manifest checks (US-2317, BUG-5). `open-windows.ts` grew from 455 to 529 lines and `OpenWindow` (470
lines) owns geometry policy beside events, navigation guards, zoom and board identity. In the renderer, the startup
gate ("wait until restored, unless closed") is spelled in four places and a startup placeholder has two retry paths.

Findings: PLT-2, PLT-5, PLT-6, PLT-9 (area report [07](../reviews/archive/refactoring-2026-12/07-platform-shell.md)) and BRT-5
(area report [03](../reviews/archive/refactoring-2026-12/03-board-runtime.md)).

## Goals

- `openWindows` owns window choice and reveal: one focus history for every app window, named queries for "windows by
  recent focus" and "live renderers", and one `reveal` that goes through `OpenWindow.focus()`. No other module keeps
  focus order or calls restore/show/focus on an app window (PLT-6, BRT-5).
- One launch-input dispatcher serves the second-instance path, the pipe path and the startup row. The pipe's `BOARD`
  message goes through `parseLaunchArguments`, and board-root validation (folder + manifest) has one owner that every
  launch entry point uses (PLT-2).
- `open-windows.ts` and `open-window.ts` shrink: geometry policy moves to a `WindowGeometry` collaborator, the
  duplicated window wiring becomes one private method, and the voice-typing sender lookup one helper (PLT-5,
  guardrail 3). Target: `open-windows.ts` back under 455 lines.
- The renderer startup gate has one owner (`StartupPageRestore`), and each placeholder has one retry entry (PLT-9).

## Design (shared by all tasks)

**Owners.**

- `src/main/open-windows.ts` (US-2379): focus history for all app windows, `byRecentFocus`, `liveRenderers`,
  `reveal`. `OpenWindow.focus()` (in `open-window.ts`) stays the one place that shows, restores, re-fits and focuses an
  app window; `moveTop` is decided there once.
- Launch dispatch (US-2380): one dispatcher module in `src/main/` (the plan names it) owns "a launch arrived; open these
  inputs" for all three entry points. Board-root validation is one named rule beside `parseLaunchArguments`.
- `src/main/window-geometry.ts` (US-2381): initial bounds, fit-to-display, save; owns the store key, the default size
  and `windowPlatformPolicy` reads.
- `StartupPageRestore` (US-2382): the renderer startup gate and the window-ready handshake.

**Invariants (checked at every plan review).**

1. Link-handler routing order (EPIC-222) is unchanged: the caller's window when it already shows the board; else the
   most recently focused window that does, board-mode windows included; else the caller's window, with the cold-open
   reservation.
2. A launch that arrives while a window is loading waits for that window's renderer (BUG-8 stays fixed on every path).
3. The pipe line protocol (`OPEN`, `BOARD`, `SHOW`, `DIFF`, `END`) does not change, and a pipe `BOARD` path that is not
   a folder with `board-manifest.json` never opens a window (BUG-5 stays fixed).
4. electron-store keys (`windowState`, the board key from `boardWindowStateKey`) and the `{ width, height, x?, y? }`
   shape, and the `openWindows.json` format, are unchanged.
5. Tray and close-to-tray behaviour (`setCanQuit`, `doQuit`, the 2-second force close) is not touched here; it is
   PLT-4 in epic 4.1.
6. The `windowReady` IPC handshake and the persisted window-state format are unchanged.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2379](../tasks/US-2379-window-choice-and-reveal/README.md) | Window choice and reveal owned by `openWindows` | PLT-6, BRT-5 | Done |
| [US-2380](../tasks/US-2380-one-launch-dispatcher/README.md) | One launch-input dispatcher | PLT-2 | Done |
| [US-2381](../tasks/US-2381-window-geometry-and-wiring/README.md) | Window geometry and window wiring collaborators | PLT-5 | Done |
| [US-2382](../tasks/US-2382-startup-gate-owner/README.md) | One startup gate owner and one placeholder retry | PLT-9 | Done |

Order: US-2379 → US-2380 → US-2381 (all edit `open-windows.ts`). US-2382 is renderer-only and independent.

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision (US-2379): `OpenWindow.focus()` raises with `moveTop()`.** The only app-window reveal that had it was
  "open in browser tab" (copied from the session window in EPIC-221); reveal means the user must see the window, and
  test windows already stub `moveTop` (`desktop-placement.ts`).
- **Decision (US-2379): board tree refresh asks only renderer-ready windows.** A loading window builds its trees fresh,
  and a stuck load no longer delays the refresh. `getLastFocusedNormalRenderer` now falls back to the next most
  recently focused ready normal window instead of `isFocused()` when the latest one is not ready.
- **Decision (US-2380): one board-folder rule for every launch path.** `resolveBoardRoot` (folder + `board-manifest.json`)
  now also applies to CLI `--board` (cold start, second instance, shortcuts), which used to open a dead board window
  for a folder without a manifest. A cold start opens every `--board` operand (it used to open only the first), and a
  cold start with a board and a file reveals the normal window, as a second instance already did.
- **Decision (US-2382): `RendererEventsService` keeps its startup queue.** It is released after the startup inputs
  open; releasing it from the gate would let queued events run before them.
- **Decision (US-2381, at review): the voice-typing request checks move to `voice-typing-handlers.ts`.** `openWindows`
  keeps one `requireOpenWindow(webContents)`; the three pass-through methods leave `open-windows.ts`.
- **US-2382 and US-2379 implemented**; typecheck and lint pass. `open-windows.ts` is 552 lines after US-2379 (the
  focus queries); US-2380 and US-2381 take it down.
- **Owner change (US-2381 verification): the `openBoardWindow` and `openNewWindow` IPC entries moved to
  `launch-dispatch.ts`** (`openBoardWindowRequest`, `openNewWindow`): both are "open this into a window" requests, and
  the move takes `open-windows.ts` to 450 lines (baseline 455). `open-window.ts` 470 → 335; new
  `window-geometry.ts` 169, `launch-dispatch.ts` 64, `window-focus-history.ts` 17.
- **Live checks (dev build, Windows):** startup restored 11 pages with no Restore Failed page; launcher pipe `OPEN` with
  the window minimized restored and focused it and opened the file; `DIFF` opened both files; `BOARD` for an empty
  folder and for a missing path each logged one refusal and opened nothing; `BOARD` for a real board opened its board
  window, and a second `BOARD` while that window was minimized restored it; `window.openNew(file)` opened a new window
  with the file. Not checked live: the link-handler reveal into a minimized board window, browser-session "open in
  browser tab", board tree refresh across windows, a second instance launched while the window is still loading, and
  geometry re-fit after a display change (left to the UI suites and code review). Linux not checked (no VM).
- **UI suites:** `shell`, `core/startup`, `core/session`, `core/files`, `boards/lifecycle`, `boards/bridge` and
  `boards/extensions`: 121 passed, 0 failed (the US-2339 baseline failure in `boards/extensions` did not reproduce).
  `npm run build-prod` passes.
- **Review (epic): no findings.** `/document` updated `overview.md`, `pages-architecture.md`, `key-files.md`,
  `folder-structure.md` and `capabilities.md`; `/userdoc` found no guide that the changes made wrong. No catalog
  messages changed, so no translations.
