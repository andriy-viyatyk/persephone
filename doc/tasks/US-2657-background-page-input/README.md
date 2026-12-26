# US-2657: Trusted input on a page that is not visible

Epic: [EPIC-289](../../epics/EPIC-289.md). Review finding B1 in
[ai-vision review of 2026-12-26](../../reviews/ai-vision-review-2026-12-26.md).

**Status:** done, reviewed with the epic.

## Goal

Trusted input and layout reads on a page that is not visible work as fast as on the visible page. The user's
active page, focus and keystrokes are not taken. Where this cannot be done, the call ends with a coded error.

## Background

`AppPageManagerView` (pages) and `PageManagerView` (inner browser tabs) hid an inactive slot with
`display: none`. A webview or board iframe in such a slot gets no frames from Chromium.

### Measured before the change (dev app, Electron 44, loopback page)

| Case | Click time | Notes |
|---|---|---|
| active page, grouped partner, popover, pop-up window | 0.1 s | works |
| not active, was laid out | 5.3 to 8.9 s | event arrives late |
| never laid out (tab added to a background page) | 5.9 s | error "covered by unknown element" |
| inactive inner tab | 5.5 to 8.9 s | event arrives late |

`wheel`, `screenshot` and a `role=` query never answered on a page without frames. A background board failed with
"Element has zero size", and its `screenshot` returned the window with the user's page. `pressKey` on a page sent
the keys to the page in which the user typed, and a mouse press on a hidden guest took the user's focus.

## Design

Show the addressed page **behind** the visible one for the time of the operation (a render lease), and guard the
user's focus. No call that worked before is refused.

| Rule | Owner |
|---|---|
| Which hidden slots are drawn behind (counted), and how such a slot is placed | `components/page-manager/offstage-leases.ts`, applied by `AppPageManagerView` and `PageManagerView` |
| What a target needs to be drawn | `IAutomationTarget.acquireRender` (`BrowserTargetModel`, `BoardTargetModel`) |
| Lease, readiness, focus guard, wait for the first frames, for all members and aliases | `automation/render-lease.ts`, called by `AutomationSurface.run` |
| The user's focus and keys | `automation/user-focus.ts` |
| Limit of a command that only a drawn page answers | `answerFromDrawnPage` in `automation/render-lease.ts` |
| "No event at all" after a click | `automation/lost-click.ts` |
| A guest in a minimized window | `main/cdp/cdp-guest-rendering.ts` |

Two shared rules: `isDrawnBehind` (`core/utils/offstage.ts`) is the one test of "this element is drawn behind", and
`shared/offstage-slot.ts` holds the attribute name, which main uses in page code.

A leased slot gets `display` as when shown, `z-index: -1`, `pointer-events: none`, `aria-hidden="true"` and
`data-offstage`. A right-pinned page takes the popover's place and content size. The lease of a slot that is visible
changes nothing: no reconcile and no wait. The architecture text is in
[browser/automation.md](../../architecture/browser/automation.md) ("Pages that are not visible").

## Implementation plan

- [x] 1. Lease store `offstage-leases.ts` with the one writer of a slot's `display` (`setSlotPresence`).
- [x] 2. Both page managers subscribe; `AppPageManagerView` mounts a leased page that was never shown.
- [x] 3. `acquireRender` on the browser target (app page and inner tab; none for a pop-up) and the board target.
  Both `focusWebview` methods are unchanged (see "Corrections").
- [x] 4. `AutomationSurface.run` uses `runOnDrawnPage` for every operation that is not `passive` or `policyChange`,
  except `waitForResponse`, `waitFor({ time })` and `wait(ms)`. No other caller reaches the input operations
  (`window.screen` uses `runHostOperation`, and the app target has no lease).
- [x] 5. Focus guard: keys take the focus from another webview or iframe first; afterwards the focus goes back when
  the page was drawn behind or the guard took it.
- [x] 6. Deadline for wheel, screenshot and the `role=` query: `page-not-rendered`, naming `pages.showPage`. The
  operation's timeout, else the defaults of `automation-timeouts.ts` (no new value).
- [x] 7. Minimized window measured (below); a browser guest is not throttled during an operation in a minimized
  window.
- [x] 8. A board screenshot needs the board visible (`assertCanCapture`, `page-not-visible`), also for an element.
  `boardSend` in main refuses a capture without the board's own rectangle instead of capturing the window.
- [x] 9. A click with no event at all is `click-not-dispatched`.
- [x] 10. Docs: `browser/automation.md`, both key-files pages, `browser-automation.md` (one sentence), What's New.

Also needed, found during the work: code that reacts to a frame ignores an element that is drawn behind
(`dismissOverlays`, the popover's close in `PagesView`, the URL bar's first focus in `BrowserEditorView`,
`BrowserWebviewModel.isVisible`, `BoardWebview.focusFrame`).

### Found in the review

| Defect | Fix |
|---|---|
| `waitForNavigation` on a background page missed a load that was pending when it started: the wait for frames held the arm step until the load had committed | navigation waits (`waitForNavigation`, `waitForURL`) take a lease but wait for no frames |
| `wheel` or `screenshot` with a small `timeout` (0) failed with `page-not-rendered` on a page that draws | the limit is at least 2 s; the message also names a busy page |
| A board that loaded while it was drawn behind took the user's focus | `focusFrame` skips a frame that is drawn behind |
| A right-pinned page that was unpinned while drawn behind kept the popover's size | the page manager remembers such slots and clears them |
| A minimized window: an operation that began while the window was open could release another operation's hold | every `automationBegin` is counted, with or without unthrottling |
| A view that takes the focus while a lease mounts it could be taken for the user's place | the user's focus is recorded before the leases |

### Corrections to the investigation

- `webview.focus()` on a page that is drawn behind is needed. With only `blur()` of the other guest, a key to the
  drawn-behind page was lost (app window without OS focus). So `focusWebview` has no guard, and the focus is given
  back after the operation.
- A forced click at a point outside the viewport is not a lost click: Chromium dispatches it to `<html>`. The test of
  the "no event" rule uses `Input.setIgnoreInputEvents` instead.
- `DOM.getNodeForLocation` replaces `elementFromPoint` for the exceptions: it sees into same-process frames and
  closed shadow roots.
- `role=button[name='Save']` with single quotes finds nothing, before and after this task. The tests use double
  quotes.

### `click-not-dispatched` for a click without any event

Silent (no error) when:

| Case | How the code tells |
|---|---|
| document replaced, pop-up closed on release | as before |
| target in a same-process child frame | the action point has `frameOffsets` |
| a frame element, or a node of a child frame, under the point | `DOM.getNodeForLocation` |
| a disabled control under the point | `:disabled` on the node and its hosts |
| a capture listener on `window` for `pointerdown`, `mousedown`, `mouseup` or `click` | `DOMDebugger.getEventListeners` |
| any of these checks fails | silent |

So the rule is silent on a page with its own capture listeners on `window`, which many sites have. A target inside a
same-process frame cannot be built in a test: no selector or ref reaches into such a frame.

## Minimized window (dev app, window without OS focus)

| Operation | Lease only | With unthrottled guest |
|---|---|---|
| click, visible page | 8.8 s | 0.1 s, once 10.7 s |
| click, background page | 13 s | 0.4 to 18 s |
| wheel | `page-not-rendered` | answers, about 1 s |
| `role=` count | `page-not-rendered` | answers, about 1 s |
| screenshot | `page-not-rendered` | `page-not-rendered` |

The times with the unthrottled guest vary. The guest was unthrottled for every operation during these runs; the code
now does it only when the window is minimized, which is the same path. That final form was not measured again,
because the dev window had the focus then. Boards in a minimized window and covered windows were not measured; the
deadline applies to both.

## UI tests

`integration-test/tests/browser/automation/background/background.test.mjs` (21),
`integration-test/tests/boards/automation/background.test.mjs` (5), shared steps in
`tests/helpers/offstage.mjs`, fixtures `fixtures/http/browser/automation/background*.html` and
`fixtures/boards/automation/input-board`.

Run: `npm run test:ui -- --area browser/automation/background,boards/automation --with virtual-desktop --desktop 2`.

- **With the fix:** 22 passed, 0 skipped.
- **Review fixes:** the four tests of the defects above that a test can reach (background `waitForNavigation`, zero
  timeout, unpin, board focus) failed before the fix and pass after it. The minimized-window count has no test.
- **With the fix switched off** (no lease, no key guard, no board refusal, no "no event" rule; 21 tests at that time,
  the popover test was added later): 13 failed for the expected reasons (input pending on a board, "covered by
  unknown element", keys in the wrong page, focus taken from the text editor, no `click-not-dispatched`, no
  `page-not-visible`, nothing drawn behind). 8 passed: the click on a background page and on an inactive inner tab
  (in a test instance a page that was just left is still fast, so these two only guard), and the guard tests
  (capture listener, clicks that cannot be recorded, failed operation, page shown or closed while held).
- Existing tests run one by one, each 1 passed: actions ("drag between visible elements", "a click follows a
  button"), input ("click and hover deliver", "type replaces text", "pressKey, keyDown, and keyUp", "drag transfers",
  "actionability rejects"), keys ("no target while the focus"), popups ("trusted click activates", "popup content
  methods target").
- `npm run typecheck`, `npm run lint`, `npm run guides:check`: exit 0.

## Concerns

| Concern | Decision |
|---|---|
| Keystrokes the user types while the operation runs go to the background page after a mouse press | Accept: about 0.1 s now instead of 9 s. |
| The drawn-behind page uses CPU | Only during the operation; a long wait holds the lease. |
| Text anti-aliasing changes during the lease | Accept. |
| The page is mounted by the lease and loads | Same rule as an unloaded inner tab. |
| During a lease, `window.screen` reads and selectors (not snapshot or screenshot) can reach the host's own elements of the leased page | Not changed. The snapshot and screenshot do not show it (tested for a private page and a board). |
| The focus results come from a window without OS focus (test instances and dev app) | Check once by hand with the window focused. |
| Pop-up input calls `window.focus()` (`BrowserPopupRegistry.focus`) | Not part of this task. |

## Acceptance criteria

- On a background page, a never-shown tab and an inactive inner tab, click, type, pressKey, wheel, screenshot,
  snapshot and `role=` count answer as on the visible page. dblclick, mouseDown/Up, drag, clickAt and dragTo take
  the same path and have no test of their own on a background page.
- `pressKey` and `type` never write into another page.
- The active page, the focused element and the visible content are the same after the call as before.
- A wheel, screenshot or `role=` query does not stay pending longer than its timeout.
- A click that the page never received is an error with the code `click-not-dispatched`, except in the silent cases.

## Files changed

| File | Change |
|---|---|
| `src/renderer/components/page-manager/offstage-leases.ts` | new: leases and slot placement |
| `src/renderer/components/page-manager/AppPageManagerView.ts`, `PageManagerView.ts` | draw leased slots behind |
| `src/renderer/automation/render-lease.ts`, `user-focus.ts` | new |
| `src/renderer/automation/types.ts`, `AutomationSurface.ts` | `IRenderLease`, the wrapper in `run` |
| `src/renderer/automation/lost-click.ts`, `mouse.ts`, `locator.ts` | "no event" rule |
| `src/renderer/automation/pointer-actions.ts`, `page-state.ts`, `selector-execution.ts` | deadline, screenshot refusal |
| `src/renderer/editors/browser/BrowserTargetModel.ts`, `editors/board/BoardTargetModel.ts` | lease, `pageId`, `assertCanCapture` |
| `src/renderer/editors/browser/BrowserEditorView.ts`, `BrowserWebviewModel.ts`, `editors/board/BoardWebview.ts`, `ui/app/PagesView.ts`, `uikit/shared/overlayLayer.ts` | ignore elements drawn behind |
| `src/shared/offstage-slot.ts`, `src/renderer/core/utils/offstage.ts` | new: the mark and the test of a slot drawn behind |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | `wait(ms)` draws nothing; navigation waits wait for no frames |
| `src/main/cdp/cdp-service.ts`, `cdp-guest-rendering.ts` (new) | board capture refusal, guest of a minimized window |
| docs, guide, `integration-test/…` | text and tests |

## Files that need no change

`src/renderer/automation/page-scripts.ts`, `snapshot.ts`, `AppTargetModel.ts`,
`src/main/browser/PageVisibilityOverride.ts`, `src/main/windows/unseen-mode.ts`,
`src/main/browser/BrowserPopupRegistry.ts`.
