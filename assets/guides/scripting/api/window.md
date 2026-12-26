---
title: "app.window"
audience: user
summary: "Minimize, maximize, zoom, and multi-window management."
---

# app.window

Window management: minimize, maximize, zoom, and multi-window support.

```javascript
app.window.maximize();
app.window.zoom(1);  // zoom in one step
```

## Window Actions

### Displays and fullscreen

```js
const displays = await app.window.getDisplays();
const moved = await app.window.moveToDisplay("largest", { fullscreen: false });
const host = await app.window.setFullScreen(true);
console.log(displays, moved, host.fullscreen, await app.window.getFullScreen());
```

`getDisplays()` returns a fresh array of `{ index, id, bounds, workArea, scaleFactor, primary,
current, label? }`. Rectangles are integer device-independent pixels (DIPs); no DPI arithmetic is
needed. Indexes are zero-based snapshot positions, not window indexes; re-read after displays change.
IDs can change too. `moveToDisplay(target, options?)` accepts an index, `primary`, `largest`,
`smallest`, or `other`. Largest and smallest compare DIP bounds area, with ties resolved by index;
other is the first display other than this window's current one. A missing target or an oversized
minimum window size rejects. The window is restored and centered within the target work area.
Omitted `maximize` and `fullscreen` options preserve the corresponding prior state; `false` clears
and `true` enables it. The result is `{ display, bounds, maximized, fullscreen }` with actual final
state. Fullscreen takes visual precedence when both are enabled.

`setFullScreen(on)` returns `{ fullscreen }` after the native transition. `getFullScreen()` reads
actual native state, including fullscreen caused by a browser element. Setting false also exits
browser HTML fullscreen; browser `exitFullscreen()` leaves independent host fullscreen intact.
If `fullscreen` is omitted, a video already in fullscreen goes fullscreen again on the new display. TV recipe: `moveToDisplay('largest')` first, then
`pages[id].editor.fullscreen()`; browser HTML fullscreen itself makes the host window fullscreen.
For another live window through MCP, use `windows[i].window` and `windows[i].pages[id]`.

| Method | Description |
|--------|-------------|
| `minimize()` | Minimize to taskbar. |
| `maximize()` | Maximize the window. |
| `restore()` | Restore from maximized/minimized. |
| `close()` | Close the window. |
| `toggleWindow()` | Toggle between maximized and restored. |

## Window State

| Property | Type | Description |
|----------|------|-------------|
| `isMaximized` | `boolean` | Whether the window is maximized. Read-only, updated reactively. |
| `keepScreenAwake` | `boolean` | Whether Keep Screen Awake is enabled across app windows for the current run. Read-only; change it from the switch in header quick settings. |
| `windowIndex` | `number` | Zero-based index among all app windows. Read-only. |

## Global audio mute

Read the global mute state or release every board's mute across app windows. The header indicator
does the same release action; it appears while at least one board holds a mute.

```javascript
const mute = await app.window.getGlobalMuteSnapshot();
console.log(mute.active, mute.holders);
await app.window.releaseAllGlobalMute();
```

The snapshot contains `revision`, `active`, `holders` (board labels holding mute leases), and
`contents` (entries with `id`, `type`, `localMuted`, and `effectiveMuted`). Calling
`releaseAllGlobalMute()` returns the updated snapshot.

## Menu Bar

| Member | Type | Description |
|--------|------|-------------|
| `menuBarOpen` | `boolean` | Whether the sidebar is open. Read-only. |
| `menuBar` | `IMenuBar` | Live Menu Bar model with folders, selection, and controls. |
| `toggleMenuBar()` | `void` | Toggle sidebar open/closed. |
| `openMenuBar(panelId?)` | `void` | Legacy sidebar opener. An unknown string still opens the sidebar without changing selection. |

### `menuBar`

The Menu Bar is the sidebar opened from the Persephone icon. Its folder list is live and includes
the built-in folders plus any configured user folders.

| Member | Type | Description |
|--------|------|-------------|
| `isOpen` | `boolean` | Whether the Menu Bar is open. |
| `folders` | `IMenuBarFolder[]` | Folder records with `id`, `label`, `kind`, and an optional `path`. |
| `selected` | `IMenuBarFolder` | Currently selected folder. |
| `open(folderId?)` | `void` | Open the Menu Bar, optionally selecting a folder by its ID. IDs are strict; labels, paths, and stale IDs are rejected. |
| `close()` | `void` | Close the Menu Bar. Repeating the call is safe. |

The built-in folder IDs are `open-tabs`, `recent-files`, `tools-editors`, and `script-library`.
Read `folders` before opening a configured user folder so you use its current ID.

## `window.screen`

`window.screen` automates Persephone's own window and active work page. It can inspect the app
chrome, both tab strips, sidebar, toolbars, dialogs, and active editor using CSS selectors or refs
from an accessibility snapshot. A right-pinned page may appear in a popover over the active work
page; opening it does not change `app.pages.activePage`. Use `app.pages.popoverPage` to address that
page, and `app.pages` methods to open or switch pages.

```javascript
const snapshot = await app.window.screen.snapshot();
await app.window.screen.click({ ref: "e12" });
await app.window.screen.waitFor({ text: "Settings" });
```

The shared page automation methods are also available here, including `check()`, `uncheck()`,
`clear()`, `drag()`, `mouseDown()`, `mouseMove()`, `mouseUp()`, `wheel()`, `fillForm()`,
`setInputFiles()`, `keyDown()`, `keyUp()`, `waitForResponse()`,
`dialogs()`, `handleDialog()`, `consoleMessages()`, and `pageErrors()`. `snapshot()` accepts
`root`, `interactive`, `maxNodes`, `maxChars`, and `values` (`false` leaves field values and
editable text out; password fields are masked, and one switched to plain text is recognized only by
its `autocomplete`, `name` or `id`); element methods accept either a CSS selector or
`{ ref: "eN" }` from a snapshot. `waitFor()` accepts exactly one of `selector`, `text`, `textGone`,
or `time`, with an optional `timeout` in milliseconds. Mouse and keyboard actions use trusted input
and check target actionability by default. See [Browser, board, and window page automation](page-editor-facades.md#browser-board-and-window-page-automation)
for locator, wait, screenshot, and response details. The `screenshot()` result is an image object
when the capture is available.

String locators also support `text=`. Quoted text is an exact, case-sensitive match after whitespace
normalization (`text="Open File"`); unquoted text is a case-insensitive substring after trimming and
collapsing whitespace (`text=Open File`). Nested visible matches prefer the smallest element, and
`nth` selects within that list. The shared locator works on app-window, browser-page, and board
targets.

`clickAt({ x, y })` and `dragTo({ from, to })` use trusted input at renderer viewport CSS pixels,
originating at the top-left. Get coordinates from `window.screen.evaluate()` and
`getBoundingClientRect()`. `clickAt()` bypasses locator actionability; ordinary `click()` keeps its
checks. `dragTo()` uses the same dispatch path as `drag()` and preserves HTML5 drag data on
browser-page targets. In Persephone's app window, a drag that starts an HTML5 drag is cancelled and
reports an error instead of starting a Windows file drag; use the Explorer's context-menu actions
or object-model methods for those operations. Pointer drags such as resizing a splitter still work.

`mouseDown()`, `mouseMove()`, and `mouseUp()` support a held pointer sequence; `wheel()` sends
trusted wheel deltas in CSS pixels. These methods accept a locator or app-window viewport point.
Omit the `mouseUp()` target to release at the last pointer position, and omit the `wheel()` target
to scroll there. Unlike browser and board pages, `window.screen` does not force CSS `:hover` or
check whether a left click dispatched a `click` event.

For an agent, `window.screen` is refused while a visible page is private to you (your Incognito or Tor
page, or one opened out of it), or such a page's dialog, menu or notification is on screen. A private
page that the agent opened is allowed. Your own scripts are not restricted.

### `window.screen.recording`

Record the visible Persephone window, active page, or its main editor area. Agent `start()` prepares
and starts immediately; `hideStatusChrome: true` hides recording controls and the MCP indicator and
restores their prior visibility on stop, cancel, and error. `openPlayer` defaults
to `false`, so the finished file remains temporary and closed. Copy the returned path elsewhere to
keep it beyond the seven-day cleanup window. With `openPlayer: true`, closing the player page without
**Save as…** deletes the recording, so copy it first.

```javascript
await app.window.screen.recording.start({ region: "editor", hideStatusChrome: true });
await app.window.screen.recording.pause();
await app.window.screen.recording.resume();
const result = await app.window.screen.recording.stop();
// result: { path, durationMs, mimeType, width, height, stoppedBy }
await app.fs.copyFile(result.path, "C:/Videos/persephone-demo.mp4");
```

Use `cancel()` to discard an unfinished capture. `state` is a read-only snapshot with `status`,
`elapsedMs`, the active `region`, and the most recent finished result in `last`. `stop()` can retrieve
that result if the user stopped an agent-started recording. Set `openPlayer: true` to open playback;
temporary player pages offer **Save as…** and **Discard**. Capture is video-only at 30 fps. An agent
cannot record while something private of yours is on screen, as above.

## Zoom

| Member | Type | Description |
|--------|------|-------------|
| `zoom(delta)` | `void` | Zoom in (positive) or out (negative). E.g., `1` or `-1`. |
| `resetZoom()` | `void` | Reset zoom to 100%. |
| `zoomLevel` | `number` | Current zoom level (0 = 100%). Read-only, updated reactively. |

```javascript
app.window.zoom(2);    // zoom in 2 steps
app.window.zoom(-1);   // zoom out 1 step
app.window.resetZoom(); // back to 100%
```

## Multi-Window

### openNew(filePath?) → `Promise<number>`

Open a new application window. Returns the new window's index.

```javascript
// Open empty window
await app.window.openNew();

// Open window with a file
await app.window.openNew("C:/data/report.json");
```
