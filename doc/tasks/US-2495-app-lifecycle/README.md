# US-2495: `AppLifecycle` (startup gate, quit state, one disposal)

Epic: [EPIC-263](../../epics/EPIC-263.md). Findings: MAIN-1, MAIN-B1, MAIN-B11 in
[01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md). All three are present in the code.

## Differences from the epic design

1. **Window names.** The epic says that closing the last window with close-to-tray off is not a quit state. Today
   `WindowNames` keeps the name on that close only because `setCanQuit` sets `doQuit`. So the name rule becomes "keep the
   name when quitting, or when no other normal window is open". Without this the last window loses its name on every exit.
2. **"Read" mark in `restoreState`.** The mark is set after `this.windows` holds the loaded list, not merely after
   `loadState()` returned: a throw between the two would let `saveState()` write an empty list. A renumbered window is
   also saved at once (see Background, `restoreState`).
3. **A launch while quitting also focuses the windows the quit is still waiting for.** A queued launch alone does
   nothing visible, and a board window's question can be behind other programs.
4. **`quitting` can stay on** when a window that answered "prompting" or "saving" loses its renderer: no answer and no
   timer are left. Closing that window (Alt+F4, 2 s timer) still ends it. US-2496 owns the renderer-loss handling and must
   call `appLifecycle.cancelQuit()` or close the window there. Until then held launches wait.
5. **Not changed:** `windowOnClose` removes a window without modified or pinned pages from the list also when the close
   comes from a quit. That is existing product behaviour and not one of the findings, although the epic goal "no quit can
   write a partial window list" can be read to include it. Changing it is the user's decision.

## Goal

One owner in main for start, quit and disposal, so that no launch, quit or failing service can overwrite the window list,
skip disposal or leave an app without a window.

## Background

### Today

| Where | What it does |
|---|---|
| `src/main/main-setup.ts` | `before-quit` sets `openWindows.doQuit`; `ready` awaits `components.whenReady()` then `startMainServices("ready")`; `will-quit` disposes; `second-instance` calls `handleSecondInstance` directly |
| `src/main/main-services.ts` | Table of services; no `try` per row; `disposeMainServices` drops returned promises |
| `src/main/open-windows.ts` | `doQuit`, `createWindow`, `openBoardWindow`, `restoreState`, `saveState`, `setCanQuit`, `resolveWindowClose` |
| `src/main/window-names.ts` | Reads `owner.doQuit` to keep names over a quit |
| `src/main/pipe-server.ts` | `handleMessage` acts at once |
| `src/main.ts` | A throw from `setupMainProcess()` shows the "Invalid application profile" box and quits |

### Callers that can create or reveal a window

| Caller | Path | Before `restoreState`? |
|---|---|---|
| Second instance | `handleSecondInstance` → `bringToFront` → `ensureNormalWindow` → `createWindow`; board input → `openBoardWindow` | **Yes** (MAIN-B1) |
| Pipe (`OPEN`, `BOARD`, `SHOW`, `DIFF`) | `handleMessage` | No in today's row order (the server starts after restoration). Gated anyway |
| Tray click / "Show App" | `showWindows`, live windows only | No (tray starts after restoration); never creates |
| IPC `openNewWindow`, `openBoardWindow`, `showWindowPage`, page move, board browser session, snip | renderer request | No: needs a renderer |
| MCP `windows[i].open()`, test windows | `main-root.ts`, `test-window-operations.ts` | No: the test MCP server starts after the ready rows; the other server is started by a renderer |
| Capability `reveal`, `drag`/page move | renderer or service request | No: needs a window |

With the guard, a too early call of `createWindow` or `openBoardWindow` throws before a `BrowserWindow` exists, and
`saveState()` writes nothing. `ensureNormalWindow`, `bringToFront`, `whenNormalWindowReady` and `showWindowPage` go
through `createWindow`, so they need no check of their own. Today `openBoardWindow` before `restoreState` would also be
lost, because `restoreState` replaces `this.windows`.

Electron order: `second-instance` is emitted only after `ready` (`electron.d.ts`, `second-instance`). The listener is
registered synchronously in `setupMainProcess`, so no event is missed. After `ready` two awaits come before
`restoreState`: `components.whenReady()` (long on a first start) and the recording-service row, which puts every later
ready row into a `.then` chain. A second launch in that time reaches `createWindow` with an empty list and saves it.

### `restoreState` failure cases

| Case | Today and after |
|---|---|
| List locked | `loadSync` retries, returns `[]` with `locked`. Window 0 is created; its save first keeps the unread file aside (`keepAsideSync`) and, when that fails too, only warns, so the file stays. No change |
| List damaged | Moved aside with a notice, `[]` is returned. No change |
| `loadState` throws (data folder unusable) | Nothing was read: with the guard no window can be created. The row is required, so the start stops with a message |
| Window construction throws | Today: unhandled rejection, no window, no tray, no pipe, lock held. After: the row is required → message and exit; the list on disk is unchanged |
| Throw after a renumber | **Data loss today:** `changeIndex(5, 0)` renames the state file; if `createWindow` throws, the list still says 5, and the next start's `changeIndex(5, 0)` first runs `deleteState(0)`, which deletes the renamed file. Fix: `saveState()` right after a successful renumber |

### Quit: event order today

From Electron's `Browser` behaviour (`app.quit()` clears its quit flag when a window prevents `close`). Not observed in
this investigation; the design below does not depend on the order of the window answers.

`app.quit()`, one window:
1. `before-quit` → `doQuit = true`.
2. `close` for each window, after the page's `beforeunload` round trip. The handler prevents it, so **this quit will not
   emit `will-quit`**; it sends `eBeforeQuit` and arms the 2 s timer.
3. The renderer saves and answers `resolveWindowClose` → `setCanQuit` → awaits the tray → `OpenWindow.close()` →
   `onClose` → `destroy()` (`closed`, no `close`).
4. Last window gone → `window-all-closed` → `app.quit()` → `before-quit` again → `will-quit` (prevented, gate) →
   `app.quit()` → `before-quit` → `will-quit` again → exit.

| Case | Difference |
|---|---|
| Several windows | Each `close` is prevented; each answers on its own; with `doQuit` none hides; `window-all-closed` follows the last one |
| Board windows | Asked the same way; `setCanQuit` closes them before the hide logic. They do not count for "last normal window" |
| Tray → Quit | `requestQuit` sets `doQuit`, then as above |
| Close last window, close-to-tray on | No `before-quit`. `close` prevented → answer `canQuit: false` → hide |
| Close last window, close-to-tray off | No `before-quit` first. `canQuit: true` → `doQuit = true` → close → `window-all-closed` → as step 4. With board windows open the app stays running with `doQuit` stuck on |
| Cancel (board window) | `resolveWindowClose("cancel")` only stops that window's timer; `doQuit` stays on (MAIN-B11). Other windows still saving answer later and close |

## Implementation plan

### 1. New `src/main/app-lifecycle.ts` (owner of state, gate and the disposal run)

A leaf module (imports only `../shared/utils`), so `open-windows.ts` can import it.

```ts
export interface Disposer { readonly name: string; dispose(): void | Promise<void> }

class AppLifecycle {
    // state: "starting" | "running" | "quitting"  (derived from `started` and `quitting`)
    get isQuitting(): boolean;
    get isDisposing(): boolean;   // true from the first line of dispose()
    get isDisposed(): boolean;    // true when the run ended or the limit passed
    markStarted(): void;          // then runs the queue, unless quitting
    /** Runs now, or holds. Returns false when a quit holds it (not yet disposing). */
    launch(run: () => void): boolean;
    beginQuit(): void;            // idempotent
    cancelQuit(): boolean;        // false when not quitting or already disposing; else runs the queue (if started)
    onQuitCancelled(listener: () => void): void;
    dispose(disposers: readonly Disposer[], drain: () => Promise<unknown>, limitMs: number): Promise<void>;
}
export const appLifecycle = new AppLifecycle();
```

- Each held or immediate `run` is called in its own `try` (log "Launch failed: …").
- `dispose()`: sets the disposing flag and `quitting`; drops held launches with one `console.warn` naming the count (a
  launch arriving later is logged and dropped the same way); calls every disposer **synchronously in list order**:

```ts
const pending = new Set<string>();
const started = disposers.map(async ({ name, dispose }) => {
    pending.add(name);
    try { await dispose(); }
    catch (error) { console.warn(`Disposal of "${name}" failed: ${errMessage(error)}`); }
    pending.delete(name);
});
const work = Promise.all(started).then(drain);
```

  then races `work` against `limitMs`, clears the timer, logs the names still pending when the limit wins, and sets
  `isDisposed`. An `async` map callback runs up to its first `await` inside `map`, so all disposers have started before
  the limit timer exists, and a synchronous throw is caught.

### 2. `src/main/main-setup.ts`

```ts
app.on("before-quit", () => { appLifecycle.beginQuit(); liftGpuCrashLimitForQuit(); });
```

- `onQuitCancelled`: `app.commandLine.removeSwitch("disable-gpu-process-crash-limit")`, only when
  `liftGpuCrashLimitForQuit` added it (it returns early when the user passed the switch).
- Setup phases, `installClientCertificatePolicy()` and `controller.init()` go in one `try`; the catch calls
  `failStartup(error)` and returns. This replaces the wrong "Invalid application profile" box from `src/main.ts`.
- Ready handler: `try { await startMainServices("ready"); } catch (error) { failStartup(error); return; }`, then
  `appLifecycle.markStarted()`, then the test MCP start as today.

```ts
/** No new message text: the product name, the service name and the error. */
function failStartup(error: unknown): void {
    console.error(error);
    if (!isTestInstance()) dialog.showErrorBox("Persephone", errMessage(error));
    app.exit(1);
}
```

- `will-quit`, replacing the two flags and both `disposeMainServices` calls:

```ts
app.on("will-quit", (event) => {
    if (appLifecycle.isDisposed) return;
    event.preventDefault();
    if (appLifecycle.isDisposing) return;
    void appLifecycle.dispose(mainDisposers(), drainMainWrites, SERVICE_QUIT_GATE_TIMEOUT_MS).finally(() => {
        try { moduleServiceSupervisor.forceKillAllSync(); }
        catch (error: unknown) { console.warn(`Module service force-kill failed: ${errMessage(error)}`); }
        app.quit();
    });
});
```

- `second-instance`: keep the `hasTestInstanceOptions` filter, then
  `receiveLaunch(() => handleSecondInstance(stripTestInstanceOptions(commandLine), workingDirectory))`.

### 3. `src/main/launch-dispatch.ts`, `src/main/pipe-server.ts`

```ts
/** A launch from outside (second instance, pipe). */
export function receiveLaunch(run: () => void): void {
    if (!appLifecycle.launch(run)) openWindows.revealWindowsAskedByQuit();
}
```

`pipe-server.ts` `handleConnection`: `handleMessage(line)` → `receiveLaunch(() => handleMessage(line))`.

### 4. `src/main/main-services.ts`

- `MainServiceRow` gets `readonly required?: true`.
- Every start runs through one function; `startMainServices` keeps its chaining:

```ts
function startRow(row: MainServiceRow): Promise<void> | undefined {
    if (appLifecycle.isDisposing) return undefined;
    const failed = (error: unknown): void => {
        console.error(`Main service "${row.name}" failed to start: ${errMessage(error)}`);
        if (row.required) throw new Error(`${row.name}: ${errMessage(error)}`, { cause: error });
    };
    try {
        const result = row.service.start?.();
        return result ? Promise.resolve(result).catch(failed) : undefined;
    } catch (error) { failed(error); return undefined; }
}
```

A required setup row throws synchronously to the `try` of step 2 (all setup rows are synchronous). A required ready row
rejects the returned promise, and the later rows are skipped.

| Row | Required | Reason |
|---|---|---|
| virtual desktop placement | no | Test instances only; it exits by itself on a bad selector |
| unseen mode, desktop awareness | no | Test aid; desktop visibility hint |
| board origin lookup | no | One assignment; without it a popup is treated as unattributed, the stricter case |
| audio, terminal | no | One feature each; its calls fail on their own |
| capability routing, module-service settings listener | no | Board features fail closed |
| permission policy | **yes** | Security: without it Electron grants web permissions by default |
| browser user agent | no | Cosmetic for sites |
| board trust consumers | **yes** | Security: revoking trust would not stop services or file access |
| board / site-extension trust initialization | no | Already catch; nothing is trusted when they fail |
| Windows environment | no | The inherited environment stays |
| privileged protocol schemes | **yes** | Origins and CSP of board, preview and remote-resource schemes; cannot be done after `ready` |
| private MCP endpoint | no | Only stores its dependencies; agent feature |
| browser service (composition), browser network service | **yes** | Session hooks and per-page network handling of the browser |
| download service | no | Electron's own download dialog remains |
| ready protocol handlers | **yes** | The app's own pages load from them |
| recording service, stale data temporaries, test-mode logs | no | Cleanup and logging |
| window restoration | **yes** | No window can follow without the list; exit is the visible outcome and the next start retries |
| tray setup | no | A second launch still reveals the app |
| pipe server | no | The single-instance hand-over still works |
| startup maintenance, board catalog refresh scheduler | no | Background work |

- Replace `disposeMainServices` and `MainServiceDisposalPhase` use from outside with:

```ts
export function mainDisposers(): Disposer[] {
    const rows = (phase: MainServiceDisposalPhase): Disposer[] => mainServiceTable
        .filter((row) => row.disposalPhase === phase && row.service.dispose)
        .map((row) => ({ name: row.name, dispose: () => row.service.dispose?.() }));
    return [
        ...rows("before-gate"),
        { name: "module services", dispose: () => moduleServiceSupervisor.disposeAll() },
        { name: "board storage", dispose: flushBoardStorage },
        ...rows("quit").reverse(),
    ];
}

/** Writes that are not atomic with the call that started them, including those a disposer started. */
export function drainMainWrites(): Promise<unknown> {
    return Promise.all([JsonFileStore.drainSaves(), flushClipboardHistory()]);
}
```

Also change the table rows that drop a promise (`() => x.dispose()` already returns it; keep every `dispose` returning its
value, no `void`).

### 5. `src/main/json-file-store.ts`, `src/main/clipboard-service.ts` (owners of their drain)

```ts
const pendingSaves = new Set<Promise<void>>();   // all stores

save(value: T): Promise<void> {
    const result = this.queue.run(async () => { /* unchanged */ });
    const settled = result.then((): void => undefined, (): void => undefined);
    pendingSaves.add(settled);
    void settled.then(() => { pendingSaves.delete(settled); });
    return result;
}

static async drainSaves(): Promise<void> {
    while (pendingSaves.size) await Promise.all([...pendingSaves]);
}
```

`clipboard-service.ts`: `export const flushClipboardHistory = (): Promise<void> => mutationQueue.drain();` (history
payloads and index are written through this queue).

Other writers need nothing: board storage has its own step; `windowStates`, window geometry and `saveState` are
synchronous; recordings are ended by the renderer before its window closes; `board-log.ts` only loses the last log
lines. A save that waits in a higher queue and has not yet reached `JsonFileStore.save()` is covered only while another
save is pending; the trust and catalog services call it at once in the normal case.

### 6. `src/main/open-windows.ts`

- Remove `doQuit`. Add `private listRead = false` and `private readonly askedByQuit = new WeakSet<OpenWindow>()`.
- `createWindow`, `openBoardWindow`: first line `if (!this.listRead) throw new Error("The window list has not been read.");`
  (for `openBoardWindow`, after the existing-window check is fine).
- `saveState`: `if (!this.listRead) return;`
- `restoreState`:

```ts
const windows = this.loadState();
this.windows = windows;
this.listRead = true;
if (windows.length === 1 && windows[0].index !== 0 && windowStates.changeIndex(windows[0].index, 0)) {
    windows[0].index = 0;
    this.saveState();
}
this.nextWindowIndexValue = Math.max(0, ...windows.map((window) => window.index + 1));
if (constructNormalWindow) this.ensureNormalWindow();
```

- `src/main/window-states.ts` `changeIndex`: a kill between the rename and `saveState()` leaves the list at the old index and the file at the
  new one, and the next start would delete it. So `changeIndex` first checks the old file: when it does not exist, return `true` and touch
  nothing (the file under the new index, if any, is the renamed one). Only then `deleteState(newIndex)` and the rename, as today.
- One rule, used by `refreshTrayForClose`, `setCanQuit` and the names (guardrail 8):
  `private isLastNormalWindow(record) { return !this.windows.some((o) => o !== record && !o.boardRoot && o.window); }`
- `registerWindowCloseStart`: `onCloseStart` also records the mark:
  `if (appLifecycle.isQuitting) this.askedByQuit.add(window); else this.askedByQuit.delete(window);` then the tray refresh.
  No change to `open-window.ts`.
- `requestQuit`: `appLifecycle.beginQuit(); app.quit();`
- `resolveWindowClose`: `prompting` as today. `cancel` also does:

```ts
this.askedByQuit.delete(win);
if (appLifecycle.cancelQuit() && !this.anyVisible()) {
    this.ensureNormalWindow();
    this.makeVisible();   // no focus steal from the window the user just answered in
}
```

- `setCanQuit`, after the `await` (check after waiting):

```ts
const data = this.findWindowDataByWindow(browserWindow);
const openWindow = data?.window;
if (!data || !openWindow) return;
const keepAfterCancel = this.askedByQuit.has(openWindow) && !appLifecycle.isQuitting;
const hide = !data.boardRoot && this.isLastNormalWindow(data) && closeResult !== "quit" && !appLifecycle.isQuitting;
if (keepAfterCancel || hide) {
    this.askedByQuit.delete(openWindow);
    if (openWindow.quitTimeout) { clearTimeout(openWindow.quitTimeout); openWindow.quitTimeout = null; }
    if (hide && !keepAfterCancel) openWindow.window.hide();
    return;
}
openWindow.close();
```

- New: `revealWindowsAskedByQuit()` — `focus()` on every record whose window is in `askedByQuit` (windows that answered
  "close" are already gone).
- New: `keepsNameAfterClose(record) { return appLifecycle.isQuitting || this.isLastNormalWindow(record); }`
- Update the doc comments of `setCanQuit` and `requestQuit`.

### 7. `src/main/window-names.ts`

`WindowNameOwner.doQuit: boolean` → `keepsNameAfterClose(record: WindowNameRecord): boolean`; in the `closed` listener
`if (this.owner.keepsNameAfterClose(record)) return;`.

### 8. Docs

- `doc/architecture/pages-architecture.md`: the guard table (`doQuit` → quit state) and the cancel behaviour.
- `doc/architecture/overview.md` (main startup paragraph): `app-lifecycle.ts` owns gate, quit state and the one disposal.
- `doc/architecture/key-files.md`: row for `app-lifecycle.ts`; adjust the `main-setup.ts` row. `folder-structure.md`: add the file.

No guide, translation or `BOARD_BRIDGE_VERSION` change.

## Disposers (today's start order)

| Disposer | Async | Returns | Can throw | Depends on another |
|---|---|---|---|---|
| path watch | no | void | watcher close | no |
| private MCP endpoint | yes | promise; waits for `server.close` | rejects | no |
| module services | yes | promise | rejects | no |
| board storage | yes | queue drain | never rejects | service writes stop when their channels close, synchronously in the step above |
| clipboard | no | void | unlikely | no |
| keep screen awake | no | void | unlikely | no |
| Mneme | no | void | unlikely | no |
| video stream | no | void | unlikely | no |
| board pipe | no | void | unlikely | no |
| MCP HTTP server | yes | coalesced promise; waits for `server.close` | rejects | no |
| board catalog scheduler | no | void | no | no |
| pipe server | no (socket unlink follows the `close` event) | void | unlikely | no |
| test-mode logs | no | void | unlikely | no |
| board ports | no | void | unlikely | no |
| command runner | no | void (`treeKill`) | unlikely | no |
| Tor | no | void | unlikely | no |
| download service | no | void (guarded `rmSync`) | no | no |
| terminal | yes | promise, up to 2 s, then kills the host | rejects | no |
| audio | no | void | unlikely | no |
| browser sessions | yes | `allSettled` | no | no |
| desktop awareness, unseen mode, virtual desktop placement | no | void | unlikely | no |

No disposer awaits another, so starting all in order and awaiting together keeps today's behaviour.

**One run is enough.** The second `will-quit` came from the gate's own `app.quit()`. Its extra calls only (a) repeated
calls on disposed services, which are no-ops, and (b) could catch something started during the gate. Nothing can start
it: `will-quit` means all windows are gone, service channels close synchronously in `disposeAll()`, and the one outside
trigger, a second launch, is now dropped (today it creates a window during the gate). A private download that became
saveable during the gate is removed by the startup cleanup. The second run also never finished the async disposers that
the first had started; they are now awaited.

**Time limit.** Disposers, then the drain, race `SERVICE_QUIT_GATE_TIMEOUT_MS` (5 s). A disposer that never settles
means the drain is not awaited, but queued writes run during those 5 s regardless. `forceKillAllSync` still follows.

## Seams for US-2496 (not changed here)

`OpenWindow`'s `close` handler and `quitTimeout`; the `prompting` branch of `resolveWindowClose`; `attachWindow`'s
`whenReady`/`ready`; `markRendererReady`; `trackRendererAvailability` (`onRendererUnavailable`, see difference 4);
`whenNormalWindowReady`; `openNewWindow`'s `await created.whenReady`; `showWindowPage`; `WindowNode.open()` in
`mcp/ai-vision/main-root.ts`; `TestWindowOperations.waitForWindow`.

## Tests

New file `integration-test/tests/shell/lifecycle/lifecycle.test.mjs`, all `requires: ["launch"]` (the second test also
`"windows"`). Main-process code is patched with `ctx.app.main.script.execute` (scope has `electron`, `openWindows`,
`torService`, `downloadService`; files through `process.getBuiltinModule("node:fs")`). Each test leaves the app restarted.

1. **"a cancelled quit holds a second launch and keeps close-to-tray working"** (B11, gate). Script: wrap
   `openWindows.mainWindow.send` so that only `eBeforeQuit` is swallowed (the window then stays unanswered),
   `electron.app.quit()`, wait 500 ms, `openWindows.resolveWindowClose(win, { outcome: "prompting" })` (stops the 2 s
   timer). Then `ctx.launchSecondInstance([file])`, wait 1 s, assert the file is not open. Script: resolve
   `{ outcome: "cancel" }`; wait until the file is open. Script: `await openWindows.setCanQuit(win, false)` (the test
   instance forces `canQuit` only on the renderer's answer), return `win.isVisible()`; expect `false` and the app alive.
   Today: the file opens at once, and the window closes instead of hiding.
2. **"a window that answers after a cancelled quit stays open"**. Open a second window, swallow `eBeforeQuit` in both,
   quit, `cancel` from the second, then `await openWindows.resolveWindowClose(first, { outcome: "close", canQuit: true })`;
   after 500 ms both windows exist. Today the first closes.
3. **"quit runs each disposer once, waits for it and survives a throwing one"**. Script: add a no-op
   `process.on("uncaughtException")` (keeps today's code from opening Electron's error box); `torService.shutdown`
   appends `tor` to a marker file and throws; `downloadService.dispose` returns a promise that appends `download` after
   1.5 s. `ctx.restartApp(read marker)`; expect exactly `tor, download`. Today `download` is missing (and `tor` repeats).
4. **"a launch during the quit creates no window"**. Script: `torService.shutdown` appends `holding` and returns a 4 s
   promise; `electron.app.on("browser-window-created")` appends `window`; `setTimeout(app.quit, 200)`. Poll the marker
   for `holding`, then `ctx.launchSecondInstance()` (exit code 0), then `ctx.restartApp(read marker)`; no `window` line.
   Today fails because nothing holds the quit, so the second launch becomes the app and times out.
5. **"the last window keeps its name over a restart"** (guard for difference 1; passes today). Set `windows[0].name`,
   `ctx.restartApp()`, read it, set `null`.

Not feasible:
- **A launch before the list is read.** It needs a second process in the window between the lock and `restoreState`, and
  nothing outside the app can hold that window open. A test-only startup delay in the product is not worth it. The
  implementer checks once by hand with a temporary `await` before `startMainServices("ready")` in the isolated instance
  (second launch during the delay, then compare `openWindows.json`), and removes it.
- **A failing start row, a throwing window construction:** no way to inject a fault before the first script can run.
- **The JSON drain:** losing the race without it is not deterministic.

## Concerns (resolved)

| Question | Resolution |
|---|---|
| Awaited disposers could make every quit slow: `server.close` of the MCP server and of the private endpoint waits for open agent connections | Not accepted: a launch in that time is dropped, so the user cannot start the app again. Both closes also call `closeAllConnections()` after their sessions were closed. The implementer times one quit of the isolated instance with an MCP client connected; it must stay under about 1 s |
| A held launch is lost when the quit finishes | Per the epic: dropped with a log line. Relaunching would restart the app the user just quit |
| Late `close` event after a cancel (window not yet marked) | The mark is set when the `close` handler runs; a cancel needs a user's answer, far later than the `beforeunload` round trip |
| A window that closed before the cancel | Stays closed; if no normal window is left one is created from the saved record |
| Hung window after a cancel | Still destroyed by the 2 s timer: it gives no answer (US-2496 rules) |
| A window kept after a cancel had already closed its restore gate | CORE-B16, US-2496 |
| `showErrorBox` text | Product name and technical error only; no catalog message. Test instances skip the box |

Seen, not fixed (not verified by running): `capability-router.ts` aborts open capability calls at `before-quit` even when
the quit is then cancelled; `app.quit()` also closes the hidden audio and browser-session windows before a cancel;
`window-all-closed` counts those hidden windows; the tray's "Show App" does nothing when the last normal window was closed
while a board window stays open.

## Acceptance criteria

- A second launch or pipe message during startup or quit is held; it never saves a window list that was not read.
- Before the list is read, `createWindow`/`openBoardWindow` throw and `saveState` writes nothing.
- A failing optional row is logged and the start continues; a failing required row shows the error and exits.
- After a cancelled quit: a normal window is on screen, close-to-tray hides, late answers keep their windows, held
  launches run.
- Each disposer runs once; a throwing or hanging one does not stop the others; pending saves are awaited; quit ends
  within the limit.
- Window names survive a quit and the close of the last window. `doQuit` no longer exists.
- `npm run typecheck`, `npm run lint` pass; the new tests fail before (1-4) and pass after.

## Files changed

| File | Change |
|---|---|
| `src/main/app-lifecycle.ts` | New: state, launch gate, one disposal |
| `src/main/main-setup.ts` | Connect events; `failStartup`; one `will-quit` path |
| `src/main/main-services.ts` | `required`, per-row `try`, `mainDisposers`, `drainMainWrites` |
| `src/main/open-windows.ts` | Read guard, renumber save, quit marks, cancel path; no `doQuit` |
| `src/main/window-names.ts` | `keepsNameAfterClose` |
| `src/main/window-states.ts` | `changeIndex` survives a kill after the rename |
| `src/main/mcp-http-server.ts`, `src/main/mcp/private-session-endpoints.ts` | close open connections |
| `src/main/launch-dispatch.ts` | `receiveLaunch` |
| `src/main/pipe-server.ts` | Messages go through `receiveLaunch` |
| `src/main/json-file-store.ts` | `drainSaves` |
| `src/main/clipboard-service.ts` | `flushClipboardHistory` |
| `integration-test/tests/shell/lifecycle/lifecycle.test.mjs` | New tests |
| `doc/architecture/{overview,pages-architecture,key-files,folder-structure}.md` | Current behaviour |

## Files that need no change

`src/main.ts`, `open-window.ts`, `tray-service.ts`, `launch-inputs.ts`, `board-storage.ts`,
`module-service-supervisor.ts`, `page-move.ts`, `test-mode/*`, the rest of `mcp/*`, all of `src/renderer/` and
`src/ipc/`.

## Progress

- [x] Lifecycle module and main setup
- [x] Service rows and disposers
- [x] Open windows, names, launches
- [x] Drains
- [x] Tests and docs

## Test results

`npm run test:ui -- --area shell/lifecycle`:

| Test | Before | After |
|---|---|---|
| a cancelled quit holds a second launch and keeps close-to-tray working | fail: the file opens during the quit | pass |
| a window that answers after a cancelled quit stays open | fail: the late window closes | pass |
| quit runs each disposer once, waits for it and survives a throwing one | fail: `tor, tor`, no `download` | pass |
| a launch during the quit creates no window | fail: the second launch never exits | pass |
| the last window keeps its name over a restart (guard) | pass | pass |

Hand checks in the isolated instance, with a temporary delay before the ready rows (removed): a second launch
during startup exits with 0, `openWindows.json` keeps both records and their names, and the file opens after the
start. A quit with an MCP client connected takes about 0.3 s. A failing start row and a throwing window
construction are not checked.

`npm run typecheck` and `npm run lint` pass.
