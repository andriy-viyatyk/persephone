# US-2456: A closed page dialog is not pending

Epic: [EPIC-254](../../epics/EPIC-254.md). Finding: AUT-B1 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

A page dialog that was closed by anybody (user, automation, guard, navigation, crash) is no longer
`pending`, so later automation on the tab works and the agent reads the truth.

## Background

- Owner of dialog records: `src/main/cdp/cdp-page-events.ts`. All changes go there.
- It handles `Page.javascriptDialogOpening` only. A record leaves `pending` only when
  `sendDialogCommand` answers it.
- Outside the automation window (call running, or ended under 2 s ago) `page-dialog-guard.ts` shows a
  native box. The user answers it, and the record stays `pending`.
- Then `automationBegin` sends `Page.handleJavaScriptDialog`, Chromium rejects it with
  `No dialog is showing`, and every operation on the tab fails. Under `manual` it fails with
  "A confirm(...) dialog is open on this page". The bug is confirmed by reading the code.
- Sibling: records of type `beforeunload` (answered by `unload-guard.ts`) and of the app window key
  also stay `pending` for ever. They block nothing, because both are filtered out, but `dialogs()`
  shows wrong state.
- The guard answers a second dialog at once while the first box is open. So the order can be
  Opening 1, Opening 2, Closed 2, Closed 1. A close therefore belongs to the **newest** pending record
  of the same frame.

## Implementation Plan

### 1. `src/main/cdp/cdp-page-events.ts`

Import `errMessage` from `../../shared/utils`. Add next to `dialogCommandPromises`
(which becomes `WeakMap<PageDialogRecord, Promise<boolean>>`):

```ts
/** Frame that opened each dialog. Kept outside the record, so `dialogs()` output does not change. */
const dialogFrames = new WeakMap<PageDialogRecord, string>();
const NO_DIALOG_SHOWING = /\bNo dialog is showing\b/;

/** The one rule for leaving `pending`: the first close wins. */
function settleDialog(record: PageDialogRecord, accepted: boolean): void {
    if (record.disposition === "pending") record.disposition = accepted ? "accepted" : "dismissed";
}

/** The newest dialog that automation can answer (Chromium's handler holds only the newest). */
function latestAnswerableDialog(state: PageEventState): PageDialogRecord | undefined {
    return state.dialogs.findLast(d => d.disposition === "pending" && d.type !== "beforeunload");
}

/** The frame's document is gone, so its dialogs are gone too. No `frameId`: all frames. */
function dismissDialogs(state: PageEventState, frameId?: string): void {
    for (const record of state.dialogs) {
        if (!frameId || dialogFrames.get(record) === frameId) settleDialog(record, false);
    }
}
```

In the event handler of `createPageEventState`:

- Opening: after creating `record`, store `params.frameId` in `dialogFrames` when it is a string.
- `Page.javascriptDialogClosed` (params `frameId`, `result`, `userInput`):
  `findLast` a record with `disposition === "pending"` whose frame equals `params.frameId` (a missing
  id on either side matches). `beforeunload` records are included. Call
  `settleDialog(record, params.result === true)`. No record: ignore. Do not touch `reported`.
- `Page.frameNavigated`: `frame.parentId ? dismissDialogs(state, frame.id) : dismissDialogs(state)`.
- `Page.frameDetached` with `reason !== "swap"`: `dismissDialogs(state, params.frameId)`.
- Renderer crash: when `!sessionId`, add `wc.on("render-process-gone", onGone)` with
  `onGone = () => dismissDialogs(state)`. `state.cleanup` removes it (skip if `wc.isDestroyed()`)
  and calls the CDP unsubscribe.

`sendDialogCommand` returns `Promise<boolean>`: `false` means there was nothing to answer.

```ts
// before
const pending = selectedDialog ?? state.dialogs.find(dialog => ...);
if (!pending || pending.disposition !== "pending") return;
...
})).then(() => { pending.disposition = accept ? "accepted" : "dismissed"; });
// after
const pending = selectedDialog ?? latestAnswerableDialog(state);
if (!pending || pending.disposition !== "pending") return false;
...
})).then(
    () => { settleDialog(pending, accept); return true; },
    (error: unknown) => {
        if (!NO_DIALOG_SHOWING.test(errMessage(error))) throw error;
        settleDialog(pending, false); // Chromium has no dialog: it was closed without an event.
        return false;
    });
```

Callers:

| Caller | Change |
|---|---|
| Opening handler (auto answer) | none; "nothing to answer" is now silent |
| `setDialogPolicy` | pick with `latestAnswerableDialog`; ignore the result |
| `automationBegin` | same; ignore the result (the call proceeds) |
| `handleDialog` | pick with `latestAnswerableDialog`; on `false` throw the existing "No pending JavaScript dialog is open on this page." (one constant for both throws) |

`markDialogReported`, `getPageEvents` and `automationAnswersDialog` do not change.

### 2. What each reader sees after the user answered

- `dialogs()`: `accepted` or `dismissed`.
- `snapshot()` (`src/renderer/automation/page-events.ts`): the next one starts with
  `# Dialog: confirm("...") was accepted`, once. Today it never does. No code change.
- `manual` policy: no "dialog is open" error. `handleDialog` gives "No pending ... dialog".
- The native-dialog "Attention" line of `call` disappears with the box, as today.

### 3. Other targets (same code, no extra change)

- Popup windows: own key and state, same guard. They get the fix.
- App window key: records now close too. `automationBegin` and `handleDialog` still ignore them.
- Boards (`sessionId`): board `alert`/`confirm`/`prompt` are replaced by Persephone dialogs
  (`src/board-shim/dialogs.ts`), so normally no record exists. No behavior change.
- `beforeunload`: closes to `accepted` (leave) or `dismissed` (stay), or `dismissed` by navigation.
  Still never answered by automation.

### 4. UI tests (write first, run on unfixed code)

Files: `integration-test/tests/browser/automation/dialogs/user-answered.test.mjs` and
`integration-test/fixtures/http/browser/automation/dialogs-user.html`, served by the loopback fixture
service (`fixturePage(ctx, "automation", "dialogs-user.html")`). Each test has
`requires: ["windows", "launch"]`.

Fixture: `#result`; `armConfirm(ms)` runs `setTimeout` then
`result.textContent = String(confirm('us2456-confirm'))`; `armTwo(ms)` raises
`confirm('us2456-first')` and, 500 ms later, `confirm('us2456-second')` from a hidden cross-site frame
(the same fixture on `localhost`), because a page waits in `confirm()`.

Shared steps:

- **Arm**: `await page.editor.evaluate("armConfirm(3500)")`. This is the agent's touch.
- **Wait for the box**:
  `ctx.waitFor("windows[0].nativeDialog.open", v => v === true, { dialog: true, timeout: 10000 })`.
  It reads main state, so it does not renew the automation window. The delay lives in the page: the
  window has no state that can be read without renewing it.
- **Dismiss**: `ctx.call("windows[0].nativeDialog.dismiss", [], { dialog: true })` (Cancel).
- **Accept**: there is no test hook or app member that confirms a native box, and none should be
  added. The test module has one helper `pressOk(title)` that runs `powershell.exe` (P/Invoke):
  find the visible `#32770` window whose title is the fixture origin (`http://127.0.0.1:<port>`) **and whose process
  (`GetWindowThreadProcessId`) is the test instance's main process** (the `Browser` entry of
  `main.runtime.processes`), send
  `WM_COMMAND IDOK`; if the window stays, send `TDM_CLICK_BUTTON` (0x0466) with id 100 (Electron's
  first custom button). Fail loudly if no window matches.
- While the box is open, every call needs `{ dialog: true }`.
- `finally`: dismiss any open box, set policy `dismiss`, close the page.

| Test | Steps | Failure on unfixed code |
|---|---|---|
| a confirm the user accepts does not block the next automation call | arm, wait, `pressOk`, `evaluate` `#result` is `"true"`, `dialogs()` shows `accepted` | `evaluate` throws `No dialog is showing` |
| a confirm the user dismisses under the manual policy does not block the tab | `dialogs({policy:"manual"})`, arm, wait, dismiss, `evaluate` is `"false"`, `dialogs()` shows `dismissed`, `snapshot()` contains `was dismissed`, `handleDialog(true)` throws `No pending JavaScript dialog` | `evaluate` throws `A confirm("us2456-confirm") dialog is open on this page` |
| automation answers dialogs under accept, dismiss and manual and the next call works | click and answer under each policy, then `evaluate` after each | none: regression guard, passes before the fix |
| a second dialog the guard answers itself does not stay pending | `armTwo(3500)`, wait, check `dialogs()`, dismiss until no box, `evaluate`, no record is `pending` | `evaluate` throws `No dialog is showing` (or a record stays `pending`) |
| going back to another site while the box is open closes the record | navigate to the `localhost` fixture, then `127.0.0.1`, arm, wait, user Back `window.screen.click('[data-name="toolbar-back"]')`, wait for no box, wait for `dialogs()` to show `dismissed`, `#result` is empty | the `dialogs()` wait times out: record stays `pending` |

Second-dialog test: a guest page **does** wait in `confirm()` (two timers in one frame raise one record
while the box is open), so the second dialog comes from a cross-site frame. The guard answers it at once.
While the box is open: `second` is `dismissed`, `first` is `pending`. The parent page is blocked, so
`evaluate` is checked after the box is dismissed.

A reload does not close the box of a waiting page (it stays until the user answers), so the navigation
test uses a cross-site Back, which commits in another process and cancels the box.

The existing dialog tests in `tests/browser/automation/observe/observe.test.mjs` must stay green.

### 5. Docs

- `doc/architecture/browser-editor.md`, "JavaScript dialogs" and "Page events, waits, and navigation":
  a record closes on `javascriptDialogClosed`, frame navigation or detach, renderer crash, and when
  Chromium reports no dialog.
- `assets/guides/agents/browser-automation.md`, dialog paragraph: add one short sentence, "A dialog the
  user answers, or a navigation closes, is reported as `accepted` or `dismissed`." The page is near the
  20,000 character limit: run `npm run guides:check`.

### Checklist

- [x] Fixture and tests; run on unfixed code; record the real failures
- [x] `cdp-page-events.ts` changes (the dev build rebuilt `main.js` by itself)
- [x] Run `browser/automation` and `browser/popups`
- [x] Docs, `npm run guides:check`, `npm run typecheck`, `eslint` on the changed source (full `npm run lint` is the epic owner's)

## Test results

Unfixed code (`--area browser/automation/dialogs`): 1 passed (the regression guard), 4 failed.

- accepts: `Error: No dialog is showing (resolved up to "pages[...].editor")`
- dismisses under manual: `Error: A confirm("us2456-confirm") dialog is open on this page — call handleDialog(accept, promptText?) or set dialogs({ policy })`
- second dialog: `Timed out after 10000 ms waiting for callback` — both records (`us2456-first`, `us2456-second`) still `"pending"`
- cross-site Back: `Timed out after 10000 ms waiting for callback` — `us2456-confirm` still `"pending"`

(That run also reported `<afterAll> — File cleanup failed`; it did not recur.)

Fixed code: the module passed 5/5, then again inside `--area browser/automation,browser/popups`
(63 passed, 0 failed).

## Observed Chromium behavior

Recorded in the test app with a listener on the guest's `webContents.debugger` (temporary probe).

| Case | Order |
|---|---|
| One dialog, user cancels | `javascriptDialogOpening` → `javascriptDialogClosed(result: false)` |
| Two overlapping (second from a cross-site frame, answered by the guard) | Opening 1 → Opening 2 → Closed 2 (same millisecond as Opening 2) → Closed 1 (when the user answers) |
| Reload while the box is open | navigation starts, nothing else: no Closed event, no `-cancel-dialogs`, box stays. After the answer: Closed → `frameNavigated` → `-cancel-dialogs` |
| Cross-site navigation while the box is open | `frameNavigated` → `-cancel-dialogs`; **no** `javascriptDialogClosed` |
| `Page.handleJavaScriptDialog` while the user's box is open | `javascriptDialogClosed(result: true)` under `accept`; the box stays on screen |


## Concerns (resolved)

- **Which record a close belongs to.** Newest pending record of the same frame. The guard never leaves
  two boxes, so an extra dialog always closes before the older one.
- **Race with our own command.** The close event and the command reply can both arrive.
  `settleDialog` writes once; `reported` is set only by `markDialogReported`, as before.
- **"No dialog is showing" while the box is still open.** Possible after an overlap: Chromium forgets
  the first dialog's DevTools handler when the second closes. The record is then marked `dismissed`
  early and the later close event is ignored. Accepted: automation cannot answer that dialog anyway,
  and blocking the tab is worse. No new disposition value (it is in the script API types).
- **Chromium behavior.** Run, not assumed: see "Observed Chromium behavior". A navigation that cancels
  the box sends no close event; `frameNavigated` covers it.
- **Cross-process iframes.** Their later navigations may not reach the page session. The
  "No dialog is showing" rule covers a record left behind.
- **Renderer crash** has no UI test: no safe user action produces it.
- **Out of scope, found on the way.** An automation call made while the user's box is open answers the
  dialog through CDP and leaves the box on screen. Behavior is unchanged here; recorded in the backlog.
- **`pressOk` runs PowerShell from a test.** It touches only the window titled with the fixture
  origin. If the machine blocks `Add-Type`, report it; do not add a product hook without the user.

## Acceptance Criteria

- After the user accepts or dismisses a page dialog, the next automation call works under every policy.
- `dialogs()` reports the user's real answer; a navigation that closes the box reports `dismissed`.
- `handleDialog` with nothing open gives "No pending JavaScript dialog is open on this page."
- Other CDP errors from `Page.handleJavaScriptDialog` are still thrown.
- The new tests (except the regression guard) fail before the fix and pass after it.

## Files Changed

| File | Change |
|---|---|
| `src/main/cdp/cdp-page-events.ts` | close, navigation, detach, crash; "No dialog is showing"; newest record |
| `integration-test/tests/browser/automation/dialogs/user-answered.test.mjs` | new |
| `integration-test/fixtures/http/browser/automation/dialogs-user.html` | new |
| `doc/architecture/browser-editor.md` | dialog record lifecycle |
| `assets/guides/agents/browser-automation.md` | one sentence; the paragraph shortened to stay under the page limit |
| `doc/tasks/backlog.md` | one entry: the box left on screen |

No change: `src/main/cdp-service.ts`, `src/main/cdp/cdp-lifecycle.ts`,
`src/main/browser/page-dialog-guard.ts`, `src/main/browser/unload-guard.ts`,
`src/main/native-dialog-tracker.ts`, `src/renderer/automation/`, `src/ipc/browser-ipc.ts`,
`browser-editor.d.ts`. No `BOARD_BRIDGE_VERSION` bump and no new translated message.
