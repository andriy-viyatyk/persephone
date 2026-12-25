# US-2635: One runner for the native helper; the snip always ends

Epic: [EPIC-285](../../epics/EPIC-285.md) (design section "US-2635" is binding). Findings: NAT-5, NAT-B21, NAT-B22 and the snip and
clipboard "small items" of [12-native-crates.md](../../reviews/code-review-2026-12-24/12-native-crates.md).

## Goal

Every one-shot call of `persephone-snip` goes through one runner with an honest result and a limit (the snip has none). A snip that is
cancelled or fails always brings the windows back, says when it failed, and a picture holds exactly the marked area.

## Background

- Spawn sites today: `src/main/processes/snip-service.ts` (snip), `src/main/clipboard/clip-service-windows.ts` (`clipboard-read`,
  `clipboard-write`), `src/main/windows/native-dialog-tracker.ts` (`runDialogCommand`), `src/main/os/windows-sso.ts` (`getSsoCookies`).
  `src/main/clipboard/clipboard-service.ts` runs `clipboard-watch` with `SidecarProcess` (long-running; it only takes the path).
- Path: `getSnipToolPath()` in `snip-service.ts` (packaged: beside `persephone.exe`; dev: `snip-tool/target/release`).
- Process trees: `processTree.spawnOptions()` / `killTree(child, signal)` (`src/main/os/process-tree.ts`).
- Snip callers: header quick settings → `snipToNewPage` (`src/renderer/api/shell/snip-to-new-page.ts`); `app.shell.startScreenSnip`
  (scripts, agents `shell.startScreenSnip`, the Excalidraw board's `persephone.call`) → IPC `startScreenSnip`
  (`src/ipc/main/clipboard-handlers.ts`, timeout-exempt) → `startScreenSnip` in `snip-service.ts`. No tray item, no global shortcut.
- A rejected `startScreenSnip` already reaches the user: `snipToNewPage` toasts `shell.snipFailed` ("Snip failed: {error}"), the board
  calls `notifyFailure`, an agent or script gets the error. **No new i18n keys**: main throws an English detail that fills `{error}`.
- Overlay: `snip-tool/src/overlay.rs`. `wnd_proc` handles neither `WM_CLOSE` nor `WM_DESTROY` (NAT-B21); `extract_selection` clamps the
  origin but not the width (NAT-B22); `CreateWindowExW`, `RegisterClassExW`, `CreateDIBSection` are unchecked. Windows cancel exits 1
  today; Linux cancel exits 0 without output.

## Implementation plan

### 1. New `src/main/processes/native-helper.ts` (owner of: helper path, one-shot spawn, limit, stop, `quiet`)

```ts
import { spawn, type ChildProcess } from "child_process";
import { app } from "electron";
import path from "path";
import { processTree } from "../os/process-tree";
import { helperExecutableName } from "../../shared/platform";
import { errMessage } from "../../shared/utils";

/** An 8K monitor as raw RGB is about 100 MB; a PNG of it is smaller. */
const MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

export function getNativeHelperPath(): string { /* body of today's getSnipToolPath, moved */ }

export interface NativeHelperOptions {
    stdin?: string;
    /** No limit when absent (the snip, which waits for the user). */
    timeoutMs?: number;
    /** Nothing about the call is logged and stderr is discarded (sign-in data). */
    quiet?: boolean;
    signal?: AbortSignal;
    /** The helper shows its own windows (the snip overlay); keeps `windowsHide: false` as today. */
    showWindow?: boolean;
}

export type NativeHelperResult =
    | { kind: "exited"; code: number | null; stdout: Buffer; stdinError?: Error }
    | { kind: "not-started"; errorCode: string }
    | { kind: "timed-out" }
    | { kind: "stopped" }        // app quit or `signal`
    | { kind: "output-limit" };

/** English detail for a result that is not a clean exit; `undefined` for exit 0 and for "stopped". */
export function nativeHelperProblem(result: NativeHelperResult): string | undefined;
export function runNativeHelper(args: readonly string[], options?: NativeHelperOptions): Promise<NativeHelperResult>;
export function stopNativeHelpers(): void;
```

`nativeHelperProblem` texts: `persephone-snip could not be started (ENOENT)`, `persephone-snip did not answer in time`,
`persephone-snip ended with exit code N` (`code === null`: `persephone-snip was ended`), `persephone-snip returned too much data`.

Runner rules (the whole body):

- The promise **never rejects** and settles once. Settling clears the timer, removes the abort listener and removes the call from the
  module's set of live calls.
- After `stopNativeHelpers()` (a `closed` flag) or with an aborted `signal`, return `stopped` without spawning.
- `getNativeHelperPath()` and `spawn` are inside one `try`. Spawn: `{ ...processTree.spawnOptions(), windowsHide: !showWindow,
  stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", quiet ? "ignore" : "pipe"] }`.
- `not-started` carries only `(error as NodeJS.ErrnoException).code ?? "UNKNOWN"`, never the error object or message: Node puts the
  arguments into `spawnargs` and into some messages. A synchronous throw of `spawn` gives the same result.
- `child.on("error")`: settle `not-started` only when `child.pid === undefined`; a later error (failed kill) is ignored.
  `child.on("close", code)`: settle `exited`.
- Timer (`timeoutMs`), abort and output above `MAX_OUTPUT_BYTES`: `processTree.killTree(child, "SIGKILL")` and settle at once
  (`timed-out`, `stopped`, `output-limit`) without waiting for `close`.
- `stdin`: `child.stdin.on("error")` only stores the error (EPIPE when the child ended early); `close` settles. Then
  `child.stdin.end(stdin, "utf8")`. `stdout` and `stderr` get no-op `error` handlers.
- Not quiet: stderr chunks and the `not-started` / `timed-out` / `output-limit` results are logged with the command name only
  (`args[0] ?? "snip"`), never the other arguments. Quiet: no log at all.

### 2. Callers (each keeps its own parsing)

| Call | Limit | Reason | On timeout or other failure |
|---|---|---|---|
| snip | none | waits for the user | error thrown (step 3) |
| `clipboard-read` | 5 s | 0.5 s open retries, then `GetClipboardData` can wait on the owner program's delayed rendering | `EMPTY` |
| `clipboard-write` | 5 s | same retries; `EmptyClipboard` can wait on the old owner | `false` |
| `dialog-info` | 3 s | only enumerates windows and titles; runs on attention checks | state without title |
| `dialog-cancel` | 15 s | per dialog up to two 1 s waits plus two `SendMessageW`, which have no limit of their own; room for about 7 stacked dialogs | `{ cancelled: 0, titles: [], reason: "The dialog helper did not finish." }` |
| `sso-cookies` | 3 s | as today: a navigation waits for it | `[]`, request goes out without the proof |

`clip-service-windows.ts`:

```ts
const CLIPBOARD_LIMIT_MS = 5000;
// read
const result = await runNativeHelper(["clipboard-read"], { timeoutMs: CLIPBOARD_LIMIT_MS });
if (result.kind !== "exited" || result.code !== 0 || result.stdout.length === 0) return EMPTY;
// ... today's JSON.parse block, returning instead of resolving
// write
const result = await runNativeHelper(cut ? ["clipboard-write", "--cut"] : ["clipboard-write"], {
    stdin: paths.length ? paths.join("\r\n") + "\r\n" : "",
    timeoutMs: CLIPBOARD_LIMIT_MS,
});
return result.kind === "exited" && result.code === 0 && !result.stdinError;
```

`native-dialog-tracker.ts`: `runDialogCommand(args, timeoutMs)` becomes an `async` function over `runNativeHelper`; not a clean exit →
`undefined`; keep the shape check and the parse warning. `getNativeDialogState` passes 3000, `cancelNativeDialogs` 15000 and returns the
`reason` above when the result is `undefined`.

`windows-sso.ts`: `getSsoCookies` becomes

```ts
const result = await runNativeHelper(["sso-cookies", url], { timeoutMs: SSO_TIMEOUT_MS, quiet: true });
if (result.kind !== "exited" || result.code !== 0) return [];
try { /* today's parse and filter */ } catch { return []; }   // never log: the parse error quotes the output
```

`clipboard-service.ts`: import `getNativeHelperPath` from `../processes/native-helper`; nothing else.

### 3. `snip-service.ts`

Delete `getSnipToolPath` and the `spawn` code.

```ts
let snipRunning = false;
let abortSnip: (() => void) | undefined;
appLifecycle.onQuitStarted(() => abortSnip?.());

export async function startScreenSnip(hideWindows: boolean): Promise<string | null> {
    if (!getPlatformFeature("screen.snip").available) return null;
    // A second snip does nothing and leaves the windows to the first one.
    if (snipRunning || appLifecycle.isQuitting) return null;
    snipRunning = true;
    const abort = new AbortController();
    let restore: (() => void) | undefined;
    const restoreWindows = (): void => { const run = restore; restore = undefined; run?.(); };
    abortSnip = () => { abort.abort(); restoreWindows(); };
    try {
        allowForegroundHandover();              // before hiding, while Persephone is still in front
        if (hideWindows) {
            restore = openWindows.hideVisibleWindows();
            await new Promise((r) => setTimeout(r, 200));
        }
        // The runner answers "stopped" when a quit came during the wait.
        const result = await runNativeHelper([], { signal: abort.signal, showWindow: true });
        if (result.kind === "stopped") return null;
        const problem = nativeHelperProblem(result);
        if (problem) throw new Error(`${problem}.`);
        if (result.kind !== "exited" || result.stdout.length === 0) return null;   // cancel
        const image = nativeImage.createFromBuffer(result.stdout);
        if (image.isEmpty()) throw new Error("persephone-snip returned no picture.");
        return image.toDataURL();
    } finally {
        restoreWindows();
        snipRunning = false;
        abortSnip = undefined;
    }
}
```

The guard is in main, so two windows, a script and an agent share it. The second caller gets `null`, like a cancel.

### 4. Windows, quit, focus

- `src/main/windows/open-windows.ts`, beside `hideWindows` (which the tray keeps using):

  ```ts
  /** Hide the normal windows that are on screen (minimized ones stay); the returned function shows those again. */
  hideVisibleWindows = (): (() => void) => {
      // Electron on Windows reports a minimized window as visible.
      const hidden = this.windows.filter((w) => !w.boardRoot && w.window?.window.isVisible() && !w.window.window.isMinimized());
      hidden.forEach((w) => w.window?.window.hide());
      return () => hidden.forEach((w) => {
          const open = w.window; // gone or destroyed when it was closed meanwhile
          if (open?.window && !open.window.isDestroyed()) open.show();
      });
  };
  ```

  So a snip taken while Persephone is in the tray no longer brings its window up.
- `src/main/app/app-lifecycle.ts`: add `onQuitStarted(listener)` (a list like `quitCancelledListeners`); `beginQuit()` returns early when
  already quitting, else sets `quitting` and calls the listeners, each in `try/catch` with a `console.warn`. A quit thus ends the overlay
  and shows the windows **before** a window asks "save changes?" (the helper disposer below only runs at `will-quit`, which a hidden
  window's question would block).
- `src/main/app/main-services.ts`, `mainServiceTable`: `{ name: "native helpers", service: { dispose: stopNativeHelpers },
  disposalPhase: "before-gate" }`. `stopNativeHelpers` kills every live call and sets `closed`.
- New `src/main/os/windows-foreground.ts` (platform module by name, so `isWindows` is allowed; `koffi` is already a dependency):

  ```ts
  const ASFW_ANY = 0xFFFFFFFF;
  /** Let the next program that asks take the foreground. Only works while Persephone may do so itself. */
  export function allowForegroundHandover(): void {
      if (!isWindows) return;
      try {
          const koffi = require("koffi") as typeof import("koffi");
          koffi.load("user32.dll").func("int __stdcall AllowSetForegroundWindow(uint32_t dwProcessId)")(ASFW_ANY);
      } catch (error: unknown) {
          console.warn("Could not hand over the foreground: " + errMessage(error));
      }
  }
  ```

  Why: after the windows are hidden Persephone is no longer in front, so the child started 200 ms later may be refused by
  `SetForegroundWindow` and Escape would not work. The grant holds until the next user input, which is long enough. It does nothing for an
  agent's snip while another program is in front (Windows does not allow it; a click on the overlay then gives it the keyboard, and a right
  click cancels). Rejected: `AttachThreadInput` (unreliable, can hang), showing the overlay before hiding (the picture would hold
  Persephone), a delay argument to grant one pid (new protocol between the two programs).

### 5. Rust

**`snip-tool/src/json.rs`** (new): `pub(crate) fn escape(s: &str) -> String`, the body of today's `clipboard::json_escape`. Delete
`json_escape`; `clipboard.rs`, `clipboard_watch.rs` (two calls) and `sso_cookies.rs` call `json::escape` (same output). In
`dialogs.rs`, `json_string(v)` becomes `format!("\"{}\"", json::escape(v))`: a control character below 0x20 is written `\uXXXX` and
keeps its value (today other controls become a space).

**`main.rs`**: `#[cfg(windows)] mod json;` and `#[cfg(any(windows, test))] mod selection;`. Update the header comment (cancel: exit 0
without output on both platforms). In `run_snip`:

```rust
// before
let result = match overlay::run(captures) { Some(r) => r, None => std::process::exit(1) };
// after
let result = match overlay::run(captures) {
    Ok(Some(r)) => r,
    Ok(None) => return, // cancel: exit 0, no output
    Err(message) => { eprintln!("persephone-snip: {message}"); std::process::exit(1) }
};
```

A failed flush also exits 1 (`if out.write_all(&png_data).and_then(|()| out.flush()).is_err()`). A panic already ends non-zero
(`panic = "abort"`), so it is a failure for the caller.

**`selection.rs`** (new, pure):

```rust
#[derive(Debug, PartialEq)]
pub struct Rect { pub x: i32, pub y: i32, pub w: i32, pub h: i32 }

/// The marked area inside one monitor, in its client pixels. The far edge is exclusive, as before.
pub fn selection_rect(start: (i32, i32), end: (i32, i32), size: (i32, i32)) -> Rect {
    let left = start.0.min(end.0).clamp(0, size.0);
    let top = start.1.min(end.1).clamp(0, size.1);
    let right = start.0.max(end.0).clamp(0, size.0);
    let bottom = start.1.max(end.1).clamp(0, size.1);
    Rect { x: left, y: top, w: right - left, h: bottom - top }
}
/// Large enough to become a picture.
pub fn completes(r: &Rect) -> bool { r.w > 5 && r.h > 5 }
/// Large enough to highlight.
pub fn highlights(r: &Rect) -> bool { r.w > 2 && r.h > 2 }
```

Edge check: cursor positions inside a monitor are `0..width-1`, so a drag that ends on the last column excludes it (as today); a drag
past the right or bottom edge includes it (as today). Only the left and top results change.

**`overlay.rs`**:

1. `run` returns `Result<Option<SnipResult>, String>` (`Ok(None)` = cancel). Class name `"PersephoneSnipOverlay"`.
2. Delete the local `selection_rect(app)`. A helper `fn marked(app: &App) -> Rect` calls `selection::selection_rect(app.start,
   app.current, (mon.width, mon.height))` for `app.monitors[app.drag_idx]`. `paint` (with `highlights`), `WM_LBUTTONUP` (with
   `completes`) and `extract_selection` all use it; `extract_selection` loses its own clamping.
3. `RegisterClassExW(&wc) == 0` → `return Err("could not register the overlay window class".into())`.
4. GDI ownership: `impl Drop for MonitorGdi` (`DestroyWindow` if `hwnd != 0`, then `DeleteDC`/`DeleteObject` for back, original, dimmed,
   as today; zero handles are harmless). Delete the manual cleanup loop. `create_monitor_gdi` returns `Option<MonitorGdi>`: fill a struct
   of zeros step by step and return `None` (Drop releases the rest) when `GetDC`, a DC, a bitmap, a DIB bits pointer or `CreateWindowExW`
   fails; `ReleaseDC` on every path.
5. After the creation loop: a monitor that returned `None` is skipped with an `eprintln!` (the snip works on the others). If none is
   left: take and drop the `App` box, null `APP`, `UnregisterClassW`, return `Err("could not create an overlay window")`.
6. End of `run_inner`: take the box and set `APP` null **first**, build the result, `drop(app)` (windows are destroyed with `APP` null,
   so the new `WM_DESTROY` arm does not run), `UnregisterClassW`.
7. `wnd_proc`: add one `fn end(app)` = set `dragging = false`, **then** `ReleaseCapture()` if it was dragging, `PostQuitMessage(0)`; use
   it for right/middle button and Escape, and add:

   ```rust
   WM_CLOSE => { end(app); 0 }                       // Alt+F4: a cancel; do not destroy here
   WM_DISPLAYCHANGE => { end(app); 0 }               // the captured pictures no longer match: a cancel
   WM_DESTROY => {
       let others_alive = app.monitors.iter().any(|m| m.hwnd != hwnd && IsWindow(m.hwnd) != 0);
       if !others_alive && app.monitors.iter().any(|m| m.hwnd == hwnd) { end(app); }
       DefWindowProcW(hwnd, msg, wparam, lparam)
   }
   WM_CAPTURECHANGED => {                            // capture taken away: drop the drag, stay open
       if app.dragging && lparam as HWND != hwnd { app.dragging = false; InvalidateRect(hwnd, ptr::null(), 0); }
       0
   }
   ```

   In `WM_LBUTTONUP` set `app.current`, `app.dragging = false`, then `ReleaseCapture()` (so `WM_CAPTURECHANGED` sees no drag). The
   membership test in `WM_DESTROY` ignores a window whose creation failed.

**`clipboard.rs`**, pure parser used by `write`:

```rust
/// One path per CRLF (or LF) line; a leading or trailing space belongs to the name.
fn parse_path_list(input: &str) -> Vec<&str> {
    input.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).filter(|l| !l.is_empty()).collect()
}
```

### 6. Texts and docs

- `src/renderer/api/types/shell.d.ts`, `startScreenSnip`: "null if the user cancelled or a snip is already open; rejects when the capture
  program fails" (`assets/editor-types/` is copied by the build).
- `src/renderer/scripting/ai-vision/namespaces/shell.ts`, summary: "... returns a PNG data URL, or null if cancelled or a snip is already
  open; throws when the capture program fails."
- `doc/architecture/key-files/main-process.md`: add the runner row (`/src/main/processes/native-helper.ts`);
  `shared-build.md`: add `overlay.rs`, `selection.rs`, `json.rs`, `dialogs.rs` to the helper row.
- `doc/tasks/backlog.md`: remove the line "Five hand-written `spawn` calls of `persephone-snip` (MAIN-4)"; add
  "- [ ] **NAT-6: the snip tool's name hides most of what it does** (clipboard, dialogs, sign-in cookies). Better module and crate
  descriptions; keep the executable name (security products may know it). Effort S."

## Tests

**Rust** (`cargo test --manifest-path snip-tool/Cargo.toml`; pure functions only, no clipboard, no window):

- `selection.rs`: the four drag directions give the same rectangle; end past the left edge `((100,100) → (-50,120))` gives
  `{0,100,100,20}`; past the top likewise; past right and bottom stop at the size; start outside and end inside; both outside on one side
  gives width 0; 1x1 and 2x2 and 3x3 against `highlights`; 5 and 6 pixels against `completes`; a drag to `width-1` gives `width-1`.
  **The left and top cases fail with today's arithmetic** (today `{0,100,150,20}`).
- `clipboard.rs`: `" lead.txt\r\nB \r\n\r\nфайл 😀.txt\r\n"` → `[" lead.txt", "B ", "файл 😀.txt"]`; bare LF; empty input → empty list.
  The first fails today (trim).
- `json.rs`: quote, backslash, `\n`, `\t`, `\u{1}` (`\u0001`), non-ASCII unchanged.

**UI** (new module `integration-test/tests/shell/snip/snip.test.mjs`, `requires: ["windows"]`). **No product override:** like
`helpers/clipboard-watch-stand-in.mjs`, use `inMain` to replace `process.getBuiltinModule("child_process").spawn`. No option or
environment variable is added to the packaged app.

- The stand-in handles every `file` matching `/persephone-snip(\.exe)?$/` except `args[0] === "clipboard-watch"`; **none of them ever
  reaches the real helper** (an unknown mode runs `cmd.exe /c exit 1`). It throws if `spawn` was not replaced, records per call the
  command, pid, the `windowsHide` that the runner passed and `BrowserWindow.getAllWindows().map(w => w.isVisible())`, and restores
  `spawn` in `afterEach`. It always spawns with `windowsHide: true`, whatever was passed, so no console window of `cmd.exe` or
  `ping.exe` flashes over the user's screen.
- The first UI test also asserts the recorded options: `windowsHide === false` for the snip and `true` for `clipboard-read`
  (the one-shot call that the suite triggers).
- Modes, each a call of the original `spawn`: `missing` (`file + ".missing"`), `crash` (`cmd.exe /c exit 3`), `cancel`
  (`cmd.exe /c exit 0`), `picture` (`cmd.exe /d /c type <a committed 8x8 synthetic PNG fixture>`), `hang` (`ping.exe -n 60 127.0.0.1`).
- "snip reports a missing and a crashed helper and brings the windows back": `shell.startScreenSnip(true)` rejects with
  `could not be started` / `exit code 3`; the recorded visibility shows the hidden window; afterwards the visibility equals the one before.
  Then **Snip Screen** through `[data-name="header-snip-button"]` shows the toast "Snip failed".
- "a cancelled snip is silent, a second one does nothing": `cancel` → `null`, no toast, windows back. With `hang`, start one snip without
  waiting, call a second one → `null` at once and only one recorded call; kill the recorded pid from the test (`process.kill`), the first
  rejects and the windows are back. `picture` → a `data:image/png` URL.
- "a helper that hangs is killed at its limit" (run only after an earlier call in the same test proved the stand-in is used): in a
  renderer script send the `clipboardReadFilePaths` endpoint (`window.electron.ipcRenderer.sendMessage("clipboardReadFilePaths", [], id)`,
  reply on `"endpoint-reply"`) with mode `hang`; the reply is `{ paths: [], dropEffect: "none" }` after about 5 s and
  `process.kill(pid, 0)` in main throws. The real clipboard is not touched.

- "a quit during a snip ends the helper and shows the windows" (`requires: ["launch", "windows"]`; pattern of "a launch during the
  quit creates no window" in `shell/lifecycle/lifecycle.test.mjs`): mode `hang`; in main add an `electron.app.on("before-quit")`
  listener (it runs after the app's own) that writes the window visibility and the helper pid to a marker file in the test folder, and
  delay `torService.shutdown` by 4 s so that the harness asks for the stop while the app still runs. Start
  `app.shell.startScreenSnip(true)` in a renderer script without awaiting it, wait for the recorded call, then
  `setTimeout(() => electron.app.quit(), 200)` in main. Wait for the marker: the windows are visible again **at `before-quit`**
  (fails when the listener is missing or restores late). Then `ctx.restartApp(whileStopped)`, and in `whileStopped` assert that
  `process.kill(pid, 0)` throws, so the `ping.exe` process is gone and the app ended. The assertion on the listener is what
  protects the order, since `restartApp` would also kill an app that hangs.

## Checks

Never read, print or replace the real clipboard; never save or read a screen picture.

1. `npm run typecheck`, `npm run lint`, `cargo test --manifest-path snip-tool/Cargo.toml`.
2. Stop the dev app (its clipboard watcher locks the exe), `cargo build --release --manifest-path snip-tool/Cargo.toml` (an old helper
   would report a cancel as a failure), start it again, run the new UI tests.
3. **Overlay check, orchestrating agent only, once** (the screen is covered for under 2 s; warn the user first). Save as a `.ps1` in the
   scratchpad and run it:

```powershell
$exe = 'C:\projects\persephone\snip-tool\target\release\persephone-snip.exe'
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class SnipCheck {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static IntPtr Find(uint pid) { IntPtr found = IntPtr.Zero; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
    var s = new StringBuilder(64); GetClassName(h, s, 64);
    if (p == pid && s.ToString() == "PersephoneSnipOverlay") { found = h; return false; } return true; }, IntPtr.Zero); return found; }
}
'@
$info = New-Object System.Diagnostics.ProcessStartInfo $exe
$info.UseShellExecute = $false; $info.RedirectStandardOutput = $true
$p = [System.Diagnostics.Process]::Start($info)
try {
  $clock = [Diagnostics.Stopwatch]::StartNew(); $window = [IntPtr]::Zero
  while ($window -eq [IntPtr]::Zero -and $clock.ElapsedMilliseconds -lt 2000) { Start-Sleep -Milliseconds 50; $window = [SnipCheck]::Find($p.Id) }
  if ($window -eq [IntPtr]::Zero) { throw 'no overlay' }
  [void][SnipCheck]::PostMessage($window, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)
  if (-not $p.WaitForExit(2000)) { throw 'still running after WM_CLOSE' }
  # -1 means no output; nothing of a picture is read.
  "exit=$($p.ExitCode) firstByte=$($p.StandardOutput.BaseStream.ReadByte())"
} finally { if (-not $p.HasExited) { $p.Kill() } }
```

Expected: `exit=0 firstByte=-1`, and `Get-Process -Id` of that id finds nothing. Escape working at once after a real "Snip Screen" is for
the user's manual test.

## Concerns (resolved)

- **Partial overlay failure:** continue on the monitors that work; fail only when there is none (the epic's rule).
- **Display change:** a cancel without message.
- **Error text language:** the toast frame is translated, the detail is English, so an agent reads the same text. The path of the helper is
  not in the error (it can hold a user name); in dev build it with the cargo command above.
- **Linux:** a portal error (exit 1) now shows the toast; a portal cancel stays silent. The runner's `detached` comes from `processTree`.
- **Focus** is best effort, as described in step 4; it cannot be verified unattended.
- **`windowsHide: false`** for the snip is kept as today on purpose.

## Acceptance criteria

- [ ] No `spawn` of the helper outside `native-helper.ts`, except the watcher's `SidecarProcess`.
- [ ] Every one-shot call but the snip has the limit of the table; a timeout kills the process tree.
- [ ] `sso-cookies` leaves no URL, output or stderr in any log or error.
- [ ] Missing or crashing helper: the user sees "Snip failed", an agent gets an error, the windows are back. Cancel is silent.
- [ ] `WM_CLOSE` ends the helper with exit 0 and no output; quitting during a snip removes the overlay and shows the windows.
- [ ] A second snip does nothing; a window that was hidden before a snip stays hidden.
- [ ] A drag past any edge gives exactly the highlighted area (Rust tests).
- [ ] `clipboard-write` keeps leading spaces and Unicode names.

## Files changed

| File | Change |
|---|---|
| `src/main/processes/native-helper.ts` | new: path, runner, stop |
| `src/main/processes/snip-service.ts` | runner, single snip, errors, restore |
| `src/main/clipboard/clip-service-windows.ts` | runner |
| `src/main/clipboard/clipboard-service.ts` | import of the path |
| `src/main/windows/native-dialog-tracker.ts` | runner |
| `src/main/os/windows-sso.ts` | runner, quiet |
| `src/main/os/windows-foreground.ts` | new: foreground grant |
| `src/main/windows/open-windows.ts` | `hideVisibleWindows` |
| `src/main/app/app-lifecycle.ts` | `onQuitStarted` |
| `src/main/app/main-services.ts` | "native helpers" disposer row |
| `src/renderer/api/types/shell.d.ts`, `src/renderer/scripting/ai-vision/namespaces/shell.ts` | contract text |
| `snip-tool/src/{main,overlay,clipboard,clipboard_watch,dialogs,sso_cookies}.rs` | as step 5 |
| `snip-tool/src/{selection,json}.rs` | new |
| `integration-test/tests/shell/snip/snip.test.mjs`, PNG fixture | new |
| `doc/architecture/key-files/{main-process,shared-build}.md`, `doc/tasks/backlog.md` | step 6 |

## No change needed

`snip-to-new-page.ts`, `shell-calls.ts`, `clipboard-handlers.ts`, the IPC contract, `src/shared/i18n/`, `HeaderQuickSettingsPopover.ts`,
`assets/boards/excalidraw/` (already reports a rejected snip), `capture.rs`, `screenshot_linux.rs`, `Cargo.toml` (no new Win32 feature:
all used calls are in the enabled ones), `electron-builder.yml`, `publish.yml`.

## Implementation notes

- **UI tests on the unfixed code** (`npm run test:ui -- --area shell/snip`): 0 passed, 4 failed, 0 skipped.
  - missing/crashed helper: `Expected "no error" toContain "could not be started"`.
  - second snip: `snip "second" ends ... last value: {"state": "pending"}` (a second helper was started).
  - hanging helper: `snip "read" ends ... last value: {"state": "pending"}` (no limit).
  - quit during a snip: at `before-quit` `{"visible": false}`, expected `true`.
- **UI tests on the fixed code**, after `cargo build --release`: 4 passed, 0 failed, 0 skipped.
- **Rust tests** with the old arithmetic and `trim`: 4 passed, 5 failed (left edge `{0,100,150,20}`, top, start outside, both
  outside, leading space). Fixed: 10 passed, 0 failed. `clippy --all-targets`: 4 warnings before, 2 after (both old).
  `cargo fmt --check` failed before (24 hunks, 23 after); the crate was not reformatted.
- The overlay check (step 3 of "Checks") and Escape after a real "Snip Screen" have not been run.
