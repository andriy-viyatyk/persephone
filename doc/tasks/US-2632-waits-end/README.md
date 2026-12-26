# US-2632: Waits end when they should

Epic: [EPIC-284](../../epics/EPIC-284.md). Findings AUT2-B3 and AUT2-B6
([06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md)), and the backlog row
"`waitForNavigation` results" in [backlog.md](../backlog.md).

## Goal

`waitForNavigation` follows a page that is still loading when it has a loaded iframe. A response wait and a navigation
wait end at their own timeout while a page or frame answers nothing.

## Background

All main-process code is `src/main/cdp/cdp-waits.ts` (owner of every rule below). Callers:
`cdp-service.ts` (`armNavigationWait`, `armResponseWait`), `cdp-lifecycle.ts` (`clearKey`, `onTargetDetached`),
`src/renderer/automation/navigation.ts` (always calls `arm…`, then `await…`; this does not change).

### Reproduced on the unfixed code (2026-12-25, tests already written)

| Test (`url-waits.test.mjs`) | Unfixed result |
|---|---|
| waitForNavigation follows a loading page with a loaded iframe | fails: "Timed out waiting for navigation after 8000 ms" |
| waitForNavigation does not count a page that had loaded | passes (guard test) |
| a response wait keeps its timeout while a frame is blocked | fails: 7495 ms for a 1000 ms timeout |
| a response wait sees the page while a frame is blocked | fails: answers after 7494 ms |
| a navigation wait keeps its timeout while the page is blocked | fails: 8620 ms for a 1000 ms timeout |
| a navigation result keeps the #fragment | fails: the URL has no `#section` |

### Cause of B3

`armNavigationWait`, `kind: "navigation"`: `mainFrameId` is unknown when `Page.setLifecycleEventsEnabled` replays the
events of every frame. The `load` of a same-process iframe sets `loaded = true`. The last line of the arm block then
reads "the document has loaded" and sets `committed = false`. The main frame's later `load` cannot finish a wait that is
not committed. `kind: "url"` reads the frame tree first and is correct.

A second, smaller fault in the same line: `committed = …` overwrites a commit that `Page.frameNavigated` reported
between the two `getFrameTree` calls. For an action wait (`adoptInProgress` false) this is right (the commit came
before the trigger). For `waitForNavigation` (`adoptInProgress` true) a navigation that commits and loads while the
wait is armed is lost.

### Cause of B6 (confirmed by measurement)

`Target.getTargets` and `Target.attachToTarget` answer for a busy frame (a snapshot with a fresh busy frame took
1529 ms, its own 1.5 s limit). `Network.enable` gets no answer until the frame is free (an arm with a 500 ms timeout
took 5969 ms). `armResponseWait` awaits it for each frame, one after another. The timer rejects the stored promise, but
the arm call does not return.

`armNavigationWait` has the same fault for the main frame: its timer starts only after `Page.getFrameTree` and
`setLifecycleEventsEnabled` answer.

### Small items (from reading the code)

- A response wait is added to `responseWaits` only after arming: `clearKey` / `onTargetDetached` cannot cancel it
  before.
- `clearKey` / `onTargetDetached` delete the map entry, so a wait cancelled while armed answers "token is missing or
  expired" instead of its reason.
- `cdp-request-routes.ts` `addRoute`: the record is stored before `Fetch.enable`; when that fails, `route()` throws and
  the route stays registered.

### Every command a wait waits for: what bounds it

| Path | Commands | Bounded by |
|---|---|---|
| `armResponseWait` | `resolveBoardSession` (boards) | nothing; `Target.*` only, answered by the browser process |
| `armResponseWait` | `Network.enable` root session, collector | **this task:** the wait's timer |
| `armResponseWait` | `ownedFrames` (`Target.*`) | **this task:** the wait's timer |
| `armResponseWait` | `Network.enable` per frame | **this task:** `FRAME_ANSWER_LIMIT_MS`, all frames at once |
| response event `getResponseBody` | `Network.getResponseBody` | the wait's timer |
| `armNavigationWait` | restore (init scripts, routes), `Network.enable`, `Page.enable`, `getFrameTree`, lifecycle | **this task:** the wait's timer |
| `armRecoveryWait` | none | the wait's timer (set before any event) |
| `await…Wait` | none | the wait's timer |
| `waitForDownload` | none in main (`PendingRequests` in `download-capture.ts`) | its own timer, set first |
| `takeDragIntercept` | none | `waitMs`, at most 5 s |

For the backlog (other code, not changed here; each ends only at the bridge timeout when a frame or page is blocked):

- `waitFor` / `waitForSelector` / `waitFor({ text })` (`renderer/automation/queries.ts`) and the actionability retry
  (`locator.ts`): the deadline is checked between polls, and one `cdp.send` has no limit. (`waitForFunction` has a host
  timer and is correct.)
- `pageEventsForSender` (`cdp-page-events.ts`: `automationBegin`, `dialogs`, `handleDialog`, `setDialogPolicy`,
  `armDragIntercept`): `Page.enable` / `Runtime.enable` on a session that has not had them.
- `AutomationSurface` readiness (`ensureReady` → `webview.waitForLoaded`) runs before a wait's clock.

## Implementation plan

### 1. `src/shared/automation-timeouts.ts`

```ts
/** A frame that has not answered after this long is left out. A frame whose renderer is blocked (a long script, an
 *  open board dialog) answers nothing until it is free. */
export const FRAME_ANSWER_LIMIT_MS = 1_500;
```

`src/renderer/automation/snapshot.ts`: delete `IFRAME_AX_TREE_TIMEOUT_MS` and use `FRAME_ANSWER_LIMIT_MS` in
`getIframeAXTree` (keep a short comment at the function).

### 2. `cdp-waits.ts`: one helper for a pending wait

The three arm functions repeat token, promise, `settled` and timer. Replace them by one local helper:

```ts
function createWait<T>(timeoutMs: number, timeoutError: () => Error): {
    token: string; promise: Promise<T>; readonly ended: boolean;
    finish(error?: Error, result?: T): void;      // the first call wins; clears the timer, runs the cleanups
    onEnd(cleanup: () => void): void;             // runs at once when the wait has already ended
}
```

- The timer starts inside `createWait`. `promise.catch(() => undefined)` stays.
- `DisposableStore` is not used: its `add` throws after dispose, and a late arm step must register safely.
- A second helper does the arm race, for both CDP waits:

```ts
/** Arming is part of the wait: it returns when armed, or when the wait has ended without it. */
async function armWithin(wait, wc: WebContents, arm: () => Promise<void>, cancelled: () => Error): Promise<void> {
    try {
        await Promise.race([arm(), wait.promise.then(() => undefined, () => undefined)]);
    } catch (error: unknown) {
        if (wc.isDestroyed()) wait.finish(cancelled());
        if (!wait.ended) throw error;
    }
}
```

When it returns, the caller returns the token; `await…Wait` then gives the result or the reason. The arm function goes
on in the background after the wait has ended: it checks `wait.ended` after each await and returns, and registers every
subscription through `wait.onEnd`, so nothing is left subscribed. A later rejection of `arm()` is already handled by
`Promise.race`.

### 3. `clearKey` and `onTargetDetached`

Call `wait.cancel()` and keep the map entry; delete `navigationWaits.delete(token)` / `responseWaits.delete(token)`
from both functions. `awaitNavigationWait` / `awaitResponseWait` delete it, as today. `cancel` on an ended wait does
nothing. The renderer awaits every token that `arm…` returned.

### 4. `armResponseWait`

1. Validation, route, `resolveBoardSession` stay.
2. `createWait` (timer), subscribe events, the board registration listener, then `responseWaits.set(token, …)`, all
   before the first await of the arm step.
3. Arm step: `cdp.children.onEnded`, root `Network.enable` and the collector as today, `ownedFrames`, then all frames at
   once:

```ts
await Promise.all(frames.map(({ sessionId }) => answeredWithin(FRAME_ANSWER_LIMIT_MS,
    cdp.enableDomain("Network", sessionId).then(() => {
        if (wait.ended) return;
        sessions.add(sessionId);                    // a frame that answers late still joins
        if (isBrowserTab) getNetworkCollector(key)?.sessions.add(sessionId);
    }, () => undefined))));
```

`answeredWithin(ms, promise)` is a small local helper (`Promise.race` with a cleared timer).

4. On an arm error: `finish("Response wait was cancelled.")`, delete the token, rethrow (as today, through `armWithin`).

The root session (a board's own frame, or the main frame) cannot be skipped. When it is blocked, the arm call returns at
the wait's timeout with the timeout error.

### 5. `armNavigationWait`

1. `createWait` with `navigationTimeoutError(kind, timeout)` right after the crash check, `onWebContentsGone` through
   `onEnd`, `navigationWaits.set`. Delete the later `timer.id = setTimeout(…)`.
2. Arm step: `restoreBrowserTestTargetState`, `target.attach`, `ensureNetworkCollector`, subscribe, then the CDP calls.
3. `maybeFinish` returns at once when `wait.ended` (else it can start an idle timer that nothing clears).
4. Frame tree first, for both kinds:

```ts
// before
if (kind === "url") {
    const before = …getFrameTree;
    if (!committed && frame) { mainFrameId = frame.id; documentFromBeforeArm = true; }
}
// after: knowing the main frame first keeps the replayed events of child frames out
const before = …getFrameTree;
if (frame) { mainFrameId = frame.id; if (kind === "url" && !committed) documentFromBeforeArm = true; }
```

`documentFromBeforeArm` stays false for `kind: "navigation"` (true would change `pushState` and `networkidle`).

5. Keep a commit that was seen while arming, for `waitForNavigation` only. Add `let newDocument = false;`, set it in the
   `Page.frameNavigated` branch only (not `navigatedWithinDocument`):

```ts
const adopt = kind === "navigation" && request.adoptInProgress === true;
committed = adopt && (newDocument || (wc.isLoading() && !loaded));
navigationStarted = committed;
```

After the tree (end of the arm step): the existing `url` match block; and `else if (adopt && newDocument) maybeFinish();`
(its events may all have arrived already).

6. `frameUrl` always appends `urlFragment` (drop the `kind === "url" &&`), so a navigation result keeps the `#fragment`,
   as the recovery wait (`did-navigate`) already does. `startsWith("chrome-error://" | "about:")` is not affected.

7. Arm error: `finish("Could not arm navigation wait: …")`, delete the token, rethrow.

### 6. `cdp-request-routes.ts` `addRoute`

Wrap `activateTarget` + `refreshPatterns` in `try`; on error set `record.cancelled = true`, remove the record from
`routesByKey` (delete the key when empty) and rethrow.

### 7. Guides

- `assets/guides/agents/browser-automation.md`, `waitForResponse` paragraph, after "later ones are not.": "A frame that
  answers nothing (a long script, an open board dialog) does not hold the wait back: after 1.5 s the wait goes on
  without it, and the frame joins when it answers."
- `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts`, help of the URL-open member: "waitForNavigation() can
  return at once because the old document is already complete" is wrong (a loaded page is not counted). Replace with:
  "waitForNavigation() counts only a load that has not finished, so it can time out when the new document loaded before
  the call."
- No other sentence changes. No `.d.ts` change. No new English message.
- `doc/tasks/backlog.md`: delete the "`waitForNavigation` results" row; add the three rows of "For the backlog" above as
  one entry.

## Concerns and decisions

| Concern | Decision |
|---|---|
| Events between the first frame tree and lifecycle enable | A commit: kept for `waitForNavigation` (step 5), dropped for action waits, as today. A server redirect is one commit; a client redirect is two, and the first that loads wins, as today. |
| Process swap changes the main frame id | `frameNavigated` of the main frame sets `mainFrameId` again. The second tree already fixed the id before a trigger today, so nothing new depends on it. |
| Error page | `chrome-error://` never finishes; a failed document request rejects. Unchanged. |
| `about:blank` | Finishes on commit plus any event, unchanged. |
| Adopted `domcontentloaded` waits for the next event of the page, although the DOM is ready | Unchanged (same with no iframe: the probe waited until the image ended). Resolving at once would be earlier than today. |
| Adopted `networkidle` does not see requests sent before the arm | Unchanged, older. In the probe it still waited for the held image. |
| A wait that ends before the frames are enabled | The renderer then runs its trigger after the timeout, as it does today for a slow arm. |
| Tab closed while arming | A rejected CDP command and the cancel can come in either order; `armWithin` turns a destroyed page into "… wait was cancelled.". |

## Edge cases

| Case | Result |
|---|---|
| Page loaded before the call, with or without iframes | timeout, as today |
| Page still loading, iframe loaded | waits for the page, succeeds |
| Page loaded, a later iframe still loading | timeout, as today (main `loaded` is true) |
| Navigation commits and loads while `waitForNavigation` arms | succeeds (was a timeout) |
| Main page blocked, navigation or response wait | timeout error at the wait's timeout |
| One child frame blocked | response wait armed after 1.5 s (or at its own shorter timeout) without it; joins later |
| Two waits on the same blocked frame | share the pending `Network.enable`; each has its own limit |
| Frame removed while its enable is pending | the command rejects (`SessionLostError`), ignored |
| `route()` when `Fetch.enable` fails | throws, no route stays |

## Tests

Already written, in `integration-test/tests/browser/automation/url-waits/url-waits.test.mjs` (names start with
`waits end: `; steps are in the file; unfixed results in the table above). The server gained `/busy-top` and
`/busy-child` (a `localhost` iframe that runs a synchronous loop on a message).

Run after the fix: `npm run test:ui -- --area browser/automation/url-waits --test "waits end"` (6 tests, 0 skipped).
The `networkidle` assertion of the first test was added after the unfixed run (that run stopped at `load`).
The four older tests of the file cover `waitForURL`, whose arm order changes: run them once by name.
No existing test becomes wrong.

No test for: cancel while armed (on the unfixed code a closed tab answered "target closed while handling command", so
the order is not fixed), a commit inside the arm window (timing), a failing `Fetch.enable` (cannot be provoked). Check
those by review.

## Implementation notes

**Before** (unfixed code, 2026-12-25): see the table in "Reproduced on the unfixed code": five tests failed for the
reason given there, one guard passed.

**After:** `--test "waits end"`: 6 passed, 0 failed, 0 skipped. The four older tests, run one by one: each passed, 0
skipped.

**Added to the plan: adopted `networkidle`.** The first run after the planned change failed: the adopted `networkidle`
wait ended while the image was still held (the assertion that was added after the unfixed run). The image request was
sent before the arm, so `inFlight` was empty, and a later event of the page started the 500 ms idle timer. The row
"Adopted `networkidle` does not see requests sent before the arm" in "Concerns and decisions" is therefore replaced:
for a load that was in progress at the arm (`adoptedLoad`), `networkidle` waits for `load` and for Chromium's
`networkIdle` lifecycle event, as `waitForURL` does for the document that was there at the arm. A document that commits
during or after the arm resets the flag.

**Guide sentence shortened.** `agents/browser-automation.md` is at the 20000 character limit of `guides:check`, so the
sentence of section 7 is now "A blocked frame is awaited 1.5 s at most and joins later.", with a shorter next sentence.

**Late arm steps.** Checked by review and by a one-off script (not in the repository). It bundled `cdp-waits.ts` with
Electron and the main services stubbed, held one await of the arm step, ended the wait (by timeout, and by
`clearKey`), then let the held step resolve or reject. Held steps: restore, collector, `Page.enable`, `Network.enable`,
both frame trees and lifecycle enable for a navigation wait; root `Network.enable`, collector, `ownedFrames` and a
frame's `Network.enable` for a response wait. In all 44 cases nothing was left: no event subscription, no
contents-gone or session-end listener, no timer (so no idle timer), no frame added to the collector, no map entry after
`await…Wait`, and no unhandled rejection. In the code this follows from three rules: each await of the arm step is
followed by a `wait.ended` check, each subscription goes through `wait.onEnd`, and `Promise.race` in `armWithin` handles
a late rejection.

**Not tested by a UI test** (as planned): a commit inside the arm window, a failing `Fetch.enable`. Checked by review.

## Acceptance criteria

- [x] The six `waits end:` tests pass; the four older `url-waits` tests pass.
- [x] No wait succeeds for a page that had loaded before the call.
- [x] No arm call lasts longer than its wait's timeout.
- [x] `clearKey` and `onTargetDetached` cancel without deleting; response waits are registered before arming.
- [ ] `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/main/cdp/cdp-waits.ts` | helpers, arm order, clock first, frame limit, cancel, fragment |
| `src/main/cdp/cdp-request-routes.ts` | remove the record when `addRoute` fails |
| `src/shared/automation-timeouts.ts` | `FRAME_ANSWER_LIMIT_MS` |
| `src/renderer/automation/snapshot.ts` | use `FRAME_ANSWER_LIMIT_MS` |
| `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` | one help sentence |
| `assets/guides/agents/browser-automation.md` | one sentence |
| `doc/tasks/backlog.md` | remove one row, add one |
| `integration-test/tests/browser/automation/url-waits/url-waits.test.mjs` | tests (written) |

## Files that need no change

`cdp-service.ts`, `cdp-lifecycle.ts`, `cdp-child-sessions.ts` (attach is answered for a busy frame), `CdpTarget.ts`,
`cdp-network-collector.ts`, `cdp-page-test-features.ts`, `download-capture.ts`, `renderer/automation/navigation.ts`,
`page-events.ts`, `AutomationSurface.ts`, `CdpSession.ts`.
