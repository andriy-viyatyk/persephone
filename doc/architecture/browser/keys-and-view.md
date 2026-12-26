# Browser keys, zoom, fullscreen and cinema

Keyboard shortcuts, page zoom, HTML fullscreen and Cinema mode.

## Keyboard Shortcuts

Browser hotkeys (F5, F12, Alt+Left/Right, etc.) must work regardless of where focus is — inside the webview, on the toolbar, or elsewhere. Browser-owned handling uses three layers; F12 also has an application-wide fallback for windows without an active browser page:

### Layer 1: Main Process (`before-input-event`)

When focus is inside a `<webview>`, keyboard events are consumed by the guest page and never reach the renderer's DOM. `BrowserGuest` intercepts these via `webContents.on("before-input-event")`, handling F5, Ctrl+R, F12, zoom and Alt+Left/Right directly on the webContents (`main/app-shortcuts.ts` says which chords). Escape is intercepted there only while that webview is in HTML fullscreen; otherwise it reaches the guest page and the preload handles it after the page has had a chance to claim it.

### Layer 2: Global Key Event Bus (`globalKeyDown` Subscription)

When focus is on any renderer element (toolbar, URL bar, tab panel, or no specific focus), the browser editor subscribes to a global keyboard event bus. `KeyboardService` (`api/internal/KeyboardService.ts`) broadcasts `keydown` events via `globalKeyDown.send(e)` (defined in `events.ts`), except while a modal dialog is open. `BrowserEditor` subscribes in its constructor and handles browser hotkeys only when it's the active page. This keeps browser-specific logic out of the shell composition view.

### Layer 3: Browser shortcut table (`BrowserEditor`)

The browser shortcut table handles `Ctrl+L` (focus URL bar) and `Ctrl+F` (find in page) — shortcuts specific to the browser UI. `Ctrl+L` is handled on the root only, `Ctrl+F` on the root and on the global bus; with focus *inside* the page, `Ctrl+F` is decided by the guest preload instead (see below).

### Supported Hotkeys

| Shortcut | Action | Layers |
|----------|--------|--------|
| `F5` | Reload | Main process + global |
| `Ctrl+F5` / `Ctrl+Shift+R` | Hard reload | Main process + global |
| `Ctrl+R` | Reload | Main process + global |
| `F12` | Open the browser page's DevTools | Main process + browser page global |
| `Alt+Left` / `Alt+Right` | Back / Forward | Main process + global |
| `Alt+Home` | Go to home page | Global only |
| `Escape` | Exit HTML fullscreen, or stop loading / close find bar | Main process (fullscreen only), global (host focus), and guest preload (page focus) |
| `Ctrl+L` | Focus URL bar | Root div only |
| `Ctrl+F` | Find in page | Root div and global (host focus) + guest preload (page focus) |
| `Ctrl` `+` / `-` / `0` | Zoom the page | Main process (page focus) |

When focus is on renderer chrome, the active `BrowserEditor` handles F12 on the global key event bus
and calls `openDevTools()` on its active webview. After all global-key subscribers run,
`KeyboardService` opens the current Persephone window's DevTools if F12 remains unclaimed. This
fallback also works in windows whose active page is not a browser. It crosses to the main process
through the typed `Endpoint.openDevTools` IPC handler, which opens DevTools for the sender's window.

#### `Ctrl+F` and ordinary `Escape` are the two keys the page can take

The other Layer 1 rows above are claimed unconditionally in `before-input-event`, which runs in the
main process *before* the key is dispatched to the guest page. For `Ctrl+F` and ordinary `Escape`
that was wrong:
a page with its own find UI, or one that closes a popover on `Escape`, could never claim the key,
because `preventDefault()` there means the page's DOM never sees the keydown at all. Chrome and Edge
instead give the page first refusal and apply the browser meaning only to unclaimed keys.

So both are absent from the unconditional shortcut handling in `before-input-event`, and the
decision lives in `src/preload-webview/page-reporters.ts`. The choice cannot be made synchronously: the preload
runs at document-start, so on any node and phase its listener is registered first and therefore runs first —
a page handler on `document` has not executed yet and `defaultPrevented` is still false. Switching
to the bubble phase does not help, since registration order decides among listeners on one node.
The preload reads the flag from a **`setTimeout(0)` task** instead, which resolves after the whole
propagation and is independent of both node and registration order; if the flag is still clear, it
sends `show-find-bar` to the host as before. It has to be a task and not a microtask: for a real,
browser-dispatched event the JS stack is empty between listeners, so a microtask checkpoint runs after
*each* one and a `queueMicrotask` check fires before the page's handler. Only a script-driven
`dispatchEvent()` (or a CDP-injected key) defers microtasks past the whole dispatch — so a synthetic
test passes where a real keypress fails.

Two consequences worth knowing. The verdict is per keystroke, not per page, so a page that claims
the key normally but stands down while a modal is open yields the browser bar for exactly those
presses. Find-bar handling is inside the main-frame-only preload guard, so `Ctrl+F` with focus
inside an iframe reaches that frame and stops there rather than opening the find bar.

When cinema state is active, Escape exits it before the ordinary page-first Escape path. The
focused subframe handles its own Escape and routes the session exit through the cinema message
protocol; the main frame uses its existing key handler. With no cinema state, ordinary Escape
keeps the deferred page-first behavior: the preload runs `window.stop()` and sends `hide-find-bar`
only when the page left it unclaimed. In HTML fullscreen, the main process takes Escape before
guest dispatch and asks the page to exit fullscreen; the page's own fullscreen event also clears
the view state when the user uses its fullscreen controls.

### HTML Fullscreen

When a page enters HTML fullscreen (for example, through a video's fullscreen control), Electron
makes the host `BrowserWindow` fullscreen but keeps the guest `<webview>` inside its editor-sized
box. `BrowserWebviewItemView` marks its wrapper and CSS stretches it across the app window, covering
the browser chrome. Because a full-screen page could then draw fake Persephone chrome or a fake
system prompt, `BrowserWebviewItemView` renders a `BrowserExclusiveAccessNotice` driven by `BrowserExclusiveAccessModel` ("`<origin>` is now full
screen. Press Esc to exit full screen.") for `EXCLUSIVE_ACCESS_NOTICE_MS` (4 s), as Chrome's exit
bubble does. In HTML fullscreen the `<webview>` element is the host document's fullscreen element
and sits in the top layer, so the notice joins the top layer as a manual popover while it is shown.
Pointer lock gets the same notice ("… has hidden your mouse pointer. Press Esc to show it."): the
preload's `exclusive-access-reporter.ts` reports `pointerlockchange` from every frame as the
`pointer-lock` guest message, which `BrowserGuestMessageRouter` routes to `BrowserExclusiveAccessModel`. Chromium releases pointer lock on Escape. The wrapper also opts out of Electron's drag region while fullscreen. A
capturing `document` keydown listener in `BrowserWebviewItemView` sends the fullscreen-exit request
when Escape is pressed while focus is in Persephone chrome, so this path does not depend on the
guest page receiving the key.

The renderer and main process both track the webview's `enter-html-full-screen` and
`leave-html-full-screen` events. If the fullscreen webview becomes hidden because the user changes
pages or opens another tab, a `ResizeObserver` removes the fullscreen presentation and sends
`BrowserChannel.exitHtmlFullscreen`. `BrowserGuest` owns the guest's fullscreen state and transition
listeners. The `HostFullscreenController` owned by each `OpenWindow` tracks host fullscreen intent
and coordinates all registered guests in that window; it restores the host window only after no
guest needs fullscreen and no host fullscreen intent remains. Unregistering a fullscreen guest also
reconciles host state. Escape requests the same exit while HTML fullscreen is active, whether focus
is in the guest or Persephone chrome.
Window bounds are not persisted during fullscreen, avoiding restoration of the display-sized bounds
as a normal window on the next launch.

`BrowserGuest` tracks the last mouse press for its registration. If focus leaves the guest, its host
window blurs, or the press opens a new tab or popup before the matching mouse-up reaches the page,
the guest sends a mouse-up at the last pointer position. This prevents the page from retaining a
pressed-button state after the release was routed elsewhere.

The scripting facade exposes guest HTML fullscreen through
`pages[pageId].editor.fullscreen(selector?, { tabId? })` and `exitFullscreen({ tabId? })`. These
methods use the active internal tab by default and retain the browser page's private-page access
checks. Without a selector, main inspects the guest main frame and descendant frames, preferring a
visible playing video and then the largest frame-local visible area; traversal and DOM order break
ties. A selector searches only the main frame and chooses the largest visible match. The selected
frame makes the fullscreen request with Electron's user-gesture flag, and the operation awaits the
guest transition and returns `{ fullscreen }`. A page's iframe permissions policy can still reject
the request; callers can use browser automation to click the site's own fullscreen button.

Host fullscreen is tracked separately from guest HTML fullscreen. `app.window.getFullScreen()`
reports the actual native window state, while the browser methods report guest HTML fullscreen.
`setFullScreen(false)` exits both, while an explicit host fullscreen request survives guest exit.
Moving a window first exits guest fullscreen, relocates the native window, and re-requests the
previously fullscreen video in its guest; `moveToDisplay()` reports the final native display,
bounds, maximize intent, and fullscreen state. Display indexes are positions in a fresh
`getDisplays()` snapshot, and geometry is expressed in Electron DIP coordinates. The request path
is implemented, but gesture and iframe behavior still requires verification in the pinned Castlabs
runtime.

## Page zoom

Each internal tab persists its own `zoomPercent` (50–200, default 100). `BrowserEditorView` exposes
the active tab's value through a toolbar button and a popover with a vertical Slider and presets.
The popover wheel and guest keyboard or Ctrl+wheel zoom intents change the value in 5% steps.
`BrowserWebviewModel` updates tab state and sends `BrowserChannel.setZoom`; the main process
validates the value and verifies that the requesting renderer owns the registered guest.

Browser-tab guests use `transparent: false`, so Chromium paints each page's own background. This
matters for built-in plain-text and JSON viewers that can choose light or dark text based on
`color-scheme`; a transparent guest can otherwise show light text over the host's light background.

Browser guests use `zoomMode: "isolated"`, so tabs sharing an origin do not share page zoom.
The applied guest zoom factor is the host window's zoom factor multiplied by the tab percentage
divided by 100. Registration applies the stored value, and `reapplyBrowserGuestZoom` reapplies it
after host window zoom changes and Chromium's embedder synchronization. This keeps page zoom
relative to the app window's zoom.

## Cinema Mode (Preload)

Cinema mode is implemented by `src/preload-webview/cinema-mode.ts` and installed outside the
`process.isMainFrame` guard in `src/preload-webview.ts`. It therefore runs in each frame where
Electron executes the webview preload (`nodeIntegrationInSubFrames` is enabled by
`browser-service.ts`). The `window.chrome` shim, the WebMCP bridge and the page reporters (which hold find-bar
keyboard handling) are installed in the main frame only; the translation agent, exclusive-access reporter,
visibility shim, notification click observer and protected media reporter also run in every frame.

Each runtime discovers videos in its document and uses capture-phase pointer-position hit-testing
to find the largest eligible video under the pointer. This works when a player overlays the video
with its own controls. The button uses DOM-created SVG (not `innerHTML`) and stays in the frame
containing the video. Video attachment retries on playback and resize for players that initially
report a zero-sized video. A scoped document mutation observer attaches to dynamically inserted
videos; broad shadow-root video discovery is not performed.

Entering cinema mode saves that frame's original inline styles, sibling visibility, document
overflow, and active marker. It expands the video’s composed ancestor chain, hides siblings with
`visibility: hidden`, adds the black backdrop under `<html>`, and dispatches `resize`. An iframe
target and its composed ancestors receive full-viewport declarations, including a borderless frame.
An iframe-scoped style observer reapplies those declarations when the site rewrites styles, and a
child-list observer plus the iframe's `load` event releases the expansion if the frame is removed
or navigates. Cleanup disconnects observers and restores saved state in reverse order before
dispatching another resize.

Only a trusted click on the button enters Cinema mode (`event.isTrusted`): the button is part of the
page's DOM. Frames coordinate with a versioned `persephone:cinema` `postMessage` payload, which a page
can also send, so a child enter has two halves with one session id. The child preload tells main over
IPC, which a page cannot do, and `src/main/browser/cinema-relay.ts` passes the notice to its parent
frame; the window message only names the frame element. `CinemaEnterPairing`
(`cinema-enter-pairing.ts`) accepts the child when both arrive. The message source must be a direct
child iframe; lookup also searches open shadow roots. Each frame expands only its own local target and
announces the session to its parent the same way. Exit messages are constrained to the active session and the corresponding child or direct
parent, so a stale message cannot close a newer session. Escape in a frame with cinema state exits
the chain through the same protocol. In the main frame, the existing keyboard handler first asks
cinema mode to exit, then preserves the page-first unclaimed-Escape behavior. With no cinema state,
subframe key handling does not add a browser shortcut handler.

For a same-origin child iframe where Electron does not run the preload on the webview's initial
page, the parent detects the missing runtime marker and assists that child. It listens for pointer
movement in the child document, displays the button in the parent, expands the iframe, and applies
the video fill fallback in the child's document. It retains native controls while active and adds
a child-document Escape listener; exit, removal, and navigation restore the video's prior style
and controls and remove the listener. Cross-origin children without a running preload cannot be
assisted because their DOM is inaccessible.

Plain videos are left to the site's own resize behavior first. If a video still occupies less than
90% of the viewport width and height 300 ms after entry (and after subsequent resizes), cinema mode
sets it to a viewport-sized `object-fit: contain` fallback and restores its original inline style
on exit. Video controls are enabled and observed while active, then restored to their prior state.
