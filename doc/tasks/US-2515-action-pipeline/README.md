# US-2515: One action pipeline: wait, act, confirm

**Epic:** [EPIC-266](../../epics/EPIC-266.md). **Findings:** AUT-5, AUT-B8, AUT-B9, AUT-B11 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md), and the `NaN` timeout line of
"Automation timeout follow-ups" in [backlog.md](../backlog.md).

## Goal

Click, hover, `check`, `uncheck`, drag and element screenshots wait the same way, act on the element where it is now, and a
node or document that is replaced during a wait means "not yet" instead of an error.

## Differences from the epic design

1. **Hover does not recheck.** A hover often removes or replaces its own element (a menu, a tooltip trigger). A recheck would
   then wait the whole timeout for an element that is gone, and send the page extra `mousemove` events. Hover keeps today's one
   move and gains only the transient retry.
2. **Drag does not go through `actOn`.** It has two targets and its own order. It uses the waiting half
   (`resolveActionablePoint`) and a new one-shot position probe (`isStillAt`).
3. **The element screenshot clip must be in page coordinates.** Not in the findings. Measured: `Page.captureScreenshot` takes
   the clip in document coordinates, and the code passes viewport coordinates. On a scrolled page the capture is of the wrong
   place; an element below the viewport gives a white image. Once the screenshot scrolls to the element, every scrolled
   capture would be wrong, so the scroll offset is added here.
4. **`waitFor` also reads `document.body` as "could not ask".** `textGone` can report success on a document whose `body` does
   not exist yet. This is not a failed query, so the epic's transient function does not cover it.
5. **`check`/`uncheck` with `synthetic: true`** calls `click()` on the control. Today a hidden control with `synthetic` ends
   in trusted input on the label.

## Background

- `src/renderer/automation/locator.ts`: `resolveActionablePoint` is the only waiting loop for actions. Its page function
  (`actionabilityFunction`) filters displayed matches, scrolls, checks size, two-frame stability, disabled and hit test.
  `ACTIONABILITY_TRANSIENT:` / `ACTIONABILITY_FATAL:` prefixes mark page errors. A `ref` also retries
  `/stale|removed|detached|No node with given id/`. A selector retries nothing else. `recheckHitTarget` compares element identity.
- `mouse.ts`: `clickElement` (reveal, resolve, focus, move, three recheck rounds, press, lost-click check), `hoverElement`,
  `checkState` (plain `runOnLocator` read, then `clickElement`, then label click on the error text "not visible" /
  "does not receive pointer events"), `dragElements`, `dispatchDragPoints`, `clickAtCoordinates`, `dragCoordinates`.
  It re-exports `mouseDown/mouseMove/mouseUp/wheel` from `pointer-actions.ts`.
- `page-state.ts` `takeScreenshot`: element branch does one query, no wait, no scroll. Its `catch` turns errors into
  `undefined` by regular expressions on the message.
- `queries.ts` `waitFor`: polls every 100 ms with no `catch`.
- `selector-execution.ts`: a `role=` selector calls `queryAXTree`, then `DOM.resolveNode` for every node; one failure fails all.
- Callers of the actions: `AutomationSurface.ts` (all facades), `api/window-screen.ts` (coordinate and pointer actions),
  `forms.ts`, `keyboard.ts`. `AppTargetModel`, `BoardTargetModel`, `BrowserTargetModel` supply `cdp()`, `inputCdp()`,
  `focusWebview()` and capabilities; they need no change.

**Status of the findings in today's code.** AUT-B8 and AUT-B9 are as described. AUT-B11 is **confirmed**: on a page that
replaces 50 buttons every 5 ms, `waitFor('role=button[name=Save]')` in the dev app failed two times of three with
`No node with given id found`, and `click` on the same selector failed too.

## Action by action

Abbreviations: **V** displayed + nonzero size, **St** stable for two frames, **En** not disabled, **Hit** receives pointer
events, **Sc** `scrollIntoView` (centre when outside the window, else nearest), **T** action timeout (`timeout`, default
5000 ms, at most 28 000 ms). "Retry" is the loop of `resolveActionablePoint`, which fails with
`Timed out after N ms: <reason>`. **Bold** = intended change. Everything else must stay equal.

| Action | Before | After |
|---|---|---|
| click | Wait T: V, Sc, St, En, Hit. Reveal: one forced `:hover` on "not visible" (`hoverFirst`, browser/board). Focus webview. Move, wait a frame, recheck identity (3 rounds, each re-resolve has a new T); error `Element kept changing before the click: A → B.` Press. Confirm: lost-click check, code `click-not-dispatched`. `force`: no checks, one move, no recheck. | Same. **A lost node or replaced document during resolve, frame wait or recheck is retried (recheck: counts as a replaced target). Retry uses the last reason `Element is detached.` or `The page is navigating.`** Nothing is retried after the press. `clickCount` is validated before the wait (was after it, and not for `synthetic`). |
| click `synthetic` | Wait as click without reveal. Focus. `this.click()`. No move. | Same (plus the transient retry in resolve). |
| hover | Wait T: V, Sc, St, En, Hit. No reveal. Move once. No recheck. Force `:hover` (browser/board). `synthetic`: events on the element. | Unchanged except the transient retry in resolve. |
| drag to locator | Source: wait as hover (V, Sc, St, En, Hit). Destination: the same, `position` removed. Both in one frame, else `drag source and target must be in the same frame`. No recheck. Intercept HTML5 drag, press, `steps` moves, drag events, release. App window: native-drag guard. | **Source position is probed after the destination; if it moved, both are resolved again; if they still cannot both stay, press first** (see Drag). Two visible elements: the same events as today. The same-frame check runs before any input also on the press-first path. A drag that fails releases at the last pointer position and sends `dragCancel` for intercepted data. |
| drag by offset | Source as above; `to = from + by`. | Unchanged. |
| `dragTo` / `clickAt` | Coordinates, no locator, no wait. `clickAt`: a lost release on a replaced or closed page is an error. | `dragCoordinates` moves to `drag.ts`, unchanged. **`clickAt`: a lost release counts as delivered, as for `click`.** Press and release of both now send `buttons` and `modifiers` explicitly (the CDP defaults). |
| check / uncheck | First read is immediate: `Element not found or not visible: <sel>`, `Ambiguous selector: <sel>`, `check and uncheck require a checkbox or radio input.`, `A radio button cannot be unchecked.`; already correct → return. Then click (T, reveal). On "not visible" / "does not receive pointer events" after T: trusted click on the label centre, no wait, no recheck, no modifiers; `No associated visible label.` Confirm: `click did not change the checked state`. | **One wait with T: wait for the control; choose control or label in the same pass** (see Check). Errors: type and radio errors unchanged; **ambiguity uses the long form `Ambiguous selector "sel": N visible matches (...)`; a missing control is `Timed out after N ms: Element not found.`; no usable label: `Timed out after N ms: <reason of the control>`.** Label click has move + recheck. Confirm unchanged text, **retried while the read is transient, up to T**. A stale `ref` is retried until the timeout like `click` (the old first read failed at once). |
| type / clear | resolve (V, Sc, St, En, Hit), check editable, `clickElement` (no lost-click check), input. `synthetic`: legacy path. | Unchanged except the transient retry. |
| select | resolve without Hit; programmatic set. | Unchanged except the transient retry. |
| focus | resolve without Hit; `focus()`; `The target element could not receive DOM focus.` | Unchanged except the transient retry. |
| pressKey / keyDown / keyUp with `target` | `focus: "focus"` → focus; else resolve + `clickElement`; then keys. | Unchanged except the transient retry. |
| mouseDown / Move / Up, wheel with a locator | resolve (V, Sc, St, En, Hit), no reveal, no recheck. | Unchanged except the transient retry. |
| element screenshot | No wait, no scroll. `Screenshot element not found or not visible.`, `No visible match at { nth: N }.`, `Screenshot element is not visible.`, `Ambiguous screenshot selector: ...`. Most other errors become `undefined`. | **Wait T (new `timeout` option): V, Sc, and St for at most 1 s (then the box as it is). No En, no Hit, no reveal. Errors: `Timed out after N ms: <reason>`, `Ambiguous selector ...`. Element errors are thrown, never `undefined`. Clip includes the page scroll.** An invisible element's message ends with the hover hint of `click`; `{ nth }` without a match is `Element not found.`; a stale `ref` is retried until the timeout. Cross-origin-frame ref error unchanged. |
| screenshot (view, `fullPage`) | Unchanged. | Unchanged. |
| waitFor selector | Poll 100 ms, `wait` timeout (10 000 ms default, 595 000 max). Any failed poll fails the call. `Timed out waiting for <cond> after E ms (timeout T ms).` | **A transient failure is "no answer": keep polling. If the last poll failed, append ` The last check could not run: <reason>`** |
| waitFor text / textGone | As above; no `body` reads as "text absent". | **As above, and `document.body` missing while `readyState` is `loading` is "no answer".** |
| waitFor time, waitForFunction, navigation and response waits | — | Unchanged (only the `NaN` clamp). |

## Implementation plan

### 1. `context-loss.ts`: one classifier

- [x] Add `isTransientLocatorError(error)`: true when the lower-cased message contains `no node with given id`,
  `does not belong to the document`, `cannot find context with specified id`, `execution context was destroyed`, or
  `inspected target navigated or closed`.
- [x] Add `isLostNodeError(error)`: the first two only.
- [x] Add `transientLocatorReason(error)`: `Element is detached.` for a lost node, otherwise `The page is navigating.`
- [x] Leave `isAutomationContextLoss` and `CONTEXT_LOSS_MESSAGES` as they are (input cleanup and popups need both kinds).

Measured messages (dev app, main-process `webContents.debugger`; the renderer gets the same text after `invokeUnwrapped`):

| Situation | Message | Class |
|---|---|---|
| `resolveNode` on a removed node that still exists | succeeds; `isConnected` is false | page check |
| `resolveNode` on a node that is gone (`role=` under re-render) | `No node with given id found` | not yet |
| `resolveNode` with a backend id of the old document | `Node with given id does not belong to the document` | not yet |
| `callFunctionOn` / `queryAXTree` with an object of the old document | `Cannot find context with specified id` | not yet |
| command pending during a navigation, same site and cross site | `Inspected target navigated or closed` | not yet. A closed page fails on the next poll |
| `Execution context was destroyed` | not observed; already listed | not yet |
| command pending when the page is destroyed | `target closed while handling command` | fail now |
| command after the page is gone | app: `WebContents not found or destroyed` (`cdp-service.ts`); raw debugger: `No target available` | fail now |
| removed frame or unknown session | `Session with given id not found.` | fail now |
| closed tab or popup named by `tabId` | `Unknown, closed, or foreign browser target "..."` (`ensureReady`) | fail now |
| `Object has been destroyed`, `Render frame was disposed` | from `executeJavaScript`, not from these loops | fail now |
| command pending on a frame session whose frame is removed | Chromium sends no answer; US-2514 races it against the end of the session and rejects with `Session with given id not found.` | fail now |

A `ref` action in a removed iframe fails at once. `ref.ts` (US-2514) says `Ref "f1-e12" belongs to an iframe that is gone.
Re-take the snapshot.`, and a command already pending gives `Session with given id not found.`. Neither matches
`/stale|removed|detached|No node with given id/i` in `resolveActionablePoint`, and neither is transient. The `ref.ts` text must
keep it that way: a wording with "stale" or "removed" would be retried until the timeout.

A direct `ref` locator keeps today's rule exactly: only the existing regular expression is retried. The new classifier applies
to selector locators and to `waitFor`.

### 2. `selector-execution.ts`: skip nodes that are gone

- [x] In `executeWithCandidates`, the `DOM.resolveNode` mapper returns `undefined` when the command fails with
  `isLostNodeError`; other errors still throw. Filter the `undefined` entries before building `inputObjectIds` and `facts`, so
  the two arrays stay aligned.

After a navigation nothing has to be reset: every call fetches `DOM.getDocument` and a new `document` object, no object id is
kept between polls, and selectors run only in the main session. Frame sessions are used by `ref` locators only (`ref.ts`,
US-2514), which keep today's behaviour.

### 3. `locator.ts`

- [x] `resolveActionablePoint` options gain `requireEnabled?: boolean` (default true) and `checkable?: { checked: boolean }`.
  `ActionablePoint` gains `alreadyInState?: true` and `viaLabel?: true`.
- [x] Option `stableWaitMs?: number` (element screenshot only). The loop notes the time of the first
  `Element is unstable.` result; once `stableWaitMs` has passed since then, or the deadline is reached, it calls the page
  function with `requireStable` false, which skips the three-box comparison and takes the box as it is. Every other check
  stays. Without the option (all actions) a stable box is always required.
- [x] Loop: for a selector locator, an `isTransientLocatorError` error sets `lastReason = transientLocatorReason(error)`
  instead of throwing. The deadline, the reveal and the hover hint stay.
- [x] Page function, in the order below. Move the size/scroll/stability/hit block into an inner
  `async attempt(node, point, withHit)` that returns the bounds or throws the transient reason.
- [x] `recheckHitTarget` unchanged in result. (It and `isStillAt` accept a hidden element when the point is on a label (`viaLabel`): without that the hidden control of a label click reads as replaced.) Add `isStillAt(target, action, options): Promise<boolean>`: one shot, no scroll,
  no wait. It runs on the locator's element, returns identity, `getBoundingClientRect()` and `FRAME_OFFSETS_FN`; true when
  the identity is equal and the mapped point (`position` or centre) is within 1 px of `action.x/y`. Any error → false.
  It shares the identity code with `recheckTail`.

Page function changes:

```js
// Today's pre-check "matches exist but none is displayed" is skipped for checkable.
const { selected } = selectTargets(resolve, 'action', { nth, force: ..., allowHidden: checkable !== null, ambiguous: ... });
// checkable and nothing selected, but resolve('query') is not empty → 'Element is not visible.' (so the reveal still applies)
if (checkable) {
    if (el.localName !== 'input' || !/^(checkbox|radio)$/.test(el.type)) FATAL 'check and uncheck require a checkbox or radio input.';
    if (!checkable.checked && el.type === 'radio') FATAL 'A radio button cannot be unchecked.';
    if (el.checked === checkable.checked) return { alreadyInState: true };
    if (!force && (el.disabled || el.getAttribute('aria-disabled') === 'true')) TRANSIENT 'Element is disabled.';
}
```

`alreadyInState` must be returned before the point mapping in the renderer loop.

**Check: control or label.** One pass of the loop does this:

1. Run `attempt(control, position, true)` (today's checks). Success → press the control. This covers a visible control, an
   `opacity: 0` control that lies on top of its decoration, and `force`.
2. On a transient failure, and not `force`: take the first displayed, nonzero label of `[...control.labels]`, else
   `control.closest('label')`. It covers `display:none`, `visibility:hidden`, zero size, a control moved off screen, a
   control under its label's own content, and a `<label>` that wraps the input.
3. `attempt(label, point, true)`, where `point` is the first of: centre, 10 px from the left edge, 10 px from the right edge,
   at which the hit element is inside the label and no element between the hit and the label (the control excluded) matches
   `a[href],button,input,select,textarea,summary,[role=button],[role=link]`. None →
   `Element does not receive pointer events; covered by <...>.`
4. Label attempt fails → rethrow the **control's** reason. So an overlay over both stays "covered by ..." and nothing is
   clicked, and a hidden control with a hidden label stays "not visible" (hover reveal, then hint).

`position` is relative to the control and validated against its box. When the label is used it is ignored, as today. `nth`
selects the control, never the label. The result's `identity` and `description` are always the control's, so
`recheckHitTarget` compares the control; `viaLabel` lets it find a hidden one.

### 4. New `action-pipeline.ts` (owner of "wait, move, check, act")

```ts
export interface ActStep<T> {
    /** Focus the host before input. */
    focus?: boolean;
    /** Move the trusted pointer to the target first, and fail when the target keeps changing (click, check). */
    pointer?: { modifiers: number };
    act(action: ActionablePoint): Promise<T>;
}

export async function actOn<T>(
    target: IAutomationTarget & ISyntheticInputHost,
    locator: ElementLocator,
    options: ActOptions, // MouseActionOptions & { hitTest?, requireEnabled?, hoverFirst?, reveal?, checkable?, stableWaitMs? }
    step: ActStep<T>,
): Promise<T | undefined>;
```

Order: build the reveal callback (moved from `clickElement`; only when `reveal`) → `resolveActionablePoint` →
`alreadyInState` returns `undefined` with no focus and no input → focus → `pointer` (skipped when `synthetic`; with `force`
one move and no recheck) → `step.act`. The recheck loop is the one in `clickElement` today, with
`waitForTargetFrame` + `recheckHitTarget` in a `try`: a transient error counts as "not matched". `dispatchMouseEvent` errors
are not caught. `PRE_PRESS_RECHECK_ROUNDS` and the error text `Element kept changing before the click: A → B.` stay.
Errors from `act` are never retried: input may already have reached the page.

`locator.ts` keeps: types, the page functions, `resolveActionablePoint`, `recheckHitTarget`, `isStillAt`,
`resolveElementLocator`, selection helpers. No import from `action-pipeline.ts` into it.

### 5. `mouse.ts`

- [x] Keeps `clickElement`, `hoverElement`, `checkElement`, `uncheckElement`, `clickAtCoordinates`. Remove the re-export line
  and the drag code.
- [x] One local helper for press and release, used by `clickElement`, the check step and `clickAtCoordinates`:

```ts
/** false: the press was delivered and the page is gone before the release, so there is nothing left to press. */
async function pressAndRelease(target, input: { cdp, sessionId }, point, options:
    { button, clickCount, modifiers, nativeMenu?, tabId? }): Promise<boolean>
// for count 1..clickCount:
//   menu arm (right button, nativeMenu !== true)
//   mousePressed  { x, y, button, buttons: buttonFlag(button), modifiers, clickCount: count }
//   mouseReleased { x, y, button, buttons: 0, modifiers, clickCount: count }   // isAutomationContextLoss → return false
//   finally: menu release
```

  A failed press still throws. The events do not change. Today `clickElement` omits `buttons` on release and
  `clickAtCoordinates` omits `modifiers` on both; CDP defaults both fields to 0, which is what the helper sends
  (`clickAt` passes `modifiers: 0`; US-2516 adds held modifiers inside `dispatchMouseEvent`, for both alike).
  `clickElement` keeps the lost-click recorder around the helper and skips its assertion on `false`. A board `Input.*` command
  that was sent and lost is not sent again (US-2514), so without this a delivered `clickAt` would report an error.
- [x] `clickElement` = `actOn(..., { reveal: true }, { focus: true, pointer: { modifiers }, act })`; `act` is
  `this.click()` when `synthetic`, else `pressAndRelease` with the recorder. Validate `clickCount` before `actOn`.
- [x] `hoverElement` = `actOn(..., {}, { focus: synthetic, act })`, no `pointer`; `act` is the synthetic events, or today's one
  `mouseMoved` and the forced `:hover`.
- [x] `checkState` = `actOn(..., { checkable: { checked: desired }, reveal: true }, { focus: true, pointer:
  { modifiers } }, act })`; `act` is `this.click()` when `synthetic`, else `pressAndRelease` without the recorder. Then confirm with
  today's `runOnLocator(..., { allowHidden: true })` read, retried every `AUTOMATION_POLL_INTERVAL_MS` while
  `isTransientLocatorError`, up to T. Skip the confirm when `actOn` found the state already set.

`forms.ts` needs no change: `fillForm` and `typeTextInto` keep their calls.

### 6. Drag: new `drag.ts`

- [x] Move `dragElements`, `dragCoordinates`, `isDragOffset`, `validateDragOptions`, `guardNativeDragStart`,
  `dispatchDragPoints`. Imports `dispatchMouseEvent`, `getModifierFlags`, `validatePoint`,
  `clearForcedHoverForLocator` from `pointer-actions.ts`.
- [x] `AutomationSurface.ts`: import drag functions from `drag.ts` and `mouseDown/Move/Up/wheel` from `pointer-actions.ts`.
  `api/window-screen.ts`: the same.

Source re-resolution (locator destination only):

```
from = resolve(source)              // may scroll
to   = resolve(destination)         // may scroll
if !isStillAt(from):                // the second scroll moved the source
    from = resolve(source)          // scrolls back
    to   = resolve(destination)     // 'nearest' when already visible
    if !isStillAt(from): press first
```

Two rounds, no more: after the second the two cannot be in the viewport together. `isStillAt` does not scroll, so a drag
between two visible elements only adds one read and sends the same input events. With `force` nothing scrolls, so it never
reaches the later branches.

Press first: `from = resolve(source)`; intercept on and armed; press at `from`; `holdMs`; two moves of 10 px along y (up
when `from.y >= 20`, else down) so that the drag starts on the source; `to = resolve(destination)` (scrolls with the button
held; same-frame check here); `steps` moves from the nudged point to `to`; take the intercept; `dragEnter/dragOver/drop`;
release. `dispatchDragPoints` takes `to` as a function that is called after the press, so both paths share one body. Keep
the last pointer position for the `finally` release, and when drag data was intercepted but not dropped send
`Input.dispatchDragEvent` `dragCancel` there.

Measured in the dev app (offscreen window): intercept on, press, two nudge moves → `Input.dragIntercepted` arrives;
`scrollIntoView` of a target at y=1500 with the button held; move and `dragEnter/dragOver/drop` at its new point → page log
`dragstart`, `drop card`, `dragend`.

### 7. Element screenshot: `page-state.ts`

- [x] Element branch: keep the cross-origin-frame check; then
  `actOn(target, locator, { ...options, hitTest: false, requireEnabled: false, hoverFirst: false,
  stableWaitMs: SCREENSHOT_STABLE_WAIT_MS }, { act })`. The constant (1000 ms) goes in `src/shared/automation-timeouts.ts`,
  so that a spinner or an endless animation can still be captured, as today. `act` builds
  the clip: `x = action.x - action.width / 2`, `y = action.y - action.height / 2`, plus, when `options.host !== "board"`,
  `cssVisualViewport.pageX/pageY` from `Page.getLayoutMetrics`. A board clip stays relative to the board's viewport, because
  `boardSend` (`cdp-service.ts`) adds the iframe rect itself. Delete the two page queries.
- [x] `takeScreenshot` takes `IAutomationTarget & ISyntheticInputHost` if `actOn` needs it (`AutomationSurface` already
  passes one).
- [x] `catch`: mark the time of element location (`let locating`).

```ts
if (options.returnUndefinedIfUnavailable && /Protocol error|Debugger is not attached|WebContents not found|target closed while handling command/i.test(message)) return undefined;
if (!locating && options.returnUndefinedIfUnavailable && !/fullPage|Screenshot|.../i.test(message)) return undefined;
throw error;
```

  Without this, `Timed out after 5000 ms: Element not found.` matches no word of the second expression and becomes
  `undefined`.
- [x] `ScreenshotOptions` and `IBrowserScreenshotOptions` (`api/types/browser-editor.d.ts`, copied to
  `assets/editor-types/` by the Vite plugin) gain `timeout?: number`.

Side effects: the capture now scrolls the page and scroll containers (also in same-process parent frames), as a click does,
and does not scroll back. It is better for an element outside the viewport: today that is a white image (on a board:
`Board screenshot target is outside the board iframe.`).

### 8. `queries.ts` `waitFor`

- [x] Wrap one poll in `try`. On `isTransientLocatorError`: `satisfied = false`, remember
  `transientLocatorReason(error)`. Other errors throw at once. A successful poll clears the reason.
  A failed poll can never satisfy `detached`, `hidden` or `textGone`.
- [x] Text modes: the page expression returns `null` when `document.body` is missing and `document.readyState === "loading"`;
  `null` is "no answer" with reason `The page is navigating.` A loaded document without a body still reads as "absent".
- [x] Timeout message: today's text, plus ` The last check could not run: <reason>` when the last poll had no answer.

### 9. `NaN` timeout: `src/shared/automation-timeouts.ts`

```ts
export function clampAutomationTimeout(kind: AutomationTimeoutKind, requestedMs: number): number {
    const { defaultMs, minMs, maxMs } = AUTOMATION_TIMEOUTS[kind];
    const requested = Number.isNaN(Number(requestedMs)) ? defaultMs : requestedMs;
    return Math.min(Math.max(minMs, requested), maxMs);
}
```

| Caller | Effect |
|---|---|
| `locator.ts` `resolveActionablePoint` | `NaN` → 5000 ms instead of no deadline |
| `queries.ts` `waitFor` | `NaN` → 10 000 ms instead of no deadline |
| `cdp-waits.ts` `armResponseWait` | `NaN` → 10 000 ms instead of firing at once. The message still prints the requested value (US-2517) |
| `cdp-waits.ts` navigation, `download-capture.ts`, `wait-for-function.ts` | they test `Number.isFinite` first; no change |

Update the comment of the function. Remove the `NaN` bullet from `doc/tasks/backlog.md`.

### 10. Texts and documents

- [x] `scripting/ai-vision/browser-automation-members.ts`: `check`/`uncheck` help (waits; uses the visible label of a hidden
  or covered control), `screenshot` help (waits, scrolls, `timeout`), `drag` help (presses first when both ends cannot be
  visible).
- [x] `assets/guides/agents/browser-automation.md`: the `check()`/`uncheck()` sentence, the drag paragraph, element
  screenshots, `waitFor` while a page re-renders or navigates. Then `npm run guides:check`.
- [x] `doc/architecture/key-files.md`: `action-pipeline.ts`, `drag.ts`.

## Tests

New module `integration-test/tests/browser/automation/actions/actions.test.mjs` (area `browser/automation/actions`), with its
own fixtures `integration-test/fixtures/http/browser/automation/actions-*.html`. Run only it:
`npm run test:ui -- --area browser/automation/actions --with virtual-desktop,git --desktop 2`. `observe` and `popups` are not run.

| Test | Steps | Fails today because | Determinism |
|---|---|---|---|
| drag to a target below the viewport | `actions-drag.html`: draggable source at top 20 px, drop target at 1500 px; page logs `dragstart`/`drop`. `drag("#card","#far")`; expect the drop with the payload | the source moved when the page scrolled; the press hits nothing | fixed layout |
| drag inside a scroll container | 200 px `overflow:auto` box, pointer-drag source at 0, target at 600 px; page logs the `mousedown` and `mouseup` target ids | `mousedown` is not on the source | fixed layout |
| visible drag sends the same events | two visible boxes; log mouse events; expect one `mousedown` on source, 4 moves, `mouseup` on target | guard (passes) | fixed layout |
| `check` waits for a late control | page adds the checkbox 800 ms after a button click; `click`, then `check("#late")` | `Element not found or not visible` at once | timer is inside the 5 s wait |
| styled checkboxes are quick | six: `opacity:0` under a decorated span, `display:none`, 0×0, off screen, under its own label's content, wrapping label. `fillForm`; elapsed < 10 000 ms; all checked | each takes 5 s or fails | no timers |
| label with a link at its centre | hidden control, label with a wide link in the middle; `check`; URL unchanged, checked | the label centre follows the link | fixed layout |
| `clickAt` events are unchanged | page logs `buttons` and modifier keys of `mousedown`/`mouseup`; compare `click` and `clickAt` | guard (passes) | fixed layout |
| overlay blocks check | overlay over control and label; `check(..., {timeout: 500})` fails with `covered by`; overlay counted 0 clicks | today clicks the overlay | no timers |
| already checked / disabled | `check` of a checked box sends no event; disabled box with label: `disabled` error | guard | — |
| `waitFor` and `click` with `role=` under re-render | stable `Save` button; a timer replaces 200 buttons every 5 ms. Five times: `waitFor`, `click`; 5 clicks counted | `No node with given id found` (measured) | many replacements per call; five rounds |
| `waitFor` across navigations | page reloads itself through `?n=30` … `?n=0`; `n=0` adds button `Done` and drops the marker text. `waitFor({selector:"role=button[name=Done]"})`, and `waitFor({textGone: marker})`, then `location.search` is `?n=0` | `Cannot find context with specified id` | 30 navigations per wait |
| element screenshot of a late element below the viewport | element added after 800 ms at top 1500 px, plain green; `screenshot({target})`; decode in the page (`createImageBitmap` + canvas), centre pixel is green. Then on the scrolled page again | `Screenshot element not found`; with an existing element the image is white | fixed colour |
| element screenshot of a moving element | endless `transform` animation; `screenshot({target})` resolves with an image in under 4 s (default timeout) | guard: fails only if the stability wait is strict | the box never rests |
| screenshot timeout is an error | `screenshot({target:"#never", timeout: 300})` rejects with `Timed out after 300 ms`, not `undefined` | the new option | — |
| closed tab fails at once | `addTab`, start `click("#never", {tabId, timeout: 20000})`, `closeTab` after 500 ms; rejects within 5 s | guard (passes; must stay) | long timeout against short bound |
| `NaN` timeout | `ctx.app.script.execute`: `click("#never", {timeout: NaN})` raced against 15 s; result contains `Timed out after 5000 ms` | the loop has no deadline | — |

## Test results

`browser/automation/actions` on the unfixed code: 10 failed for the reasons in the table, 6 passed (the guards, and the
re-render test). The re-render fixture was made heavier (200 buttons every 5 ms); it then failed with
`No node with given id found`. After the change: 16 passed, 0 failed, 0 skipped. `browser/automation/input`: 22 passed.
`npm run typecheck` and `npm run lint` pass.

Rows of the action table checked by a test: click (also events against `clickAt`), hover, drag (below the viewport with
HTML5 data, scroll container, visible pair), check (late, styled, link, overlay, checked, disabled), type / clear,
select, element screenshot (late, moving, missing), `waitFor` selector and `textGone` under re-render and navigation,
closed tab, `NaN`. Checked by reading only: focus, keyboard targets, pointer actions with a locator, `synthetic` check,
radio and type errors, `ambiguous` text of check, `force`, drag by offset, `dragTo`, `dragCancel`, a lost release,
`detached` / `hidden`, the timeout text of `waitFor`, the board screenshot clip (no board test was run).

## Concerns

- **Does a drag between visible elements change?** No: one read (`isStillAt`) is added between resolving and pressing.
- **Can re-resolving loop?** No: two rounds, then press first.
- **Press first and HTML5 drag:** measured to work (section 6). A page that cancels a drag on scroll would still fail; today
  it fails too.
- **Skipping nodes and counts.** A `role=` read (`count`, `allInnerTexts`) during a re-render returns the nodes that still
  exist instead of an error. Removed nodes are already filtered by `isConnected` today.
- **A lost frame session.** US-2514 rejects its pending commands with `Session with given id not found.`, which is "fail
  now" here (section 1). No action waits on it.
- **`detached`/`hidden` on a new, half-parsed document** can be true before the element is parsed. The query answered, so this
  stays.
- **Hover reveal for `check`:** used only when no label is usable, as for click.
- **`modifiers` with a label click** now apply (today dropped).
- **Visible tabs:** input to a hidden webview behaves as today; tests must keep their page active.
- **Probing the dev app:** `pages.openUrlInBrowserTab` adds a tab to the active browser page, which may belong to another
  run. Use `ctx.openBrowser` in tests.
- **Board bridge, translations, describe tables:** no new member, no catalog message, no `window.persephone` change.

## Acceptance criteria

- `actOn` is used by click, hover, check, uncheck and element screenshot; only click and check move and recheck; `mouse.ts` re-exports nothing and holds no drag code.
- A drag whose target needs scrolling presses on the source and drops on the target.
- `check`/`uncheck` wait with the action timeout; a styled checkbox takes about as long as a click.
- `waitFor` and actions with `role=` survive re-renders and navigations; a closed page still fails at once; `ref` behaviour is unchanged.
- Element screenshots wait, scroll and show the element; their errors are thrown.
- A `NaN` timeout uses the default of its kind.
- The new tests pass; `npm run typecheck`, `npm run lint` and `npm run guides:check` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/automation/action-pipeline.ts` | new: `actOn` |
| `src/renderer/automation/drag.ts` | new: drag code, re-resolution, press first |
| `src/renderer/automation/mouse.ts` | click, hover, check on `actOn`; shared press/release with `clickAt`; no drag, no re-export |
| `src/renderer/automation/locator.ts` | transient retry, checkable/label choice, `requireEnabled`, `isStillAt` |
| `src/renderer/automation/context-loss.ts` | `isTransientLocatorError`, `isLostNodeError`, `transientLocatorReason` |
| `src/renderer/automation/selector-execution.ts` | skip lost nodes |
| `src/renderer/automation/queries.ts` | `waitFor` retry, body check, message |
| `src/renderer/automation/page-state.ts` | element screenshot wait, scroll offset, catch rule |
| `src/renderer/automation/AutomationSurface.ts`, `src/renderer/api/window-screen.ts` | imports |
| `src/shared/automation-timeouts.ts` | `NaN` → default; `SCREENSHOT_STABLE_WAIT_MS` |
| `src/renderer/api/types/browser-editor.d.ts`, `assets/editor-types/browser-editor.d.ts` | screenshot `timeout` |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | help texts |
| `assets/guides/agents/browser-automation.md` | behaviour texts |
| `doc/architecture/key-files.md`, `doc/tasks/backlog.md` | index rows; remove the bullet |
| `integration-test/tests/browser/automation/actions/actions.test.mjs`, `integration-test/fixtures/http/browser/automation/actions-*.html` | new |

## Files that need no change

`pointer-actions.ts`, `input.ts`, `input-route-state.ts`, `keyboard.ts` (US-2516); `snapshot.ts`, `ref.ts`, `CdpSession.ts`
(US-2514); `forms.ts`, `focus.ts`, `hover-pseudo-state.ts`, `lost-click.ts`, `locator-reads.ts`, `wait-for-function.ts`,
`navigation.ts`, `page-scripts.ts`, `AppTargetModel.ts`, `BoardTargetModel.ts`, `BrowserTargetModel.ts`,
`BrowserEditorFacade.ts`, `scripting/api-wrapper/browser/*`, `src/main/*`.
