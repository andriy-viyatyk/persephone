# US-2514: One owner for attached frame sessions

Epic: [EPIC-266](../../epics/EPIC-266.md). Findings: AUT-1, AUT-B5, AUT-B6, AUT-B13 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

A snapshot, a wait and a board call use one CDP session per frame. When a session ends, every user of it knows.
Dialog policy and page events belong to the page or board, not to a session.

## Differences from the epic design

1. **`Target.detachFromTarget` is not called at all.** `ChildSessions` is the only owner of `Target.attachToTarget`.
   Nothing needs an explicit detach: Chromium ends a session when its target goes, and the debugger detach ends the
   rest. The only detach in the code today (`snapshot.ts`) is the cause of AUT-B5.
2. **The page-event state of a board must not be cleared by `unregisterBoardFrame`.** A board reload remounts the
   frame: the old `BoardFrameSession` unregisters (which calls `clearCdpTargetState`) and a new one registers with the
   same key. Keeping "one state per key" is not enough; the state's life must be tied to `BoardOwnerScope`
   (guardrail 11). See "Life of the page-event state".
3. **The record timestamp of console messages and page errors becomes the event's own time** (`params.timestamp`), not
   the time of receipt. It is what makes the duplicate rule exact and `since` correct.
4. **Dialog policy and dialog history are not observable on a board.** `BoardEditorFacade.dialogs()` ignores
   `policy` and both `dialogs()` and `handleDialog()` use the board's own dialog service (`board-dialogs.ts`). The CDP
   policy of a board key is always the default. AUT-B6 is real for console messages and page errors; its "policy" half
   has no user-visible effect today. No UI test can cover board policy.
5. **A command on an ended session can stay pending for ever** (measured). The design therefore needs one racing
   sender, used by every command on a child session, not only by `boardSend`.
6. **A board `Input.*` command that was sent and then lost is not run again** (today it is). The input may have been
   delivered, and a second run would hit the new document.

## Background (verified in the code and measured)

Code today:

- Three places attach: `readIframeAXTree` (`src/renderer/automation/snapshot.ts`, detaches by target id, then attaches),
  `getOwnedTargetSessions` (`src/main/cdp/cdp-network-collector.ts`, own cache), `resolveBoardSession`
  (`src/main/cdp-service.ts`, id kept in `BoardFrameRegistration.sessionId`). None listens for the detach.
- `CdpTarget.enabledDomains` is keyed by session id and is cleared only when the debugger detaches.
- `boardSend` replaces the session after **any** command error, so the command runs twice.
- Page-event states are keyed by key **and** session id.
- AUT-B13 is still there: `ensureNetworkCollector` never writes `sessionId` into a record, so an iframe record never
  matches `item.sessionId === sessionId` and never gets a response or `finished`.

Measured in the dev app (a hidden window and one browser tab, loopback pages on `127.0.0.1`, `localhost`,
`127.0.0.2`; Electron `webContents.debugger`):

| Question | Result |
|---|---|
| Command with an unknown or ended session id | error `Session with given id not found.` |
| `Target.detachFromTarget` with an ended session id | error `No session with given id` |
| Our own `detachFromTarget` | also sends `Target.detachedFromTarget` `{sessionId, targetId}` on the root session, once |
| `detachFromTarget {targetId}` with a session attached | ends that session (the AUT-B5 mechanism) |
| Iframe removed | `Target.detachedFromTarget` on the root; target gone |
| Iframe navigates inside its site | target id and session survive; no detach |
| Iframe navigates to a third site (other process) | target id and session survive; enabled domains keep working |
| Iframe navigates to the parent's site | target gone; `detachedFromTarget` |
| Page navigates or reloads | every iframe session ends; new target ids |
| Nested out-of-process iframe, outer removed | both end, inner first |
| Command pending on the session when the iframe is removed or becomes in-process | **never settles** (only the detach event arrives) |
| Command pending while the iframe navigates and survives | rejects `Inspected target navigated or closed` |
| Command queued on a blocked renderer whose iframe is then removed | never settles |
| `Target.attachToTarget` of an iframe whose renderer is blocked for 5 s | answers in 1 ms |
| `Accessibility.getFullAXTree` on it | no answer within 1.5 s; answers when the block ends; the session works afterwards |
| `Runtime.enable` on a new session of the same document (also `disable` + `enable` on the same session) | old `consoleAPICalled` and `exceptionThrown` events are sent again with the **same** `timestamp` (epoch ms), before the `enable` response |
| `Runtime.enable` after the document was replaced | only the new document's messages |
| `Target.getTargets` with a browser tab open | tab webview: type `webview`, `parentId` = app window page target; the tab's iframe: `parentId` = the webview target |

Not measured: whether opening DevTools detaches the debugger (it would open a window; the design does not depend on
it, a debugger `detach` ends everything either way).

## Design

### `src/main/cdp/cdp-child-sessions.ts` (new): `ChildSessions`

One per `CdpTarget` per attach session. The only code that calls `Target.attachToTarget`.

```ts
export function isSessionGone(error: unknown): boolean;   // /Session with given id not found|No session with given id/

export class ChildSessions {
    constructor(webContents: WebContents, subscribe: (handler: CdpEventHandler) => () => void);
    /** Attaches once; concurrent calls share the promise; a failed attach is not remembered. */
    session(targetId: string): Promise<string>;
    /** The live session of a target, without attaching. */
    current(targetId: string): string | undefined;
    /** Sends on a child session and rejects when that session ends before the answer. */
    send(sessionId: string, method: string, params?: object): Promise<any>;
    onEnded(listener: (sessionId: string) => void): Cleanup;
    ownedFrames(rootSessionId?: string): Promise<CdpOwnedFrames>;
    /** The debugger session ended: end every session. */
    end(): void;
}
```

Rules:

- Maps `targetId -> sessionId`, `sessionId -> targetId`, `targetId -> pending attach`, and a `Set` of ids seen
  detached (so an attach that resolves after its own detach event is rejected, not remembered).
- It subscribes to `Target.detachedFromTarget` in the constructor, before any feature subscribes (dispatcher order is
  insertion order). `finish(sessionId)` runs **once**: forget both maps, `target.forgetSession(sessionId)` (enabled and
  enabling domains), reject the pending `send` calls, call the `onEnded` listeners.
- `send` for a session it does not know calls `sendCommand` directly (Chromium answers "not found"). For a known one it
  races the command against that session's end; the end rejects with `SessionLostError`, an exported class whose
  message is Chromium's `Session with given id not found.` `isSessionGone` is true for both. The class tells the caller
  which it was: **lost** (`SessionLostError`: sent, may have been delivered) or **refused** (Chromium's own error:
  never delivered).
- `end()` runs `finish` for every known session.

**The ownership walk** (`ownedFrames`, the only one):

1. Root target id = `Target.getTargetInfo` sent on `rootSessionId` (undefined = the webContents itself). No type check,
   no URL fallback. No id: no frames.
2. `Target.getTargets`. A target is owned when it is an `iframe` and its `parentId` chain reaches the root id. An
   intermediate parent of type `webview` or a missing parent ends the walk with "not owned".
3. `session(targetId)` for each; a frame that vanished is left out.

The app window's root is its `page` target; every tab's frames hang below a `webview` target, so they are never owned
(private and Tor tabs included). Measured parent ids above.

What changes by host:

| Host | Before | After |
|---|---|---|
| App window | snapshot: root by `getTargetInfo` of type `page`, else URL match; waits: main's walk | one walk; same frames |
| Browser tab | the same with type `webview` | one walk; same frames |
| Popup window | its target type is `page`, so the snapshot failed the `webview` check and then matched a **tab** with the same URL, or nothing | its own frames are found |
| Board | snapshot: no iframes; waits: walk from the board session | unchanged (`cdpOwnedFrames` returns none for a board) |

### `src/main/cdp/CdpTarget.ts`

- `detachCallbacks` becomes `attachScope = new ResourceScope("cdp-attach")`, created in `ensureAttached`;
  `onDetached(callback)` is `attachScope.add(() => callback(), "detach")`; `handleDetach` calls `attachScope.dispose()`.
- private `childSessions?: ChildSessions`, created in `ensureAttached`, ended first by
  `attachScope.add(() => childSessions.end())` and cleared in `handleDetach`. `get children(): ChildSessions` returns it
  or throws `Error("CDP debugger is not attached.")`. No `!` anywhere.
- `send(method, params, sessionId)` reads the private field:
  `sessionId && this.childSessions ? this.childSessions.send(...) : debugger.sendCommand(...)`.
- `enableDomain` sends through `this.send` (a domain enable on a dying frame must not hang).
- `forgetSession(sessionId)`: delete the key from `enabledDomains` and `enablingDomains`. `handleDetach` also clears
  `enablingDomains`.

### `src/main/cdp-service.ts`

`BoardFrameRegistration.sessionId` is removed (`board-host/BoardFrameRegistry.ts`). `resolveBoardSession` only chooses:

```ts
const boardTargets = new WeakMap<BoardFrameRegistration, string>();   // target choice, not a session
// after the existing destroyed check and attachTarget:
const known = boardTargets.get(active);
const live = known ? cdp.children.current(known) : undefined;   // synchronous after attachTarget
if (live) return live;
// getTargets + the existing ?v= nonce rule and fallback
const sessionId = await cdp.children.session(target.targetId);
if (!active.frameSessionId || target.url.includes(`v=${active.frameSessionId}`)) boardTargets.set(active, target.targetId);
return sessionId;
```

`resolveReplacementSession` becomes a poll, `resolveAgain(key, goneSessionId?)`: until 5000 ms, every 100 ms, resolve
the key's current registration and return `{ host, sessionId }`. With `goneSessionId` that id is not accepted; without
it (the document was replaced in place) the same id is fine. The subscriptions to registration changes and
`Target.attachedToTarget` go away.

`boardSend` (screenshot branch unchanged; `Target.getTargets` short-circuit removed, no caller is left):

```ts
const cdp = attachTarget(reg.host);
if (sessionId) return cdp.send(method, params, sessionId);
const sid = await resolveBoardSession(boardFrameRegistry.get(reg.key) ?? reg);
if (!sid) throw new Error("Board frame not ready for CDP (still loading?)");
try { return await cdp.send(method, params, sid); }
catch (error: unknown) {
    const gone = isSessionGone(error);
    if (!gone && !isDocumentReplaced(error)) throw error;             // /Inspected target navigated or closed/
    const delivered = !gone || error instanceof SessionLostError;
    if (delivered && method.startsWith("Input.")) throw error;        // never press twice
    const next = await resolveAgain(reg.key, gone ? sid : undefined);
    if (!next) throw new Error("Board frame was replaced but the replacement did not become ready within 5000 ms.");
    return attachTarget(next.host).send(method, params, next.sessionId);   // once
}
```

`isDocumentReplaced` is a second small predicate beside `boardSend`.

| Case | Before | After |
|---|---|---|
| Session known | send; registration-change and detach listeners per call | `ChildSessions.send` |
| Session unknown (first call) | resolve, attach, send | the same through `ChildSessions.session` |
| Session already ended, Chromium refuses the command | error, clear, re-attach, send again | wait for the replacement, send once, `Input.*` too |
| Session ended while the command was pending (`SessionLostError`) | detach event → wait, send again | the same, except `Input.*`: its error goes to the caller |
| `Inspected target navigated or closed` (in-place reload) | session replaced, send again | resolve again (same id fine), send once, except `Input.*` |
| Registration replaced, session alive, command still pending | pending command abandoned, run again | the command's own result; if it is then rejected, one of the two rows above |
| Any other error (stale ref, bad params) | session replaced, command **run again** | error to the caller at once; session kept |
| Host gone | `Board host window is gone` | unchanged |

**What a lost board `Input.*` gives the caller** (error text `Session with given id not found.` or `Inspected target
navigated or closed`; both are context-loss messages):

| Caller | Lost press or move | Lost release |
|---|---|---|
| `clickElement` (`mouse.ts`) | the click fails with the text. The press may have acted | treated as delivered, returns (existing code) |
| `clickAtCoordinates` | fails | fails (no context-loss branch here); today's rerun hid it. Left as is: a coordinate click has no element to judge by |
| `dispatchDragPoints` (drag, `dragTo`) | drag fails; a lost press leaves `pressed` false; a lost move or `dispatchDragEvent` leaves it true and `finally` sends one release, a new command to the new document that has no press to complete | drag fails; `finally` sends the same single release (today's code path) |
| `wheel` | fails; `dispatchMouseEvent` forgets the pointer route, so a later `wheel` without a target says no position is tracked | — |
| `mouseDown` / `mouseMove` / `mouseUp` / `hoverElement` | fails; the pointer route is forgotten, no button counts as held | — |
| keys, `insertText` (`input.ts`, `forms.ts`) | fails; held keys are forgotten; `type` may leave partial text | — |

`Input.setInterceptDrags` and the other `finally` commands are new calls and run normally on the new document. Other
commands (`Runtime.evaluate` included) are run a second time, as today.

`cdpSend`: the app and browser paths return `attachTarget(wc).send(method, params, sessionId)` instead of
`debugger.sendCommand`. New method:

```ts
async cdpOwnedFrames(event, key): Promise<CdpOwnedFrames> {
    const target = resolveTarget(key, event.sender);
    if (target.kind === "board") return { frames: [] };
    // same "gone" / "Failed to attach" checks as cdpSend
    return attachTarget(wc).children.ownedFrames();
}
```

### IPC

- `src/ipc/browser-ipc.ts`: `cdpOwnedFrames: "browser:cdp-owned-frames"` and
  `interface CdpOwnedFrames { rootTargetId?: string; frames: Array<{ targetId: string; parentId?: string; sessionId: string }> }`.
- `src/ipc/main/cdp-handlers.ts`: `guardedIpcHandle`, the same sender policy and key resolution as `cdpSend`.
- `CdpSession.ownedFrames(): Promise<CdpOwnedFrames>`.
- No other caller needs `Target.*`: a search of `src/` finds `Target.*` commands only in `snapshot.ts` and in main.
  `CdpSession.send` is not exposed to scripts or facades, and `main.script` uses the debugger directly.

### `src/renderer/automation/snapshot.ts`

`getOwnedIframeTargets` and `readIframeAXTree` are deleted.

```ts
const { rootTargetId, frames } = await cdp.ownedFrames().catch((): CdpOwnedFrames => ({ frames: [] }));
for (const frame of frames) {
    const nodes = await getIframeAXTree(cdp, frame.sessionId);      // 1.5 s race around getFullAXTree only
    if (nodes) targetTrees.set(frame.targetId, { target: frame, sessionId: frame.sessionId, nodes });
}
```

`ownTargetId` becomes `rootTargetId`; `TargetInfo` needs only `targetId` and `parentId`. The `host !== "board"` and
scoped-root conditions stay.

**A blocked iframe** costs at most 1.5 s: attach is browser-side (1 ms while blocked), the only waited call is the AX
read, its late answer does not harm the session, and the attach promise has already resolved.

### `src/renderer/automation/ref.ts`, `context-loss.ts`

`resolveRef` catch, before the existing two spellings:

```ts
if (msg.includes("Session with given id not found")) {
    throw new Error(`Ref "${ref}" belongs to an iframe that is gone. Re-take the snapshot.`, { cause: err });
}
```

The text must not match `/stale|removed|detached|No node with given id/`: `resolveActionablePoint` retries those until its
timeout and hides the text. The action fails at once.

Add `"session with given id not found"` to `CONTEXT_LOSS_MESSAGES`. Every caller of `isAutomationContextLoss` and
what changes when a frame session ends:

| Caller | Change |
|---|---|
| `input-route-state.ts` `release` (keys and buttons) | the route is forgotten instead of failing the release |
| `input-route-state.ts` `release` (`hoverFailure`) | a forced hover or resting pointer of an ended frame no longer fails the release |
| `input.ts` `dispatchKeyDown`, `dispatchKeyUp` | held keys of the frame are forgotten; the error is still thrown |
| `mouse.ts` `clickElement`, release after a press | a click whose handler removed its own iframe succeeds instead of failing |
| `pointer-actions.ts` `mouseDown` (release of a held button) | the old button is dropped and the new press goes on |
| `pointer-actions.ts` `mouseDown`, `mouseUp`, `dispatchMouseEvent` | the pointer route is forgotten; the error is still thrown |
| `wait-for-function.ts` | only boards can reach it (it sends on the root session): a lost evaluate is rerun by `boardSend`; if the rerun is lost too, the text becomes `Page navigated while waiting for function.` |

US-2515 keeps its own list for "not yet" errors (`isTransientLocatorError`); an ended frame session is **fail now**
there and is not added to it.

### `src/main/cdp/cdp-waits.ts` and `cdp-network-collector.ts`

- Delete `ownedFrameSessions`, `getOwnedTargetSessions`, `forgetOwnedFrameSession`.
- `armResponseWait` uses `cdp.children.ownedFrames(rootSessionId)`; `Network.getResponseBody` uses `cdp.send`. Both
  `children` reads follow an `await`, so the debugger may have detached: the `onEnded` subscription and `ownedFrames` go
  inside the existing `try`, whose catch already cancels the wait and rethrows (`CDP debugger is not attached.`).
  Other `children` users (`resolveBoardSession`, `cdpOwnedFrames`) read it synchronously after `attachTarget`;
  `resolveAgain` swallows resolve errors and polls on.
- It adds `cdp.children.onEnded` (cleaned up in `finish`):
  - the ended id is `rootSessionId` of a board → `finish(new Error("Board frame was replaced while waiting for a response."))`;
  - an owned iframe session → remove it from `sessions`; a tracked request of that session whose response arrived and
    matches → resolve with it (no body); drop its other tracked requests. The wait goes on for the other sessions until
    its timeout. A frame created after arming is outside the wait (already documented in the guide).
- The existing registration-change listener stays (a board that registers again while the wait is armed).
- The network record gets `sessionId` (AUT-B13):

```ts
rememberNetworkRecord(collector, { sessionId, requestId: raw.requestId, ... });
```

  A record of an ended session stays; `getResponseBody` for it fails and the entry has no body (already caught).

### `src/main/cdp/cdp-page-events.ts`: one state per key

`pageEventStates: Map<key, PageEventState>`; `eventStateKey` and `targetStateKeys` are deleted. The state gains
`isBoard`, `cdp`, `bound` and `replaying`; `send` is `state.cdp.send(method, params, state.sessionId)`.

- `automationAnswersDialog` skips `state.isBoard` (today it uses "has a session id" for that).
- `pageEventsForTarget` gets or creates the state, then **rebinds** when `!bound`, or webContents or session id differ:
  1. `dismissDialogs(state)`: the dialogs of the old document are settled, so `latestAnswerableDialog` can never
     send a dialog command to the new session for an old dialog;
  2. run the old `cleanup`, set `wc`, `cdp`, `sessionId`, subscribe again;
  3. `replaying = true` if the state was bound before; `false` after `enableDomain("Runtime")` resolves.
- On `Target.detachedFromTarget` of `state.sessionId`: `dismissDialogs(state)`. The id is kept (an `undefined` id would
  make a board state receive the app window's events).
- Records of console and exception events use
  `Math.floor(typeof params.timestamp === "number" ? params.timestamp : Date.now())`: whole milliseconds, as today
  (dialogs and the automation window keep `Date.now()`). `consoleMessages` filters `record.timestamp >= since`
  (`src/renderer/automation/page-events.ts`), with `since` a whole `Date.now()` of the same machine clock, so an event
  in the same millisecond as `since` is still returned.
- **Duplicate rule:** while `replaying`, an event is skipped when a stored record has the same `timestamp` and the same
  content (console: `type` and `args`; error: `text` and `lineNumber`); one stored record absorbs at most one replayed
  event. Outside replay nothing is ever skipped.
  Replayed events arrive before the `enable` response (measured), so the flag covers all of them.
- `pageEventsForSender` for a board: retry once only when `isSessionGone(error)` and `resolveBoardSession` returns
  another id, or when the document was replaced (`isDocumentReplaced`, where the same id is fine). `resolvePageEventsTarget` also returns `ownerId` (from the registration).

#### Life of the page-event state

| Event | Today | After |
|---|---|---|
| Browser tab: page reload or navigation | kept | kept |
| Browser tab or popup closed, tab moved to another window (guest disposed) | cleared by `clearCdpTargetState` | unchanged |
| Board frame reload or remount (`unregisterBoardFrame` + register) | **cleared** | kept; rebinds on the next access |
| Board editor closed, board owner released | cleared by `unregisterBoardFrame` | cleared by the owner scope |
| Board page moved to another window | cleared (source disposes its frame) | kept (the owner moves); rebinds to the new host |
| Host window closed or reloaded (`releaseHostDocument`) | cleared | unchanged |
| Debugger detach (`cdpDetach`, webContents destroyed) | all states of the webContents deleted | browser: unchanged; board: unbound, kept until the owner ends |

Code:

- `cdp-page-events.ts`, when a board state is used:
  `boardOwnerLifetime.scopeOf(ownerId).addOnce(\`page-events:${key}\`, () => clearKey(key))`.
- `cdp-lifecycle.ts`: `export function clearBoardFrameCdpState(key)` = `cdpWaits.clearKey`, `cdpNetworkCollector.clearKey`,
  `cdpPageTestFeatures.clearBrowserTestCdpState`. `BoardHostService.unregisterBoardFrame` calls it (re-exported by
  `cdp-service.ts`). `clearCdpTargetState` and `clearTransientTargetState` keep clearing page events; `board-bridge.ts`,
  `BrowserGuest.ts`, `BrowserPopupRegistry.ts` are unchanged. The board branch of `cdpDetach` only drops the
  `sessionId` line.
- `onTargetDetached(wc)`: for a board state: `cleanup`, `dismissDialogs`, `bound = false`.

## Implementation plan

- [x] 1. Write the tests below and run them on the unfixed code.
- [x] 2. `src/main/cdp/cdp-child-sessions.ts` (new).
- [x] 3. `src/main/cdp/CdpTarget.ts`: `ResourceScope`, `children`, `send`, `forgetSession`.
- [x] 4. `src/main/cdp-service.ts`: `resolveBoardSession`, replacement poll, `boardSend`, `cdpSend`, `cdpOwnedFrames`,
  export `clearBoardFrameCdpState`; `BoardFrameRegistry.ts`: remove `sessionId`.
- [x] 5. `cdp-waits.ts`, `cdp-network-collector.ts`.
- [x] 6. `cdp-page-events.ts`, `cdp-lifecycle.ts`, `BoardHostService.ts`.
- [x] 7. `browser-ipc.ts`, `cdp-handlers.ts`, `CdpSession.ts`, `snapshot.ts`, `ref.ts`, `context-loss.ts`.
- [x] 8. `npm run typecheck`, `npm run lint`, run the new tests.
- [x] 9. `doc/architecture/key-files.md`: add `cdp-child-sessions.ts`; reword the `cdp-service.ts` row.

## Tests


Fixtures (new), `integration-test/fixtures/http/browser/automation/`:

- `frames-top.html`: sets `#child.src` to the same path as `frames-child.html` on `localhost` (replace the host name);
  has `#top-marker`.
- `frames-child.html`: button `Frame button` (click sets `#state` to `clicked`); on `message` `"fetch"` it fetches
  `/echo?frame=1` and writes the result into `#state`; on `message` `"log"` it calls `console.log`.

Module `browser/automation/frames` — `integration-test/tests/browser/automation/frames/frames.test.mjs`. Every test
first waits until a snapshot shows `Frame button`, so the frame target exists before a wait is armed. The trigger is
`page.editor.evaluate("document.querySelector('#child').contentWindow.postMessage('fetch','*')")`.

| Test | Steps | Fails today because | Determinism |
|---|---|---|---|
| response wait sees an iframe request after a snapshot | wait for `{regex:"/echo\\?frame=1"}`, trigger, await; `snapshot()`; wait again, trigger, await | the snapshot detaches the wait's cached session; the second wait times out | exactly one session on the target when the snapshot detaches |
| response bodies of an iframe request are returned (AUT-B13) | one wait and trigger; `networkRequests({includeBodies:true})`; the `/echo?frame=1` entry has `responseBody` | the record has no `sessionId` | poll until the entry is finished (`ctx.waitFor`) |
| iframe refs stay usable after a second snapshot and a wait (guard) | snapshot, keep the `f1-` ref; wait+trigger; snapshot; click the old ref; snapshot shows `clicked` | passes today | no timing |
| a ref of a removed iframe says so | snapshot; `evaluate` removes `#child`; click the ref; error matches `/iframe that is gone/` in well under the 5 s action timeout | the raw `Session with given id not found.` | the removal is synchronous |
| the app window snapshot never holds a tab's frames (guard) | tab open and active; `window.screen.snapshot()` does not contain `Frame button` | passes today | no timing |

Module `boards/frame-sessions` — `integration-test/tests/boards/frame-sessions/frame-sessions.test.mjs`, board
`bridge/bridge-board` with `trustFixtureBoard` / `openBoardPage` / `closeBoardPage` / `untrustBoard`:

| Test | Steps | Fails today because | Determinism |
|---|---|---|---|
| a console error after a window snapshot is captured (AUT-B5) | `consoleMessages()`; `evaluate` starts `setTimeout(() => console.error(marker), 3000)`; `window.screen.snapshot()`; sleep 4 s without any evaluate; `consoleMessages()` contains the marker | the state listens on the dead session and nothing replaces it | no CDP command goes through `boardSend` between snapshot and read (a passive read) |
| a stale ref keeps the board's history (AUT-B6) | log marker; read `consoleMessages()`; `t = Date.now()` after a 50 ms sleep; `click({ref:"e999999999"})` fails with `/stale/`; `consoleMessages({since: t})` has no marker and `consoleMessages()` has it once | a new session replays the marker with a new receipt time | replay is delivered before `enable` resolves |
| an evaluate across an in-place reload is answered (guard) | `evaluate` a function that on its first run sets a `sessionStorage` flag, calls `location.reload()` and never resolves, and returns `"second"` when the flag is set | passes today | the reload is started by the pending command itself |
| console history survives a board reload | log `before`; read; `reload()`; log `after`; both present, each once | the unregister clears the state | `reload()` resolves when the frame is loaded |

Run by exact module:
`npm run test:ui -- --area browser/automation/frames,boards/frame-sessions --desktop 2 --with virtual-desktop,git`.

Not covered by a test: board dialog policy (no API, see difference 4), the command that stays pending on a removed
frame (no public trigger reaches a child session with a pending command), popup-window frames, the duplicate rule
(after this change a session is replaced only together with its document).

## Test results

Run by exact module with `--desktop 2 --with virtual-desktop,git`.

| Test | Unfixed code | Fixed code |
|---|---|---|
| frames: a response wait sees an iframe request after a snapshot | failed: timed out waiting for the response | passed |
| frames: response bodies of an iframe request are returned | failed: no `responseBody` | passed |
| frames: iframe refs stay usable (guard) | passed | passed |
| frames: a ref of a removed iframe says so at once | failed: raw `Session with given id not found.` | passed |
| frames: the app window snapshot never holds a tab's frames (guard) | passed | passed |
| board: a console error after a window snapshot is captured | failed: marker missing | passed |
| board: a stale ref keeps the board's console history | failed: marker returned again with a new time | passed |
| board: an evaluate across an in-place reload is answered (guard) | not run in its final form | passed |
| board: console history survives a board reload | failed: history cleared | passed |

`npm run typecheck` and `npm run lint` pass. A live check in the dev app (own board, three reloads, `snapshot()` and
`consoleMessages()` after each) worked.

## Differences found while implementing

- The response-wait test must not take a snapshot before its first wait: with two sessions on the frame, the old
  `Target.detachFromTarget {targetId}` fails with `Multiple sessions attached` and detaches nothing.
- A stale ref reaches the caller as `Element is detached.` after the action timeout; the test matches that text.
- A function passed to a board `evaluate` cannot be answered across an in-place reload, before or after this change: it
  is called with `Runtime.callFunctionOn` on an object of the old document, and the second run fails with
  `Cannot find context with specified id`. The guard test uses an expression, which is one `Runtime.evaluate`.
- `pageEventsForSender` retries a board once for a gone session or a replaced document (`isSessionGone`,
  `isDocumentReplaced`, both in `cdp-child-sessions.ts`): an `enable` pending during a board load must not fail the
  action.
- `cdp-network-response-bodies.ts` sends through `CdpTarget.send`: records now carry a child session id, so the body
  read must reject when the frame goes.
- The page-event state of the app window is kept per window (`key:webContentsId`), because every window has the same CDP
  key and one rebinding state would mix them.

## Concerns

All questions have an answer above; these are the risks to watch.

1. **Forced hover and a later snapshot (pre-existing on the top document).** Measured on a root session: force
   `:hover` (`CSS.forcePseudoState`), then `DOM.getDocument` again (a snapshot does this), then `CSS.disable`: the
   element stays `:hover`. With one session per frame, iframe refs behave like top-document refs. Today an iframe
   snapshot drops the forced state by detaching, and the release then fails on the ended session. Not fixed here.
2. **Concurrent snapshots** share sessions. A second `DOM.getDocument` can invalidate the first one's node ids, so the
   first may lose `[cursor=pointer]` markers (already caught). The same holds for the top document today. `CSS.enable`
   twice is harmless; `DOM.getNodesForSubtreeByStyle` does not need the CSS domain. The same applies to a snapshot
   while a board call runs.
3. **Domains stay enabled** on iframe sessions (CSS, DOM from snapshots; Network from waits) until the frame goes. The
   last snapshot's sessions already stay attached today.
4. **A blocked frame and `armResponseWait`:** the arm awaits `Network.enable` per frame session and waits as long as the
   frame is blocked. Unchanged from today; a removed frame now ends the wait for it instead of hanging.
5. **A board command during a load or reload** is run once more, as today, so snapshots, reads and evaluates keep
   working. Only `Input.*` that was sent and lost returns its error. A rerun `Runtime.evaluate` may have had effects
   the first time (unchanged from today). The rerun after an in-place reload is queued for the new document; the guard
   test below checks that it is answered.
6. **Board owner scope and a key without an owner record:** `scopeOf` creates the scope on first use and
   `reapBoardOwner` releases it when the editor is disposed, so the state cannot outlive the editor.

Found while investigating, not fixed here (for the backlog):

- `src/main/cdp-service.ts`, `resolveBoardSession`: falls back to the first same-origin frame while its own frame has no
  `?v=` URL yet, so a call right after a remount can drive another tab of the same board.
- `src/renderer/editors/board/BoardEditorModel.ts`, `dispose`: `unregisterBoardFrame(this.id)` passes no
  `frameSessionId`, so it can remove the registration of another frame session with the same key.
- `src/renderer/automation/hover-pseudo-state.ts`, `forceHover` / `clearForcedHover`, with `snapshot.ts`
  `getPointerBackendNodeIds`: a snapshot between them leaves the forced `:hover` on the element.

## Acceptance criteria

- Only `cdp-child-sessions.ts` contains `Target.attachToTarget`; nothing contains `Target.detachFromTarget`.
- There is one ownership walk; a tab's frames never appear in the app window's snapshot or waits.
- A snapshot does not end a session that a wait or a board call uses.
- A board command that fails for an ordinary reason runs once and keeps its session and page events.
- A board command lost to a reload is run once more, except `Input.*`.
- A command on a frame that goes away fails instead of hanging.
- Console history and page errors survive a board reload and are not duplicated.
- `networkRequests({includeBodies:true})` returns bodies of cross-site iframe requests recorded after a response wait.
- The new tests pass; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/main/cdp/cdp-child-sessions.ts` | new: `ChildSessions`, `isSessionGone`, the ownership walk |
| `src/main/cdp/CdpTarget.ts` | attach scope, `children`, racing `send`, `forgetSession` |
| `src/main/cdp-service.ts` | board session choice, `boardSend`, `cdpSend`, `cdpOwnedFrames` |
| `src/main/board-host/BoardFrameRegistry.ts` | remove `sessionId` |
| `src/main/board-host/BoardHostService.ts` | call `clearBoardFrameCdpState` |
| `src/main/cdp/cdp-lifecycle.ts` | `clearBoardFrameCdpState`; `cdpDetach` board branch |
| `src/main/cdp/cdp-page-events.ts` | one state per key, rebind, replay rule, owner scope |
| `src/main/cdp/cdp-waits.ts` | owned frames from `ChildSessions`, ended sessions |
| `src/main/cdp/cdp-network-collector.ts` | record `sessionId`; remove the frame-session cache |
| `src/ipc/browser-ipc.ts`, `src/ipc/main/cdp-handlers.ts` | `cdpOwnedFrames` |
| `src/renderer/automation/CdpSession.ts` | `ownedFrames()` |
| `src/renderer/automation/snapshot.ts` | uses `ownedFrames`; no `Target.*` |
| `src/renderer/automation/ref.ts`, `context-loss.ts` | ended-frame texts |
| `integration-test/fixtures/http/browser/automation/frames-*.html` | new fixtures |
| `integration-test/tests/browser/automation/frames/frames.test.mjs` | new |
| `integration-test/tests/boards/frame-sessions/frame-sessions.test.mjs` | new |
| `src/main/cdp-network-response-bodies.ts` | racing send |
| `doc/architecture/key-files.md` | new row |

Need no change: `cdp-request-routes.ts`, `cdp-init-scripts.ts`, `cdp-storage-state.ts`, `cdp-ai-vision-binding.ts`,
`cdp-page-test-features.ts`, `cdp-drag-intercept.ts` (its session id comes from the caller), `resource-scope.ts`, `board-bridge.ts`,
`BrowserGuest.ts`, `BrowserPopupRegistry.ts`, `AutomationSurface.ts`, the other files of `src/renderer/automation/`.
