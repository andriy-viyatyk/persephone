# US-2606: Crashed windows, browser registration, sidecar input; small items of main

**Epic:** [EPIC-280](../../epics/EPIC-280.md)
**Findings:** MAIN2-B8, B9, B10 and "Small items" of [01-main-services.md](../../reviews/code-review-2026-12-24/01-main-services.md)
**Status:** Implemented, waiting for the test run

## Goal

Every way that shows a window loads it again when its renderer is gone. Registration as a browser really tells the Windows shell and leaves no
`$null` file. A write to a sidecar that just died is a log line. The small items of the report that need a few lines are done; the rest is in the backlog.

## Background (verified in the code)

- **B8 is real.** `OpenWindow.reloadIfGone()` (`src/main/windows/open-window.ts`) is called only by `openWindows.whenNormalWindowReady()`. A crash sets
  `readiness.isGone` (`render-process-gone`, `did-fail-load`). `showWindows` and `makeVisible` (`open-windows.ts`) call `BrowserWindow.show()` directly, and
  `OpenWindow.focus()` shows but does not reload.
- How a window gets on screen:

| Way | Goes through | After the fix |
|---|---|---|
| Tray click, tray menu "Show", end of a snip | `openWindows.showWindows` | `OpenWindow.show()` |
| Second launch without inputs, pipe `SHOW`, launch with a file, cancelled quit | `bringToFront` / `makeVisible` | `OpenWindow.show()` |
| `activateSomeWindow`, `reveal` (capability router, browser session tab), `showWindowPage`, `openBoardWindow` of an open board window, agent `windows[i].open()` / `.focus()`, board `openRawLink` / `openTree`, launch delivery, launch during a quit | `OpenWindow.focus()` (all of them already) | reload inside `focus()` |
| Taskbar, Alt+Tab, click on a blank window | no code of ours | the `focus` event of the `BrowserWindow` |

- `activateSomeWindow` already calls `OpenWindow.focus()`; it needs no change.
- Not reveals of an app window, no change: `page-move.ts` `window.window.focus()` (the move fails earlier for a gone renderer), `window-display-service.ts`
  (asked by the window's own live renderer), `BrowserSessionWindow`, popups, the test-mode placement, the first show of a new window.
- **EPIC-278 fit.** `whileAlive` (`src/main/ipc/page-crash.ts`) is about browser guests, not app windows. `WindowReadiness` already has what is needed:
  `reloadIfGone()` calls `documentReplaced()` first, so callers that then `wait()` wait for the new document.
- **No reload loop.** A reload happens only when a user, an agent or a launch asks for the window. A crash itself shows and focuses nothing, and there is no
  timer or retry. A window that crashes at every load is loaded once per request. So no counter is needed.
- **Unsaved work** is as today for a launch with a file: the new renderer restores from the window's state file and the draft files. What was not yet written
  when the renderer died is lost, and private pages are lost. No new message.
- **B9 is real.** `shellNotify()` (`src/main/os/browser-registration-windows.ts`) runs a `cmd` line with `2>$null`. Checked on 2026-12-24 with the same line
  shape and a harmless stand-in program in place of PowerShell: a file named `$null` with the stand-in's error output appeared. Also checked, without a call:
  `koffi.load("shell32.dll").func("void __stdcall SHChangeNotify(int32_t wEventId, uint32_t uFlags, void *dwItem1, void *dwItem2)")` declares.
- `openDefaultAppsSettings()` has no `$null` redirect and no quoted code. It stays unchanged (it was not run).
- `koffi` is a dependency and is packaged (`electron-builder.yml`); `virtual-desktop-manager.ts` loads it on demand with `require`.
- **B10 is real.** Reproduced outside the app: kill a child, block the thread 500 ms, write to its `stdin`: uncaught `write EPIPE`.
  `SidecarProcess.spawnAndAwaitReady` adds no `stdin` `error` listener. Used by Tor, Mneme and the clipboard watcher (all write or end `stdin` through it).
- Other `stdin` writers in `src/main`, checked, all safe: `command-runner.ts` (has a listener), `clip-service-windows.ts` (has a listener), `simple-git` `input`
  (`git/`, `catalog/`, `board-catalog/`; simple-git listens itself), node script jobs (`postMessage`, no stream). No other `spawn` caller writes to a child.

## Implementation plan

### 1. B8: reload on every reveal (`src/main/windows/open-window.ts`, `open-windows.ts`, `mcp/ai-vision/main-root.ts`)

Owner of the rule: `OpenWindow`. Helper reused: `reloadIfGone()`.

- [x] `open-window.ts`: new method, and one line in `focus`:

```ts
    /** Show the window. Like `focus`, a reveal: a window whose renderer is gone is loaded again. */
    show = (): void => {
        this.reloadIfGone();
        this.window?.show();
    };

    /** The one reveal of an app window: load again if the renderer is gone, show, restore, re-fit, raise, focus. */
    focus = () => {
        if (this.window) {
            this.reloadIfGone();
            // ... unchanged
```

- [x] `open-window.ts` constructor, next to the `maximize` listeners:

```ts
        // Taskbar, Alt+Tab and a click show a window without any call of ours. A crash gives no focus event, so this cannot loop.
        this.window.on("focus", () => this.reloadIfGone());
```

- [x] `reloadIfGone()`: add `console.log(\`Window ${this.index}: loading the app again, its renderer is gone.\`);` after the guard.
- [x] `open-windows.ts`: in `showWindows`, `w.window?.window.show()` becomes `w.window?.show()`. In `makeVisible`, `mainWin.window.show()` becomes `mainWin.show()`.
  `hideWindows`, `anyVisible`, `whenNormalWindowReady` stay.
- [x] `main-root.ts`, `open()`, the `if (data.window)` branch: after `data.window.focus();` add
  `await openWindows.waitUntilReady(this.index, { timeoutMs: WINDOW_READY_TIMEOUT_MS });` (same as for a new window; returns at once for a ready one).

### 2. B9: tell the shell through koffi (`src/main/os/browser-registration-windows.ts`)

- [x] Replace `shellNotify` (both callers, `register` and `unregister`, stay):

```ts
/** SHCNE_ASSOCCHANGED with SHCNF_IDLIST: the file and protocol associations changed. */
const SHCNE_ASSOCCHANGED = 0x08000000;
const SHCNF_IDLIST = 0;

function shellNotify(): void {
    try {
        const koffi = require("koffi") as typeof import("koffi");
        const notify = koffi.load("shell32.dll")
            .func("void __stdcall SHChangeNotify(int32_t wEventId, uint32_t uFlags, void *dwItem1, void *dwItem2)");
        notify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, null, null);
    } catch (error: unknown) {
        // Explorer picks the change up later.
        console.warn("Could not tell Windows about the browser registration: " + errMessage(error));
    }
}
```

- [x] Imports: add `errMessage` from `../../shared/utils`; drop `windowsPowerShellExecutable` (keep `windowsSystemExecutable`; `execSync` stays for
  `openDefaultAppsSettings`).
- [x] **No check, test or script calls `register`, `unregister`, `reg.exe add` / `delete`, `SHChangeNotify` or opens the settings.** `npm run typecheck` and
  `npm run lint` are the only checks of this step.

### 3. B10: listen on stdin (`src/main/processes/sidecar-process.ts`)

- [x] In `spawnAndAwaitReady`, after `this.proc = proc;` (`name` and `log` are already in scope):

```ts
            // A child that died may still be written to before its exit is seen: the error arrives here, not in the `try` of
            // `writeLine`. The message of the error never holds what was written.
            proc.stdin.on("error", (err) => log(`Failed to write to ${name} process: ${errMessage(err)}`));
```

### 4. Small items

- [x] `windows/native-dialog-tracker.ts`: remove `withNativeDialogSync`, the `messageBoxControllers` field, its initial value, its test in
  `beginNativeDialog`'s end function (`if (currentState.activeKinds.size === 0)` remains) and the `abort()` loop in `cancelNativeDialogs`.
- [x] `windows/open-window.ts`: remove `customSession`.
- [x] `windows/open-window.ts` `before-input-event`: the three zoom blocks call `zoom(this.window.webContents, 0.5)`, `zoom(this.window.webContents, -0.5)` and
  `resetZoom(this.window.webContents)` from `./window-zoom-service` (same steps). Drop the `reapplyBrowserGuestZoom` import.
- [x] `windows/open-window.ts` `will-navigate`: remove `console.log("Navigating to:", url);` (an address can hold a token).
- [x] Remove the `setCanQuit` endpoint: the line in `src/ipc/contracts/window.ts` and the handler in `src/ipc/main/window-handlers.ts`.
  `openWindows.setCanQuit` stays (used by `resolveWindowClose`; two tests replace it). In `src/renderer/api/window/window.ts`, rewrite the comment of
  `signalReadyToQuit` so that it no longer names `api.setCanQuit(true)` (the close setting goes in `resolveWindowClose`, see `resolveWindowClose` below it).
  In `doc/architecture/state-management.md` (about line 563), "its `setCanQuit` reply" becomes "its `resolveWindowClose` answer".
- [x] `windows/renderer-window.ts`, `loadRendererDocument` (import `errMessage`):

```ts
    const loading = MAIN_WINDOW_VITE_DEV_SERVER_URL
        ? window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL)
        : window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
    // `did-fail-load` handles the window; this only keeps the rejection from being unhandled.
    loading.catch((error: unknown) => console.warn("The window did not load: " + errMessage(error)));
```

- [x] `src/ipc/main/endpoint-registry.ts` (find with `bindEndpoint`):

```ts
        const reply = (payload: EndpointReply) => {
            // The window can close while the handler runs; `reply` would throw, also from the `catch`.
            if (!event.sender.isDestroyed()) event.reply(ENDPOINT_REPLY_CHANNEL, payload);
        };
```

- [x] `app/version-service.ts`: remove the `export { compareVersions } ...` line with its comment (nobody imports it from here) and the `versionService`
  object at the end. In `src/ipc/main/app-handlers.ts` and `app/main-services.ts` use `import * as versionService from ".../version-service";` (call sites stay).
  **US-2604 changes the store lines of the same file; edit only these two places.**
- [x] Comments: `app/windows-env.ts` line 2 becomes ` * Windows environment backfill.`; in `processes/command-runner.ts` the header sentence becomes "every
  front-end reaches this single owner, which keeps the process registry and ends every process tree through one shared kill helper." and the comment of
  `killAllCommands` becomes `/** Kill every in-flight child. Run by the quit disposers (main-services.ts). */`.
- [x] `processes/worker-host.ts` (`start`, and `acceptProxyResult` if it has the same) and `processes/search-service.ts` (`start`, `cancel`): move bodies and
  parameter lists one level to the left (4 spaces per level). Never touch the text inside the `WORKER_CODE` string. `git diff -w` of both files must be empty.
- [x] `PageTransfer.ts` gets no second row: it already has one in `key-files/pages-shell.md`, and the document check of `npm run lint` refuses a
  second. No change.

### 5. Documents

- [x] `doc/architecture/pages-architecture.md`, section 11, after the paragraph "A window whose renderer is gone ...": "Every reveal loads such a window again:
  `OpenWindow.show()` / `focus()` and the `focus` event of the window call `reloadIfGone()`. Only a request for the window reloads it, so a renderer that
  crashes at each load does not loop. The new renderer restores from the state file and the drafts."
- [x] `doc/architecture/key-files/main-process.md`: row "Window creation and persisted bounds": add "`show` / `focus` reload a gone renderer" (the purpose
  stays under 180 characters).
  Row "Default-browser registration": add "the Windows shell is told through `koffi`". Row "Sidecar process lifecycle": add "`stdin` errors are logged".
- [x] No new messages, no user guide change, no bridge version change.

### 6. Backlog (`doc/tasks/backlog.md`)

- [x] Delete the row "`shellNotify` writes a file named `$null` ..." (US-2442): fixed here.
- [x] Add these rows under the EPIC-280 heading that US-2608 added (`### Follow-ups from EPIC-280 (board platform, US-2608)`):

```markdown
- [ ] **Five hand-written `spawn` calls of `persephone-snip` (MAIN-4).** The clipboard-files and native-dialog ones have no time limit. One helper with a limit.
- [ ] **The disposal phases of main describe the old quit gate (MAIN2-3).** Make module services and board storage rows of the table and use one `disposeFirst`
  flag; keep the order.
- [ ] **Renderer event sets are still chosen per call in main (MAIN-5).**
- [ ] **`open-windows.ts` is still one large file (MAIN-8).**
- [ ] **`src/main/core/utils.ts` is half paths, half launch parsing, and `core/` imports from `app/` (MAIN-10).**
- [ ] **`start()` right after `stop()` can join the start that is ending, and `restartMneme` goes around `restart()` (MAIN-11).**
- [ ] **All `.exe` and `.lnk` files show the icon of the first one.** `fileIconCache.ts` in main and `SystemIconModel` in `language-icon-resolver.ts` both
  key by extension. Both need the full path as key for these types, and callers that pass only a file name must be checked.
```

Already there, no new row: the `safe.directory` repository (Follow-ups from EPIC-277).

### Small items that need nothing

- The failed probe of the system Git: already fixed. `detectWithRetry` in `git/git-binary.ts` forgets a `probe-failed` result after `PROBE_RETRY_MS`.

## Tests

Run each new test once on the unfixed code, then after the fix. One run at a time.

### Test 1 (B8), `integration-test/tests/core/session/window-wait-and-close.test.mjs`

`npm run test:ui -- --area core/session --test "crashed while hidden"`

Name: `waiting and closing: a window that crashed while hidden works again when it is shown`, `{ requires: ["launch"] }`.

1. `filePath = await fixtureFile(ctx, "kept-over-crash.txt", "Made-up text.\n")`, `await ctx.launchSecondInstance([filePath])`, wait with `isFileOpen`.
   Wait until the window state file (`ctx.app.fs.resolveDataPath("openFiles0.json")`, `readText`) contains `kept-over-crash.txt`.
2. A local `hideAndCrash` script for `inMain`: `openWindows.hideWindows(); const contents = openWindows.mainWindow.window.webContents;` then await
   `render-process-gone` after `contents.forcefullyCrashRenderer()` (as in the test above), `return true`.
3. Run it, then `ctx.expect(await ctx.launchSecondInstance()).toBe(0)`, then `ctx.waitFor(isFileOpen(ctx, filePath), Boolean, { retryErrors: true })`.
4. Tray path, in **one** `inMain` script (no renderer call can run between the crash and the reveal): the same hide and crash, then
   `openWindows.showWindows(); await openWindows.waitUntilReady(openWindows.mainWindow.index, { timeoutMs: 20000 }); return openWindows.mainWindow.window.isVisible();`
   Expect `true`, then wait for `isFileOpen` again.
5. `finally`: `await ctx.restartApp()`.

Why it fails now: after step 3 the window is shown but blank, `pages.all` keeps failing with "renderer is gone" and the wait times out.

Also run the two existing crash tests of this file (`--test "crashed"` selects them with the new one): the new `focus` listener must not make
"a call to a window that crashed before it was ready fails" flaky.

### Test 2 (B10), `integration-test/tests/tools/clipboard/private-copies.test.mjs`

`npm run test:ui -- --area tools/clipboard --test "dead watcher"`

Name: `Clipboard watcher: a write to a dead watcher does not raise an error in main`, `{ requires: ["windows"] }`. It uses `withStandIns` and `enableHistory`
of this module (stand-in clipboard and stand-in watcher; nothing reaches the real clipboard or a real process).

1. `const listeners = await inMain(ctx, "return globalThis.__clipboardWatch.child.stdin.listenerCount('error');")`, then `ctx.expect(listeners > 0).toBe(true)`.
2. Only after that: `inMain(ctx, "globalThis.__clipboardWatch.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); return true;")`.
3. `await sendCopy(ctx, "made-up text after the error")` and wait until `ctx.app.clipboard.items` has it (main still works).

Why it fails now: the listener count is 0. **The order matters:** emitting the error without a listener opens a native error box in the test app.
A really killed child is not used: the moment between the death and the exit event cannot be forced.

### Results on the unfixed code (2026-12-24, dev target)

- [x] Tests and helpers written. No fixture file was needed. `hideAndCrash` is a constant in the test file.
- Test 1: **failed** as expected: `call pages.all` answers "The window's renderer is gone." after the second launch, and the wait times out.
- Test 1, tray path alone (the second-launch block taken out for one run, then put back): **failed** as expected: the script's
  `waitUntilReady` answers "The window's renderer is gone."
- Test 2: **failed** as expected: the `error` listener count is 0 (`false` to be `true`).
- The two existing crash tests of the session file have not been run yet (run them after the fix).

### No test

- B9: a test would have to register the browser. Forbidden; typecheck, lint and the declare-only check above are all.
- Small items: removed or moved code, covered by typecheck, lint and the existing close and lifecycle tests.

## Concerns / Open questions

- The `focus` event is one step more than the report asks. It is the only way to see a taskbar click or Alt+Tab. A window that crashes while it has the focus
  stays blank until it loses the focus and gets it again, or until a launch or the tray asks for it.
- No open question.

## Acceptance criteria

- A crashed hidden window works after a second launch without inputs and after the tray "Show"; a board window after it is opened again.
- A renderer that crashes is not loaded again without a request.
- `shellNotify` starts no process; a failure is one log line.
- A `stdin` error of a sidecar is one log line without the written text.
- The two new tests pass; `npm run typecheck` and `npm run lint` pass.
- The backlog holds the rows of step 6.

## Files changed

| File | Change |
|---|---|
| `src/main/windows/open-window.ts` | `show()`, reload in `focus` and on the `focus` event, small items |
| `src/main/windows/open-windows.ts` | `showWindows`, `makeVisible` use `show()` |
| `src/main/mcp/ai-vision/main-root.ts` | `open()` waits for a reloaded window |
| `src/main/os/browser-registration-windows.ts` | koffi |
| `src/main/processes/sidecar-process.ts` | `stdin` listener |
| `src/main/windows/native-dialog-tracker.ts`, `renderer-window.ts` | small items |
| `src/main/app/version-service.ts`, `main-services.ts`, `windows-env.ts` | small items |
| `src/main/processes/command-runner.ts`, `worker-host.ts`, `search-service.ts` | comments, indentation |
| `src/ipc/contracts/window.ts`, `src/ipc/main/window-handlers.ts`, `app-handlers.ts`, `endpoint-registry.ts` | small items |
| `src/renderer/api/window/window.ts` | comment |
| `integration-test/tests/core/session/window-wait-and-close.test.mjs`, `tools/clipboard/private-copies.test.mjs` | tests |
| `doc/architecture/pages-architecture.md`, `state-management.md`, `key-files/main-process.md`, `doc/tasks/backlog.md` | documents |

No change: `window-readiness.ts`, `window-close.ts`, `launch-dispatch.ts`, `tray-service*.ts`, `page-crash.ts`, `virtual-desktop-manager.ts`, `git/git-binary.ts`,
`fileIconCache.ts`, `electron-builder.yml`.
