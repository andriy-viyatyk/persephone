# US-2381: Window geometry and window wiring collaborators

**Epic:** [EPIC-245: Window layer](../../epics/EPIC-245.md) (roadmap item 3.3, finding PLT-5 in
[07-platform-shell.md](../../reviews/refactoring-2026-12/07-platform-shell.md))
**Status:** Planned
**Order:** runs after US-2379 (window choice and reveal) and US-2380 (one launch dispatcher). All three edit
`src/main/open-windows.ts`. Line numbers below are from the code before those tasks; search by symbol.

## Goal

How a window gets, keeps and re-validates its size and position gets one owner (`WindowGeometry` in
`src/main/window-geometry.ts`), the wiring that `createWindow` and `openBoardWindow` both repeat becomes one private
`attachWindow` method, and the voice-typing pass-throughs leave `open-windows.ts` for their only caller, backed by one sender lookup. `OpenWindow` and
`OpenWindows` shrink (guardrail 3); behaviour, store keys and the Linux policy do not change.

## Background

### Geometry today: six sites in `src/main/open-window.ts`

| Site | Code (by symbol) | What it does |
|---|---|---|
| Constructor, load | `const boardKey = boardRoot ? boardWindowStateKey(BoardRoot.from(boardRoot)) : "windowState"`, then `electronStore.get(boardKey, { width: 1024, height: 680, x: undefined, y: undefined })` | Reads saved bounds; default size 1024x680 |
| Constructor, place | `if (position && windowPlatformPolicy.useWindowPosition) { x = position.x - floor(width/2); y = position.y - 16 }`, then `if (windowPlatformPolicy.useWindowPosition) windowState = this.ensureVisiblePosition(windowState)` | Drag-out drop position (`position`), then fit to the display layout |
| `new BrowserWindow({...})` | `height`, `width`, `...(windowPlatformPolicy.useWindowPosition ? { x, y } : {})` | Applies bounds |
| Constructor, ready-to-show | `if (windowPlatformPolicy.waitForReadyToShow) { this.window.once("ready-to-show", () => { setSize(windowState.width, windowState.height); show(); }) }` and, after `loadRendererDocument`, `if (!windowPlatformPolicy.waitForReadyToShow) this.window.show()` | Deferred show on platforms where a compositor allows it |
| `focus` (arrow property) | the `if (windowPlatformPolicy.useWindowPosition) { getBounds; ensureVisiblePosition; setBounds when changed }` block | Re-fits when a window is revealed after a display change (VM disconnect, dock/undock) |
| `saveWindowSize = debounce(..., 500)` | key derived a second time; `if (windowPlatformPolicy.saveWindowPosition) set({width,height,x,y}) else set({...previous, width, height})` with a second `{ width: 1024, height: 680 }` default | Persists bounds on `resize` and `move`; skips maximized and fullscreen windows |

`ensureVisiblePosition` (75 lines, an arrow property on the class) is pure apart from `screen.getAllDisplays()` /
`screen.getPrimaryDisplay()`. A grep of `src`, `integration-test`, `scripts` and `doc` finds no caller other than the
two inside `open-window.ts` (constructor and `focus`). The only test touching the result is the startup integration
test (`integration-test/tests/core/startup/startup.test.mjs`, reads `"windowState"` from `config.json` and compares
bounds after `restartApp`); it goes through the saved store value, not the method. The `WindowState` interface
(`{ width, height, x?, y? }`) is local to `open-window.ts`.

`windowPlatformPolicy` (`src/main/window-platform-policy.ts`) has three flags, all `!isLinux`: `waitForReadyToShow`,
`useWindowPosition`, `saveWindowPosition`. Its only consumer is `open-window.ts` (the sites above). On Linux the app
saves and restores size only; a saved `x`/`y` from an earlier run is kept in the store (the `{ ...previous }` spread)
but never applied.

Store keys: `"windowState"` for normal windows, `boardWindowStateKey(BoardRoot.from(root))`
(`src/main/board-root-hashes.ts`, `boardWindowState.<sha256 hex>`) for board windows. Drag-out position reaches the
constructor as `createWindow(index?, dropPosition?)` from `src/main/page-move.ts` (`dropPosition` set by
`PageTabView.ts` / `drag-model.ts`); other callers (`ensureNormalWindow`, `showWindowPage`, `openPathInNewWindow`,
`BrowserSessionService`, the test-window operations, `main-root.ts`) pass no position.

### Wiring today: `src/main/open-windows.ts`

`createWindow` and `openBoardWindow` both do, in this order: construct `OpenWindow` with `boardHostRootLookup`; set
`index`; set `onClose = this.windowOnClose`; `registerWindowCloseStart`; `trackRendererAvailability`; the `focus`
listener (`if (!win.boardRoot) this.lastFocusedNormalWindow = id`); store `data.window`; `notifyWindowCreated`; create
the `whenReady` promise with `ready` resolver. Differences:

- `createWindow` finds or pushes the record first, calls `this.windowNames.applyTitle(windowData)` between storing the
  window and `notifyWindowCreated`, and ends with `this.saveState()`.
- `openBoardWindow` pushes the record last and does not call `applyTitle` (which returns early for `boardRoot`
  records, see `WindowNames.applyTitle` in `src/main/window-names.ts`, so calling it for both is a no-op for boards).
- The board copy's focus listener is guarded by `if (!win.boardRoot)`, which is always false for a board window. It is
  dead code. (US-2379 changes this listener into focus history for all windows; if it already did, there is nothing to
  drop.)

The three voice-typing methods (`setVoiceTypingConfig`, `setVoiceTypingState`, `insertVoiceTypingText`) each repeat
`BrowserWindow.fromWebContents(webContents)` then `window && this.findByWindow(window)` then
`if (!openWindow) throw new Error("permission-denied")`.

### Owners (guardrail 4)

- `WindowGeometry` (new, `src/main/window-geometry.ts`): owns the store key, the default size, the fit-to-display rule
  and every `windowPlatformPolicy` read. Reuses `boardWindowStateKey`, `BoardRoot`, `electronStore`.
- `OpenWindows.attachWindow` (new private method): owns "a created `OpenWindow` becomes a registered one". Reuses
  `windowOnClose`, `registerWindowCloseStart`, `trackRendererAvailability`, `notifyWindowCreated`,
  `windowNames.applyTitle`.
- `OpenWindows.requireOpenWindow(webContents)` (new public method): owns the voice-typing sender lookup. Reuses
  `findByWindow`.

Invariants from the epic that apply: 4 (store keys and shape, `openWindows.json` unchanged), 5 (tray policy and the
2-second force close not touched), 6 (`windowReady` handshake unchanged).

## Implementation plan

### Design decision: a class per window, with a module-level pure function

`WindowGeometry` is a small class constructed with the board root (or none) because the store key depends on it and
is derived once per window instead of twice. The 75-line fit rule is a module-level pure function `fitToDisplay`
in the same file (no instance state), reused by the class method `refit`. No `WindowGeometry` singleton: a singleton
would re-derive the key on every call.

### Step 1: create `src/main/window-geometry.ts`

- [x] Add the file. Contents (the fit body is `ensureVisiblePosition` moved verbatim, `screen` imported here):

```ts
import { screen, type BrowserWindow } from "electron";
import { electronStore } from "./e-store";
import { BoardRoot } from "../shared/board/board-root";
import { boardWindowStateKey } from "./board-root-hashes";
import { windowPlatformPolicy } from "./window-platform-policy";

/** The persisted window bounds; the shape is stored in electron-store and must not change. */
export interface WindowBounds {
    width: number;
    height: number;
    x?: number;
    y?: number;
}

const DEFAULT_SIZE = { width: 1024, height: 680 };
/** Where a dropped tab's window starts relative to the cursor: centered horizontally, 16 px below. */
const DROP_OFFSET_Y = 16;

/** Moves and shrinks bounds so the window stays reachable on the current display layout. */
export function fitToDisplay(bounds: WindowBounds): WindowBounds { /* body of ensureVisiblePosition, unchanged */ }

/** How one window gets, keeps and re-validates its size and position (the Linux policy is applied here only). */
export class WindowGeometry {
    private readonly storeKey: string;

    constructor(boardRoot?: string) {
        this.storeKey = boardRoot ? boardWindowStateKey(BoardRoot.from(boardRoot)) : "windowState";
    }

    /** The bounds the window opens with: saved bounds, a drop position when one is given, fitted to the displays. */
    initialBounds(position?: { x: number; y: number }): WindowBounds {
        let bounds = this.read();
        if (!windowPlatformPolicy.useWindowPosition) return bounds;
        if (position) {
            bounds.x = position.x - Math.floor(bounds.width / 2);
            bounds.y = position.y - DROP_OFFSET_Y;
        }
        return fitToDisplay(bounds);
    }

    /** `BrowserWindow` constructor options for these bounds; no position where the policy does not use one. */
    windowOptions(bounds: WindowBounds): { width: number; height: number; x?: number; y?: number } { ... }

    /** Defers the first show to `ready-to-show` where the policy says so; pairs with `showIfNotDeferred`. */
    deferShowUntilReady(window: BrowserWindow, bounds: WindowBounds): void { ... }
    /** Shows now where `deferShowUntilReady` did not defer. Call after the renderer document starts loading. */
    showIfNotDeferred(window: BrowserWindow): void { ... }

    /** Re-checks a live window against the current display layout (VM disconnect, dock/undock). */
    refit(window: BrowserWindow): void { ... }

    /** Persists the window's bounds; skips maximized and fullscreen windows. */
    save(window: BrowserWindow | null | undefined): void { ... }

    private read(): WindowBounds {
        return electronStore.get<WindowBounds>(this.storeKey, { ...DEFAULT_SIZE });
    }
}
```

- [x] `read()`: today's default object also carries `x: undefined, y: undefined`; `{ width, height }` is equivalent
  (an absent key and an undefined value both leave `x`/`y` undefined, and `fitToDisplay` checks `=== undefined`).
  Copy the default (`{ ...DEFAULT_SIZE }`) so the shared constant is never mutated by the drop-position write.
- [x] `initialBounds`: on Linux (`useWindowPosition` false) it returns the saved bounds untouched. Today the drop
  position block and the fit are both inside `useWindowPosition` checks, so this matches. Saved `x`/`y` on Linux are
  returned but `windowOptions` drops them.
- [x] `windowOptions(bounds)`: `{ width: bounds.width, height: bounds.height, ...(windowPlatformPolicy.useWindowPosition ? { x: bounds.x, y: bounds.y } : {}) }`.
- [x] `deferShowUntilReady`:
  ```ts
  if (!windowPlatformPolicy.waitForReadyToShow) return;
  window.once("ready-to-show", () => {
      if (window.isDestroyed()) return;
      window.setSize(bounds.width, bounds.height);
      window.show();
  });
  ```
  (replaces the `this.window?.` null checks: the collaborator never sees `OpenWindow.window` going null; a destroyed
  window never emits `ready-to-show`, the guard is only defensive.)
- [x] `showIfNotDeferred(window)`: `if (!windowPlatformPolicy.waitForReadyToShow) window.show();`. Keep this call at
  the same place as today (after `loadRendererDocument`), not merged into `deferShowUntilReady`: on Linux `show()`
  must stay after the document starts loading.
- [x] `refit(window)`:
  ```ts
  if (!windowPlatformPolicy.useWindowPosition) return;
  const current = window.getBounds();
  const fixed = fitToDisplay(current);
  if (fixed.x !== current.x || fixed.y !== current.y || fixed.width !== current.width || fixed.height !== current.height) {
      window.setBounds(fixed);
  }
  ```
- [x] `save(window)`: body of `saveWindowSize` without the debounce:
  ```ts
  if (!window || window.isDestroyed() || window.isMaximized() || window.isFullScreen()) return;
  const bounds = window.getBounds();
  if (windowPlatformPolicy.saveWindowPosition) {
      electronStore.set(this.storeKey, { width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y });
  } else {
      const previous = electronStore.get<WindowBounds>(this.storeKey, { ...DEFAULT_SIZE });
      electronStore.set(this.storeKey, { ...previous, width: bounds.width, height: bounds.height });
  }
  ```
  Keep the existing comment about fullscreen (a video in a browser page has the display's size). The
  `isDestroyed()` guard is new and defensive: `OpenWindow.close()` sets `this.window = null` first, so the null check
  already covered this; the guard costs one call. The comment on the Linux branch states why position is not written.
- [x] Do not export `read` or the store key; no other module needs them.

### Step 2: use the collaborator in `src/main/open-window.ts`

- [x] Add `private readonly geometry: WindowGeometry;` and in the constructor (replacing the load/place block):

  Before:
  ```ts
  const boardKey = boardRoot ? boardWindowStateKey(BoardRoot.from(boardRoot)) : "windowState";
  let windowState: WindowState = electronStore.get(boardKey, { width: 1024, height: 680, x: undefined, y: undefined });
  if (position && windowPlatformPolicy.useWindowPosition) { ... }
  if (windowPlatformPolicy.useWindowPosition) windowState = this.ensureVisiblePosition(windowState);
  this.window = new BrowserWindow({
      show: false,
      height: windowState.height,
      width: windowState.width,
      ...(windowPlatformPolicy.useWindowPosition ? { x: windowState.x, y: windowState.y } : {}),
      icon: getAssetPath("icon.png"),
  ```
  After:
  ```ts
  this.geometry = new WindowGeometry(boardRoot);
  const bounds = this.geometry.initialBounds(position);
  this.window = new BrowserWindow({
      show: false,
      ...this.geometry.windowOptions(bounds),
      icon: getAssetPath("icon.png"),
  ```
- [x] Replace the `if (windowPlatformPolicy.waitForReadyToShow) { ...once("ready-to-show"... }` block with
  `this.geometry.deferShowUntilReady(this.window, bounds);`. Keep its position (before the `render-process-gone`
  listener, as today).
- [x] Replace `if (!windowPlatformPolicy.waitForReadyToShow) this.window.show();` (after `loadRendererDocument`) with
  `this.geometry.showIfNotDeferred(this.window);`.
- [x] **Touches lines US-2379 changes: re-read `focus` first.** Replace only the re-fit block inside `focus`
  (the `if (windowPlatformPolicy.useWindowPosition) { ... setBounds }` block) with `this.geometry.refit(this.window);`.
  Leave the `isVisible`/`show`, `isMinimized`/`restore`, `moveTop` and `focus()` calls and their order exactly as
  US-2379 left them. `OpenWindow.focus()` stays the one reveal; `refit` is a step inside it, not a second reveal. If
  US-2379 renamed or restructured `focus`, put the call at the same point in its sequence (after show/restore, before
  `window.focus()`).
- [x] Replace the body of `saveWindowSize`:
  ```ts
  saveWindowSize = debounce(() => this.geometry.save(this.window), 500);
  ```
  Keep the debounce and the `resize`/`move` listeners in `OpenWindow` (they are window event wiring).
- [x] Delete `ensureVisiblePosition` and the local `WindowState` interface.
- [x] Fix imports: remove `screen` (keep `BrowserWindow, nativeImage, type WebContents`), `electronStore`,
  `BoardRoot`, `boardWindowStateKey`, `windowPlatformPolicy`; add `import { WindowGeometry } from "./window-geometry";`.
  Confirm by grep that `electronStore`, `BoardRoot`, `screen` and `windowPlatformPolicy` have no remaining use in the
  file (`BoardRoot` and `boardWindowStateKey` are used only in the two key derivations).
- [x] Before deleting `ensureVisiblePosition`, re-run `grep -rn ensureVisiblePosition src integration-test scripts doc`.
  Expected: only the two sites replaced above (and the review docs, which describe it historically and are not edited).

### Step 3: `OpenWindows.attachWindow` in `src/main/open-windows.ts`

**This step touches lines US-2379 (the per-window `focus` listener and `lastFocusedNormalWindow`) and, through import
cleanup, US-2380 change. Re-read `createWindow` and `openBoardWindow` as they stand after those tasks, and keep
whatever focus-tracking call US-2379 put there inside `attachWindow`.**

- [x] Add one private method that holds the shared wiring (record is already in `this.windows` when it is called):

  ```ts
  /** A freshly created OpenWindow becomes the registered window of `data`: callbacks, tracking, notification, ready promise. */
  private attachWindow(data: OpenWindowData, win: OpenWindow): void {
      win.index = data.index;
      win.onClose = this.windowOnClose;
      this.registerWindowCloseStart(win);
      this.trackRendererAvailability(win);
      /* the focus tracking from createWindow, as US-2379 left it (one call, for every window) */
      data.window = win;
      this.windowNames.applyTitle(data);
      this.notifyWindowCreated(win);
      data.whenReady = new Promise<void>((resolve) => {
          data.ready = () => { resolve(); data.ready = undefined; };
      });
  }
  ```

- [x] `createWindow` after:
  ```ts
  const wIndex = index ?? this.nextWindowIndex();
  this.nextWindowIndexValue = Math.max(this.nextWindowIndexValue, wIndex + 1);
  const newWindow = new OpenWindow(dropPosition, undefined, { boardHostRootLookup: this.boardHostRootLookup });
  let windowData = this.windows.find((w) => w.index === index);
  if (!windowData) {
      windowData = { index: wIndex };
      this.windows.push(windowData);
  }
  this.attachWindow(windowData, newWindow);
  this.saveState();
  return windowData;
  ```
  Order check: the old code set `newWindow.index = wIndex` (equal to `windowData.index`: either the found record whose
  `index === index === wIndex`, or the new `{ index: wIndex }`), registered callbacks, then stored the record. Moving
  the record lookup before the callbacks changes nothing observable, no code runs in between.
- [x] `openBoardWindow` after (the record is pushed before `attachWindow`, so `notifyWindowCreated` listeners can find
  it through `findByWindow`, as they already can for normal windows):
  ```ts
  const data: OpenWindowData = { index: this.nextWindowIndex(), boardRoot: root };
  const win = new OpenWindow(undefined, root, { boardHostRootLookup: this.boardHostRootLookup });
  this.windows.push(data);
  this.attachWindow(data, win);
  return win;
  ```
  The only listeners are `BoardLinkWindowRouter` (`src/main/board-link-window-router.ts`) and `TestModeLog`; neither
  needs the record absent. `applyTitle` returns early for `boardRoot` records, so calling it for boards is a no-op.
- [x] The dead `if (!win.boardRoot)` guard in the board copy disappears with the duplicated listener. If US-2379 has
  already replaced both listeners with one `focus` tracking call, there is nothing further to do; do not re-add a
  guard.

### Step 4: voice-typing methods leave `open-windows.ts`

The three methods (`setVoiceTypingConfig`, `setVoiceTypingState`, `insertVoiceTypingText`, about 25 lines) have one
caller, `src/ipc/main/voice-typing-handlers.ts`, which already guards `setVoiceTypingConfig` and
`setVoiceTypingState` with `requireAppWindow` (deny: `permission-denied`). They move out, not just shrink: US-2379
adds about 20 lines of focus-history queries to `open-windows.ts`, and the epic target is under 455 lines.

- [x] `src/main/open-windows.ts`: delete the three methods; add one public method (arrow property, like its
  neighbours) that owns the sender lookup:
  ```ts
  /** The registered app window that owns this sender; throws "permission-denied" for any other sender. */
  requireOpenWindow = (webContents: WebContents): OpenWindow => {
      const window = BrowserWindow.fromWebContents(webContents);
      const openWindow = window && this.findByWindow(window);
      if (!openWindow) throw new Error("permission-denied");
      return openWindow;
  };
  ```
- [x] `src/ipc/main/voice-typing-handlers.ts`: the handler bodies take over the validation and call the `OpenWindow`
  directly. Validation `TypeError` first, then the sender check, same messages.

  Before:
  ```ts
  setVoiceTypingConfig: async (event, request) => openWindows.setVoiceTypingConfig(event.sender, request),
  setVoiceTypingState: async (event, request) => openWindows.setVoiceTypingState(event.sender, request),
  insertVoiceTypingText: async (event, request) => {
      if (!request || typeof request.sessionId !== "string" || typeof request.text !== "string") {
          throw new TypeError("Invalid voice typing result.");
      }
      return openWindows.insertVoiceTypingText(event.sender, request);
  }
  ```
  After:
  ```ts
  setVoiceTypingConfig: async (event, request) => {
      if (!request || typeof request.shortcut !== "string" || !request.shortcut
          || typeof request.translateShortcut !== "string" || !request.translateShortcut) {
          throw new TypeError("Normalized voice typing shortcuts are required.");
      }
      openWindows.requireOpenWindow(event.sender).setVoiceTypingShortcuts(request.shortcut, request.translateShortcut);
  },
  setVoiceTypingState: async (event, request) => {
      if (!request || !["idle", "recording", "transcribing"].includes(request.state)) {
          throw new TypeError("Invalid voice typing state.");
      }
      openWindows.requireOpenWindow(event.sender).setVoiceTypingState(request.state);
  },
  insertVoiceTypingText: async (event, request) => {
      if (!request || typeof request.sessionId !== "string" || typeof request.text !== "string") {
          throw new TypeError("Invalid voice typing result.");
      }
      return openWindows.requireOpenWindow(event.sender)
          .insertVoiceTypingText(request.sessionId, request.text, request.deferClipboard);
  }
  ```
  Copy the exact condition and message text of the first two checks from the deleted `OpenWindows` methods (verify
  against the code when implementing). Handlers are already `async`, so a synchronous throw was and stays a
  rejection; `insertVoiceTypingText` returns the `OpenWindow`'s promise. The `policy`/`deny` table at the bottom of
  the file is unchanged. Remove the `WebContents` import from `open-windows.ts` only if nothing else there uses it
  (`requireOpenWindow` does, so it stays).
- [x] Re-grep `setVoiceTypingConfig|setVoiceTypingState|insertVoiceTypingText` in `src`: no remaining
  `openWindows.<method>` caller. (`OpenWindow.setVoiceTypingState` / `insertVoiceTypingText` and
  `setVoiceTypingShortcuts` stay.)

### Step 5: verification

- [x] `npm run typecheck`, `npm run lint` (import-zone rules: `window-geometry.ts` imports only `electron`,
  `e-store`, `shared/board`, `board-root-hashes`, `window-platform-policy`, all already used by `open-window.ts`).
- [x] `wc -l src/main/open-window.ts src/main/open-windows.ts` and record the numbers in the task notes.
- [x] Run the live checks below (Persephone MCP / the owner).
- [x] Architecture doc pointers (`overview.md`, `key-files.md`, `folder-structure.md`) are left to the epic's
  `/document` run, not this task.

## Concerns

1. **`ensureVisiblePosition` has other callers?** Checked: none outside `open-window.ts`. Recommendation: remove it
   from the class (no deprecated alias). Re-grep at implementation time, because US-2379 may add a caller (its
   `reveal` calls `OpenWindow.focus()`, not the geometry).
2. **Class or module functions.** Recommendation: class for the per-window key, module function for the pure fit (see
   Design decision). A pure `fitToDisplay` export also lets a later task reuse it without a window instance.
3. **Where the debounce lives.** Recommendation: `OpenWindow` keeps `saveWindowSize = debounce(...)` and the
   `resize`/`move` listeners; `WindowGeometry.save` is synchronous and testable by hand. Moving the debounce into the
   collaborator would force it to own timers and the cancel-on-close question for no gain.
4. **Ready-to-show split into two methods.** On Windows `deferShowUntilReady` is registered before the renderer
   loads, and on Linux `show()` must run after `loadRendererDocument`; one method would have to show before the load
   on Linux. Recommendation: the two-method pair (names `deferShowUntilReady` / `showIfNotDeferred`), documented as a
   pair in the class.
5. **Record pushed before `attachWindow` in `openBoardWindow`.** Today the board record is pushed after
   `notifyWindowCreated`. Recommendation: push first (matches `createWindow`); the two subscribers do not depend on
   the record being absent. If US-2379 added a `windows.push` order dependency for focus history, follow its order.
6. **`openWindows.json` and tray policy untouched.** `saveState` stays at the end of `createWindow` only (board
   windows are not persisted, as today). `refreshTrayAvailabilityForClose`, `setCanQuit`, `quitTimeout`'s 2-second
   force close and `disposeTestWindow` stay in place (PLT-4 and test-window disposal are out of scope).
7. **Size target.** Measured now: `open-windows.ts` 529 lines, `open-window.ts` 470. Estimated after this task alone:
   `open-windows.ts` about 485 (about 8 net lines saved by `attachWindow`, about 25 by moving the voice-typing
   methods, plus about 6 for `requireOpenWindow`) and `open-window.ts` about 360 to 370 (about 77 lines of
   `ensureVisiblePosition`, 6 of `WindowState`, about 25 of inline geometry, 4 imports, minus about 10 new lines).
   US-2380 moves about 55 lines of launch dispatch out; US-2379 adds about 20 lines (focus-history queries). Expected
   after all three: roughly 430 to 450, under the 455 target. The implementer measures after all three tasks and
   reports the real count; if it is still at or above 455, trim unused imports left behind by US-2380 (`fs`, `path`,
   `BOARD_MANIFEST_FILE`, `parseLaunchInputs`, `LaunchInput`, `errMessage`, `BoardRoot` if no longer used) first. Do
   not move tray policy or test-window disposal to hit the number.
8. **`isDestroyed()` guards.** Added in `save`, `deferShowUntilReady`; harmless and match the null checks they replace.
   No behaviour change is intended.
9. **No unit tests, no `window.persephone` change**, so no `BOARD_BRIDGE_VERSION` bump.

## Acceptance criteria

- [ ] `src/main/window-geometry.ts` exists and owns: the store key (derived once in the constructor), the default
  size (one constant), `fitToDisplay`, `initialBounds`, `windowOptions`, `deferShowUntilReady`, `showIfNotDeferred`,
  `refit`, `save`, and every `windowPlatformPolicy` read for window geometry.
- [ ] `open-window.ts` no longer imports `screen`, `electronStore`, `BoardRoot`, `boardWindowStateKey` or
  `windowPlatformPolicy`, has no `ensureVisiblePosition` and no `WindowState`, and `grep -rn "1024" src/main` finds the
  default size only in `window-geometry.ts`.
- [ ] `OpenWindow.focus()` is still the single reveal; its re-fit is one `geometry.refit` call.
- [ ] `createWindow` and `openBoardWindow` both call `attachWindow`; neither repeats `onClose`, close-start,
  renderer tracking, focus tracking, created notification or the `whenReady` promise; no `if (!win.boardRoot)` focus
  guard remains.
- [ ] The three voice-typing methods are gone from `OpenWindows`; `voice-typing-handlers.ts` validates (same
  `TypeError`s first) then calls `openWindows.requireOpenWindow(event.sender)`; an unknown sender still throws
  `Error("permission-denied")`.
- [ ] electron-store keys and the `{ width, height, x?, y? }` shape are unchanged; on Linux no position is applied or
  saved; `openWindows.json` format unchanged.
- [ ] `npm run typecheck` and `npm run lint` pass. Line counts recorded in the task notes (see concern 7).
- [ ] The live checks pass.

### Live checks (run in a dev or test Persephone; owner or the MCP)

1. **Restore after restart, normal window.** Resize and move the main window, wait about a second (save is debounced
   500 ms), restart the app: same width, height, x, y (within 1 px). On Linux, size only. The startup integration test
   (`integration-test/tests/core/startup/startup.test.mjs`) covers this; it can be run through the ui-tests skill.
2. **Restore after restart, board window.** Open a board in its own window (board launch or "open board window"),
   resize and move, restart (reopen the same board): the bounds are restored from `boardWindowState.<hash>` and are
   independent of the normal window's `windowState`.
3. **Drag-out drop position.** Drag a tab out of the tab strip and drop it outside the window, and use "Open in New
   Window" from the tab menu: the new window opens with its top-left about half its width left of the cursor and 16 px
   above it (drag-out), fitted onto the display where the cursor is; "Open in New Window" without a drop position opens
   at the saved bounds. The saved `windowState` is updated by the first move or resize of the new window, not
   before.
4. **Re-fit on focus (if feasible).** With two displays, move a window to the second display, disconnect it (or change
   the layout so the window is off-screen), then reveal the window from the tray or the window list: it comes back
   inside the work area. A cheaper stand-in on one display: move the window mostly off-screen through the script API
   (`window.screen`) or the OS, minimize and restore it from the taskbar, and confirm the header ends up visible.
5. **Maximized / fullscreen not saved.** Maximize, restart: the window restores to its last normal bounds. Play a
   fullscreen video in a browser page, exit, restart: the window is not screen-sized.
6. **Voice typing sender check.** With voice typing set up, the shortcut still works in the main window and in a
   board window; a call from an unregistered sender (a guest page) is still refused with `permission-denied`.
7. **Board window open and focus.** Opening the same board twice focuses the existing window (existing branch in
   `openBoardWindow`); closing a board window leaves no stale record (`windowOnClose`).

## Files changed

| File | Change |
|---|---|
| `src/main/window-geometry.ts` | New: `WindowBounds`, `fitToDisplay`, `WindowGeometry` (about 130 lines including the moved fit function) |
| `src/main/open-window.ts` | Use `WindowGeometry` at the constructor, ready-to-show, `focus` re-fit and `saveWindowSize`; delete `ensureVisiblePosition`, `WindowState`; fix imports. About 470 to about 365 lines |
| `src/main/open-windows.ts` | Add private `attachWindow` and public `requireOpenWindow`; slim `createWindow`, `openBoardWindow`; delete the three voice-typing methods. About 529 to about 485 by this task alone |
| `src/ipc/main/voice-typing-handlers.ts` | Handlers take over the request validation and call `openWindows.requireOpenWindow(event.sender)` |
| `doc/epics/EPIC-245.md`, `doc/active-work.md` | Status and notes only, at task close |

## Files that need NO change

- `src/main/window-platform-policy.ts` (the three flags stay as they are; only the reader moves)
- `src/main/board-root-hashes.ts` (`boardWindowStateKey` is reused as is)
- `src/main/e-store.ts`, `src/main/window-states.ts` (page state, not geometry), `src/main/window-names.ts`
- `src/main/page-move.ts`, `src/main/drag-model.ts`, `src/renderer/ui/tabs/PageTabView.ts` (they pass `dropPosition`
  through `createWindow` unchanged)
- `src/main/browser-session/BrowserSessionService.ts`, `src/main/mcp/ai-vision/main-root.ts`,
  `src/main/mcp/ai-vision/test-window-operations.ts` (call `createWindow` with the same signature)
- `src/main/board-link-window-router.ts`, `src/main/test-mode/TestModeLog.ts` (`subscribeWindowCreated` contract is
  unchanged)
- `src/main/voice-typing-controller.ts`, `src/ipc/contracts/voice-typing.ts`, the renderer `VoiceTypingService.ts`
  (endpoint contracts unchanged), and the other handlers in `voice-typing-handlers.ts`
- Architecture docs (`overview.md`, `key-files.md`, `folder-structure.md`): updated by the epic's `/document` run
- Tray policy, `setCanQuit`, `resolveWindowClose`, `disposeTestWindow`, `openWindows.json` handling (PLT-4 and
  invariants 4 and 5)
- `integration-test/tests/core/startup/startup.test.mjs` (reads the stored `windowState` value; the shape is unchanged)
- `src/renderer/**`, `src/shared/**`, `window.persephone` and `BOARD_BRIDGE_VERSION`

## Implementation notes (owner, at verification)

- After this task `open-windows.ts` was 472 lines. The owner moved the two remaining launch-shaped entries into
  `src/main/launch-dispatch.ts` (`openBoardWindowRequest` for the `openBoardWindow` IPC, formerly
  `openWindows.openBoardWindowFromRequest`; `openNewWindow` for the `openNewWindow` IPC, formerly
  `openWindows.openNewWindow` / `openPathInNewWindow`) and pointed `src/ipc/main/window-handlers.ts` at them.
  Behaviour is unchanged. Final counts: `open-windows.ts` 450 (baseline 455), `open-window.ts` 335,
  `window-geometry.ts` 169, `launch-dispatch.ts` 64.
