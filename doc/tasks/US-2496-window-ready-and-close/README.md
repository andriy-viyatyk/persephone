# US-2496: Waiting for a window, and closing one that still saves

Epic: [EPIC-263](../../epics/EPIC-263.md). Findings: MAIN-B18 with MAIN-6 and PLAT-B14, MAIN-B7, CORE-B16. All three are present in the code.
Assumes [US-2495](../US-2495-app-lifecycle/README.md) is done first (`AppLifecycle`, no `doQuit`, the per-window "a quit asked this window to
close" mark). Nothing of it is planned here.

## Differences from the epic design

1. **Readiness is owned by the window, not by the record.** `rendererReady` leaves the record together with `whenReady` and `ready`. A new
   class `WindowReadiness` (one per `OpenWindow`) holds them. `openWindows.waitUntilReady()` stays the only way to wait. Reason: the lifetime
   is that of the `BrowserWindow`, and `open-windows.ts` must not grow (guardrail 3).
2. **A window that is still starting is asked to close only when it is ready** (limit 30 s). "Silence for 2 seconds means hung" applies to a
   ready window. Today a close during a slow start destroys the window, and with close-to-tray on that quits the app.
3. **A launch waits with no time limit.** A slow start is not a gone window. `timeoutMs` of `waitUntilReady` is optional.
4. **A close request during `"prompting"` asks again** (today's behaviour). An alive renderer repeats `"prompting"`; a hung one is closed after
   2 s. Without this a renderer that hangs with its question open could be closed by nothing but the OS.
5. **Found while planning, fixed here because the handshake depends on it:**
   - A failed recording stop throws out of `saveWindowStateForShutdown()`, so the pages are not saved and the window still closes.
   - `OpenWindow.close()` does not clear `quitTimeout`. An answer within 2 s closes the window, the timer then calls `close()` again and the
     close bookkeeping runs twice (it can delete the state of a window that was reopened with the same index).
6. **A crashed window that a launch needs is loaded again.** Without it the file waits for a renderer that never comes.

## Goal

No wait for a window is endless, a window that is still saving is not destroyed, and a close that keeps the window (tray, cancel, failed
language reload) leaves tab restore and the startup queue working.

## Background

### Waiting today

`OpenWindows.attachWindow` creates `data.whenReady`, which only resolves. `did-navigate` and `render-process-gone` set `rendererReady = false`
(`OpenWindow.onRendererUnavailable`) but never make a new promise, so after a reload `whenReady` is already resolved. A window that closes or
crashes before `windowReady` leaves the promise pending for ever. `requestRenderer` awaits it before it starts the timeout and reads the signal.

### Every place that waits for a window or sends to it

| Place | Today when the window closes / crashes / fails to load / reloads | After this task |
|---|---|---|
| `renderer-rpc.ts` `requestRenderer` (all callers below) | Before ready: hangs. In flight: fails on destroyed/crash; on reload runs to the timeout, for ever with no timeout. | Wait is inside the timeout and signal; gone rejects at once; reload fails the pending request. |
| `launch-dispatch.ts` `openNormalInputs` | Hangs, the file is lost without a log. Crashed window: `eOpenFile` goes nowhere. | One retry, then the inputs are kept for the next launch and logged. A crashed window is loaded again. |
| `launch-dispatch.ts` `openNewWindow` | IPC call never answers. | Rejects; `openPathInNewWindow` shows the existing "failed to open file" toast. |
| `open-windows.ts` `showWindowPage` | Hangs. | Logs and returns. |
| `open-windows.ts` `whenNormalWindowReady` | Hangs. | Loads a gone renderer again, then waits; rejects. |
| `mcp/ai-vision/main-root.ts` `WindowNode.open` | The MCP call hangs. | Error after 30 s or at once when the window is gone (same `-32603` path). |
| `mcp/ai-vision/test-window-operations.ts` `waitForWindow` | 30 s timer; a closed window only times out. | `waitUntilReady` with 30 s; same two messages as today. |
| `module-service-supervisor.ts` `selectBoardSettingsRenderer` | Waits with a gone watch and the signal (already bounded). Picks a crashed window when it is first. | Skips gone windows; waits through `waitUntilReady`; same `ServiceError("window-unavailable")`. |
| `browser-session/BrowserSessionService.ts` `open` | `window.ready` has its own 12 s limit and rejects on crash and close. | Unchanged. In `requestRenderer` that wait also obeys the signal. |
| `browser-session/BrowserSessionService.ts` `openInBrowserTab` | Hangs. | 30 s limit; `sessionError("not-found", "No Persephone window is available.")`. |
| `board-host/rpc/refresh-tree.ts` | A failing second window rejects the whole refresh. | A second window that fails counts 0 (reload now rejects, so it must not fail the caller). |
| Fire-and-forget sends (`openWindows.send`, `OpenWindow.send`, `sendRendererEvent`) | Dropped by a loading or gone renderer; the renderer reads the state at startup. | Unchanged. |
| Queries that require ready (`byRecentFocus({readyOnly})`, `readyWindowFor`, `getRendererByWindowId`) | Read `rendererReady`. | Read `window.readiness.isReady`. |

`capability-router.ts` and the board settings adapter already abort on `did-navigate` through `onWebContentsGone`; they are unchanged.

### Timeouts of the `requestRenderer` callers, and new failures

| Caller | Timeout | New failure, and what happens then |
|---|---|---|
| MCP (`mcp/renderer-call.ts`) | per member (`bridgeTimeoutMs`), default 30 s | The wait for a starting window now counts; gone and reload answer at once. Code stays `-32603`; the timeout message stays `RENDERER_REQUEST_TIMEOUT_MESSAGE`, which `call-tools.ts` compares to report a native dialog. |
| Board bridge `hostRequest` | caller's, default 30 s | Window reload: the board's frame is gone with the document, nobody reads the error. |
| `refreshTree` | 30 s | Covered above. |
| `browserSessionOpenPage` / `OpenBrowserTab` | 30 s | `open` discards the session and rethrows, as today. |
| Session page requests | none, signal | Obeys the signal during the wait. |
| `browserSessionDispose` | 2 s | Already ignored. |
| Board settings get/subscribe/unsubscribe | `SERVICE_REQUEST_DEADLINE_MS` | Already aborted on reload by the adapter. |
| `serviceBoardVar` | none | Reload now ends it with `window-unavailable` instead of never. |
| `capabilityOpen` | none, deadline signal | Deadline now covers the wait (PLAT-B14). Reload already aborted it. |
| `movePageOut` / `movePageIn` | none, `transfer.signal` | A gone or reloaded window ends the move with `transfer.fail()` (US-2497 owns the rest). |

`requestRenderer` must fail pending requests on `did-navigate`: the reply can only come from the document that got the request. On the first
load nothing is pending, because a request is sent only after `windowReady`.

### Close handshake today

`OpenWindow`'s `close` listener sends `eBeforeQuit` on every close request and arms a 2 s timer once. The renderer's `handleBeforeQuit` closes
the restore gate, then `saveWindowStateForShutdown()`: recording stop (no limit; it includes chunk writes and
`finalizeWindowRecording`, which is timeout exempt) runs **before** the first possible answer. The `"prompting"` answer of a slow save comes
1 s after the recording ended. Page drafts are limited to 30 s, `writeState()` has no limit, data files 10 s. A second close request runs a
second save in parallel. The `canQuit` field is never set to true, so the listener's code after the `if` is dead.

### CORE-B16: why `startupRestore.close()` exists

`git log -S"startupRestore.close"` shows one commit, EPIC-220 (US-2261), which added the gate with three calls: before-quit, language reload and
`beforeunload`. All three assume that the document dies. The first two do not hold (tray, cancel, failed save). `close()` cancels every
unfinished restore for good (the placeholder is invalidated, so Retry does nothing) and makes `whenRestored()` false, so the startup queue is
never released and every later file open or page move in that window waits for ever.

**The gate is not needed. The state file cannot lose a page without it:**

- `writeState()` maps `state.pages` to `page.getDescriptor()` in one synchronous step. A placeholder returns its retained descriptor verbatim.
- `PageRecovery.restoreTracked` swaps the placeholder for the page with `detachPage`, `attachPage`, `replacePage` without an `await`, so the
  list always holds one of the two, under the same page id. A failed or `invalid` restore keeps the placeholder.
- A write during the restore is already normal (the debounced save runs while pages restore).
- A page is dropped from the list only by a user close (`recovery.authorizeClose`) or `dispose()`.
- A quit before `persistence.init()` finished writes nothing (`restored === false`), and `eBeforeQuit` is not subscribed yet then.
- A window destroyed in the middle of a restore loses only memory (cache protection is in memory; restore deletes no file).
- Restore prompts (board storage password) stay open in a hidden or cancelled window and are answered when it is shown.
- Board and session windows have no persisted pages; the gate only served their ready promise.
- Language reload: the document is replaced and restores from the written file. A failed save keeps a window whose restore goes on.
- `beforeunload` cancels work of a document that is about to be discarded; `recovery.cancel()` deletes nothing. It can go too.

Startup inputs that arrive while a quit saves may now be opened and not be written; today they are never opened.

So `close()`, `closed` and the boolean of `whenRestored()` are removed. `RecoveryPlaceholder.cancel` and `PageRestore.cancel` stay: `PageModel`
close and dispose use both.

## Close handshake, after

Phases, owned by `src/main/window-close.ts` (`WindowClose`, one per `OpenWindow`): `idle`, `starting`, `asked`, `saving`, `prompting`.

| Event | idle | starting | asked | saving | prompting |
|---|---|---|---|---|---|
| close request | gone: destroy; ready: ask (`asked`, 2 s); else `starting` (30 s) | ignore | ignore | ignore | ask again |
| ready / 30 s passed | | ask | | | |
| answer `saving` | ignore | ignore | `saving`, 40 s | 40 s again | `saving`, 40 s |
| answer `prompting` | ignore | ignore | no limit | no limit | stays |
| answer `cancel` / `close` | ignore | ignore | `idle`; `close` goes to `setCanQuit` | same | same |
| limit passed | | (ask) | destroy | destroy | |
| renderer gone | | destroy | destroy | destroy | destroy |
| document replaced | | keep waiting | start again | start again | start again |

- **Normal window:** `asked` → `saving` per step → `close` → hide to tray, or close.
- **Board window:** `saving` → `prompting` if it must ask → `cancel` (window stays, restore untouched) or `saving` → `close`.
- **Duplicate answer** (two requests, late reply): the phase is `idle`, ignored. The renderer also runs one save at a time.
- **Hidden to tray:** the answer set the phase to `idle`, so no timer runs on the hidden window.
- **`close()`** (test windows, limits): ends the handshake first and runs once.
- **Quit:** each window runs its own handshake. The US-2495 mark is set on every close request, also an ignored one. After `cancelQuit()` a
  late `close` answer keeps the window (US-2495); a limit still destroys a hung one.
- **Close during startup, before the handler exists:** nothing is sent until ready.
- **Event loop blocked** when asked (a running synchronous script): closed after 2 s, as today.

### Constants

```ts
/** Limits of the close handshake (ms). */
const CLOSE_LIMITS = {
    /** A starting window is asked once it is ready; after this it is asked anyway. */
    startupMs: 30_000,
    /** An asked renderer that does not answer is hung. */
    silenceMs: 2_000,
    /** One saving step, until the next "saving" answer. Longer than every step limit of the renderer. */
    savingStepMs: 40_000,
} as const;
```

Renderer steps (`save-window-state.ts`), each announced by `"saving"`: recording (new limit 30 s), page drafts (30 s), `writeState()` (local
atomic write, covered by the 40 s of main), data files (10 s).

**No window is destroyed while it progresses:** every renderer step limit is below `savingStepMs`, and each step re-arms it.
**Quit always ends** unless the user is being asked: the steps are a fixed number, so a window takes at most 30 s (start) + 2 s, or
30 s + 30 s + 40 s + 10 s of saving, windows run side by side, and US-2495 limits the disposal. `prompting` waits for the user by design; a crash ends it, and a
hang is ended by the next close request (2 s).

## Implementation plan

### 1. New `src/main/window-readiness.ts`

Owner of "can this window take work". Reuses `codedError`.

```ts
export const WINDOW_READY_TIMEOUT_MS = 30_000;
export interface WindowReadyWait { signal?: AbortSignal; timeoutMs?: number }

export class WindowReadiness {
    private status: "loading" | "ready" | "gone" = "loading";
    private readonly waiters = new Set<(error?: unknown) => void>();
    get isReady(): boolean; get isGone(): boolean;
    markReady(): void;          // ready; resolves the waiters
    documentReplaced(): void;   // loading; the waiters stay
    markGone(message: string): void; // gone; rejects them with codedError("window-unavailable", message)
    wait({ signal, timeoutMs }: WindowReadyWait = {}): Promise<void>;
    // ready: resolved; gone: rejected; timeout: codedError("timeout", "The window did not become ready."); abort: signal.reason
}
```

`wait` removes its waiter, timer and abort listener on every end.

### 2. New `src/main/window-close.ts`

Owner of the handshake table above, with `CLOSE_LIMITS`.

```ts
interface WindowCloseHost { readiness: WindowReadiness; ask(): void; destroy(): void }
export class WindowClose {
    request(): void;
    /** `true`: the window may now be closed or hidden. */
    answer(outcome: WindowCloseResolution["outcome"]): boolean;
    documentReplaced(): void;
    rendererGone(): void;
    end(): void;   // clear the timer, abort the startup wait, idle
}
```

The startup wait is `readiness.wait({ timeoutMs: startupMs, signal })`; on rejection: `isGone` → `destroy()`, else ask (an alive renderer that
never reported ready can still save).

### 3. `src/main/open-window.ts`

- Fields `readonly readiness = new WindowReadiness()`, `private readonly closing = new WindowClose({ readiness, ask: () => this.send("eBeforeQuit", undefined), destroy: () => this.close() })`.
- Remove `canQuit`, `quitTimeout`, `onRendererUnavailable`.
- Events:
  ```ts
  webContents.on("did-navigate", () => { this.readiness.documentReplaced(); this.closing.documentReplaced(); });
  webContents.on("render-process-gone", () => { this.readiness.markGone("The window's renderer is gone."); this.closing.rendererGone(); });
  webContents.on("did-fail-load", (_e, code, _d, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.readiness.markGone("The window failed to load.");
  });
  ```
  Order in `did-navigate`: readiness first, so the restarted handshake waits. Check during implementation that a failed load emits no
  `did-navigate` after `did-fail-load` (it would reset "gone").
- `close` listener: `event.preventDefault(); this.onCloseStart?.(); this.closing.request();` (plus the US-2495 mark, before `request()`). The
  dead code after it goes, with `this.window = null` / `onClose` there.
- `close()`: return when `this.window` is already null; call `this.closing.end()` and `this.readiness.markGone("The window closed.")` first.
- New `answerClose(outcome): boolean` (delegates to `closing.answer`).
- New `reloadIfGone(): void`: `if (this.readiness.isGone && this.window) { this.readiness.documentReplaced(); loadRendererDocument(this.window); }`.

### 4. `src/main/open-windows.ts`

- `OpenWindowData`: remove `whenReady`, `ready`, `rendererReady`. `attachWindow` loses the promise; `trackRendererAvailability` goes.
- Ready checks use `item.window.readiness.isReady`; `markRendererReady` calls `record.window.readiness.markReady()`; `windowOnClose` drops
  the `rendererReady` line.
- New:
  ```ts
  waitUntilReady = async (index: number, wait?: WindowReadyWait): Promise<void> => {
      const window = this.findWindowDataByIndex(index)?.window;
      if (!window) throw codedError("window-unavailable", `Window ${index} is closed.`);
      await window.readiness.wait(wait);
  };
  ```
- `whenNormalWindowReady`: `const window = this.ensureNormalWindow(); window.reloadIfGone(); await this.waitUntilReady(window.index);`
- `showWindowPage`: after open/focus, `try { await this.waitUntilReady(windowIndex) } catch (error) { console.warn(...); return; }`, then send.
- `resolveWindowClose`:
  ```ts
  // before: "prompting"/"cancel" clear quitTimeout, else setCanQuit
  const data = this.findWindowDataByWindow(browserWindow);
  if (!data?.window?.answerClose(result.outcome) || result.outcome !== "close") return;
  void this.setCanQuit(browserWindow, data.boardRoot || isTestInstance() ? true : result.canQuit);
  ```
- `setCanQuit`: remove the `quitTimeout` lines. The rest belongs to US-2495.

### 5. `src/main/renderer-rpc.ts`

Reuses `abortable` (`src/shared/abortable.ts`) and `openWindows.waitUntilReady`.

```ts
// before
if (extraReady) await extraReady;
else if (windowData?.whenReady) await windowData.whenReady;
...pendingRequests.create(timeoutMs ?? REQUEST_TIMEOUT_MS, signal, ...)

// after
const limit = timeoutMs ?? REQUEST_TIMEOUT_MS;
const startedAt = Date.now();
if (extraReady) await (signal ? abortable(extraReady, signal) : extraReady);
else if (windowData) await openWindows.waitUntilReady(windowData.index, { signal, timeoutMs: limit || undefined });
// a "timeout" from the wait is rethrown as codedError("timeout", RENDERER_REQUEST_TIMEOUT_MESSAGE)
const remaining = limit ? Math.max(1, limit - (Date.now() - startedAt)) : RENDERER_REQUEST_NO_TIMEOUT;
```

For a `{ webContents }` target, when the record's window after the wait has another `webContents`, throw `window-unavailable`.
`trackWebContents` also listens to `did-navigate`; the message for that event is `"The renderer window reloaded before it replied."`.

### 6. Other main waiters

- `launch-dispatch.ts`:
  ```ts
  /** Inputs whose window was lost; the next launch delivers them. */
  const undelivered: LaunchInput[] = [];

  async function openNormalInputs(inputs: LaunchInput[]): Promise<void> {
      const normalInputs = [...undelivered.splice(0), ...inputs.filter((input) => input.kind !== "board")];
      if (!normalInputs.length) return;
      try { await openWindows.whenNormalWindowReady(); }
      catch {
          try { await openWindows.whenNormalWindowReady(); }
          catch (error: unknown) { undelivered.push(...normalInputs); throw error; }
      }
      normalInputs.forEach(openNormalInput);
  }
  ```
  `openNewWindow`: `await openWindows.waitUntilReady(created.index);`.
- `mcp/ai-vision/main-root.ts` `open()`: `await openWindows.waitUntilReady(this.index, { timeoutMs: WINDOW_READY_TIMEOUT_MS });`.
- `mcp/ai-vision/test-window-operations.ts`: delete `WINDOW_READY_TIMEOUT`; `waitForWindow(index)` calls `this.windows.waitUntilReady` and maps
  `timeout` to "The test window did not become ready before the startup timeout." and `window-unavailable` to "The test window was closed or
  replaced; the run stopped.".
- `module-service-supervisor.ts`: the `find` also requires `!entry.window.readiness.isGone`; replace `waitForBoardSettingsReady` (delete it) with
  `waitUntilReady(data.index, { signal })`, mapping a failure that is not the signal's to
  `new ServiceError("window-unavailable", "The renderer became unavailable.")`. `waitOnWebContents` keeps one use; drop its `onGone` argument.
- `BrowserSessionService.openInBrowserTab`: `await openWindows.waitUntilReady(created.index, { timeoutMs: WINDOW_READY_TIMEOUT_MS })`, errors to
  `sessionError("not-found", "No Persephone window is available.")`.
- `board-host/rpc/refresh-tree.ts`: `.catch((): number => 0)` on each request to another window.

### 7. IPC

- `ipc/contracts/window.ts`: add `| { outcome: "saving" }` to `WindowCloseResolution`; add `openNewWindow` to `windowTimeoutExemptions`
  ("Waits for the new window's renderer."). `window.persephone` does not change: no bridge bump.

### 8. Renderer

- `api/window.ts` `resolveWindowClose(outcome: "saving" | "prompting" | "cancel" | "close")`.
- `api/internal/save-window-state.ts`: `saveWindowStateForShutdown(onStep: () => void = () => {})`; remove `SLOW_SAVE_MS` and its timer; add
  `RECORDING_LIMIT_MS = 30_000`.
  - `onStep()`, then the recording stop/cancel inside `try` with the limit; a failure is logged and the save goes on.
  - `onStep()` before `savePages`, before `writeState()` (pass `onStep` to `savePages`) and before `flushDataFiles()`.
- `api/internal/RendererEventsService.ts`:
  ```ts
  private closing?: Promise<void>;
  private closeAnswer: "saving" | "prompting" = "saving";

  private reportClose = (answer: "saving" | "prompting"): void => {
      this.closeAnswer = answer;
      appWindow.resolveWindowClose(answer);
  };

  /** Main asks again while the user is asked: repeat where we are, never save twice. */
  private handleBeforeQuit = (): void => {
      if (this.closing) { appWindow.resolveWindowClose(this.closeAnswer); return; }
      this.reportClose("saving");               // before anything that can take time
      this.closing = this.runClose().finally(() => { this.closing = undefined; });
  };
  ```
  `runClose` is today's body without `pages.startupRestore.close()`; the board branch uses `reportClose("prompting")`; both call
  `saveWindowStateForShutdown(() => this.reportClose("saving"))`. `handleReloadForLanguage` loses its `close()` line.
- `api/pages/StartupPageRestore.ts`: remove `close()`, `closed` and its two checks; `whenRestored(): Promise<void>`, comment
  "Resolves when restore settled and the window was acknowledged."
- `api/app-startup.ts`: `await ...whenRestored(); await autoloadService.loadScripts();` and
  `void pages.startupRestore.whenRestored().then(async () => { ... });`.
- `src/renderer.ts`: remove the `beforeunload` listener.
- `api/pages/PagesLifecycleModel.ts` `openPathInNewWindow`: `void guard(t("api.failedToOpenFile"), () => api.openNewWindow(filePath));`.

### 9. Developer docs

`doc/architecture/key-files.md` (rows for the two new files), `folder-structure.md` (the two files; drop nothing else),
`pages-architecture.md` only if it mentions the gate closing.

## Tests

New file `integration-test/tests/core/session/window-wait-and-close.test.mjs`, all `requires: ["launch"]`. Main-process steps use
`ctx.app.main.script.execute` with the `main.scripting.enabled` guard of `shell-helpers.mjs`. Run once before the fix and once after.

| Test | Steps | Fails today because | Deterministic by |
|---|---|---|---|
| a window hidden while its tabs restore finishes restoring | The test starts its own `node:http` server; opens `http://127.0.0.1:<port>/held.txt` as a page; waits until the state file has it. Sets the server to hold, reloads window 0 from main, waits until the server got the request. In main: replace `openWindows.setCanQuit` with `async (w) => w.hide()` (test instances always quit otherwise), call `window.close()`, wait until hidden. Release the response, show the window, check the content, then `launchSecondInstance([file])` and wait for the file's page. Restore `setCanQuit` in `finally`. | The page stays "loading" and the launched file never opens. | The restore waits on the held response; the request at the server proves the window is ready (restore starts after `windowReady`). |
| a window that is still finishing a recording is not destroyed | Start a window recording. Through `window.screen.evaluate`, wrap `window.electron.ipcRenderer.sendMessage` to send `finalizeWindowRecording` 3.5 s late. `ctx.restartApp()`. Check that the recordings folder has one completed recording; delete it. | The window is destroyed at 2 s, so the finalize is never sent. | 3.5 s is above the 2 s of today and below the 5 s shutdown limit of the launcher. |
| a call to a window whose renderer crashed before it was ready fails | In main: `createWindow()`, await its `did-navigate`, `forcefullyCrashRenderer()`. Call `windows[<index>].pages.all` with a 10 s timeout and expect an error. Close the window from main. | The call waits for `whenReady` for ever. | The crash happens before `windowReady` can be sent; verify in the pre-fix run, and if `windowReady` wins, crash on `did-start-loading`. |
| a launch with a file reaches a window whose renderer crashed | In main: crash window 0's renderer, wait for `render-process-gone`. `launchSecondInstance([file])`; wait for the page with that file. | `eOpenFile` goes to the dead renderer. | The crash event is awaited before the launch. |

If the `http` URL does not open as a text page with an HTTP pipe, create it by script with `io.createPipe(new io.HttpProvider(url))`.
Not covered by a test: a second close during a prompt and the startup-close wait (no stable way to hold a renderer before `windowReady`);
check them live once.

## Concerns (resolved)

- **A crashed window is loaded again only by a launch.** A page that crashes the renderer on restore gives at most one load per launch.
- **A launch whose renderer crashes after it pulled `getStartupInputs()`** loses those inputs, as today. Not in scope.
- **A window closed by the user while a launch waits for it:** the retry opens a normal window again, so the file is not lost.
- **MCP during a slow cold start** can now time out where it waited before; the timeout message is the existing one. The renderer's
  `pendingAfterMs` is computed from the full timeout, so such a call reports a timeout and not `pending`. Accepted.
- **Reload during a close** (language reload, dev full reload): the new document is asked again, so the close and a quit are not forgotten.
- **Recording that takes over 30 s to finalize** is left unfinished and the pages are saved; the recording is the smaller loss.
- **`openPlayer` recordings** stopped by a close still add their player page before the state is written, as today.
- **Overlap with US-2495:** the `close` listener, `resolveWindowClose` and `setCanQuit`. Apply on top of its code; its mark must be set even when
  `WindowClose.request()` ignores the request.
- **Seen, not fixed:** `requestRenderer` without a target takes the first normal window even when its renderer is gone (it now fails at once).

## Acceptance criteria

- [x] No `whenReady`, `ready`, `rendererReady`, `canQuit`, `quitTimeout` or `startupRestore.close` left.
- [x] A wait ends with `window-unavailable` when the window closes, crashes or fails to load; `requestRenderer` keeps its timeout and signal
      during the wait and fails pending requests on reload.
- [x] A launch with a file is opened or kept and logged, never dropped silently.
- [x] A window that answers `saving` is destroyed only after 40 s without a next answer; a silent one after 2 s.
- [x] Hide to tray, a cancelled board close and a failed language reload leave restore and file opens working.
- [x] MCP error codes and the test-window messages are unchanged.
- [x] `npm run typecheck`, `npm run lint`; the four new tests pass (they failed before).

## Files changed

| File | Change |
|---|---|
| `src/main/window-readiness.ts` | New: `WindowReadiness`, `WINDOW_READY_TIMEOUT_MS` |
| `src/main/window-close.ts` | New: `WindowClose`, `CLOSE_LIMITS` |
| `src/main/open-window.ts` | Uses both; events; `close()` once; `answerClose`, `reloadIfGone` |
| `src/main/open-windows.ts` | `waitUntilReady`; record fields removed; answer routing |
| `src/main/renderer-rpc.ts` | Wait inside timeout/signal; fail on `did-navigate` |
| `src/main/launch-dispatch.ts` | Retry and keep undelivered inputs |
| `src/main/mcp/ai-vision/main-root.ts` | Bounded wait |
| `src/main/mcp/ai-vision/test-window-operations.ts` | `waitUntilReady`, same messages |
| `src/main/module-service-supervisor.ts` | Skip gone windows; one wait |
| `src/main/browser-session/BrowserSessionService.ts` | Bounded wait |
| `src/main/board-host/rpc/refresh-tree.ts` | Tolerate a failing second window |
| `src/ipc/contracts/window.ts` | `"saving"`; timeout exemption |
| `src/renderer/api/window.ts` | `"saving"` |
| `src/renderer/api/internal/save-window-state.ts` | Step reports; recording limit and isolation |
| `src/renderer/api/internal/RendererEventsService.ts` | One close at a time; no gate |
| `src/renderer/api/pages/StartupPageRestore.ts` | `close()` removed |
| `src/renderer/api/pages/PagesLifecycleModel.ts` | Guard on open in new window |
| `src/renderer/api/app-startup.ts` | `whenRestored()` without a boolean |
| `src/renderer.ts` | `beforeunload` listener removed |
| `integration-test/tests/core/session/window-wait-and-close.test.mjs` | New tests |
| `doc/architecture/key-files.md`, `folder-structure.md` | New files |

## Files that need no change

`PageRestore.ts`, `PageRecovery.ts`, `RecoveryPlaceholder.ts`, `PagesPersistenceModel.ts`, `PageModel.ts`, `window-recording.ts`, `data-files.ts`,
`page-move.ts`, `capability-router.ts`, `capability-registry.ts`, `webcontents-lifetime.ts`, `board-settings-adapter.ts`,
`BrowserSessionWindow.ts`, `mcp/renderer-call.ts`, `tray-service.ts`, `window-names.ts`.

## Test results

`npm run test:ui -- --area core/session --test "waiting and closing"`:

| Test (`waiting and closing: ...`) | Before | After |
|---|---|---|
| a window hidden while its tabs restore finishes restoring | fail: the restored page stays empty | pass |
| a window that is still finishing a recording is not destroyed | fail: no completed recording | pass |
| a call to a window that crashed before it was ready fails | fail: the MCP request times out | pass |
| a launch with a file reaches a window whose renderer crashed | fail: the file never opens | pass |

The hidden-window test keeps the real `setCanQuit` and passes `canQuit: false` to it, so that the tray path runs
in a test instance.

Hand checks in the isolated instance:

- A window closed right after it was created is asked once it is ready (2.1 s later) and saves; it is not destroyed
  while starting.
- A failed load emits `did-fail-load` and no `did-navigate`; the window counts as gone and a close destroys it.
- A second close while a board window asks about a modified file asks again, the renderer repeats "prompting" and
  the window stays; after "Cancel" it stays and can be asked again.

`npm run typecheck` and `npm run lint` pass.

Behaviour that follows from the design: in addition to the steps in the plan, a failed load ends a close handshake
(`rendererGone`), and `WindowReadiness.markReady` is ignored for a window that is gone.
