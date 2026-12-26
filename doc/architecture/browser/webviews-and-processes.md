# Browser webviews and processes

What runs in which process, how a webview is created and reports back, and the guest preload. Navigation rules: [navigation and popups](navigation-and-popups.md).

## Overview

The browser editor embeds Chromium `<webview>` elements inside a tab, providing an in-app web browser with **multi-tab support**. Each browser page (persephone tab) contains its own set of internal browser tabs, displayed in a left-side panel. Unlike other editors that live entirely in the renderer process, the browser editor spans **three process boundaries** with IPC bridges between each.

## Process Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│  Guest Page (webview)          │  Renderer Process    │  Main Process│
│  (isolated Chromium context)   │  (native UI)         │  (Node.js)   │
├────────────────────────────────┼──────────────────────┼──────────────┤
│  preload-webview/              │  BrowserEditorView.ts│  browser/    │
│  page-reporters.ts             │  BrowserEditor.ts    │  guest-      │
│  - MutationObserver on <head>  │  BrowserTabsPanel.ts │  registration│
│  - Detects title/favicon       │  - Toolbar, URL bar  │  BrowserGuest│
│  - sendToHost() messages       │  - Multi-webview     │  - Attaches  │
│                                │  - Tabs panel        │    to guest  │
│                                │  - State management  │  - Relays    │
│                                │                      │    events    │
└────────────────────────────────┴──────────────────────┴──────────────┘
```

## Multi-Webview Rendering

Each materialized internal tab has its own `<webview>` element. On session restore, only the active internal tab is materialized; other tabs keep their saved URL, title, favicon, and tab metadata without creating a guest. Activating one of those tabs materializes it, and it remains mounted across later switches so its scroll position, form data, and session survive. Tabs created during the current session are materialized immediately. Only the active tab's webview is visible (`display` vs `display: none`); while automation works on another tab, that tab is drawn behind it ([Pages that are not visible](automation.md#pages-that-are-not-visible)).

`BrowserTabsModel` owns the runtime-only materialized-ID set. `BrowserEditorView.sync()` passes only those IDs to `PageManagerView`, while retaining tab order. Closing a tab removes its ID; an active-tab fallback is materialized as part of the transition. State-only operations such as reading tab metadata or closing an unloaded tab do not create a guest. An allowed automation operation that targets an unloaded tab explicitly materializes it and waits for its `dom-ready` registration mark, with a bounded timeout, before issuing guest work. This path does not switch the visible tab and still runs after the existing browser access checks.

### PageManagerView (Native Placeholder DOM Stability)

Webview elements are hosted by the native `PageManagerView` (`src/renderer/components/page-manager/`).
It owns imperatively-created placeholder divs, appends new placeholders, and mounts one native
`BrowserTabPageView` per materialized tab. Each page view owns its `BrowserWebviewItemView` and blank
page overlay. Existing placeholders are retained as tabs change or reorder, preserving each webview
and its guest renderer process.

### Webview View Identity

`BrowserWebviewItemView` creates and retains its webview in `onMount`. `BrowserTabPageView` updates
the tab projection through `sync()` and the child's `onUpdate()` while preserving the same webview
element. The blank-page overlay is an owned conditional child, released when the tab is no longer
blank. The item view releases its listeners, readiness state, and main-process registration when it
is disposed.

### dom-ready Gating

The `BrowserNavigationModel.navigate()` command forwards active-tab URL requests to
`BrowserWebviewModel.load()`. The model calls `loadURL()` only when the registered webview
has reached its `dom-ready` state. Automation readiness waiters are separate: they resolve at the
guest's first `dom-ready`, or after a bounded timeout, so a targeted background tab can be used
without activating it.

### IPC Registration

`BrowserWebviewItemView` attaches and detaches each webview through `BrowserWebviewModel`. The model
owns the `dom-ready` listener; `BrowserGuestChannel` owns the registration key
`${editorId}/${internalTabId}` and is the renderer's browser IPC path. Detaching removes the listener and
unregisters the guest. URL projection changes preserve the view and its readiness state.

**A guest is registered once, when it attaches.** Before the first `src` assignment, `BrowserWebviewModel`
writes the guest's identity (editor id, internal tab id, page id; `src/shared/browser-guest-identity.ts`)
into the element's `webpreferences` attribute. `main/browser/guest-registration.ts` takes it out of the
preferences in `will-attach-webview`, and creates and registers the `BrowserGuest` in
`did-attach-webview`, before the guest's first request. A guest without a valid identity, or whose
embedder is not an app window, is never registered: the creation guards stay and permission requests are
denied. The `BrowserGuest` lives until the webContents or its sender is destroyed or the tab is closed.
The renderer's `dom-ready` message only updates page id and zoom of a guest the sender hosts. The first
document's `did-start-loading` and `did-start-navigation` happen before registration and are not relayed.

The guest preload sends `GuestMessage` values from the shared IPC union over Electron's existing
`ipc-message` event. `BrowserWebviewModel` handles that union exhaustively. The guest transport does
not add a request correlator or a separate response envelope.

## Data Flow

### 1. User navigates (types URL + Enter)

```
BrowserEditor navigation command
  -> BrowserWebviewModel.load(activeTabId, url)
  -> if the registered webview is dom-ready, webview.loadURL(url)
  -> main receives webContents navigation events and sends BrowserChannel.event
  -> BrowserWebviewModel.commitNavigation stores the committed URL on the tab
```

### 2. Navigation events (page loaded, redirected)

```
webContents events (main)          IPC                    Renderer
 did-navigate (url)       →  BrowserChannel  → BrowserWebviewModel.commitNavigation
                              .event              → update tab.url and tab metadata
                                                  → URL bar reads committed active-tab URL
```

**Navigation state:** `BrowserTabData.url` stores the committed URL. `BrowserNavigationModel.navigate()` is an
explicit command that asks `BrowserWebviewModel` to load a URL; navigation events commit the observed
URL to the tab. The URL bar and page summary read the active tab, so there is no top-level URL mirror
to go stale.

`browserUrlChanged` (`core/state/events.ts`) is sent for a committed navigation, so a handler can claim the URL (board navigation return); a claimed navigation is taken back in the tab.

### 3. Title and favicon detection (preload script)

```
Guest Page DOM                  Preload                  Renderer
───────────────         ────────────────────     ─────────────────────
<title> changes     →   MutationObserver     →   ipc-message event
<link rel="icon">   →   reportTitle/Favicon  →   onIpcMessage handler
changes                 sendToHost(channel)       → BrowserGuestMessageRouter
                                                   → updateTab / tabs.onFavicon
```

A page can change its title every frame and make it megabytes long, and the title reaches the tab
model, restore data and agent tools. `browser-guest-messages.ts` owns the caps: titles are cut to
`GUEST_TITLE_MAX_CHARS` (1,024), a favicon URL longer than `GUEST_FAVICON_URL_MAX_CHARS` (2,048; inline
`data:` icons `GUEST_FAVICON_DATA_URL_MAX_CHARS`, 32,768) is dropped. The preload applies them before
comparing and reports at most once per 250 ms (trailing), and `parseGuestMessage` applies them again
and accepts only strings.

### 4. Loading state

```
Main process                    IPC                    Renderer
─────────────               ──────────         ─────────────────────
did-start-loading       →   browser:event  →   model.updateTab(tabId, { loading: true })
did-stop-loading        →   browser:event  →   model.updateTab(tabId, { loading: false })
```

### In-page translation

The Browser toolbar's Translate action is backed by the trusted `text.translate@1` service. The
renderer reads a bounded sample from the original document to choose a source language and takes the
target from the `browser-translate-target` setting, then the guest preload's page translation agent reports text units from the
top frame and child frames. The host scheduler prioritizes visible and nearby units, batches
requests within fixed item and character limits, and sends results back to the originating frame.
Frame/document scopes and per-unit revisions prevent stale results from being applied after a
navigation or page mutation.

The guest agent retains original text while rendering translations, observes subsequent DOM
changes, and restores originals when translation stops. Translation work is performed by the
trusted provider through the module-service channel; page text is not sent to a remote browser
translation endpoint by the Browser editor. Cross-document navigation clears the translated state
for that tab.

## Unseen mode and guest visibility

Electron gives a `<webview>` guest's top document own, non-configurable
`document.visibilityState` and `document.hidden` properties. The guest preload cannot override
these through `Document.prototype`. Electron updates them from the main process by sending the
private `GUEST_INSTANCE_VISIBILITY_CHANGE` message through the guest's `_sendInternal` method.
`PageVisibilityOverride` wraps that method to keep the top document visible while unseen mode is
enabled, and sends the window's real state when the mode is disabled. A browser-session guest is kept
visible without the mode. The preload visibility shim
handles subframes and reconciles visibility changes in the page's main world. Electron sends nothing to
the documents of a guest attached while its window was hidden, so the override also pushes the state at
each guest `dom-ready` while the guest is kept visible.

Main owns delivery of the mode end to end; the renderer is not a relay. `PageVisibilityOverride` tracks
browser guests itself and, on a change, sends `BrowserChannel.guestVisibilityMode` to every frame of each
guest's subtree (`WebFrameMain.send`). A frame's shim asks for the current value at document start with
`BrowserChannel.guestVisibilityRequest`; the handler is registered with `guardedGuestIpcOn` and the
`requireBrowserGuestPage` policy, so only a frame of a browser page is answered.

This path depends on Electron internals and is verified against the shipped Electron build. Check
the message name, `_sendInternal`, and property behavior after Electron upgrades. If the method is
missing, the implementation warns once and leaves the top document's real visibility intact.

## Why the Main Process Bridge?

The `<webview>` DOM element's event API is not reliable enough. The main process has direct access to the real `webContents` object. The bridge:

1. Renderer writes the guest's identity into the `<webview>`'s `webpreferences` before setting `src`
2. Main process receives the real webContents in `did-attach-webview` and creates the `BrowserGuest`
3. Main process attaches native event listeners
4. Events are relayed back via `BrowserChannel.event` with `internalTabId` for routing
5. Main process also sets the window open handler (`setWindowOpenHandler`) to intercept new-window requests

Main also owns the navigation policy: see [Protocol blocking](navigation-and-popups.md#protocol-blocking).

## Why the Preload Script?

Title and favicon come only from the preload script, which observes the DOM; the main process listens to no title or favicon event. The preload script:

- Uses `MutationObserver` on `<head>` to detect `<link rel="icon">` and `<title>` changes
- Runs in an isolated JavaScript context (context isolation) — page scripts cannot interfere
- Sends messages via `ipcRenderer.sendToHost()` → received as `ipc-message` events on the `<webview>` element
- Retries after page `load` event (200ms + 1000ms) for JS-heavy sites that set metadata late

## Browser Compatibility Shim (`window.chrome`)

Some sites (notably Google sign-in) reject an embedded Chromium browser with *"This browser or app may not be secure"* when `window.chrome` is an empty object — genuine Chrome populates it with `loadTimes`, `csi`, and `app`, and the site evaluates it during initial page load. The preload defines a minimal, realistic `window.chrome` so the browser presents like the Chrome it actually is.

Because the site's own scripts read `window.chrome`, the shim must exist in the page's **main world at document-start**:

- The preload runs in an **isolated world** (context isolation stays on), so a plain `window.chrome = …` there is invisible to page scripts.
- A DOM `<script>` injection would reach the main world but is blocked by strict site CSPs (e.g. Google accounts).

The preload therefore uses `contextBridge.executeInMainWorld({ func })`, which runs the definition in the main world before the page's first script while keeping context isolation intact — no debugger and no CSP dependency. The shim is guarded so it never overrides a real Chrome `window.chrome`, and wrapped in `try/catch` to degrade to a no-op on Electron builds without the API.

## Build Configuration

The webview preload script (`src/preload-webview.ts`) is built as its own bundle entry —
watch-built by `scripts/dev.mjs` in development and bundled by `scripts/build-prod.mjs` for
production (each declares it with an inline Vite config; there is no standalone
`vite.*.config.ts` file). It is emitted next to the main preload as `preload-webview.js`.
`src/preload-dns-opt-out.ts` is a second entry of the same kind (`preload-dns-opt-out.js`); main registers it on browser
sessions (see [Name lookups](tor-and-proxy.md#name-lookups-dns-prefetch)).

The main preload (`src/preload.ts`) exposes the path to the webview preload:

```typescript
(window as any).webviewPreloadUrl = pathToFileURL(
    path.join(__dirname, "preload-webview.js"),
).toString();
```

## User-Agent

Browser pages present Chrome's own User-Agent: `toChromeUserAgent()` (`src/main/browser/browser-service.ts`)
removes the `persephone/x` and `Electron/x` tokens and reduces the version to
`Chrome/<major>.0.0.0`, as Chrome's User-Agent reduction does. It is applied in two places, and both
are required:

- `initBrowserUserAgent()` sets `app.userAgentFallback`. `setupMainProcess()` calls it before any
  renderer starts. A cross-origin iframe runs in its own renderer process and reads this fallback,
  not the session's UA.
- `cleanUserAgent(ses)` calls `session.setUserAgent()` for each browser session, which covers top-level
  navigations and the HTTP `User-Agent` header.

With only the session UA cleaned, a page claims Chrome while its cross-origin iframes report
Electron. Cloudflare's challenge frame (challenges.cloudflare.com) sees the mismatch and
re-challenges forever. Persephone's own window reports the same string. Client Hints
brands (navigator.userAgentData) stay Electron's `Chromium` brands; no Electron API changes them,
and the challenge passes without it.

## Common Pitfalls

1. **Keep tab URLs committed.** `BrowserTabData.url` is updated by navigation events. Use `editor.navigation.navigate(url)` to request navigation; do not mirror the URL into a separate top-level field.

2. **The webview's `src` attribute is set by the model.** The initial URL is assigned in `BrowserWebviewModel.releaseInitialNavigation` (and again to recover a crashed tab). Subsequent navigations use `webview.loadURL()` from `BrowserWebviewModel.load()`, gated by `BrowserWebviewModel.isReady()`.

3. **Keep IPC registration separate from URL projection.** URL changes must not tear down the `dom-ready` registration or clear the readiness state; doing so breaks subsequent navigations.

4. **Call `loadURL()` only after dom-ready.** New tabs created via `addTab(url)` must wait for the webview to fire `dom-ready` before `loadURL()` is called. `BrowserWebviewReadiness` tracks this.

5. **The preload script runs in an isolated context.** It shares the DOM with the page but not JavaScript objects. Page scripts cannot access or interfere with the preload's `ipcRenderer` or `MutationObserver`.

6. **Registration/unregistration lifecycle.** Main registers the guest once, at attach, and disposes it on the tab's cleanup message or when the webContents or sender is destroyed. Per-contents listeners are added in `BrowserGuest.attach()` through its tracked `on()` helper, which `dispose()` removes. Work needed for every document needs its own trigger (the renderer's `dom-ready` handler, or a `webContents` event in main).

7. **Webview background color.** Sites that don't set an explicit background rely on the browser default (white). The webview uses dynamic background: `color.background.default` for blank/new tabs (matching the app theme), switching to the theme token `color.background.webview` once the user navigates to a real page.

8. **Browser styles.** Make browser styling changes in the co-located static CSS files under `src/renderer/editors/browser/`.

9. **DRM / Widevine CDM.** The app uses [Castlabs Electron (ECS)](https://github.com/castlabs/electron-releases) — a fork with Widevine DRM support. At startup, `components.whenReady()` in `main-setup.ts` ensures the CDM is downloaded. Windows and macOS production builds require VMP signing via Castlabs EVS (`scripts/vmp-sign.mjs`, which signs when `VMP_SIGN` is `true`). Without VMP signing, DRM works on test pages but not on Netflix/Disney+.
