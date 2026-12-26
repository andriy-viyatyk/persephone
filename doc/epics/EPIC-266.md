# EPIC-266: Automation sessions and actions

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Roadmap item 2.7 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). Three places attach to the frames of a page and detach
each other, so waits and page events go deaf without a word. Every action decides for itself whether it waits, rechecks its target or uses the
label. This epic gives attached frame sessions one owner (AUT-1) and actions one pipeline (AUT-5), and fixes the bugs that live there. It also
fixes four bugs of the test runner and the development scripts. Findings:
[06-automation-testing.md](../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goals

- A snapshot, a wait and a board call share one session per frame. When a session ends, everybody who uses it knows.
- Dialog policy and page events belong to the page or board, not to a session.
- Every action waits the same way, rechecks its target, and presses where the target is now.
- Input that cannot be done as asked gives an error. It never does something else.
- A mocked request never reaches the real server.
- A run report never changes its own file names, test names and statuses, and shows every failure.
- A second `npm start` or a production build cannot destroy the running development build.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2514](../tasks/US-2514-child-cdp-sessions/README.md) | One owner for attached frame sessions | AUT-1, AUT-B5, B6, B13 | Done |
| [US-2515](../tasks/US-2515-action-pipeline/README.md) | One action pipeline: wait, act, confirm | AUT-5, AUT-B8, B9, B11 | Done |
| [US-2516](../tasks/US-2516-key-chords/README.md) | Keys: clear errors, and held keys that reach the mouse | AUT-B7, B10 | Done |
| [US-2517](../tasks/US-2517-routes-url-waits-snapshot-values/README.md) | Delayed routes, URL waits and field values in snapshots | AUT-B12, B14, B15 | Done |
| [US-2518](../tasks/US-2518-run-report-text/README.md) | Run reports that stay correct and complete | AUT-B16, B18 | Done |
| [US-2519](../tasks/US-2519-dev-build-guard/README.md) | One guard for the running development build | AUT-B17, B19 | Done |

Order: US-2517 comes after US-2514 (same files). The others are independent; US-2515 leaves `dispatchMouseEvent` to US-2516.

## Design (binding for the task plans)

### US-2514: child sessions

- `src/main/cdp/cdp-child-sessions.ts`: class `ChildSessions`, one per `CdpTarget`, for one attach session of the debugger. It is the only code
  that calls `Target.attachToTarget` and `Target.detachFromTarget`.
  - `session(targetId)` attaches once; calls at the same time share one promise; a failed attach is not remembered.
  - `Target.detachedFromTarget` ends a session exactly once: it is forgotten, its enabled and enabling domains are dropped, and its listeners
    are told. The end of the debugger session ends them all.
  - `ownedFrames(rootSessionId?)` is the one ownership walk. It never goes up through a webview, so the app window never owns a tab's frames
    (private and Tor tabs included).
- One IPC method gives the snapshot the owned frames with their sessions. The snapshot sends no raw `Target.*` command any more. The limit
  of 1.5 s for a blocked frame stays.
- `resolveBoardSession` only chooses the target (the `?v=` nonce rule stays) and asks `ChildSessions`. The registration keeps no session id.
- `boardSend` replaces a session only when the session is gone (it ended, or Chromium says that it does not exist). Any other command error goes to
  the caller at once and the command runs one time.
- Page events: one state per registration key, which moves to the new session. Policy, history and errors stay. Dialogs of the old document are
  settled. Chromium sends old console messages again when `Runtime` is enabled on a new session: they must not appear twice.
- The network record keeps its `sessionId` (AUT-B13).

### US-2515: action pipeline

- `src/renderer/automation/action-pipeline.ts` with `actOn(target, locator, options, step)`: wait until the target can be used, move and check that
  it is still the same element, run the step, confirm. Click, hover, check, uncheck, drag and element screenshots use it.
- One function decides which errors mean "not yet" (`isTransientLocatorError`): a node that is gone, and a document that was replaced. A page that
  is closed is never "not yet". The action loop and the `waitFor` loop both use it, and the timeout text names the last reason.
- A `role=` query skips nodes that no longer resolve.
- `check` / `uncheck` wait for the control with the action timeout. A hidden or covered control with a visible label uses the label from the start,
  in the same loop. "Disabled" is always asked of the control.
- Drag: after the target is resolved, the source is resolved again and compared. When both cannot be visible together, press first and
  resolve the target after the press.
- An element screenshot waits, but a disabled element is a valid target.
- Drag gets its own file. `mouse.ts` re-exports nothing.
- The texts "Ambiguous selector ...", "Timed out after ... ms: ..." and the code `click-not-dispatched` stay.
- Backlog: a `NaN` timeout becomes the default of its kind (one line in the shared clamp).

### US-2516: keys

- One `parseKeyChord(text)` for the trusted and the synthetic path. Modifier names in any case, with the usual aliases; `ControlOrMeta` is Control.
  `+` as a key (`+`, `Control++`, `Plus`). Key names in any case, with the Electron names that work today through the Electron route
  (`Left`, `Esc`, `Return`, ...).
- `Shift+1` types `!`. A single character that is not on the US layout is typed as it is. A name that nobody knows is an error that names it.
- `keyDown` and `keyUp` take one key, not a chord.
- `InputRouteState` owns the mask of held modifiers of a registration, over all its frames. `dispatchMouseEvent` adds it.

### US-2517: routes, URL waits, snapshot values

- Interception is not switched off while a request is paused. The last paused request switches it off.
- `waitForURL` on a URL that already matches waits for `waitUntil` like any other match.
- Snapshot: the text says that values are shown, and an option leaves them out. A password never appears.
- Backlog: the timeout text of `waitForResponse` names the time it really waited.

### US-2518: run reports

- The clipboard follows the minimum length of the other secrets. The fields a run writes about itself (event, status, file, test name, times,
  report paths) are never changed; everything else is still scrubbed.
- The suite report shows what the file cleanup said.

### US-2519: development build

- `scripts/lib/dev-build-guard.mjs` answers one question: does a development server use this build folder now? The process of the marker lives **and**
  its address answers. A marker that was left behind, also with a process id that another program has now, does not block.
- `dev.mjs` and `build-prod.mjs` ask it first; the test wrapper uses the same function. `dev.mjs` deletes the old build only after it owns the port.
- A second restart request while the app is stopping starts nothing.

## Decisions

- **AUT-2 and AUT-4 are not taken.** AUT-B18 needs a few lines in the suite wrapper, AUT-B14 a few lines in the navigation wait. A ledger or a new
  wait class is not the smallest owner for either.
- None of D1 to D7 applies.
- AUT-B15: the review's recommendation (correct the text, add an option).

## Notes

### 2026-12-23

- Epic created. All findings were read in the code at commit `8ed2b880c`.

## Changes to the design during planning and review

- **Child sessions:** nothing detaches a session at all; Chromium ends it with its frame. A command that is pending when its frame goes away
  never settles (measured), so every command on a child session races against the end of the session.
- **AUT-B6, dialog policy half:** a board's `dialogs()` uses the board's own dialog service, so the lost CDP policy had no visible effect. The
  lost console history and the command that ran twice are real. A board reload also cleared the history; it now lives with the board owner.
- **Pipeline:** drag does not go through `actOn` (two targets, own order); it uses the same wait and checks that the source stayed. Hover gets no
  recheck: a hover often closes its own element, and looking for it again would wait for the whole timeout.
- **Element screenshots** used viewport coordinates where Chromium wants page coordinates, so on a scrolled page they showed the wrong place.
- **AUT-B12:** `Fetch.disable` can also leave a parallel request without an answer for ever (12 of 20 rounds). So interception is ended with
  an empty pattern list, which touches no request, and no count of paused requests is needed.
- **AUT-B14:** the same wait timed out on a current `#hash` URL, and took the `load` of a child frame or a `pushState` for the page's `load`.
- **AUT-B15:** Chromium masks a password field, but not after "show password". Such a field is recognized by its autocomplete, name or id only;
  `values: false` is the sure way.
- **AUT-B18:** mostly fixed by EPIC-254. Only the reasons of a failed cleanup were still lost.
- **AUT-B17:** `dev.mjs` deleted the build even when the port was taken.
- **AUT-B19:** happened for real during the epic: the development app ended by itself. Reproduced on purpose with the old script (first
  round); the new one passed four rounds.

## Behavior changes for the user

- `pressKey`, `keyDown` and `keyUp` refuse unknown key and modifier names. Held modifiers reach clicks, wheel and drags of the same page.
- `check()` / `uncheck()`, element screenshots and `role=` actions wait where they failed at once before. A missing screenshot target is an error
  after 5 seconds (`timeout`), no longer an immediate one.
- An element screenshot scrolls the page to the element, as a click does.
- `waitForURL` on a page that is still loading waits for `load`, also after `pushState`. A page whose load never ends now times out there.
- `snapshot()` masks a field that looks like a password field by its autocomplete, name or id, even when it is shown as plain text.
- A board click that is lost to a reload of the board is not pressed a second time.
- `npm start` and `build-prod` refuse to run while a development server uses the folder.

## Results

- 56 new tests in 9 files. On the unfixed code every one that is not marked as a guard failed for the expected reason. At the end all passed
  together, and the 48 browser and board tests passed on the production build too. The full suite has not run on this code (user's rule).
- Existing tests that ran once: `browser/automation/input` (22), one annotation test that clicks with Control held, one lost-app runner test.
- Live in the development app: a board of our own (reload and snapshot three times, element screenshot far below the view, styled checkbox, keys,
  console history after a window snapshot), and AUT-B19.
- Exit codes of the product runner for a failing test, a failing hook, a failing file cleanup and a lost app: all 1.

## Known limits

- Clipboard text shorter than 8 characters is not scrubbed from run reports.
- A function passed to a board's `evaluate` while the board reloads still fails; a text expression runs again.
- Not tested: popup window frames, a debugger that DevTools detaches, a wait of 595 s, synthetic keys, a failed password lookup.
- Backlog: "Automation sessions and runs (found in EPIC-266)".
