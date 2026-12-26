# US-2658: A navigation wait follows its own navigation

**Epic:** [EPIC-289](../../epics/EPIC-289.md). **Findings:** B2, B3, B6.9 of the
[ai-vision review](../../reviews/ai-vision-review-2026-12-26.md). **Status:** Done, reviewed with the epic.

## Goal

`navigateAndWait`, `back`, `forward` and `reload` answer with the navigation that the call started (or its redirects), or with a clear error
at once. `waitUntil: "networkidle"` ends on a page with a cross-site iframe. A hash change during a load keeps the status and does not end the
wait early.

## Background

### Today

- `waitForNavigationEvents` (`src/renderer/automation/navigation.ts`) arms a wait in main (`armNavigationWait`,
  `src/main/cdp/cdp-waits.ts`), then runs the trigger in the renderer (`webview.loadURL` / `reload` / `goBack`), then awaits the result.
- The wait accepts any main-frame commit after it subscribed. It does not know which navigation is its own.
- While a main-frame navigation waits for its response, Chromium holds CDP commands to the page. `Page.getFrameTree` in the arm step
  answered after 1.7 to 2.4 s, when the old load committed. So the arm step of the next call sees the **old** commit and can finish the wait
  before the trigger runs.
- `navigateAndWait` chooses `reload()` or `navigate(url)` when the call starts, from the committed URL, and runs it after the arm step.
- `waitForURL` (`kind: "url"`) and `waitForNavigation` (`adoptInProgress`) start no navigation.

`cdp-waits.ts` has 479 lines and two jobs (response wait, navigation wait).

### Reproduction (dev app, 2026-12-26, loopback server, background incognito page)

| # | Step | Result |
|---|------|--------|
| R1 | `navigateAndWait(slow 4 s, {timeout: 500})`, then `navigateAndWait("/two")` | 8 of 8: `{url: slow, status: null}` after 3.5 s; the tab ends on `/two` |
| R2 | The tab shows `/two?x`; a slow load times out; `navigateAndWait("/two?x")` | 3 of 3: returns the slow page **and the tab stays on it**; the server got the slow URL twice. The review's "1 of 6" |
| R3 | A slow load times out; `navigateAndWait` to the same slow URL | returns `status: null`; one request only (no new load: `loadReady` skips the URL that now is shown) |
| R4 | The old page calls `history.pushState` while the call's page is still pending | returns `{url: <old page's pushed URL>, status: null}` after 1.1 s |
| R5 | Page sets `location.hash` during load, image held 800 ms | returns after 35 ms with `status: null`; `load` fired at 838 ms. **The wait also ends early**, not only the status is lost. The same for `pushState` |
| R6 | `networkidle`, page with a cross-site iframe (`127.0.0.1` / `localhost`) | time out. Same-origin and same-site (other port) iframe: pass |
| R7 | `networkidle`, page calls `fetch()` of a `no-store` response and never reads the body | time out |
| R8 | 204 answer; attachment | immediate error `net::ERR_ABORTED` (**not** a timeout) |
| R9 | `navigateAndWait("http://[bad")` | full timeout |

### Recorded event order (root session)

| Case | Events |
|------|--------|
| Normal load, reload, history | `Page.frameStartedNavigating {loaderId L, navigationType differentDocument / reload / historyDifferentDocument}` → `Network.requestWillBeSent {requestId L}` → `responseReceived` → `Page.frameNavigated {loaderId L}` → `loadingFinished L` → `lifecycleEvent {loaderId L, DOMContentLoaded, load}` → `networkIdle` 500 ms later |
| Server redirect | the same `loaderId` / `requestId` for both requests |
| Client redirect (script, meta) | `Page.frameRequestedNavigation {reason, currentTab, url}` → `frameStartedNavigating {new loaderId}`. Navigations started by the host (`loadURL`, `reload`, `goBack`) have **no** `frameRequestedNavigation` |
| Hash / history to a same-document entry | `frameStartedNavigating {sameDocument or historySameDocument}` → `navigatedWithinDocument`; no `frameNavigated` |
| `pushState` | `navigatedWithinDocument` only |
| `about:blank`, `data:` | as a normal load (`about:blank` has no request) |
| Failing host | `loadingFailed L net::ERR_CONNECTION_REFUSED` → `frameNavigated chrome-error {loaderId L}` |
| 204 | `responseReceived L 204` → `loadingFailed L ERR_ABORTED canceled` |
| Download | `responseReceived L 200` → `loadingFailed L canceled` → `Page.downloadWillBegin` 2 ms later |
| Cancelled by another load, `stop()`, or a script of the old page | `loadingFailed L ERR_ABORTED canceled` at once, before the `frameStartedNavigating` of the replacing navigation |
| Back-forward cache | off in the webview: `back` requests the document again and script state is gone |
| Invalid URL | no CDP event at all; only `webContents` `did-fail-load` with `-300` |

`wc.stop()` cancels a pending load and the held commands answer in 2 ms. It cannot cancel a load whose response has already arrived (3 of 8
tries 1 to 8 ms before the response committed the slow page). `wc.isWaitingForResponse()` is true exactly while a main-frame navigation is
pending (also over a document that still loads, also a renderer-started one), and false while a committed document loads.

### Cause of B3 (proven)

A cross-site iframe starts its document request in the root session (`requestWillBeSent`, `frameId` of the iframe), gets
`responseReceived` there, then `Page.frameDetached {reason: "swap"}` moves the frame to its own process. `loadingFinished` for that request is
**not** sent to the root session: with no child session attached it is sent nowhere; with `Target.setAutoAttach` it arrived on the child
session. So the id stays in `inFlight` for ever. Everything else inside the cross-site frame is reported to the child session only, and the
handler ignores events with a `sessionId`.

| Other case tried | Result |
|------------------|--------|
| Frame removed before its response; same-site frame removed while it fetches | `loadingFailed canceled` arrives: fine today |
| Cross-site frame removed after the swap | stuck (same cause) |
| Nested cross-site frames | only the first level is in the root session: stuck |
| Cross-site frame navigated again, by itself or by its parent | no new request in the root session |
| Child session ends | no effect: its requests are never counted |
| Cross-site frame that polls | stuck for the document request only |
| WebSocket, EventSource | not counted |
| `keepalive` / `sendBeacon` with the body read, prefetch, preload, service worker | finish normally |
| Response with `Content-Length` and `no-store` that the page never reads (also gzip) | `responseReceived`, `dataReceived` with all bytes, **no** `loadingFinished` (R7) |
| The same, chunked | never finishes; nothing tells that it is complete |
| Cross-site frame with a slow document | the parent's `load` fires after the frame's response |

## Implementation plan

### 1. Split `cdp-waits.ts` (move only, no behavior change)

- [x] `src/main/cdp/cdp-pending-wait.ts` (new): `PendingWait`, `createWait`, `armWithin`. Both waits import it.
- [x] `src/main/cdp/cdp-navigation-wait.ts` (new): `NavigationWaitRequest`, `navigationWaits`, `armNavigationWait`, `armRecoveryWait`,
  `navigationTimeoutError`, `awaitNavigationWait`, its `clearKey` and `onTargetDetached`. Job: arm, attach, registry.
- [x] `src/main/cdp/cdp-navigation-tracker.ts` (new): `NavigationTracker`, the event handler of today's `eventHandler` / `maybeFinish`.
  Job: which document is the result and when it is ready. No Electron calls; it gets the events and a `finish` / `fail` callback.
- [x] `src/main/cdp/cdp-in-flight-requests.ts` (new): `InFlightRequests`. Job: what `networkidle` still waits for.
- [x] `src/main/cdp/cdp-waits.ts` keeps the response wait only (`answeredWithin`, `armResponseWait`, `awaitResponseWait`).
- [x] `src/main/cdp/cdp-service.ts`: navigation members call `cdp-navigation-wait`. `src/main/cdp/cdp-lifecycle.ts`: call `clearKey` and
  `onTargetDetached` of both modules.

### 2. Drop the pending load before arming (B2)

In `armNavigationWait`, after the crashed-page branch and before `createWait`:

```ts
// waitForNavigation and waitForURL watch what the page does; the other callers start a navigation after this returns.
const startsNavigation = kind === "navigation" && request.adoptInProgress !== true;
// A load that waits for its response holds every command to the page until it commits, and would be taken for ours.
if (startsNavigation && wc.isWaitingForResponse()) wc.stop();
```

Call `tracker.armed()` as the last step of `arm` (after the second `Page.getFrameTree`). The IPC reply is what lets the trigger run, so every
navigation of the trigger starts after `armed()`.

### 3. Own navigation by `loaderId` (B2)

Owner: `NavigationTracker`. Only when `startsNavigation`:

- [x] `Page.frameRequestedNavigation` (main frame, `disposition: "currentTab"`): remember `announcedUrl`. The page started it.
- [x] `Page.frameStartedNavigating` (main frame): if `armed` and no `ownLoaderId` yet: when `url === announcedUrl`, clear `announcedUrl` and
  skip; else `ownLoaderId = loaderId`, `ownSameDocument = /sameDocument/i.test(navigationType)`.
- [x] Until our navigation committed:
  - `Page.frameNavigated`: accept only `frame.loaderId === ownLoaderId` (an older load that commits late is ignored).
  - `Page.navigatedWithinDocument`: accept only when `ownSameDocument` (this commits it).
  - `Page.lifecycleEvent`, `Page.loadEventFired`, `Page.frameStartedLoading`: ignore.
  - `Network.loadingFailed`: ends the wait only for `requestId === ownLoaderId`.
- [x] After our commit everything is as today: a redirect that the page starts is followed, and `documentRequestId` is the latest main
  document request.
- [x] `waitForNavigation` / `waitForURL` pass `startsNavigation: false` and run none of the rules above.

### 4. Cancelled, 204, download (B2)

`Network.loadingFailed` of the watched document request, `canceled === true`:

| Condition | Error |
|-----------|-------|
| its response status is 204 or 205 | `Navigation loaded no new page: the server answered 204. The page did not change.` (with the real status) |
| it had another response | wait `DOWNLOAD_NOTICE_MS` for `Page.downloadWillBegin` (main frame): then `Navigation started a download, so no new page loaded. To capture the file, call waitForDownload before the navigation.`; on the timer: the line below |
| no response | `Navigation was cancelled before the page finished loading: it was stopped, or another navigation replaced it.` |

Not cancelled: `Main-frame navigation failed: <errorText>`, as today.

The table holds while the wait has no document yet, and for the request of the committed document itself (its `loaderId`; a stop in the
middle of its body). Once the wait has its document, a **cancelled** request of a later main-frame navigation (the loaded page starts a
download, gets a 204 or stops it) does not fail the wait, for every kind of wait: it is only no longer in flight.

Chromium fires **no `load`** for the committed document after such a cancelled navigation, neither over CDP nor in the page (and no
`DOMContentLoaded` when the navigation started during parsing), although `readyState` becomes `complete` (probed in a test instance:
download and 204, before and after `DOMContentLoaded`). It does send `Page.frameStoppedLoading` of the main frame when the subresources
are done, so after a cancelled later navigation the tracker takes that event as the load of the document. The new document request has
already cleared the in-flight set, so `networkidle` then counts later requests only, not those that the page started before that
navigation. A page that calls `window.stop()` while it loads cancels no document request and behaves as before (no `load`, time out).

- [x] `DOWNLOAD_NOTICE_MS = 500` in `src/shared/automation-timeouts.ts`. The wait's `onEnd` clears the timer.
- [x] Invalid URL (R9), own navigation only: in `cdp-navigation-wait.ts` listen to `wc.on("did-fail-load")`; `isMainFrame` and
  `errorCode === -300` fails with `Main-frame navigation failed: net::ERR_INVALID_URL`; remove the listener in `onEnd`.

### 5. Choose reload or navigate at trigger time (R2, R3)

`src/renderer/automation/navigation.ts`, `navigateAndWait`:

```ts
// before
const current = target.activeTab?.url;
const trigger = current !== undefined && current === url ? () => target.reload() : () => target.navigate(url);
// after: the arm step drops a pending load, so what the tab shows is read when the trigger runs
const trigger = () => target.activeTab?.url === url ? target.reload() : target.navigate(url);
```

### 6. Same-document change (B6.9, R5)

In the tracker:

```ts
// before
committed = true; navigationStarted = true;
responseStatus = null;
if (!documentFromBeforeArm) { domContentLoaded = true; loaded = true; }
// after: the document and its status stay; only a wait that saw no new document may call it loaded
committed = true; navigationStarted = true;
if (!documentFromBeforeArm && !newDocument) { domContentLoaded = true; loaded = true; }
```

Found in the review: a load that `waitForNavigation` takes over at arm time (`adoptedLoad`) is also still loading, so a
hash change does not mark it loaded either (`!this.adoptedLoad` in the same condition; test "a hash change during a
load that waitForNavigation took over does not end it", failed before the fix).

Status belongs to the committed document: keep `Map<requestId, status>` from `Network.responseReceived` of main `Document` requests and set
`status = map.get(frame.loaderId) ?? null` at `Page.frameNavigated`. A wait whose navigation is only a same-document change commits no
document, so `status` stays `null` (as today).

As implemented, the status of a new document request no longer clears the status of the shown document.

### 7. `networkidle` (B3, R6, R7)

`InFlightRequests` (root session events only; `persistentRequests` of today is written and never read, so drop it):

```ts
interface Request { frameId?: string; received: number; expected?: number }
started(raw)      // requestWillBeSent: a main Document request clears the set first (as today); WebSocket / EventSource are not added
responded(raw)    // responseReceived: expected = Content-Length header (any letter case), when it is a number
received(raw)     // dataReceived: received += encodedDataLength; delete when expected !== undefined && received >= expected
ended(requestId)  // loadingFinished / loadingFailed
frameGone(frameId) // Page.frameDetached (swap or remove) of a child frame: delete its requests
get idle()
```

The tracker calls `maybeFinish()` after `received` (only when it removed a request), `ended` and `frameGone`, and clears the
idle timer on a counted `started` and on a commit. Two details differ from the first plan: a `WebSocket` / `EventSource` request no
longer clears the idle timer (nothing started it again), and the data of an `EventSource` does not restart it.

`networkidle` also needs the document's `load` for a new navigation:

```ts
// before
if ((documentFromBeforeArm || adoptedLoad) && !(loaded && networkWasIdle)) return;
// after
if (!loaded && !currentUrl.startsWith("about:")) return;
if ((documentFromBeforeArm || adoptedLoad) && !networkWasIdle) return;
```

The `load` of a page waits for the load of its cross-site frames, so the wait cannot end while such a frame still loads.

Traffic inside a cross-site frame **does not count**. Counting it needs `Target.setAutoAttach` with the debugger waiting on every new frame
and `Network.enable` before it runs, which changes `ChildSessions` and can pause frames. `load` already covers the frame's first load.

### 8. Text

- [x] `assets/guides/agents/browser-waits.md`, "Waits and dialogs": the call that navigates drops a load that still waits for its response and
  answers for its own navigation; cancelled, 204 and download reject; `status` stays after a hash change during load; `networkidle` waits for
  `load`, then 500 ms without a request of the page and its same-process frames; requests inside cross-site frames do not count.
- [x] `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`, the "Navigation:" paragraph of the help: `networkidle`
  as above, and "a cancelled load, a 204 or a download rejects". Follow
  [ai-vision-descriptors.md](../../standards/ai-vision-descriptors.md).
- [x] `doc/architecture/browser/automation.md` (paragraph "Navigation waiters…"): the three owners, the stop, the `loaderId` rule.
- [x] `doc/architecture/key-files/automation-mcp.md`: replace the `cdp-waits.ts` row with rows for the four new files and `cdp-waits.ts`.
- [x] `src/shared/automation-timeouts.ts`: the comment of the `navigation` row names `cdp/cdp-navigation-wait.ts`.
- [x] `assets/guides/whats-new.md`, 5.0.27: one line.

### Helpers reused

`createWait` / `armWithin` (moved), `ensureNetworkCollector`, `restoreBrowserTestTargetState`, `onWebContentsGone`, `compileWirePattern`,
`clampAutomationTimeout`, `NETWORK_IDLE_QUIET_MS`, `errMessage`, `isRecord`. No new IPC channel and no change of the request shape.

## UI tests

All in `integration-test/tests/browser/automation/url-waits/url-waits.test.mjs`, with its `withServer`, `track`, `openHeld`, `release`.
`integration-test/lib/http-fixtures.mjs` already has `/delay`, `/status` (204), `/download` and `/redirect`; the module's own server is used
instead because these tests need a **held document** and `localhost` frames.

Routes to add to `withServer` (`release()` also answers the held documents; the server counts requests per path):

| Route | Serves |
|-------|--------|
| `/held-doc` | HTML held until `release()` |
| `/two`, `/redirect` (302 to `/two`), `/client-redirect` (script `location.href="/two"` + `/held.png`) | |
| `/nocontent` (204), `/attach` (`Content-Disposition: attachment`) | the test instance saves downloads without a dialog |
| `/hash-load` | `location.hash = "x"` in a script, then `<img src="/held.png">` |
| `/cross` | iframe `http://localhost:<port>/child` |
| `/cross-removed` | that iframe, removed by a timer after 500 ms |
| `/cross-held` | iframe `http://localhost:<port>/held-doc` |
| `/download-load`, `/nocontent-load` | script `location.href="/attach"` (or `"/nocontent"`), then `<img src="/held.png">` |
| `/unread` | `fetch("/data")`; `/data` answers with `Content-Length` and `Cache-Control: no-store` |
| `/pending-fetch`, `/never` | `fetch("/never")`; `/never` is not answered |

Write them first and see them fail.

| Test name | Steps and expected result |
|-----------|---------------------------|
| `own navigation: the next navigateAndWait after a timed-out one returns its own page` | `/held-doc` with timeout 500 rejects; start `navigateAndWait("/two")`, `release()` after 1.5 s; result `/two`, 200; `location.href` is `/two` (today: `/held-doc`, null) |
| `own navigation: going back to the shown URL after a timed-out load does not reload the slow page` | on `/two?x`; time out on `/held-doc`; `navigateAndWait("/two?x")`, release after 1.5 s; result and location `/two?x`; one `/held-doc` request |
| `own navigation: a retry of the slow URL loads it again` | time out on `/held-doc`; same URL again, release after 1.5 s; 200; two requests |
| `own navigation: back and reload drop a load that is still pending` | history `/plain`, `/two`; time out on `/held-doc`; `back()` gives `/plain`; time out again; `reload()` gives `/plain` |
| `own navigation: server and client redirects are followed` | `/redirect` and `/client-redirect` (release) give `/two`, 200 |
| `own navigation: a 204 answer and a download are named at once` | both reject under 5 s with "204" and "download"; `location.href` unchanged |
| `own navigation: a download that the loaded page starts does not fail the wait` | `/download-load` and `/nocontent-load`: not done 1.5 s after the server got the request; release: that page, 200. First run without any fix: "started a download"; with the failure ignored but no `frameStoppedLoading` rule: time out |
| `own navigation: a load that is stopped or replaced is answered at once` | wait on `/held-doc`; `editor.navigate("/two")`: "cancelled". Again with `webContents.stop()` through `inMain` |
| `own navigation: a history change of the old page does not end the wait` | old page `setTimeout(pushState, 800)`; wait on `/held-doc`, release after 2 s; `/held-doc`, 200 |
| `own navigation: an invalid URL fails at once` | `http://[bad` rejects with `ERR_INVALID_URL` under 5 s |
| `a hash change during load keeps the status and waits for load` | wait on `/hash-load`; after `held() > 0` and 1 s not done; release; `#x`, 200 |
| `network idle: a page with a cross-site iframe becomes idle` | `/cross`, `navigateAndWait` and `reload` with `networkidle`: 200 |
| `network idle: a removed cross-site iframe does not stay counted` | `/cross-removed`: resolves |
| `network idle: a response body that the page never reads is not in flight` | `/unread`: resolves |
| `network idle: a loading frame and an unanswered request still keep the page busy` | `/cross-held`: not done after 1.5 s, done after release. `/pending-fetch`: times out |

Run: `npm run test:ui -- --area browser/automation/url-waits --test "own navigation"`, then `"a hash change during load"` and
`"network idle"`. The existing tests of the module do not change.

As implemented, `/redirect-cross` (302 to `localhost`, a change of process) was added to the redirect test.

## Test results (2026-12-26, dev target, `--with virtual-desktop --desktop 2`)

| Run | Result |
|-----|--------|
| After the move-only split: `"a matching URL waits"` | 1 passed, 0 skipped |
| New tests before the fix: `"own navigation"` | 1 passed (redirects, a guard), 8 failed, each with the reproduced defect |
| Before: `"a hash change during load"` | 1 failed (done before the image, `status` lost) |
| Before: `"network idle"` | 4 failed (time out) |
| After the fix: `"own navigation"`, `"a hash change during load"`, `"network idle"` | 14 passed, 0 skipped |
| After: `"a matching"`, `"the current URL"`, `"pushState on a loading"`, `"waits end"` | 10 passed, 0 skipped |
| After: `browser/document-life`, `"navigate and reload recover a crashed page"` (the moved recovery wait) | 1 passed, 0 skipped |
| Follow-up: `"a download that the loaded page starts"` before the fix, then after | 1 failed ("started a download"); 1 passed |
| Follow-up, with `"a 204 answer and a download"`, `"stopped or replaced"`, `"a hash change during load"`, `"network idle"`, `"redirects are followed"` | 9 passed, 0 skipped |

`"a load that is stopped or replaced"` was run a second time alone: its main-process script used `require`, which main scripts do not
have.

Smoke test in the dev app (own incognito page, loopback server): hash navigation, back and forward across hash entries (`status`
null), `about:blank`, `data:`, a refused port, a navigation after an error page, a hash navigation on a page that still loads (its image
request is not stopped), `waitForNavigation` and `waitForURL` on page-started navigations, a 204 reached by the page, leaving, reloading
and going back from a clicked page with a `beforeunload` handler.

A pop-up window cannot be reloaded or navigated back through `{ tabId }`: the facade refuses it (`assertActiveTabOnly`).

## Concerns

| Concern | Decision |
|---------|----------|
| The stop also cancels a load that the user or the page started | Accepted: the call navigates anyway. Only a load without a response is stopped, so a shown document keeps loading |
| A load with its response already here cannot be stopped | It commits during the arm step; its navigation started before `armed()`, so it is ignored |
| `waitForNavigation` / `waitForURL` during a slow load are also held until it commits | Unchanged: they start nothing and must not stop the load |
| A user (or a second call) navigates **after** our commit, before `load` | As today: the wait follows. Our navigation was not cancelled, and a page-started one (`history.back()`) cannot be told apart reliably |
| A page starts a navigation between `armed()` and the trigger | Skipped by the `frameRequestedNavigation` URL; our load replaces it |
| Unread chunked `no-store` body keeps `networkidle` waiting | Kept: nothing says that it is complete; Chromium's own `networkIdle` does not fire either |
| Adopted waits (`waitForNavigation`, `waitForURL`) still need Chromium's `networkIdle`, which an unread body blocks | Kept: requests sent before the arm are not known to the wait |
| `frameStartedNavigating` is experimental and `Page.downloadWillBegin` deprecated in CDP | Both observed in Electron 44; the UI tests fail if an upgrade removes them |
| Back-forward cache | Off in the webview; no code |
| `beforeunload` | An agent navigation is never asked about (`unload-guard.ts`); check once in the smoke test with a page that has a handler and was clicked |
| Debugger event listeners run in main | A throw there is an uncaught exception with a modal error box; `NavigationTracker` must treat every field as `unknown` |

No open questions.

## Acceptance criteria

- [x] R1 to R6 and R9 give the correct result; R7 ends; R8 names 204 or download.
- [x] No navigation wait resolves with a page that the call did not navigate to (redirects excepted).
- [x] `networkidle` does not end while the page's `load` is pending or a counted request is unanswered.
- [x] `status` is the status of the loaded document after a hash change during load; a same-document navigation gives `null`.
- [x] `waitForNavigation` and `waitForURL` behave as before, except that a hash or history change on a newly loading document waits for
  `load` and keeps its status.
- [x] New tests pass with "0 skipped"; `npm run typecheck`, `npm run guides:check` pass.
- [x] `npm run lint` at exit 0 for the whole tree (after the follow-up).

## Files changed

| File | Change |
|------|--------|
| `src/main/cdp/cdp-pending-wait.ts` (new) | moved wait plumbing |
| `src/main/cdp/cdp-navigation-wait.ts` (new) | arm, stop, invalid URL, recovery wait, registry |
| `src/main/cdp/cdp-navigation-tracker.ts` (new) | own navigation, status, errors, finish rule |
| `src/main/cdp/cdp-in-flight-requests.ts` (new) | `networkidle` bookkeeping |
| `src/main/cdp/cdp-waits.ts` | response wait only |
| `src/main/cdp/cdp-service.ts`, `src/main/cdp/cdp-lifecycle.ts` | imports and calls |
| `src/renderer/automation/navigation.ts` | trigger decided when it runs |
| `src/shared/automation-timeouts.ts` | `DOWNLOAD_NOTICE_MS`, comment |
| `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts` | help text |
| `assets/guides/agents/browser-waits.md`, `assets/guides/whats-new.md` | behavior, release note |
| `doc/architecture/browser/automation.md`, `doc/architecture/key-files/automation-mcp.md` | owners |
| `integration-test/tests/browser/automation/url-waits/url-waits.test.mjs` | routes and 15 tests |

## Files that need no change

`src/renderer/automation/CdpSession.ts` (same request), `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`,
`src/renderer/editors/browser/BrowserWebviewModel.ts` and `BrowserNavigationModel.ts`, `src/ipc/browser-ipc.ts`,
`src/ipc/main/cdp-handlers.ts`, `src/main/cdp/cdp-child-sessions.ts`, `cdp-network-collector.ts`, `CdpTarget.ts`,
`src/main/browser/BrowserGuest.ts`, `src/main/downloads/download-service.ts`, `integration-test/lib/`, translations (the errors are
agent-facing English).
