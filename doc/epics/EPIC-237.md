# EPIC-237: Main-owned capability channel backend

## Status

**Status:** Completed
**Created:** 2026-12-10
**Completed:** 2026-12-10

## Overview

Roadmap item **1.4** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.4). The second
main-owned platform capability backend, `TerminalService`, copied the first, `AudioService`, instead of extracting
from it: two `withAbort` copies, two channel-record shapes with the same `closed` / `listeners` / `ports` /
`removeOwnerListener` / `onClose(listener)` idiom, two per-caller quota counts, two re-authorize loops on
`capabilityRegistry.onChange`, and the "board caller declared `uses` X@1" check spelled with literal ids in each
backend although the router already has it. The rule "this open outlives its frame" is written twice in main (the
board-service backend and `terminal-resume.ts`). In the terminal host, one session is a 288-line closure with about
15 mutable `let`s and two teardown functions that end the session in different orders.

This epic extracts each shared part once (guardrail 9, "extract on the second copy"). It is a refactor: the
board-facing `terminal@1` and `audio@1` contracts, their in-band channel messages, their error codes and texts
(`busy` "Too many terminal sessions are open.", `permission-denied`, `handler-closed`, `cancelled`, the terminal
`error` codes), the channel limits, and the resumable detach semantics (`channel-detached`, `owner-released`,
bridge 1.72.0) do not change.

Findings: BRT-3, BRT-8, BRT-9 (area report [03](../reviews/archive/refactoring-2026-12/03-board-runtime.md)). The other BRT
findings belong to roadmap epic 3.1 (board resource scopes: BRT-1, -2, -4, -6, -7, -10) and epic 3.3 (window layer:
BRT-5) and are out of scope here.

## Goals

- One rule for "this channel open outlives its frame" and "this abort is a detach", in `src/main/capability-resume/`,
  used by the board-service backend and the terminal backend. `terminal-resume.ts` goes away.
- One `abortable(promise, signal)` in `src/shared/`; one generic main-owned channel table in `src/main/` that owns the
  live channel records of one backend (quota reservation per caller key, finish once with `onClose` listeners, the
  owner-gone watch from a `ChannelDelivery`, the re-authorize loop). `AudioService` and `TerminalService` configure it
  and keep only their window / process logic.
- One exported "caller declared this use" check in `capability-router.ts`; the backends call it instead of re-spelling
  it with literal ids.
- The terminal host session is a class with one state value, one end path and one channel-unbind path; one terminal
  size predicate replaces four copies.

## Design (shared by all tasks)

**Owners.**

- `src/main/capability-resume/` (US-2336): the resumable-open and detach rules, beside `ResumeOwner`.
- `src/shared/abortable.ts` (US-2337), beside `pending-requests.ts`.
- `src/main/main-channel-table.ts` (US-2337): one job, the live channel records of one main-owned backend.
- `capability-router.ts` (US-2337): exports the existing `uses` check; it stays the one owner of that rule.
- `src/terminal-host/` (US-2338): the session class; `isTerminalSize` exported from `terminal-messages.ts`.

**Unchanged contracts.** Board-facing methods, arguments and in-band messages of `terminal@1` and `audio@1`; error
codes and messages that reach boards and agents; `MAX_SERVICE_CHANNELS_PER_BOARD` / `PER_SERVICE` counting; the
replay order on attach (opened, then screen, then live output); `channel-detached` / `owner-released` semantics. The
main↔terminal-host messages are private and may change shape if a task needs it.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2336](../tasks/US-2336-resumable-open-rule/README.md) | One resumable-open rule in `capability-resume/` | BRT-8 | Done |
| [US-2337](../tasks/US-2337-main-channel-table/README.md) | Generic main-owned channel table; audio and terminal configure it | BRT-3 | Done |
| [US-2338](../tasks/US-2338-terminal-session-class/README.md) | Terminal host session as a class with one teardown path | BRT-9 | Done |

Order: US-2336 → US-2337 → US-2338 (US-2337 edits the same `terminal-service.ts` lines that US-2336 re-points;
US-2338 touches `terminal-service.ts` only for the size predicate).

## Notes

### 2026-12-10
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision (US-2336): the channel broker uses `shouldDetach` too.** Its `detachable && isDetachedError(error)` was the
  same rule; the "relay already delivered" condition stays at its call site. `isResumeAwareCapability` (does a capability
  need an owner key at all) is a different, per-capability question and stays in `src/shared/capability-contract.ts`.
  Notifier ids unchanged (`service:<boardRoot>`, `platform-terminal`).
- **US-2336 verified:** typecheck and lint pass.
- **Decision (US-2337): audio still does not count pending opens.** The table supports it (`countPending`), but turning
  it on for audio would change when `busy` fires (a race fix, not a refactor). Terminal counts them, as before.
- **Decision (US-2337): both terminal detach paths go through one `detach`,** so a window-gone resumable record whose
  port never reached the host now also closes that port (previously only the abort path did).
- **Decision (US-2337): `muteApp` channels use a second, quota-free table instance,** removing the third copy of the
  `onClose` idiom. Audio's `pendingOpens` stays: it also keeps the idle window alive during `devices` calls.
- **US-2337 verified:** typecheck and lint pass; live on a cold dev start with the Terminal board: open, `run`, resize
  (zoom changed the shell's size from 196x62 to 139x39), "Open in New Window" resumed the same shell in the new window
  with the screen replayed (an environment variable set before the move was still set), closing the tab ended the shell
  process, and `exit 3` ended the tab.
- **Decision (US-2338): one end path with the old `finish` ordering.** Host-initiated closes now tell main
  `session-closed` before the pty kill completes (up to 2 s earlier on Linux); main only finishes its channel record on
  that message, and the old `close` could lose the message if `killPty` threw. A take-over during `starting` now drops
  the startup buffer and timer (it could send a second, non-resumed `opened`).
- **US-2338 verified:** typecheck and lint pass; live on a cold dev start (new host code): open, `run`, resize, "Open in
  New Window" resumed the same shell with the screen replayed, `exit 3` ended its tab, closing the other tab ended the
  shell process. `session.ts` 288 → 279 lines, now methods of at most about 25 lines; shell resolution and spawn moved
  to `session-launch.ts` (104 lines).
- **Not verified live:** a take-over (two frames attached to one session), a shell exiting while its page is detached,
  and the per-board `busy` limit.
- **UI tests:** `capabilities/terminal`, `capabilities/audio`, `capabilities/voice`, `capabilities/module-service`,
  `boards/bridge`, `boards/lifecycle`, `boards/extensions`: 83 passed, 2 failed, 1 skipped (Linux only). Both failures
  also fail with the epic stashed (baseline bundle checked): the terminal "Not a folder" warning (US-2324) and
  `boards/extensions` "a real iframe anchor reaches the claimant" (recorded as US-2339).
- **Closing.** `/review` (no findings; one theoretical note left: an audio channel reservation would stay pending if
  `new MessageChannelMain()` threw, which audio's quota does not count), `/document` (capabilities, folder-structure,
  key-files) and `/userdoc` (no guide statement became untrue) ran as Sonnet agents. No catalog messages changed, so
  there are no translations. `npm run build-prod` passes.
