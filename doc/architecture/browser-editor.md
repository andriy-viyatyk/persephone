# Browser Editor Architecture

> Read this before modifying or extending the browser editor.

## Overview

The browser editor embeds Chromium `<webview>` elements inside a tab, providing an in-app web browser with **multi-tab support**. Each browser page (persephone tab) contains its own set of internal browser tabs, displayed in a left-side panel. Unlike other editors that live entirely in the renderer process, the browser editor spans **three process boundaries** with IPC bridges between each.

## Tab Architecture

The browser editor uses three levels of tab nesting:

1. **Internal browser tabs** — Multiple tabs within a single browser editor page, shown on the left panel
2. **persephone tabs** — Multiple browser editor pages as separate persephone tabs
3. **persephone windows** — Browser editor pages across separate application windows

### Model Composition

`BrowserEditor` coordinates editor-level restore/persistence, profile presentation, navigation
normalization, keyboard shortcuts, and popup policy while composing focused submodels:

- `BrowserTabsModel` owns internal-tab lifecycle, committed URL and favicon state, active-tab history,
  and mute/panel operations. `BrowserBookmarksModel` owns the bookmark resource lifecycle and UI.
- `BrowserEditor` owns the resolved Electron session partition and its stable incognito/Tor IDs,
  composes the focused feature models, and announces tab release on `tabReleased`; each owner subscribes in
  its own constructor (the ordering rules are documented in the `BrowserEditor` constructor).
- `BrowserEditor` also announces that a tab's document is gone (`documentLeft`: a commit, an error page or a
  crash; sent only by `BrowserWebviewModel`) and that another tab is shown (`activeTabLeft`). Per-document state
  (prompts, find bar, site extensions, translation, page model) is cleared by these signals only, so a
  navigation that never commits (download, 204, refused link, stop) keeps it.
- `BrowserTorModel` owns proxy arming, Tor listeners and reconnect lifecycle.
- `BrowserNavigationModel` (`editor.navigation`) owns address resolution, search engines, tab navigation,
  Home, and per-tab navigation history.
- `BrowserWebviewModel` owns the private guest registry, readiness and navigation commands, announces
  guest removal on `guestDetached`, and routes guest events through `BrowserGuestMessageRouter` (its
  `guestMessages`, one exhaustive switch over the guest message union) to `BrowserSiteExtensionController`, `BrowserPageRemote`, `BrowserFindModel`, and
  `BrowserTranslationController` in lifecycle order. Those models own site-extension injection and
  actions, page-authored AiVision/WebMCP registration and requests, find-in-page state, and translation
  workflow plus per-tab translation respectively.
- `BrowserUrlBarModel`, `BrowserBookmarksModel`, `BrowserSitePermissionsModel`, and
  `BrowserTargetModel` own URL-bar state, bookmarks, site-permission/certificate actions, and
  automation respectively. `resolveBrowserProfile()` centralizes the resolved profile, color, and
  bookmark-file read/write target.
- `BrowserPromptsModel` owns transient blocked-popup and permission-prompt state and actions; the
  prompt views render that slice alongside their other browser state.

The host's tab and Tor methods are compatibility forwarding points; the corresponding submodels own
those behaviors and their cleanup. Views use the composed models, while the browser page retains its
existing facade and IPC contracts.

`BrowserEditor.createNew(options)` configures a browser editor, applies the initial navigation,
restores its models, and returns either the ready editor or a refusal. It disposes the partially
constructed editor on refusal. `browser-pages.ts` reports refusals and adds successful editors to
the page collection; the browser chunk remains behind the pages model's dynamic import.

### Browser toolbar order

`BrowserToolbarView` spells out its left-to-right DOM order in one append operation:
Home, Back, Forward, Reload, URL bar, Bookmarks, Tor info, Downloads, Page Menu, DevTools,
and Close Tab. Inside the URL bar's end slot the order is Navigate, Site actions, Translate, and
the bookmark star; Site actions sits there because its actions belong to the current site. The `controls` array may retain a different construction/index order because
`sync()` updates those views positionally; changing the visual order must not silently change
those indexes. The Tor-info control remains in the DOM when Tor is inactive but is hidden and
zero-sized, preserving the same layout contract in both modes.

### Site extension actions

The site runtime retains action handlers in its main world and publishes bounded metadata over the
existing AiVision binding. Main forwards execution-context identity; browser webview state accepts
only the current main-frame context for a tracked, trusted injected document. Publication during
injection is held until evaluation succeeds. Navigation, reload, tab closure, disposal and trust
changes invalidate the state. The toolbar and browser facade share the same run and choice paths;
result validation happens before dispatch to existing editors. On a routed page (Tor or a proxy) a
result must not leave the route (`SiteActionResults.ts`): a `url` opens as a tab of the same page,
`video` and `links` results are refused with a message, and a `markdown` result opens as source,
because the preview loads remote images directly. A page shares its extension's main
world, so the grant authorizes that page context, not an independently authenticated script.

### Tab Reordering

Internal browser tabs support drag-and-drop reordering through native HTML5 drag events and the shared trait system. Each tab in `BrowserTabsPanelView` carries the `BrowserTab` trait; on drop, `BrowserTabsModel.moveTab(fromId, toId)` splices the tab from its source position and inserts it at the target position. Since webviews are rendered through `PageManagerView` with stable native DOM placeholders, reordering the `state.tabs` array doesn't cause webview reloads. If a tab is dragged into a different group (see Tab Grouping below), it receives a new group ID.

### Tab Grouping

Each `BrowserTabData` has a `groupId` field (e.g. `bg-1`, `bg-2`). Tabs opened from the same parent share a group:

- **Manual actions** (plus button, bookmark click, typed URL) create a new group.
- **Link-opened tabs** (`target="_blank"`, "Open Link in New Tab" context menu) inherit the parent tab's `groupId` and are inserted after the active tab.

`BrowserTabsPanelView` visualizes groups with a 2px left border (via `::before`, separated from the
tab's own selection border). Groups alternate between two brightness levels based on the sequential
order of first appearance in the tab list (`groupColors`).

Group IDs are persisted in `getRestoreData()`. `applyRestoreData()` assigns fresh group IDs to restored tabs that lack one (backward compatibility).

The compact tab hover preview is owned by `BrowserTabsPanel` and displayed through a native
`PopoverView`, which uses the shared `@floating-ui/dom` positioning library.

### Tab Activation History

`BrowserTabsModel` maintains a private `activeTabHistory` stack (array of tab IDs, most recent last). When `switchTab()` or `addTab()` changes the active tab, the previous active tab ID is pushed onto the stack. When `closeTab()` closes the active tab, it pops from the stack to find the most recent still-existing tab to activate, falling back to an adjacent tab if history is empty. The stack is cleaned up when tabs are closed (`closeTab`, `closeOtherTabs`, `closeTabsBelow`).

### Tab Creation and Focus

`BrowserEditor.addTab()` is the editor-level entry point for creating internal tabs. It delegates
tab state to `BrowserTabsModel`, then focuses the URL bar when the new tab is blank
(`about:blank`). The tabs panel's plus row uses this facade so a blank tab added to an existing
browser page receives the same URL-bar focus as the initial blank tab. Tabs opened with a URL keep
focus on the loading webview instead of stealing it for the URL bar.

### URL bar presentation

A page controls its URL, so the URL bar never shows it raw (US-2145). The rules live in
`url-display.ts`: `BrowserUrlBarModel.syncFromUrl` (and Escape) store the committed URL with its
`user:password@` removed (`stripUrlUserinfo`, as in Chrome), so the editable text never reads as
another site. While the field is not focused, `BrowserToolbarView` passes the UIKit `InputView` a
`display` rendering (`BrowserUrlDisplayView`) for `http(s):` URLs: scheme and path dimmed, the host in
the strong text colour. It sits in the same grid cell over the field's (transparent) text and ignores
the mouse, so clicks, focus, selection and automation (`url-input`) still reach the real `<input>`.
Grid columns give the host its full width before the path gets any, and a host that still does not
fit is cut on the left (an rtl box around an isolated `<bdi>`), so its registrable end stays visible.
`urlSecurity()` decides the marker: plain `http:` on a non-loopback host gets the "Not secure" chip
(`url-not-secure`) after the site-info button; `https:`, loopback hosts (`localhost`, `*.localhost`,
`127/8`, `[::1]`) and other schemes get none, as in Chrome. Error pages need no rule: Persephone has
no certificate-error bypass, so an `https:` URL never commits content without a valid certificate.

Address input is normalized by `BrowserNavigationModel.resolveAddressInput()` (`editor.navigation`) before navigation or tab
creation: blank input stays blank, Windows drive/UNC paths become `file://` URLs, bare hosts gain
`https://`, and other scheme-less text becomes a URL from the selected search engine. A loopback
host, or a name without a dot followed by a port, is an address too: it gets `http://` (`https://`
for port 443). A dotless name needs a port of 1000 or more, or 80 or 443, or a `/`, `?` or `#` after
the port, so `python:3` stays a search; scheme names (`tel`, `javascript`, ...) are never host names. The resolver
also records search history. Browser page creation and `openUrlInBrowserTab()` use this same
resolver, so script- or MCP-supplied search text follows the same path as text entered in the URL
bar.

### New Window Handling

| Source | Disposition | Behavior |
|--------|------------|----------|
| `target="_blank"` link click, `window.open(url)` without features | `foreground-tab` / `background-tab` | Opens as new internal tab in same browser page |
| `window.open()` with window features | `default` / `new-window` | Opens as real popup BrowserWindow |

The main process intercepts these via `setWindowOpenHandler()` on the webContents. Every request first
passes the page-open policy (`getPageOpenAction()`, see [Protocol blocking](#5-protocol-blocking)): only
Chromium schemes open; `file:`, `app-asset:`, `data:`, `javascript:` and other non-Chromium URLs are denied,
and a non-Chromium URL is handed to the host the same way as a page navigation to it. Every remaining
request then passes `BrowserPopupGate` (see [Popup/Tab Rate Limiting](#popuptab-rate-limiting)). **Link clicks**
(`target="_blank"`) are then denied and relayed to the renderer as a `"new-window"` event, which
`BrowserPageLinkOpener.openLink(url, tabId, "page")` opens with `model.addTab(url, parentGroupId)` (inheriting
the parent tab's group). **JavaScript `window.open()` calls** (OAuth popups, login dialogs, etc.) are allowed as real Electron BrowserWindows — this preserves the `window.opener` reference that auth flows need to communicate back to the parent page. The popup inherits the webview's session partition, so cookies and auth state are shared.

A popup window has no address bar, so `popup-policy.ts` owns how it looks: `popupWindowOptions()` clamps
the page's requested size to `[100, workArea]` of the display the opener is on and keeps the window
centred on the opener inside that work area (first-level and nested popups alike), and
`showPopupOrigin()` titles the window `<origin> — <page title>` from `mainFrame.origin` (an
`about:blank` popup written by its opener shows the opener's origin), re-applied on
`page-title-updated` and `did-navigate`. The page title part is cut to 200 characters.

**Important:** The `<webview>` element requires `allowpopups="true"` for `setWindowOpenHandler` to fire on `target="_blank"` link clicks.

### Popup/Tab Rate Limiting

`BrowserPopupGate` (`src/main/browser/popup-gate.ts`, one per tab guest and one per popup window) is the single owner of "may this
page open a tab or window now", for both internal tabs and real popup windows. Without the user's
grant, a page-initiated open needs a **fresh user gesture** — `UserActivation`
(`src/main/browser/user-activation.ts`), noted on mouse press/release and key press in the guest and
valid for `USER_ACTIVATION_WINDOW_MS` (5 s) — which the open **consumes** (one gesture, one window, as
in Chrome), and then passes the **global app-wide rate limiter** (`globalPopupRateLimiter` from
`src/ipc/popup-rate-limiter.ts`, keys `"tabs"` and `"popups"`, max 3 per 2 s), which stops cascades
where each new tab opens more tabs. A denied open sends `"popups-blocked"` to the renderer, which counts
it in `BrowserPromptsModel` (`blockedPopupCount`, `blockedPopupTabId`). Nested popups (opened from a
popup window) use the same rule: `guardPopupWindow` gives each popup window its own `UserActivation` and
`BrowserPopupGate`, fed by real mouse and key input in that window (`trackUserActivation`). Gaining
focus is not a gesture, so a popup cannot open further windows or tabs without a fresh click or key press
inside it. The popup's activation is kept in its `PopupEntry`. The renderer no longer rate-limits page-opened tabs
itself; `BrowserPageLinkOpener.openLink(..., "page")` opens what main relayed.

A notification bar appears below the loading indicator showing the blocked count. The blocked request
can come from the tab's page or from one of its popup windows; `popups-blocked` then carries the popup
id. **Allow** sends `BrowserChannel.allowPopups` once for each blocked source, with the tab's
registration key and the popup id if there is one; `browserPageGuardService`
(`src/main/browser/browser-page-guard-service.ts`) calls `grant()` on that source's `BrowserPopupGate`,
which records its current top-level **http(s) origin**. The grant skips the gesture and the rate limit
while that tab or popup shows a document from that origin; `onNavigated()` drops it when the tab commits another
origin (same-origin navigations keep it), and it is never app-wide. The renderer hides the bar when that
tab starts a cross-document navigation. Each guest has one `BrowserGuest` for its whole life, so
its `activation`, `popups` and `unload` collaborators keep their state across documents.

## Process Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│  Guest Page (webview)          │  Renderer Process    │  Main Process│
│  (isolated Chromium context)   │  (native UI)         │  (Node.js)   │
├────────────────────────────────┼──────────────────────┼──────────────┤
│  preload-webview.ts            │  BrowserEditorView.ts   │  browser-    │
│  - MutationObserver on <head>  │  BrowserEditor.ts      │  service.ts  │
│  - Detects title/favicon       │  BrowserTabsPanel.ts │  - Attaches  │
│  - sendToHost() messages       │  - Toolbar, URL bar  │    to real   │
│                                │  - Multi-webview     │    webContents│
│                                │  - Tabs panel        │  - Relays    │
│                                │  - State management  │    events    │
└────────────────────────────────┴──────────────────────┴──────────────┘
```

## Multi-Webview Rendering

Each materialized internal tab has its own `<webview>` element. On session restore, only the active internal tab is materialized; other tabs keep their saved URL, title, favicon, and tab metadata without creating a guest. Activating one of those tabs materializes it, and it remains mounted across later switches so its scroll position, form data, and session survive. Tabs created during the current session are materialized immediately. Only the active tab's webview is visible (`display` vs `display: none`).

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

### 3. Title and favicon detection (preload script)

```
Guest Page DOM                  Preload                  Renderer
───────────────         ────────────────────     ─────────────────────
<title> changes     →   MutationObserver     →   ipc-message event
<link rel="icon">   →   reportTitle/Favicon  →   onIpcMessage handler
changes                 sendToHost(channel)       → model.updateFromWebview(...)
                                                   → model.tabs.cacheFavicon(...)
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
did-start-loading       →   browser:event  →   model.updateFromWebview({ loading: true })
did-stop-loading        →   browser:event  →   model.updateFromWebview({ loading: false })
```

### In-page translation

The Browser toolbar's Translate action is backed by the trusted `text.translate@1` service. The
renderer reads a bounded sample from the original document to choose a source language and the
configured target, then the guest preload's page translation agent reports text units from the
top frame and child frames. The host scheduler prioritizes visible and nearby units, batches
requests within fixed item and character limits, and sends results back to the originating frame.
Frame/document scopes and per-unit revisions prevent stale results from being applied after a
navigation or page mutation.

The guest agent retains original text while rendering translations, observes subsequent DOM
changes, and restores originals when translation stops. Translation work is performed by the
trusted provider through the module-service channel; page text is not sent to a remote browser
translation endpoint by the Browser editor. Cross-document navigation clears the translated state
for that tab.

### 5. Protocol blocking

The scheme rules live in one module shared by both processes,
`src/shared/browser-navigation-policy.ts`:

- `getNavigationScheme(url)` classifies a URL as `blocked` (`file:`, `app-asset:`), `chromium`
  (`http`, `https`, `about`, `blob`, `mailto`, `tel`), `external` (anything else — `data:`,
  `javascript:`, Persephone's and boards' schemes) or `invalid`.
- `getPageOpenAction(url)` is the rule for a URL **taken from page data** that would become a new
  top-level document: `chromium` → `open`, `external` → `handoff`, `blocked`/`invalid` → `refuse`.

Who applies them:

| Where | What | Rule |
|---|---|---|
| `guardBrowserGuestAtCreation()` (`main/browser/navigation-scheme-guards.ts`, from `web-contents-created`) | Every webview guest from creation: `will-navigate`, `will-redirect`, `will-frame-navigate`; window opening denied until registration (at attach) | Main frame: non-`chromium` prevented. Redirects and subframes: `blocked` prevented |
| `BrowserGuest` `will-navigate` (after registration) | Page navigation of a registered tab | `external` → prevented, then sent to the tab's editor as `scheme-handoff` after a fresh, consumed user activation (`handOffExternal`) |
| `BrowserGuest` / `guardPopupWindow` `setWindowOpenHandler` | `target=_blank`, `window.open` | `getPageOpenAction`: only `open` proceeds; `handoff` goes through `handOffExternal` (tabs) |
| `BrowserPageLinkOpener` (renderer) | Context-menu "Open Link/Image in New Tab", the `"new-window"` event | `getPageOpenAction` for links; images refuse only `blocked` (the image viewer draws them in the host) |

The creation-time guards exist because a guest is registered when it attaches, after its first load
events, and a guest without a valid identity is never registered at all.

**Trusted sources skip the page-open rule.** The address bar, Home, session restore, scripts/MCP,
the open pipeline and bookmarks call `editor.navigation.navigate()` / `addTab()` directly. Those loads are
embedder-initiated (`webview.src` / `loadURL`), which `will-navigate` never sees, so a user can still
open a local `file:` page or a `data:` URL from the address bar, as in Chrome. **Page-supplied URLs must
never reach `navigate()` / `addTab()` except through `BrowserPageLinkOpener`.**

A refused context-menu item shows one notification; a refused `target=_blank`/`window.open` is
silent, as in Chrome. Chromium itself rewrites a `javascript:` link target to `about:blank#blocked`
before it reaches the context menu.

**`BLOCKED_PROTOCOLS` is a navigation guard only.** It stops a page from *navigating* (main frame,
subframe or redirect) to `file:` or `app-asset:` — it does not and cannot stop a `fetch`, an
`XMLHttpRequest` or a `<script src>`. A `file:` document that the user opened on purpose still has
the extra `file:` privileges of the `grantFileProtocolExtraPrivileges` fuse (left on because the
production window loads its own chunks over `file://`), so it can read other local files with `fetch`
or XHR. Closing that needs the app window served from a custom scheme before the fuse can be turned off.

Page-initiated URLs outside Chromium's navigation set reach the tab's `BrowserPageLinkOpener`
(main sends the per-tab browser event `scheme-handoff`, routed like `"new-window"`; the context-menu
items call it directly). Only a scheme claimed by a trusted board may leave the page
(`pageSchemeClaim()` in `content/page-scheme-handoff.ts`); everything else, `data:` and `javascript:`
included, is dropped. Because the page chooses the URL's data, the user confirms once per browser
partition, page origin and scheme (Chrome's "Open <app>?"): `BrowserPromptsModel.askBoardScheme`
shows the permission bar ("This site wants to open a `<scheme>:` link in the board …", URL in the
tooltip) as a renderer-local prompt — its answer goes to a callback, not to main — and
`page-scheme-handoff.ts` keeps Allow and Block in memory for the app session (never on disk, so
private partitions leave nothing behind). An allowed URL then goes through
`openPageSchemeCandidate()` into the open pipeline. A key press counts as the gesture, as in Chrome;
the prompt is what a page cannot click for the user.

What actually keeps `app-asset:` out of reach of web content is that **the protocol handler is
never registered on a browser page's session.** `registerAssetProtocol` (`src/main/app/main-setup.ts`)
installs it on the app partition and the file-access partition only, while browser pages run in
`persist:browser-*`, incognito, or Tor partitions — where the scheme simply has no handler and
every request fails. Boards are the deliberate exception: their frames live in the app session,
so board content *can* read `app-asset:`.

Keep both mechanisms in mind when changing either. Removing `app-asset:` from
`BLOCKED_PROTOCOLS` as "redundant" would re-open top-level navigation to it, and adding a
protocol to that list does **not** make it unreadable from page script.

## Context Menu

The webview's right-click context menu is intercepted in the main process and relayed to the renderer for display as the app's popup menu.

### Flow

```
Main Process                          IPC                       Renderer
─────────────                    ──────────────          ────────────────────────
webContents                      BrowserChannel          BrowserEditorView
  context-menu event         →     .event            →     onBrowserEvent handler
  event.preventDefault()           type: "context-menu"     → SVG probe (elementFromPoint)
  params: linkURL, srcURL,         data: x, y, linkURL,    → Build MenuItem[] based on context
    selectionText, isEditable,       srcURL, selectionText, → showAppPopupMenu(x, y, items)
    editFlags, x, y                  isEditable, editFlags
```

Trusted automation right-clicks normally suppress the app menu while preserving the page's own
`contextmenu` handler. `mouse.ts` arms `BrowserAutomationMenuGuard` for the captured internal tab
before dispatching the right-button press and releases it afterward. `BrowserWebviewModel` consumes
the next guest `context-menu` event for that tab before showing the app menu. The guard is renderer
side because the existing guest event has no input-origin field; a request not consumed by a page
menu handler expires 500 ms after release. A physical right-click on the same tab during that brief
grace period can therefore lose its app menu once. Callers can opt into the app menu with
`nativeMenu: true`; user right-clicks are unaffected.

### Context-Sensitive Items

`webview-context-menu.ts` builds the menu dynamically based on `params` fields from the `context-menu` event; `BrowserWebviewModel` supplies the webview and editor callbacks.

| Condition | Menu Items |
|-----------|------------|
| `linkURL` present | Open Link in New Tab (through `BrowserPageLinkOpener`, page-open policy), Copy Link Address |
| `srcURL` + `mediaType === "image"` | Open Image in New Tab (through `BrowserPageLinkOpener`; local sources refused), Copy Image Address |
| `selectionText` present | Copy (uses the renderer's main-process clipboard helper) |
| `isEditable` | Cut, Copy, Paste (uses `webview.cut/copy/paste()` with `webview.focus()`) |
| SVG probe finds `<svg>` ancestor | Open SVG in Editor |
| Always | Back, Forward, Reload, View Source, View Actual DOM, Show Resources, Inspect Element |

### Key Implementation Details

- **Coordinates:** `params.x/y` are in host window coordinate space (used for popup position). For `webview.inspectElement()` and `elementFromPoint()`, subtract the webview's bounding rect to get webview-relative coordinates.
- **SVG extraction:** Uses `webview.executeJavaScript()` to probe the click target with `elementFromPoint()` + `closest('svg')`. The SVG is cloned and auto-fixed (xmlns, viewBox from `getBBox()`, width/height, HTML comment stripping). The probe is bounded by `withTimeout(..., SVG_PROBE_TIMEOUT, null)` — see [Bounding page probes](#bounding-page-probes). On timeout the "Open SVG in Editor" item is dropped and the menu opens immediately; on idle pages the probe resolves near-instantly and the item is included.
- **"Add to Bookmarks" link info:** Probes the right-clicked `<a>` for a title and an `<img>` src, bounded the same way (`LINK_PROBE_TIMEOUT`, 1 s). The URL comes from the context-menu params rather than the page, so a timed-out probe costs only the suggested title and image.

### Bounding page probes

`webview.executeJavaScript()` queues on the **page's** renderer main thread, not ours. A page that is mid-load or busy can leave the call pending for as long as the load takes, and anything awaiting it stalls with it — a menu that never opens, a dialog that appears a minute later. Every probe whose result is a *suggestion* rather than a requirement is therefore bounded by `withTimeout(promise, ms, fallback)` (`core/utils/utils.ts`) and the UI proceeds with what the app already knows from its own state. `withTimeout` also maps a rejection to the fallback whether it arrives before or after the deadline, so an abandoned probe cannot resurface as an unhandled rejection.

The budget is per call site: a context-menu item that merely appears or disappears can afford 250 ms, while a dialog gathering image suggestions is given 1 s.
- **View Actual DOM / Show Resources:** Uses `ipcRenderer.invoke(BrowserChannel.collectDom, key)` to collect the full DOM from the main process. The main process iterates `webContents.mainFrame.framesInSubtree` to collect DOM from all frames (including cross-origin iframes), then uses cheerio to inject each iframe's DOM inside the corresponding `<iframe>` element in the parent HTML.
- **Show Resources:** Combines links extracted from that DOM with the network log and loaded font URLs. `BrowserChannel.collectLoadedResources` reads each frame's Resource Timing entries in the main process, including cache hits and requests made before the network log started; destroyed or navigating frames are skipped. The browser's finite timing buffers can limit the results. DOM favicons use image thumbnails and the image viewer; media links target the video viewer, which also plays audio. Network entries become bash `curl` commands (`network-log-links.ts`, written by `shared/http-command/`): every value is one quoted word, and a value with a control character or `!` is written as `$'…'` with escapes. A request body that a command cannot carry (NUL, or a HEAD body) is left out of the command; an entry whose URL, method or a header contains a line break or NUL is left out of the list.
- **Copy for selections:** Uses the renderer's helper, which writes through main-process IPC, instead of `webview.copy()` because the webview loses focus when the popup menu opens. Renderer-owned writes should use the native path for focus independence and compatibility with other history tools; see [Clipboard writes](../standards/coding-style.md#clipboard-writes). Native webview editing commands, including a page's own Ctrl+C, are still captured by the clipboard watcher: Chromium owns those writes through Electron's main-process pid, which the watcher trusts only for its `CanIncludeInClipboardHistory` marker. Its explicit `ExcludeClipboardContentFromMonitorProcessing` marker remains authoritative.
- **Popup dismissal:** Webview clicks don't bubble to the renderer DOM. A transparent overlay (`webview-click-overlay`) is rendered over the webview area while a popup menu is open, allowing clicks to reach the renderer's `document` and trigger the popup's dismiss handler.
- **skipInspect:** The browser context menu provides its own "Inspect Element" item, so `showAppPopupMenu` is called with `{ skipInspect: true }` to suppress the app's default "Inspect" item.

## Browser Panel Host

The browser editor mounts a native `SecondaryViewsView` inside both `BlankPageLinksView`
(empty-page bookmarks overlay) and `BookmarksDrawerView`. To do this without a `PageModel`,
`BrowserPanelHost` implements the `IPageHost` interface that `SecondaryViewsView` requires.

**Key design points:**
- `BrowserPanelHost` is **not** a `PageModel` — it has no tab identity or page lifecycle. It lives only for the lifetime of the browser editor that created it.
- `sidebarMandatory` is permanently `true`. The bookmarks panel can never be closed via the ✕ button or toggle.
- `mainEditor` returns the bookmarks `LinkEditor`, so `linkEditor.isMain === true` — this satisfies `isMain`-gated features (e.g., showing save affordances).
- The optional main-editor-navigation members of `IPageHost` (`switchMainEditor`, `promoteToMain`) are **omitted** — there is no main-editor navigation in the browser panel context.
- Sidebar width is persisted in the browser's own state by subscribing to `onWidthChange` — not in `openFiles0.json`.
- The host lives in `editors/browser/` (not `api/pages/`) to avoid an import cycle via `LinkEditor`.

`BrowserSecondaryViewsView` wires the native `SecondaryViewsView` to a `BrowserPanelHost`, passing
`views`, the host's `SecondaryViewsModel`, and stable `onActivatePanel` / `onResizeWidth`
commands. The child binds the model's width and active-panel fields directly. The bridge's host
subscription is only used to notice panel-list changes; it compares the ordered panel-editor model
identities because `panelEditors` returns a fresh array. Navigation changes no longer mirror into
the host's `state.version`. It is mounted in both `BlankPageLinksView` and `BookmarksDrawerView`.

## Key Files

| File | Process | Purpose |
|------|---------|---------|
| `src/renderer/editors/browser/BrowserEditorView.ts`, `BrowserToolbarView.ts`, `BrowserWebviewItemView.ts`, `BrowserPromptBars.ts`, `SitePermissionsPopover.ts`, `PageZoomPopover.ts` | Renderer | Browser UI composition split across focused views |
| `src/renderer/editors/browser/BrowserEditor.ts` | Renderer | Editor coordinator: restore/persistence, navigation normalization, profile presentation, keyboard shortcuts, and composed sub-model lifecycle |
| `src/renderer/editors/browser/BrowserTabsModel.ts` | Renderer | Internal-tab lifecycle, committed URL and favicon caches, mute/panel operations |
| `src/renderer/editors/browser/BrowserBookmarksModel.ts` | Renderer | Bookmark resource lifecycle and UI actions |
| `src/renderer/editors/browser/browser-profile.ts` | Renderer | Profile, color, and bookmark-file resolution |
| `src/renderer/editors/browser/BrowserSitePermissionsModel.ts` | Renderer | Site permissions and certificate actions |
| `src/renderer/editors/browser/BrowserGuestChannel.ts` | Renderer | Browser guest IPC and registration keys |
| `src/renderer/editors/browser/browser-state.ts` | Renderer | Browser state/defaults, tab/group IDs, and title policy |
| `src/shared/browser-partition.ts` | Shared | Partition string mapping and parsing for default, named, Incognito, and Tor profiles; profile name to permission-file key |
| `src/renderer/api/browser-profiles.ts` | Renderer | Browser profile settings rules, partition lookup, and permission-decision IPC |
| `src/renderer/editors/browser/search-engines.ts` | Renderer | Search-engine definitions and URL detection |
| `src/renderer/editors/browser/BrowserTorModel.ts` | Renderer | Tor proxy arming, daemon listeners/reconnect, and cleanup |
| `src/renderer/editors/browser/BrowserWebviewModel.ts` | Renderer | Private webview registry, readiness and navigation commands, guest event routing, and automation menu suppression |
| `src/renderer/editors/browser/BrowserAutomationMenuGuard.ts` | Renderer | Per-tab consume-once suppression entries for trusted automation right-click menus |
| `src/renderer/editors/browser/BrowserNavigationModel.ts` | Renderer | `editor.navigation`: address resolution, search engines, navigate, Home, and per-tab navigation history |
| `src/renderer/editors/browser/BrowserGuestMessageRouter.ts` | Renderer | Single exhaustive dispatch of guest messages, owned by the webview model |
| `src/renderer/editors/browser/site-extensions/BrowserSiteExtensionController.ts` | Renderer | Site-extension selection, trust, one injection path, actions, fetch routing, and reload lifecycle |
| `src/renderer/editors/browser/site-extensions/site-extension-source.ts` | Renderer | `SiteExtensionSource` with saved and temporary implementations (host match, script load, attach and teardown expressions) |
| `src/renderer/editors/browser/site-extensions/site-extension-result.ts`, `SiteActionResults.ts` | Renderer | Injection result types and error normalisation; site-action result handling |
| `src/renderer/editors/browser/site-extensions/site-extension-trust-prompt.ts` | Renderer | Document-scoped trust prompt state |
| `src/renderer/editors/browser/site-extensions/TemporarySiteExtensionAttacher.ts` | Renderer | Attach, detach and live re-injection of temporary test extensions |
| `src/shared/site-runtime-contract.ts`, `src/renderer/editors/browser/site-extensions/site-runtime-calls.ts` | Shared / Renderer | Page-visible runtime names and the ref marker (spelled once); every host-to-runtime call expression |
| `src/renderer/editors/browser/site-extensions/temporary-extension-sources.ts` | Renderer | Temporary extension path validation, ordered file loading, combined-source construction, and error-location mapping |
| `src/renderer/editors/browser/page-model/BrowserPageRemote.ts`, `BrowserPageRemoteTabState.ts` | Renderer | Page/WebMCP model registration, probing, privacy checks, revalidation, and remote requests; one state record per tab |
| `src/renderer/editors/browser/page-model/page-model-reply.ts` | Renderer | Page-model reply length normalization, truncation errors, and navigation-loss detection |
| `src/renderer/editors/browser/BrowserFindModel.ts` | Renderer | Find-in-page state and commands |
| `src/renderer/editors/browser/BrowserPromptsModel.ts` | Renderer | Transient blocked-popup and permission-prompt state and actions |
| `src/renderer/editors/browser/translation/BrowserTranslationController.ts` | Renderer | Translation toolbar workflow and per-tab page translation lifecycle |
| `src/renderer/editors/browser/webview-context-menu.ts` | Renderer | Browser webview context-menu construction and bounded DOM/SVG/resource probes |
| `src/renderer/editors/browser/BrowserPageLinkOpener.ts` | Renderer | The only way out of a browser page; page-supplied URLs follow the page-open policy |
| `src/shared/browser-navigation-policy.ts` | Shared | Navigation scheme classification and the page-open rule, used by main and renderer |
| `src/main/browser/navigation-scheme-guards.ts` | Main | Scheme guards attached to every webview guest at creation and to popups |
| `src/renderer/content/page-scheme-handoff.ts` | Renderer | Board-claimed scheme check for page-requested URLs, the per-origin Allow/Block answers for the session, and the hand-off to the open pipeline |
| `src/renderer/editors/browser/BrowserTargetModel.ts` | Renderer | Browser host adapter for the narrow automation target interfaces |
| `src/renderer/editors/browser/views/BrowserTabsPanel.ts` | Renderer | Native left-side internal tabs panel with compact floating preview and drag-to-reorder |
| `src/renderer/editors/browser/BrowserBookmarks.ts` | Renderer | Wraps TextFileModel + LinkEditor for bookmark file I/O |
| `src/renderer/editors/browser/views/BookmarksDrawer.ts` | Renderer | Native sliding overlay drawer rendering the Link Editor for bookmarks |
| `src/renderer/editors/browser/BrowserPanelHost.ts` | Renderer | `IPageHost` implementation for the browser's bookmarks sidebar (non-page host) |
| `src/renderer/editors/browser/views/BrowserSecondaryViews.ts` | Renderer | Native `SecondaryViewsView` wiring for blank page and BookmarksDrawer |
| `src/renderer/editors/browser/views/UrlSuggestionsDropdown.ts` | Renderer | Native URL bar dropdown with search history and navigation history |
| `src/renderer/editors/browser/browser-search-history.ts` | Renderer | Per-profile persistent search history storage (file-based) |
| `src/preload-webview/cinema-mode.ts`, `cinema-enter-pairing.ts` | Guest | Cinema mode in every frame; pairs a child's window message with main's notice |
| `src/main/browser/cinema-relay.ts` | Main | Forwards a frame's Cinema enter to its parent frame |
| `src/preload-dns-opt-out.ts` | Guest | Opts every document of a browser session out of DNS prefetch |
| `src/main/browser/empty-session.ts` | Main | Empties a session: connections, storage, caches, auth |
| `src/renderer/editors/browser/views/TorStatusOverlay.ts` | Renderer | Native Tor connection overlay with spinner, log, reconnect button |
| `src/renderer/editors/browser/network-log-links.ts` | Renderer | Network log → ILink[] conversion for Show Resources; builds shell-safe cURL commands with the `shared/http-command/` writer |
| `src/renderer/editors/browser/url-display.ts`, `BrowserUrlDisplayView.ts` | Renderer | URL-bar presentation rules (userinfo stripped, security marker, host/scheme/path parts) and the unfocused URL rendering plus "Not secure" chip |
| `src/renderer/editors/browser/BrowserExclusiveAccessModel.ts`, `BrowserExclusiveAccessNotice.ts` | Renderer | Notice state and timer; host notice naming the origin and Esc when a page goes full screen or locks the pointer |
| `src/preload-webview/exclusive-access-reporter.ts` | Guest | Reports pointer lock from every frame (`pointer-lock` guest message) |
| `src/renderer/automation/locator.ts`, `mouse.ts`, `focus.ts`, `keyboard.ts`, `forms.ts`, `queries.ts`, `page-events.ts`, `navigation.ts`, `page-state.ts`, `synthetic.ts` | Renderer | Shared target-neutral automation operations grouped by job |
| `src/renderer/automation/action-pipeline.ts` | Renderer | `actOn`: wait, move, check, act |
| `src/renderer/automation/drag.ts` | Renderer | Locator and coordinate drag, HTML5 drag-and-drop |
| `src/renderer/automation/pointer-actions.ts` | Renderer | Low-level trusted pointer actions and mouse dispatch |
| `src/renderer/automation/key-chord.ts` | Renderer | Key table and the one parser of key texts |
| `src/renderer/automation/input.ts`, `input-route-state.ts` | Renderer | Trusted key dispatch; held input and its release |
| `src/renderer/automation/selector-execution.ts`, `page-scripts.ts` | Renderer | Single host entry for candidate execution; page-side `resolveCandidates` owns selector grammar and matching |
| `src/renderer/automation/locator-reads.ts`, `wait-for-function.ts`, `json-value.ts`, `context-loss.ts` | Renderer | Strict locator reads and bulk capture, predicate waits, JSON-safe values, and classification of errors caused by a changing page |
| `src/renderer/editors/browser/page-model/page-model-refs.ts`, `src/site-extension-helpers.ts` | Renderer / injected page bundle | Convert page-model markers to ordinary refs; own runtime helpers and weak element registry |
| `src/shared/automation-page-primitives.ts` | Shared | Visibility and native value updates reused by automation and site-extension models |
| `src/renderer/automation/ref.ts` | Renderer | Host-scoped accessibility refs and iframe CDP-session maps |
| `src/renderer/automation/snapshot.ts` | Renderer | Accessibility tree → YAML formatter for automation snapshots |
| `src/renderer/automation/CdpSession.ts` | Renderer | CDP session wrapper (IPC to main process debugger) |
| `src/renderer/automation/AppTargetModel.ts` | Renderer | App-window adapter for the narrow automation target interfaces (`pageId: "app"`) |
| `src/renderer/api/window/window-screen.ts` | Renderer | Object Model adapter exposing the app-window target as `app.window.screen` |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | Renderer | Shared automation descriptor used by browser, board, and app-window hosts |
| `src/renderer/scripting/ai-vision/namespaces/window-screen.ts` | Renderer | `window.screen` descriptor, help, summary, and active-private-page restriction |
| `src/renderer/automation/types.ts` | Renderer | Narrow automation, synthetic-input, navigation, and tab target interfaces |
| `src/main/browser/browser-service.ts` | Main | Browser service composition and IPC-facing methods |
| `src/main/site-extensions/site-extension-request-service.ts` | Main | Validated compiled request-rule snapshot and per-session blocking listener |
| `src/main/browser/browser-partition-policy.ts` | Main | Persistent browser-profile partition eligibility for saved request rules |
| `src/main/browser/session-partitions.ts` | Main | Remembers which partition each browser session has (`sessionFor`, `partitionOf`) |
| `src/main/browser/BrowserGuest.ts`, `BrowserGuestRegistry.ts` | Main | Per-registration guest listeners, state, disposal, and lookup |
| `src/main/browser/popup-gate.ts`, `user-activation.ts`, `unload-guard.ts`, `page-dialog-guard.ts`, `download-request-limiter.ts`, `browser-page-guard-service.ts` | Main | Page guards: gesture-gated tabs/popups (popup windows included) and the per-tab Allow grant, async `beforeunload` confirm, one JS dialog at a time, automatic-download limit |
| `src/main/browser/popup-policy.ts` | Main | Popup window size clamp, origin title, nested-popup admission |
| `src/main/browser/browser-dom-snapshot.ts` | Main | DOM and loaded-resource collection, including iframe content |
| `src/main/windows/host-fullscreen-controller.ts` | Main | Per-window host fullscreen intent and registered-guest coordination |
| `src/main/cdp/cdp-service.ts` | Main | CDP service composition and app, board, and browser target routing |
| `src/main/cdp/cdp-child-sessions.ts` | Main | Attached frame sessions of one debugger attach |
| `src/main/cdp/cdp-page-test-features.ts` | Main | Init scripts, routes, storage state and downloads for browser pages; once-per-attach restore |
| `src/main/cdp/cdp-lifecycle.ts` | Main | Debugger attach/detach lifecycle: attach hooks, transient state cleanup, `cdpAttach` / `cdpDetach` |
| `src/main/cdp/url-pattern.ts` | Main | One owner of URL-pattern rules (`compileWirePattern`): wire shape, exact-vs-glob strings, glob grammar, match |
| `src/main/cdp/CdpTarget.ts` and feature modules | Main | Per-WebContents debugger state and page-event, wait, network, drag, and AiVision owners |
| `src/main/cdp/cdp-init-scripts.ts` | Main | Per-target document-start script registrations and cleanup |
| `src/main/cdp/cdp-storage-state.ts` | Main | Cookie storage-state capture and application through CDP |
| `src/main/cdp/cdp-request-routes.ts` | Main | Page-scoped Fetch interception for declarative route actions and routed request metadata |
| `src/main/downloads/download-capture.ts` | Main | Captures armed test-page downloads outside the normal Save dialog flow |
| `src/main/network/network-logger.ts` | Main | Which log a request goes to and who may read it (`networkLogs.forHost` / `forAgent`); the test-log outcome stream |
| `src/main/network/PageNetworkLog.ts` | Main | One page's log: circular buffer, pending requests, key and privacy (fixed when the log is created) |
| `src/main/network/session-request-hooks.ts` | Main | The one `webRequest` listener set of a session: calls the Windows sign-in step and the network log |
| `src/main/network/network-logger.ts` `recordRoutedRequest()` | Main | Records metadata for requests fulfilled or aborted before `session.webRequest` sees them |
| `src/renderer/editors/browser/test-run/BrowserTestPowerAdoption.ts`, `agent-access.ts` | Renderer | Ephemeral `ctx.usePage()` adoption (with `BrowserTestAdoptionConsent.ts`, the once-per-run user consent) and shared test-power access predicate |
| `src/renderer/editors/browser/test-run/BrowserStorageState.ts` | Renderer | Storage-state capture/apply workflow (records its seeding script in the test run) |
| `src/renderer/editors/browser/BrowserAgentGate.ts` | Renderer | `model.agentGate`: the only browser-editor caller of the access predicates and refusal texts (`requireAccess`, `requireAgentCallerAccess`, `requireTestPower`, `require(tier, agentCaller)`) |
| `src/renderer/editors/browser/test-run/BrowserTestRun.ts`, `PageInitFeature.ts` | Renderer | `model.testRun`: records what a test run added and undoes exactly that in one `release()`; shared install/register/remove helper for the clock and clipboard recorder |
| `src/renderer/editors/browser/test-run/BrowserInitScripts.ts`, `BrowserPageClock.ts`, `BrowserClipboardRecorder.ts` | Renderer | Model halves of init scripts, the fake clock and the clipboard recorder (CDP calls, per-tab state; no descriptors, no gate) |
| `src/renderer/scripting/api-wrapper/browser/` | Renderer | Script-facing halves: `browser-editor-facade-definitions.ts` (member, element and help tables, one tier per row), `browser-member-tier.ts` (tier table and gate call), `BrowserStorageFacade.ts`, `BrowserClipboardFacade.ts`, `BrowserClockFacade.ts`, `BrowserDownloadCapture.ts` |
| `src/shared/browser-test-run-release.ts` | Shared | Structured `releaseFromTestRun()` result and hidden `testRunStatus` shape, with the validator the runner uses |
| `src/renderer/editors/browser/test-run/BrowserRequestRoutes.ts` | Renderer | Browser facade adapter for page-scoped declarative routes |
| `src/renderer/scripting/api-wrapper/browser/BrowserDownloadCapture.ts` | Renderer | Browser facade adapter for armed test-page download capture |
| `src/renderer/editors/browser/test-run/page-clipboard-recorder.ts` | Page | Page-produced copy recording and scoped synthetic next-paste input; never reads the OS clipboard |
| `src/renderer/editors/browser/test-run/browser-clock-script.ts` | Page | Per-page fake-time state and document-start timer patching |
| `src/test-host/storage-state-redaction.ts` | Test host | Secret scrubbing for logs and reports (`StorageStateRedactor`); sensitive-member classification lives in `src/shared/ai-vision-call-policy.ts` |
| `src/test-host/captured-downloads.ts` | Test host | Copies captured files into run output and attaches report metadata |
| `src/main/network/tor-service.ts` | Main | Tor process lifecycle: spawn/kill tor.exe, restart, per-partition SOCKS5 proxy (armed before the daemon starts so the partition fails closed), torrc generation, exit-IP lookup |
| `src/main/network/tor-src-protocol.ts`, `src/main/network/routed-fetch-protocol.ts` | Main | Tor partition policy plus the shared simple routed-fetch implementation |
| `src/main/network/session-proxy.ts` | Main | Shared session proxy primitives (apply one proxy with no fallback and the caller's bypass rule, set direct, geo lookup) used by Tor and profile networks |
| `src/main/browser/private-session.ts` | Main | Registry of open Tor and Incognito sessions: which window holds one, when it ends, how it is emptied; the one definition of a private page session |
| `src/main/network/client-certificate-policy.ts` | Main | TLS client-certificate selection: none for Tor, proxied and in-memory browser sessions |
| `src/main/network/browser-network-service.ts`, `src/main/network/routed-fetch-protocol.ts` | Main | Profile/Incognito proxy state and route policy, shared simple routed-fetch implementation, WebRTC policy for routed sessions (guests and popups), egress check, `session-src` hand-off |
| `src/ipc/browser-network-ipc.ts` | Shared | `BrowserNetwork` type, endpoint validation, `browser-network:*` channels |
| `src/renderer/editors/browser/BrowserProfileNetworkModel.ts` | Renderer | Per-page profile network: apply before mount, follow settings edits, image route for app-drawn resources |
| `src/renderer/editors/link-editor/routed-src.ts` | Renderer | `ImageRoute` + `resolveRoutedSrc` — rewrites remote `src` values to `tor-src://` or `profile-src://` for a routed page |
| `src/renderer/api/dialogs/TorInfoDialog.ts` | Renderer | Connection info dialog model for a routed page: Tor (exit IP, location, Reconnect) or proxy (egress IP, location) |
| `src/preload-webview.ts` | Guest | Main-frame browser behavior, page-first keyboard handling, title/favicon reporting, image tracking, and the `window.chrome` compatibility shim; installs cinema mode in every preloaded frame |
| `src/preload-webview/cinema-mode.ts` | Guest | Per-frame cinema runtime, video discovery and controls, iframe-chain messaging, expansion/restoration, and same-origin assisted video support |
| `src/ipc/browser-ipc.ts` | Shared | IPC channel names and type definitions |
| `src/ipc/tor-ipc.ts` | Shared | Tor IPC channels + `TorStatus`/`TorIpInfo` types: arm, start, stop, log, check-ip, restart, status |
| `src/ipc/popup-rate-limiter.ts` | Shared | Time-window rate limiter for popup/tab spam blocking |
| `src/renderer/editors/shared/link-open-menu.ts` | Renderer | Shared helper for "Open in..." browser menu items |
| `src/renderer/core/state/events.ts` | Renderer | `globalKeyDown` Subscription for keyboard event broadcasting, `browserUrlChanged` for cross-editor URL event broadcasting (including navigation-return claims), `secondaryViewsToggled` for sidebar open/close, `panelExpanded` for secondary panel expansion |

## Unseen mode and guest visibility

Electron gives a `<webview>` guest's top document own, non-configurable
`document.visibilityState` and `document.hidden` properties. The guest preload cannot override
these through `Document.prototype`. Electron updates them from the main process by sending the
private `GUEST_INSTANCE_VISIBILITY_CHANGE` message through the guest's `_sendInternal` method.
`PageVisibilityOverride` wraps that method to keep the top document visible while unseen mode is
enabled, and sends the window's real state when the mode is disabled. The preload visibility shim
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

The `<webview>` DOM element's event API is unreliable — events like `page-favicon-updated` don't fire consistently on back/forward navigation. The main process has direct access to the real `webContents` object, where these events fire reliably. The bridge:

1. Renderer writes the guest's identity into the `<webview>`'s `webpreferences` before setting `src`
2. Main process receives the real webContents in `did-attach-webview` and creates the `BrowserGuest`
3. Main process attaches native event listeners
4. Events are relayed back via `BrowserChannel.event` with `internalTabId` for routing
5. Main process also sets `windowOpenHandler` to intercept new-window requests

The main process owns navigation policy as well as event forwarding. Page-initiated navigation to
`file:` and `app-asset:` is denied; other non-Chromium schemes, including Persephone's internal
schemes, are prevented from navigating the page and are handed to the host only after a recent user
activation, where only a registered board claim can consume them. The scheme guards are attached when
the guest is created, before registration. App-initiated navigation such as restoring a local page is
separate from page-initiated navigation; URLs the renderer opens on a page's behalf go through
`BrowserPageLinkOpener` and the same shared rule. Popup windows receive their own guards: they cannot
navigate to local files or non-Chromium schemes, cannot open non-Chromium URLs, and a popup that enables
Node integration is destroyed.

## Why the Preload Script?

The main process `page-favicon-updated` event works for most cases, but the preload script provides a complementary detection mechanism using DOM observation. It:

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

## Cinema Mode (Preload)

Cinema mode is implemented by `src/preload-webview/cinema-mode.ts` and installed outside the
`process.isMainFrame` guard in `src/preload-webview.ts`. It therefore runs in each frame where
Electron executes the webview preload (`nodeIntegrationInSubFrames` is enabled by
`browser-service.ts`). The rest of the browser preload, including find-bar keyboard handling,
remains main-frame-only.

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

## Favicon Handling

Favicons use a caching strategy to avoid showing the globe icon during same-origin navigations:

1. When a favicon is received (from preload), it's cached by origin: `model.tabs.cacheFavicon(url, favicon)`
2. On `did-navigate`, the cached favicon for the new URL's origin is applied immediately
3. The preload script then fires with the actual favicon, updating if different

The `getIconElement()` method on `BrowserEditor` builds the current DOM glyph synchronously from the
browser mode and profile color. `PageTab` subscribes to favicon changes via `_iconHint` in its state
selector to trigger re-renders; the browser editor's own icon state is refreshed through its normal
model update path.

## Build Configuration

The webview preload script (`src/preload-webview.ts`) is built as its own bundle entry —
watch-built by `scripts/dev.mjs` in development and bundled by `scripts/build-prod.mjs` for
production (each declares it with an inline Vite config; there is no standalone
`vite.*.config.ts` file). It is emitted next to the main preload as `preload-webview.js`.
`src/preload-dns-opt-out.ts` is a second entry of the same kind (`preload-dns-opt-out.js`); main registers it on browser
sessions (see [Name lookups](#name-lookups-dns-prefetch)).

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
Electron. Cloudflare's challenge frame (`challenges.cloudflare.com`) sees the mismatch and
re-challenges forever. Persephone's own window reports the same string. Client Hints
brands (`navigator.userAgentData`) stay Electron's `Chromium` brands; no Electron API changes them,
and the challenge passes without it.

## Session Restore

`getRestoreData()` saves each internal tab with its committed URL. Navigation events update `tab.url` directly, so restore data and the active-tab summary do not depend on a separate current-URL map or top-level URL mirror. `applyRestoreData()` restores them with fresh internal tab IDs and ensures each tab has a `groupId` (assigning a new one if missing for backward compatibility). The active tab is identified by index position during restore and is the only restored tab initially materialized; other tabs retain saved URL, title, favicon, and settings until activation or explicit guest automation access. Transient loading, audible, and back/forward flags reset on restore because they describe live guest state. Mute intent and zoom are retained and applied when a guest is created. The profile name is also saved/restored.

Navigation history (`navHistory` on each `BrowserTabData`) is persisted as part of the tab state via `getRestoreData()`. Search history is stored separately per profile in the app data folder using `SearchHistoryStorage` (file-based, max 2000 entries).
The file is the truth: each write reads it first, so a window with an old list cannot bring removed entries back. "Delete
profile" and "clear data" remove it (`searchHistoryManager.delete`), and main empties the session with `emptySession`. A
profile that is no longer listed keeps no history, and its open pages load nothing (see
[A missing profile](#a-missing-profile)).

### Private sessions stay off disk

Incognito and Tor pages (`isPrivateBrowserSession()` in `agent-access.ts` is the one rule) leave
nothing in the app data folder, matching Chrome:

- **Window state.** The browser row in `register-editors.ts` declares
  `EditorDefinition.sessionOnly`; `PagesPersistenceModel` drops every page holding such an editor
  when it writes `openFiles<N>.json` (with any grouping or active-page reference to it) and when it
  reads one written by an older build. A private page therefore never reaches the file — not even
  before a crash — and does not reopen after a restart. `getRestoreData()` itself still returns the
  full state, because dragging a page to another window and Duplicate use it in memory; a Tor page
  arriving that way starts with one blank tab, `torStatus: "disconnected"` and the Reconnect overlay.
- **Search history.** `searchHistoryManager.forSession(state)` returns no storage for a private page,
  so its queries and visited hostnames are not recorded and the profile's history is not suggested
  in its URL bar.
- **Downloads.** `download-service.ts` finds the owning page of a download with `pageOwnerOf(contents)`
  (`src/main/browser/page-owner.ts`; see "Page owner" below). It tags a
  download from a private session (`isPrivatePageSession`, `src/main/browser/private-session.ts`: Tor, or
  any in-memory session except the app window's own) with `DownloadEntry.privateOwnerId` (the
  BrowserEditor id). If a private download has no resolvable owner, it fails closed: the download is
  cancelled with a notice and is never recorded, broadcast or listed. Popup downloads pass the same
  download limiter and board URL claims as tab downloads. Such an entry is never written
  to `recentDownloads.json`, does not update the Save dialog's folder memory, and its events go only
  to the window hosting the page; `getDownloads()` without a viewer (agents, persistence) leaves it
  out. In the renderer, `downloadsInScope()` (`api/downloads.ts`) gives each toolbar's Downloads
  button and popup its scope: a normal page lists normal downloads, a private page only its own, and
  Clear clears only that scope. The public `app.downloads` list holds normal downloads only.
  Private entries live in memory until the app exits. The Windows Mark-of-the-Web written on a saved
  download omits the source URLs for a private or routed (Tor/proxy) session, so the stream does not
  record where the file came from. Downloads captured for automation (`download-capture.ts`, and the
  test host's copy) name their files with `safeDownloadFilename` (`src/shared/safe-download-filename.ts`).

`BrowserPageLinkOpener` is the only way out of a browser page (text, source, resources, images, links, site-action
results). What it opens carries `sourceSession`, so it keeps the page's privacy and route, and such text bypasses the
`text.open` capability. See [Private and routed pages](pages-architecture.md#private-and-routed-pages).

The main network log records, when a page's log is created, whether the page is private
(`logPageOfId`; an unresolvable key counts as private). The logs are read through two views of `networkLogs`:
`forAgent` (`main.networkLog`, `main.script`) treats a private log as an unknown key, including pages the agent
opened; `forHost` (the app window) reads every log, and an agent reads its own private page through `page.editor.networkRequests()`.

### Page owner

"Whose browser page is this WebContents" has one answer in main: `pageOwnerOf(contents)` in
`src/main/browser/page-owner.ts`. It returns a `tab` owner (registered guest), a `popup` owner (a popup
window at any depth, resolved through `BrowserPopupRegistry.findByWebContents`) or a `pending` owner (a
page contents no registry knows yet, resolved through its opener chain when possible). Each carries
`host`, `editorId`, the gesture `activation` (popups have their own) and a lazy `isPrivate`
(`isPrivatePageSession`, evaluated on first read so hot paths such as the network log never pay for it).
Related helpers in the same module: `logPageOfId` (key, privacy and attribution of a webContents id, for the
network log), `webContentsForRegistrationKey`,
`isBrowserGuestContents` and `requireBrowserGuestPage` (a `SenderPolicy` for guest-origin IPC).
Registration keys are built and parsed by `browserGuestKey` / `parseBrowserGuestKey` in
`src/ipc/browser-ipc.ts`. Do not add a second lookup that maps a contents to its page; extend the owner.
`BrowserGuestRegistry.hasSessionGuest(ses)` answers "does any tab guest use this session", and
`browserNetworkService.isRoutedSession(ses)` "is this session routed through Tor or a proxy".
`applyPopupPageGuards` and `guardBrowserPopupAtCreation` (`navigation-scheme-guards.ts`) attach the
popup guards at window creation, so a popup never exists unguarded.

Origin labels for host-drawn surfaces (popup window titles, page dialogs, permission and prompt
notices) come from `originLabel(url, frameOrigin?)` in `src/shared/origin-label.ts`: the frame's own
origin when known (not the opaque `null`), else `scheme://host` for web pages or the bare scheme.

## Profiles & Incognito

Each browser page is bound to a **profile** that determines its Electron session partition. All internal tabs within the same browser page share the same profile.

### Partition Mapping

| Mode | Partition String | Persistence |
|------|-----------------|-------------|
| Default profile | `persist:browser-default` | Persists across restarts |
| Named profile "work" | `persist:browser-work` | Persists across restarts |
| Incognito | `browser-incognito-<uuid>` | Cleared when page closes |
| Tor | `browser-tor-<uuid>` | Cleared when page closes |

`getPartitionString()` in `src/shared/browser-partition.ts` computes the partition and is shared by `BrowserEditor` and the browser-profiles service. `BrowserEditor.partition` is the shared getter because profile state may be set after editor construction in `showBrowserPage()`. Each editor has stable incognito/Tor IDs (random UUIDs generated once per instance) to keep the partition consistent across getter calls. `BrowserTorModel` reads this resolved partition and owns Tor lifecycle only. The browser-profiles service owns profile persistence rules and permission-decision IPC used by Settings; the editor's `browser-profile.ts` continues to resolve profile presentation and bookmark targets.

### Permission Policy

`initPermissionPolicy()` runs during main-process setup before renderer or webview sessions are
created. The main process installs Electron permission-request and permission-check handlers on
each session, plus device-selection denial handlers. `permission-policy-service.ts` owns the
policy hooks, pending request callbacks, and board-origin subframe checks; `site-permission-store.ts`
owns persistent profile decisions and in-memory private-session decisions. Renderer code only
presents prompts and controls.

The service classifies sessions by their Electron `Session`, rather than trusting a renderer mode
flag. The app renderer session has a small built-in allowlist for app UI capabilities. The
file-access persistence session denies web permission requests. Main remembers the partition of a
browser session when it first uses it (`sessionFor()` in `src/main/browser/session-partitions.ts`)
and never reads it back from the storage path. A saved profile's decisions are filed in
`browser-permissions.json` under the app data folder, keyed by `profileStorageKey(name)`
(`src/shared/browser-partition.ts`): the name as Electron writes it in the profile's folder name
(ASCII lower case, percent-escaped), so callers pass display names and existing files are unchanged.
Decisions for Incognito and Tor, and for a name with no usable key (it holds a `/`, or the key is
over 720 characters), are held in memory for the lifetime of their Electron session and are never
written to disk. A session main does not know gets no saved decision and no prompt grant.

Web page sessions (profile, Incognito, Tor) follow one rule table, `webPermissionRule(kind, permission)` in
`web-permission-rules.ts`, read by both the check and the request; `webSessionKind(ses)` (`session-partitions.ts`) says the
kind, and an in-memory session main does not know counts as Tor.

| Permission | Profile | Incognito | Tor |
|---|---|---|---|
| `fullscreen`, `pointerLock`, `clipboard-sanitized-write` | allowed | allowed | allowed |
| `mediaKeySystem` | allowed | saved answer of the session | refused |
| `notifications` | saved answer or bar | saved answer or bar | refused |
| `media`, `openExternal`, other promptable keys | saved answer or bar | same | same |
| `keyboardLock` | main frame | main frame | main frame |
| `fileSystem` | path policy and bar (request only) | same | same |
| anything else | refused | refused | refused |

`offeredPermissionKeys(kind)` gives the rows of the Site permissions popover and the keys that can be asked for: Tor has no
`notifications`, only Incognito has `mediaKeySystem`, and `mediaKeySystem` is never written to disk. Answers of a private
session are dropped at its end (`onPrivateSessionEnded`).

The permission handlers cannot refuse protected media, so `session-request-hooks.ts` adds `encrypted-media=()` headers
(`withProtectedMediaOff`) to every response of a private session: Tor always, Incognito until the user allowed protected
content for the site (`mayUseProtectedMedia`). In Incognito the guest preload reports the policy violation (once per
document, `protected-media-reporter.ts`), the renderer shows the permission bar, and **Allow** reloads the tab. Accepted
limits: an `about:blank` popup escapes the header, and so would a document that a service worker builds itself.

A popover answer names the origin that the popover showed; main refuses it when the page is on another origin. An answer to
a bar is applied to the origin and keys that main stored under its request id.

Window recording has a narrow exception in the app renderer session: main arms a short-lived,
one-shot grant for the requesting `webContents` when it issues that window's desktop source id.
Only the matching main-frame video permission request is allowed, including Electron's empty
`mediaTypes` shape for desktop capture; audio remains disallowed. The corresponding permission
check accepts video only while the grant is armed, and display-capture requests remain denied.

Voice Typing has a separate short-lived, one-shot grant for audio capture. It is armed for the app
renderer `webContents` only after a trusted transcription provider is found, and the permission
request must be main-frame audio-only. The grant is consumed by that request and cleared on expiry,
failure, cancellation, or window teardown; it does not authorize audio from app subframes, boards,
or browser sessions. The video-recording grant remains video-only.

For browser sessions, permission checks require a valid top-level HTTP(S) origin. They deny file
system, storage-access, HID, serial, USB, and deprecated synchronous clipboard-read checks;
media-key-system, fullscreen, pointer-lock, and sanitized clipboard-write checks are allowed.
Camera, microphone, and other supported site permissions check true only after an explicit saved
allow, while `openExternal` checks are false and unknown permissions default to false. Permission
requests apply their own handler rules: selected browser capabilities (including media-key-system,
fullscreen, pointer-lock, and sanitized clipboard writes) are accepted directly; storage-access,
top-level storage-access, and display-capture requests are denied; and supported undecided site
permissions prompt. The promptable set is camera, microphone, geolocation, notifications, MIDI,
clipboard read, idle detection, window management, speaker selection, and external URL schemes
`http`, `https`, `mailto`, and `tel`. Requests are attributed to the webContents' current top-level
HTTP(S) origin. An allow/block choice is remembered for that origin and permission; media requests
can cover camera and microphone together. Unknown requests and requests without a valid top-level
origin fail closed. Electron request and check callbacks are guarded so policy errors also fail
closed.

Frame attribution follows Chrome. Permissions-Policy features (camera, microphone, location, MIDI,
clipboard read, idle detection, window management, speaker selection) are delegated: Blink refuses
them in a cross-origin iframe unless the embedder grants them with `allow=`, and a delegated request
prompts for and is stored under the top-level origin, which is the origin the prompt bar names.
Notifications and external-scheme links are **frame-scoped** (`isFrameScoped()`): a request whose
`details.requestingUrl` origin differs from the top-level origin (or that is not from the main frame
and has no HTTP(S) `requestingUrl`) is denied before the store lookup, so a cross-origin iframe can
neither prompt for nor reuse the top site's grant, and the notification permission check uses the
requesting frame's own origin (Electron's `requestingOrigin` argument). A same-origin iframe shares
the top site's grant.

File System Access requests (`fileSystem`) never auto-grant. Electron raises one for a grant upgrade
(write access, read access to a picked directory, a handle restored from storage) and for a picked
path on Chromium's sensitive-path blocklist; the details carry `filePath`, `isDirectory` and
`fileAccessType` (`writable`/`readable`), and `isMainFrame` is unreliable for this permission.
`file-system-access-policy.ts` denies without a prompt when the requester's origin differs from the
top-level origin, the path is not a local drive path, the file is a `.lnk`/`.local`, or the path —
as given and after resolving links — is sensitive: a drive root, the home folder itself or any
ancestor of a listed folder, or anything inside AppData (roaming, local, and `<home>\AppData`), the
app's `userData`, the executable's folder, Windows, Program Files, ProgramData, or `<home>\.ssh`.
Everything else is shown in the prompt bar with the path and access kind
(`BrowserPermissionPromptData.fileAccess`, no `permissions`). The prompt stores no keys, so the
answer applies to that request only and nothing appears in Site permissions; the grant itself lives
as long as Electron keeps it for the visit. Read access to a single picked file is granted by
Chromium without a request. The permission check for `fileSystem` stays false.

The main process accepts prompts only from registered browser webContents and relays them through
the owning app renderer's `BrowserChannel.event`. `BrowserWebviewModel` associates each prompt with
its internal tab, and `BrowserPromptBars` shows the permission bar for the active tab. Permission and
site-extension trust bars share a warning-tinted attention treatment, warning icon, primary Allow/Trust
action, and a short pulse when first shown or when a new request arrives; the pulse respects
reduced-motion preferences. Allow and Block
send only the opaque request ID and decision back over `BrowserGuestChannel.resolvePermissionRequest` (which invokes `BrowserChannel.resolvePermissionRequest`);
the main process owns the pending callback, and `SitePermissionStore` stores the decision (none for a
file-access prompt).

A prompt lives as long as its document. A committed main-frame document, an error page, a crashed
renderer process or the end of the guest settles it as denied, and main sends `permission-settled` so the renderer removes that
bar (`withdrawPermission`); a same-document navigation keeps it. A request that no tab bar can show
(a popup or an unregistered page) is denied at once, so a bar on screen always has a waiting request.

**Crashed pages.** On `render-process-gone` main leaves full screen, settles permission requests and sends
`guest-crashed`; the tab gets `crashed`, shows a panel with Reload and loses its sound mark. Anything that
asks the page's process goes through `whileAlive` (`main/ipc/page-crash.ts`) or checks `isCrashed()`, and
fails with `PAGE_CRASHED_MESSAGE` instead of waiting for ever; a navigation wait armed on a crashed page follows
the events of the contents. Reload, F5, the address bar and an agent's `navigate` / `reload` recover the page.

The URL bar's site
permissions popover reads, changes, and resets decisions through main-process IPC keyed by the
registered webview. Main verifies that the caller owns that registration and derives the current
origin from the webContents. `SitePermissionStore` persists profile decisions through
`JsonFileStore` and keeps Incognito/Tor decisions in memory. Profile Settings lists, removes, or
clears saved profile decisions; Incognito and Tor decisions do not appear there because they are
memory-only.

### Windows Single Sign-On

The global `browser-windows-sso` setting is opt-in and defaults to off. The renderer sends its
initial value and later changes to the main process over the typed
`Endpoint.setWindowsSsoEnabled` IPC endpoint; main keeps only this boolean policy. The setting
appears in Settings → Browser → Browser Profiles.

When enabled on Windows, the sole `session.webRequest.onBeforeSendHeaders` listener in
`session-request-hooks.ts` may add Windows sign-in proof to `mainFrame` and `subFrame` HTTPS requests
whose normalized origin is exactly `https://login.microsoftonline.com` or
`https://login.live.com`. Eligibility comes from the partition main remembered for the `Session`:
it must be a saved profile whose name has a storage key. Incognito, Tor, app, file-access and
unknown sessions are excluded.
Other requests, origins, and platforms keep the normal pass-through path. The policy does not
discover tenant or sovereign-cloud endpoints.

For an eligible request, `windows-sso.ts` starts a fresh `persephone-snip.exe sso-cookies <uri>`
process through `runNativeHelper` (`src/main/processes/native-helper.ts`) as a quiet call, so nothing about it
is logged. The Rust helper calls Windows' `IProofOfPossessionCookieInfoManager`, emits the cookie
records as JSON on stdout, and emits no diagnostic details. The adapter discards stderr, parses
stdout, and returns no cookies if the helper is missing, fails, or exceeds its 3000 ms deadline.
It maps `x-ms-*` records to individual headers and other records to the existing `Cookie` header.

These values are transient credentials. They stay in the main process, are not cached or sent
over IPC, and the hook removes them from a copy of the request headers before the network log stores
the entry. Keep the SSO composition inside that one listener because
Electron supports only one `onBeforeSendHeaders` listener per session.

### Profile Settings

Profiles are stored in app settings as `BrowserProfile[]` (`{ name, color }`). A separate `browser-default-profile` setting tracks which profile the "Browser" quick-add menu item uses. Colors come from the `TAG_COLORS` palette in `palette-colors.ts`, and the built-in default uses `DEFAULT_BROWSER_COLOR` (cyan `#4DD0E1`).

The page-level title is privacy-projected separately from the active tab title. `browserPageTitle()`
returns the constant `"Browser"` for incognito and Tor pages, so the Persephone tab strip and MCP
page summaries cannot identify the site being viewed. Internal browser-tab labels continue to use
the real `pageTitle`, which preserves the user's ability to distinguish tabs inside the private
session.

### Page Tab Icons

| Mode | Icon |
|------|------|
| Default profile (no name) | GlobeIcon tinted with `DEFAULT_BROWSER_COLOR` or default profile's color |
| Named profile | GlobeIcon tinted with the profile's color |
| Incognito | IncognitoIcon |
| Tor | TorIcon (purple onion, branded colors) |

`resolveBrowserProfile(state)` resolves the selected or default profile and its color, falling back to `DEFAULT_BROWSER_COLOR`. Tor and Incognito icons are selected before profile color is used.

### Incognito Indicator

Incognito pages show an `IncognitoIcon` inside the URL bar's left edge, using the `startButtons` prop on `TextField`.

### Tor Mode

Tor mode routes all webview traffic through the Tor network via a SOCKS5 proxy. Like incognito, Tor partitions are ephemeral (no `persist:` prefix). The Tor process is managed lazily — started on first Tor page open, stopped when the last Tor page closes. Script `app.fetch()` and board `persephone.fetch()` calls can also acquire fetch leases: Tor starts on demand and remains available while a routed response body is consumed, then has a 60-second idle grace period before stopping.

**Architecture:**
- `src/main/network/tor-service.ts` — manages `tor.exe` child process lifecycle, generates minimal torrc, sets the `socks5://` proxy per partition through the shared `session-proxy.ts` helper, and tracks page and fetch leases
- `src/ipc/tor-ipc.ts` — IPC channels for partition lifecycle and status, plus fetch lease acquire/release
- `src/renderer/editors/browser/views/TorStatusOverlay.ts` — native overlay shown during connection with live log, spinner, and reconnect button
- `src/renderer/api/dialogs/TorInfoDialog.ts` — connection info dialog (exit IP, location, Reconnect)
- `activePartitions: Set<string>` and renderer fetch-lease counts act as consumer counters — Tor stops only when all consumers are released and the fetch idle grace period expires

**Tor indicator in URL bar:** A clickable TorIcon with a small status dot (green=connected, red=error, yellow=disconnected). Clicking toggles the `TorStatusOverlay`.

**Session restore:** Tor pages are restored with `torStatus: "disconnected"`, `torOverlayVisible: true`, and an empty tab. User must click "Reconnect" — no auto-connect on restore.

**Main owns the life of a private session** (`src/main/browser/private-session.ts`, Tor and Incognito
alike). `tor:arm`, `tor:start` and `browser-network:apply` open the partition for the calling window;
`tor:stop` / `browser-network:release` end it, and so does that window being destroyed, crashing or
reloading. A page moved to another window is disposed in the source window (with `EditorModel.movedOut` set)
and gets a new partition in the target.
An ended partition is refused by a late arm, start or apply.

The end is announced once, before the session is emptied (`onPrivateSessionEnded`). The download service cancels the
session's running downloads and deletes its unsaved ones (one whose Save dialog is open finishes where the user says;
saved files are never touched), `session-src` handles are dropped, and permission answers are forgotten. Closing a
private page, moving it, or closing its window asks first while downloads are unsaved
(`EditorModel.unsavedSessionData`, `api/pages/session-loss.ts`). The Save dialog of a private download adds nothing to
the recent files of Windows.

**An ended session is emptied, never set direct.** The in-memory `Session` outlives the page, so the
end first keeps its route (Tor re-applies the SOCKS proxy; Incognito revokes its `profile-src` token
and leaves the proxy), then closes connections and clears storage, caches and auth, then releases
what the page held (the Tor daemon stops when idle). No service worker, keepalive `fetch` or
`sendBeacon` of a closed Tor page can later leave from the real address: with the daemon stopped such
a request fails; with another Tor page running it still goes over Tor. The partition stays in
`proxiedPartitions`, so `isTorSession` keeps covering it for the WebRTC and client-certificate
policies. Partition ids are per editor instance and never reused.

**Loopback goes to Tor.** A Tor session uses the bypass rule `<-loopback>`, so a Tor page cannot reach
a service on the user's own machine; Tor refuses such a request.

#### The partition fails closed

An Electron session with no proxy is **DIRECT**, so the absence of a proxy is not a neutral
state — it is an unproxied one. The proxy is therefore applied to the partition *before* the
daemon exists, not once it bootstraps:

1. `BrowserTorModel.armProxy()` invokes `tor:arm`, and it is awaited from
   `BrowserEditor.restore()` — which runs on **every** path that produces a Tor page, session
   restore included, and always before the page is added to the window. That ordering is
   load-bearing: `addPage` mounts the first `<webview>` with its `src` already set, so the guest
   starts fetching immediately, whereas a cold daemon bootstrap takes seconds.
2. `TorService.armPartition()` points the session at a dead proxy (`DEAD_PROXY_RULES`) until Persephone's own Tor
   daemon is ready, so another program on the SOCKS port gets no request. Anything that loads during the bootstrap
   window fails instead of reaching the network.
3. Every Tor session follows the daemon (`repoint`): the SOCKS port while it runs, the dead proxy when it stops or fails
   to start.

**One route state.** `state.route` is `arming`, `ready` or `failed` (with the error). It starts as
`arming`, is written only by `BrowserTorModel` or `BrowserProfileNetworkModel`, and is never
persisted or copied to another window. `ready` means the route is set, not that Tor is connected. The
view mounts a webview only when the route is `ready`, and until then app-drawn content of the page has
a closed route. Main holds a second guard: `will-attach-webview` refuses a browser partition whose
route was never set (`BrowserNetworkService.mayHostGuest`).

`BrowserTorModel.armProxy()` does nothing once the route is `ready`. Three paths reach it:

- **`restore()`** always runs it. A failure sets the route to `failed` and `torStatus` to `error`
  instead of throwing, so a failed arm never drops a page from a session restore.
- **`BrowserEditor.createNew()`** (new pages) tries once more and, if that also fails, **refuses to
  open the page**.
- **Reconnect** (`BrowserTorModel.reconnect`) arms first and starts Tor only when that succeeds. A
  page whose route failed always shows the status overlay with this button.

Arming deliberately does not add the partition to `activePartitions`. That set, via
`isActiveTorPartition()`, answers a different question — "is this a live, *bootstrapped* Tor
session?" — for the `tor-src://` handler and `checkIp`, and an armed partition is not one yet.

Consequently no navigation site consults `torStatus`: the armed proxy and the route state are the
enforcement points, rather than a check duplicated across `navigate`, `addTab`, and the URL bar.

One gap remains by design. A daemon that dies is caught: `SidecarProcess` calls `onUnexpectedExit`
only for an exit that no stop or restart caused, and `TorService` then broadcasts `tor:status`
`"error"`. But a daemon that stays alive while its circuits fail keeps a green dot: detecting that
needs active probing. It is a status-honesty gap, not a leak — such requests already fail closed.

#### The proxy covers the webview, not the renderer

The proxy — Tor's, or a proxied profile's (see [Profile network](#profile-network)) — is attached
to the **page's session partition**, so it covers only what the `<webview>` loads. Renderer-side
code runs in the app window's own session (`nopersist`), which is unproxied. Any feature that
fetches a remote URL from the renderer on behalf of a routed page therefore bypasses the route
unless it is routed deliberately. `BrowserProfileNetworkModel.imageRoute` is the one place that
answers "how does app-drawn content of this page reach the network": a Tor route, a profile route,
`null` for a direct page, or a closed route (nothing loads) while the page's route is not ready.

The consequences handled explicitly:

- **Link-editor images.** The page's blank tab renders the bookmarks `LinkEditor`, whose tile and
  tooltip images are plain `<img>` tags in the app renderer. `LinkEditor.imageProxySource` (wired by
  `BrowserTabsModel.configureBookmarks`) returns the page's `ImageRoute`, and `resolveRoutedSrc()`
  (`src/renderer/editors/link-editor/routed-src.ts`) rewrites remote `src` values to
  `tor-src://<partition>/?u=<encoded url>` or `profile-src://<token>/?u=<encoded url>`. Local
  schemes (`data:`, `blob:`, `file:`, `app-asset:`) pass through untouched, and while a Tor circuit
  is not connected the image is not rendered at all rather than fetched direct.
- **Page-reported images are web images only.** The favicon href and clicked-thumbnail URLs come
  from the page, and the host window (a `file:` origin) would load a `file:` or UNC URL itself —
  `file://host/…` opens an SMB connection from the real address, outside any route. `isWebImageUrl()`
  (`src/shared/browser-navigation-policy.ts`, beside the page-navigation rules) admits only `http(s)`
  and `data:image/`; `BrowserTabsModel.onFavicon`, `BrowserBookmarksModel.trackClickedImages` and
  `BrowserProfileNetworkModel.routeSrc`/`routedFetchUrl` drop everything else (the last also covers a
  favicon restored from older state). `resolveRoutedSrc`'s local-scheme pass-through stays for
  user-owned Link-editor images. Markdown fetched from the web follows the same rule
  (`rehypeMarkdownOverrides`: a web document's `img` src is resolved against its URL and dropped
  unless it is a web image); local documents keep local and UNC images.
- **Tab-strip favicons.** `BrowserTabsPanel` draws each tab's favicon with an `<img>` in the app
  renderer, so it resolves the URL through the same route (`routeSrc`).
- **Favicon persistence.** Favicons are normally written to the app data folder.
  `LinkEditor.isPrivatePage` (true for a route marked `private` — Tor, and a proxied Incognito page)
  gates the `requestFaviconSave` call sites, and `BrowserEditorView`/`BrowserBookmarksModel` skip the
  save for Tor and incognito. The marker set behind `requestFaviconSave` is module-level and shared
  by every browser page, so a marker armed from a private page would otherwise be honoured later by
  another one. A proxied profile is persistent, so it does save favicons, but downloads them with
  renderer `fetch()` through its `profile-src://` route (`routedFetchUrl`) instead of Node `https`.
  A direct page's download uses Node `http(s)` from the host renderer, so `favicon-cache.ts` checks
  every hop (one redirect): `http(s)` only, and a target resolving to a private, loopback or
  link-local address is refused unless it is the page's own host — a page cannot aim the host at the
  LAN, while `localhost` and intranet pages keep their favicons. The connection is pinned to the
  checked addresses (`pinnedLookup` from `src/shared/board-network-guard.ts`).
- **Opening a resource out of the page.** "Open Image in New Tab" asks main for a one-URL
  `session-src` handle (`browser-network:session-source`) and opens the image through it; the image
  editor then shows the bytes, not the URL. A routed page whose route is down opens nothing.
  Board-claimed downloads get a board-bound `session-src` handle for proxied persistent sessions as
  they do for Tor and incognito ones. The handle carries the board's granted network policy, and
  main validates permission and pins resolved addresses on every redirect hop.
- **Resources list.** "Show Resources" opens a standalone Link page that outlives the browser page,
  so on a routed page it is opened without image thumbnails.
- **Pages derived from this one.** They carry the route and follow it: see
  [Private and routed pages](pages-architecture.md#private-and-routed-pages).
- **WebRTC.** An `app.on("web-contents-created")` hook in `browser-network-service.ts` sets
  `disable_non_proxied_udp` on every webContents whose session is a Tor or proxied one — webview
  guests and the page's popup windows (a `BrowserWindow` on the same session) alike — before its
  first navigation, which works because the proxy is applied before the page mounts. The session,
  not the contents type, decides.
- **TLS client certificates.** Electron sends the first matching certificate when nobody answers
  `select-client-certificate`. `src/main/network/client-certificate-policy.ts` answers with no certificate
  for Tor, proxied and any in-memory session other than the app window's (Incognito, Tor, their
  popups); persistent direct sessions keep Electron's choice, which certificate sign-in relies on
  (an origin-named picker is a recorded follow-up, US-2142).

The route resolver lives in `link-editor/`, not `browser/`, to keep the dependency arrow one-way —
`browser` already imports `link-editor`.

#### Name lookups (DNS prefetch)

A session proxy covers requests, not DNS prefetch: a prefetched name is resolved with the computer's own resolver.
Prefetch is off in two layers. `disableDnsPrefetch()` (`src/main/app/main-setup.ts`) sets the Blink default for every
renderer. A page can turn it on again with a `meta` tag, so `src/preload-dns-opt-out.ts`, registered by `sessionFor()`
once per browser session, opts each document out first, which is final for that document.

The preload does not reach `about:blank` or `document.write` frames that a script makes, or iframes inside a popup
window. There a page that turns prefetch on can still resolve the name of a link under the pointer.

#### `tor-src://` scheme

`src/main/network/tor-src-protocol.ts` configures the handler from `src/main/network/routed-fetch-protocol.ts` on
the app window's session. The shared handler fetches an arbitrary `http(s)` URL through the
resolved Tor partition's session, so the SOCKS proxy applies. Three guards
are load-bearing and required together:

1. The host must match the `browser-tor-<uuid>` partition shape.
2. `TorService.isActiveTorPartition()` must confirm a live, bootstrapped Tor session — the scheme is
   inert whenever no Tor page is running.
3. The target must be `http:` or `https:`.

The shared handler owns URL parsing, HTTP(S)-target validation, fetch error formatting, and response
forwarding; the Tor module owns partition-shape and live-session checks. The target URL travels in a
`?u=` query parameter rather than a path segment: Chromium canonicalizes
`standard: true` scheme paths and can rewrite percent-escapes, corrupting a target that carries
escapes of its own. Responses are returned with `Cache-Control: no-store`, and the scheme is
registered **without** `corsEnabled` — enabling CORS would turn it into "any document in the app
session can read arbitrary cross-origin content through Tor".

#### Connection info dialog

A `QuestionIcon` toolbar button, rendered only for Tor pages, opens `TorInfoDialog`. (The same
dialog in proxy mode, opened from a proxied page's "Proxy" chip, shows the egress IP and location
only.) It reports the
exit IP, an approximate location, and whether `check.torproject.org` confirms the request arrived
over Tor. Lookups run in main (`TorService.checkIp`) via `session.fromPartition(partition).fetch()` —
a renderer-side fetch would go out unproxied and hand the checker the user's real IP. The exit-IP call
and the geo providers carry separate timeouts, and a failing geo provider still leaves the IP visible.

**Reconnect** restarts `tor.exe` (`TorService.restart`) rather than signalling `NEWNYM` over a control
port; that keeps `torrc` untouched and adds no loopback control surface. `SidecarProcess.restart`
makes it safe:

- It waits for the old process to exit before it spawns the new one. Tor holds a `lock` file inside its
  `DataDirectory`, and a replacement that races the exit fails to start.
- The pending attempt is registered before the first wait, so two Reconnects share one restart.
- The old process's late `close` event is ignored, so it cannot mark the new process as gone.

If every Tor page closed while the restart ran, `TorService` stops the new daemon.

Because the daemon is shared, a restart affects every open Tor page. Their `torStatus` lives in
renderer state that main cannot see, so `TorService` broadcasts `tor:status` and each Tor page's
`torStatusListener` follows it — otherwise the other pages would keep showing a green dot while Tor
is down. A new circuit may legitimately reuse the same exit node, so the dialog reports an unchanged
IP as such instead of implying the reconnect failed.

### Profile network

Each browser profile, the built-in Default profile, and Incognito can use a SOCKS5 or HTTP proxy
instead of a direct connection: `BrowserProfile.network`, `browser-default-network`, and
`browser-incognito-network` hold a `BrowserNetwork` (`{ kind: "direct" }` or
`{ kind: "proxy", protocol, host, port }`), with no credentials.

At the Chromium level a proxied page is the same as a Tor page: its session gets exactly one proxy
through `applySessionProxy` (`src/main/network/session-proxy.ts`) — `mode: "fixed_servers"`, empty bypass
rules (Tor passes `<-loopback>` instead), no `direct://` fallback, then `closeAllConnections()` — so an unreachable proxy fails with
`ERR_PROXY_CONNECTION_FAILED` / `ERR_SOCKS_CONNECTION_FAILED` rather than browsing direct. Chromium's
implicit loopback/link-local bypass is kept: routing `localhost` into a remote proxy would only
break local development. With SOCKS5, host names are resolved by the proxy.

The difference is lifetime. A profile partition (`persist:browser-<name>`) is shared by every page
of the profile in every window for the whole run, and Electron does not persist `setProxy`, so it
must be applied again before the first page of each run mounts. An Incognito page has its own
in-memory partition, released when the page closes.

- **Apply before mount.** `BrowserProfileNetworkModel.armProxy()` invokes `browser-network:apply`
  from `BrowserEditor.restore()` — the same ordering Tor relies on. `BrowserNetworkService.apply` is
  idempotent per partition: an unchanged network joins the pending or finished apply, so the Nth
  page of a profile neither resets its connections nor mounts before the first apply settles.
- **Fail closed.** If main cannot apply the proxy (a hand-edited invalid host), it puts the session
  on a dead proxy, so popups and service workers of the profile send nothing either, and the page's
  `state.route` is `failed`: `showBrowserPage` refuses a new page, and an existing or restored page
  keeps its tabs but mounts **no webview** — `BrowserEditorView` shows `ProfileNetworkErrorView` with
  Retry. Fixing the setting re-applies it. Main runs one network change of a partition at a time, so
  the newest setting wins. A live page follows its setting, also back to direct; only ended sessions
  and Tor sessions are never set direct.
- **Follow edits.** The model subscribes to the three settings and re-applies on change; main
  closes connections, re-issues the `profile-src` token, and re-applies the guest WebRTC policy to
  existing guests. Documents already loaded keep their route until reloaded, so a notice says so.
- **`profile-src://`.** The `tor-src` counterpart for proxied sessions, configured by
  `browser-network-service.ts` with the shared routed-fetch handler. Its host is an opaque token main issues per proxied partition (a partition name such as
  `persist:browser-My Profile` is not a valid URL host); an unknown or revoked token is refused, and
  only `http(s)` targets are fetched. Unlike `tor-src`, it is `corsEnabled` so the favicon cache can
  read the bytes. That is safe here because the host is an unguessable random token that only the
  browser page's own renderer code holds (never a board frame), whereas a `tor-src` host is a
  guessable partition name.
- **Incognito release.** Disposing an Incognito page calls `browser-network:release`, so main
  forgets its partition and token.

A proxied page shows a "Proxy" chip in the URL bar (`url-proxy-indicator`) that opens the
connection dialog in proxy mode (`browser-network:check-ip`, through the page's session).

#### A missing profile

A profile name that is not in the settings list has no route (`resolveProfileNetwork` returns `undefined`): a new,
restored, moved or linked page of it mounts no webview and says that the profile does not exist, and only Retry resumes
it. When the settings file exists and cannot be read, no page has a route, the default profile and Incognito included.

### Clear Profile Data

The renderer can clear all browsing data for a partition via `ipcRenderer.invoke(BrowserChannel.clearProfileData, partition)`. The main process handler calls `session.fromPartition(partition).clearStorageData()` + `clearCache()`. This is used in two places:
- "Clear data" button on each profile row in Settings
- Profile deletion (confirmation dialog). The data is emptied first, so a failure keeps the profile; then the entry is
  removed, which stops the profile's open pages in every window, and main retires the partition and empties it again
  once those pages are gone. Data shared with another profile's folder is kept

### Automatic Cache Cleanup on Page Close

When a browser page is closed (disposed), its HTTP cache, V8 code cache, shared dictionary cache,
service worker caches, CacheStorage, and GPU shader cache are automatically cleared via
`BrowserChannel.clearCache`. The clear is scoped to page caches; cookies, localStorage, IndexedDB,
File System, and sessionStorage are preserved so users stay logged in.

The `clearCache` IPC handler runs four operations in parallel:
- `session.clearCache()` — HTTP disk cache (scripts, images, stylesheets)
- `session.clearCodeCaches({})` — V8 compiled bytecode cache
- `session.clearSharedDictionaryCache()` — shared compression dictionaries
- `session.clearStorageData({ storages: ["serviceworkers", "cachestorage", "shadercache"] })` — service worker scripts, CacheStorage, and GPU shader cache

Skipped for incognito and Tor pages since they use non-persistent partitions (no `persist:` prefix = memory-only).

**Disposal lifecycle:** `page.dispose()` is called from the `onClose` callback in `PagesModel.ts`, which fires when the user closes a tab, and by `PageTransfer` for a page that moved to another window. For a moved page `BrowserEditor` has `movedOut` set and keeps the profile caches, which the page in the target window uses.

## Link Integration

External links clicked in Monaco or Markdown editors are routed through an IPC event (`eOpenUrl`) from the main process to the renderer. The renderer checks the `link-open-behavior` app setting:

- `"default-browser"` (default): Opens the URL via `shell.openExternal()`
- `"internal-browser"`: Opens the URL in the nearest browser tab via `openUrlInBrowserTab()`

### Link Routing Flow

```
Main Process                    IPC                    Renderer
─────────────               ──────────         ─────────────────────
will-navigate (http url)   →  eOpenUrl(url)  →  Check appSettings
setWindowOpenHandler(url)  →  eOpenUrl(url)  →    → "default-browser": shell.openExternal(url)
                                                  → "internal-browser": openUrlInBrowserTab(url)
```

### Smart Browser Tab Search (`openUrlInBrowserTab`)

Located in `src/renderer/editors/browser/browser-pages.ts` (reached through a thin dynamic-import delegate on `PagesLifecycleModel`, so the browser chunk stays out of startup). Resolves to the id of the browser page the URL was opened in (`undefined` only when no page could be opened, e.g. Tor misconfiguration) — `pages.openUrlInBrowserTab` returns the page id so agents can target it explicitly instead of relying on the active-page default. Two search strategies depending on the source:

**Internal links** (Monaco, Markdown — `link-open-behavior: "internal-browser"`):
1. Search pages to the **right** of the active page for a matching browser tab
2. If not found, search pages to the **left**
3. If still not found: create a new Browser page (using the default profile) as the last tab

**External links** (IPC from main process via `eOpenExternalUrl`, e.g. default browser registration):
1. **Prefer the active page** if it's already a matching browser tab
2. If not, search **all pages** (left to right) for a matching browser tab
3. If still not found: create a new Browser page (using the default profile) as the last tab

For existing browser tabs: if the tab has only one empty (`about:blank`) internal tab, `navigate(url)` reuses it; otherwise `addTab(url)` creates a new internal tab.

**Matching criteria:** A browser page matches only if it is **not** incognito and **not** Tor. Incognito and Tor pages are always skipped — a normal URL is never opened in a private session automatically. When `options.incognito` is explicitly `true`, only incognito pages match (Tor pages are still excluded).

Pages transiently owned by a board's Run action are excluded from both internal- and external-link
searches. They are opened through the board page lifecycle using
`persephone.openRawLink(url, { editor: "browser-view", reuseKey })`, which scopes reuse to the
board root and key. Reopening the same URL hard-reloads the active Browser tab so regenerated local
HTML is picked up; changing the URL navigates the owned page instead. URL identity is case
sensitive for web paths and queries, while scheme and host are normalized for comparison (and file
URL paths are case folded).

### Markdown Link Context Menu

Right-clicking a link in Markdown Preview shows additional items for external URLs (http/https) via the shared `appendLinkOpenMenuItems()` helper:
- "Open in Default Browser" — `shell.openExternal(href)`
- "Open in Internal Browser" — `openUrlInBrowserTab(href)`
- Per-profile items — `openUrlInBrowserTab(href, { profileName })` for each configured browser profile
- "Open in Incognito" — `openUrlInBrowserTab(href, { incognito: true })`

### Exceptions

- **About card links** (repository, issue reporting, and downloads) continue to use the OS default browser or the update flow as appropriate. The About guide browser handles application-guide links in-pane; its **Open in tab** action uses the `persephone-guide://` content pipeline.
- **HTML Preview** blocks all link navigation (unchanged)
- **Browser Editor** has its own link handling (new internal tabs, context menu) — not affected
- **Local markdown links in Markdown Preview** are intercepted in the renderer and navigate the **current page** in place (with a per-page Back history) — they never reach the main-process `will-navigate` → new-tab path above. Only non-markdown and external links from the Markdown view use the routing described here. See [Pages Architecture → Markdown in-page navigation](pages-architecture.md#markdown-in-page-navigation).

## Bookmarks

Each browser profile can be associated with a `.link.json` bookmarks file. A configured file is preloaded silently after the browser page is created; encrypted files defer initialization until the first user action (star button or "Open Links"). The loaded resource is reused for the lifetime of the browser page.

### Architecture

```
BrowserEditor
    └─ BrowserBookmarksModel
        └─ BrowserBookmarks
            ├─ TextFileModel — file I/O, encryption, source watch
            └─ LinkEditor   — parsed link data, categories, tags, filters
```

`BrowserBookmarksModel` owns the bookmark resource, delayed preload timer, interactive initialization,
UI actions, and disposal. `BrowserBookmarks` wraps the file and structured-data models. `TextFileModel`
handles reading/writing the `.link.json` file (including encryption/decryption), while `LinkEditor`
provides the structured data layer. Every mutation flows through `LinkEditor.onDataChanged()` to
`TextFileModel.changeContent()`; `BrowserBookmarks` saves it after a short debounce with `saveFile(false, "notify")`, so a refused save shows a toast instead of a dialog, and flushes a pending save on dispose.

### Initialization Flow

Bookmarks load through two paths:

**Eager preload (silent):** `BrowserBookmarksModel` schedules `preloadBookmarks()` after a 300ms delay.
It resolves the file through `resolveBrowserProfile(state)` and calls
`BrowserBookmarks.init({ silent: true })`, which skips the password dialog for encrypted files. If
successful, bookmarks appear immediately on blank tabs and begin tracking the active URL, so the URL-bar
star reflects whether that page is bookmarked. If encrypted, bookmarks remain unloaded until the user
triggers initialization.

**Manual trigger (interactive):** User clicks the star or "Open Links"; `BrowserBookmarksModel` checks
its resource and the resolved bookmark-file path. If no path exists, it shows the "Associate Bookmarks
File" dialog. It then creates `BrowserBookmarks(filePath)` and initializes it with a password dialog
when needed. `resolveBrowserProfile(state).setBookmarksFile(path)` persists the selected path to the
same setting or profile that supplied it.

After initialization, `BrowserBookmarksModel` configures two callbacks on `linkModel`:
- `onLinkOpen` modifies the link event data before it enters the `openRawLink` pipeline: sets
  `target: "browser"` and `metadata.browserPageId` to the owning browser page. The HTTP resolver's
  browser branch then routes the URL to that page (navigating a blank active tab or adding a new tab).
- `onGetLinkMenuItems` returns an "Open in New Tab" menu item that calls `BrowserEditor.addTab(url)`.
  These items are prepended to the link context menu (before "Edit").

### Three Entry Points

- **Blank page overlay** — when a tab shows `about:blank` and bookmarks are loaded (not encrypted), the `BlankPageLinksView` renders the Link Editor over the empty webview. Has its own toolbar (with breadcrumb, view mode, search). Disappears when user navigates to a URL.
- **Star button (☆)** in the URL bar — quick bookmark add/edit. Empty star when URL not bookmarked, filled star when bookmarked. Opens Edit Link Dialog with URL/title prefilled and discovered images. Everything the handler does before the dialog is async (bookmark-file setup, favicon caching, the page image probe), so it is guarded by a `starClickBusy` flag: without it, a user clicking again because nothing has appeared yet gets one dialog per click, all opening together once the awaits settle.
- **"Open Links" button** on the toolbar — opens the `BookmarksDrawerView`, a right-anchored overlay with the full Link Editor. Link clicks navigate to the URL (in current tab if `about:blank`, otherwise new internal tab) and close the drawer.

### Image Discovery

Images for bookmarks are collected from multiple sources:

1. **Meta tags** — `og:image`, `twitter:image`, `meta[name="thumbnail"]` extracted via `executeJavaScript` on the webview, bounded by `IMAGE_DISCOVERY_TIMEOUT` (1 s) — see [Bounding page probes](#bounding-page-probes)
2. **Click tracking** — the preload script captures all `<img>` URLs inside clicked `<a>` elements and sends them via `ipcRenderer.sendToHost("clicked-images", urls)`
3. **Per-tab image tracking** — `trackedImagesRef` stores discovered images per internal tab with navigation levels (level 0 = current page, level 1 = previous page, level 2 = two pages back; levels > 2 are dropped)
4. **Context menu** — "Use Image for Bookmark" pushes an image URL to level 0; "Add to Bookmarks" captures href, imgSrc, and title from the right-clicked element

All discovered images are merged (deduplicated) and passed to the Edit Link Dialog.

Only source 1 reads the live page, and it is the one that can be slow. The URL, title and favicon the dialog needs all come from the browser's own tab state, so a page that cannot answer costs image *suggestions* and nothing else.

### BookmarksDrawer

A right-anchored native overlay that renders the Link Editor with Categories/Tags panel on the right. Key behaviors:

- Initial width = 60% of browser page, max 90%, resizable via Splitter
- Width persisted in component state
- The parent builds drawer props at use time. The drawer may recover a zero initial width during
  `mount()` by writing the measured width back to browser state, so a post-mount update must read
  the current state rather than reuse a pre-mount props snapshot.
- Closes on Escape, backdrop click, or link click navigation

### Embedded Link Editor Composition

The browser embeds native Link Editor views for toolbar, body, secondary views, and footer content.
To support multiple simultaneous instances (blank page overlay + BookmarksDrawer), each native
composition owns its own DOM hosts while the shared `TextFileModel` remains the data source.

### Encrypted Bookmarks

If the `.link.json` file is encrypted, `BrowserBookmarks.init()` detects this via `isEncrypted(content)` and calls `showPasswordDialog({ mode: "decrypt" })`. This is the same async password dialog used by the text editor's encryption feature. If the user cancels, `init()` returns `false` and the bookmarks are not loaded. The `silent: true` option skips the dialog entirely (used by eager preload).

## Keyboard Shortcuts

Browser hotkeys (F5, F12, Alt+Left/Right, etc.) must work regardless of where focus is — inside the webview, on the toolbar, or elsewhere. Browser-owned handling uses three layers; F12 also has an application-wide fallback for windows without an active browser page:

### Layer 1: Main Process (`before-input-event`)

When focus is inside a `<webview>`, keyboard events are consumed by the guest page and never reach the renderer's DOM. `BrowserGuest` intercepts these via `webContents.on("before-input-event")`, handling F5, Ctrl+R, F12, zoom and Alt+Left/Right directly on the webContents (`main/app-shortcuts.ts` says which chords). Escape is intercepted there only while that webview is in HTML fullscreen; otherwise it reaches the guest page and the preload handles it after the page has had a chance to claim it.

### Layer 2: Global Key Event Bus (`globalKeyDown` Subscription)

When focus is on any renderer element (toolbar, URL bar, tab panel, or no specific focus), the browser editor subscribes to a global keyboard event bus. `MainPageView` broadcasts all `keydown` events via `globalKeyDown.send(e)` (defined in `events.ts`). `BrowserEditor` subscribes in its constructor and handles browser hotkeys only when it's the active page. This keeps browser-specific logic out of the shell composition view.

### Layer 3: Browser shortcut table (`BrowserEditor`)

The browser shortcut table handles `Ctrl+L` (focus URL bar) and `Ctrl+F` (find in page) — shortcuts specific to the browser UI that don't need global reach. This layer covers focus on Persephone's own chrome; `Ctrl+F` with focus *inside* the page is decided by the guest preload instead (see below).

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
| `Ctrl+F` | Find in page | Root div (host focus) + guest preload (page focus) |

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
decision lives in `src/preload-webview.ts`. The choice cannot be made synchronously: the preload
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

### Reload and the `beforeunload` guard

A guest page with a `beforeunload` handler (e.g. an unsaved-changes guard) tries to cancel any reload/navigation. Electron's default for the resulting `will-prevent-unload` event is to **silently cancel the unload** — no prompt, no reload — which makes Reload/F5 appear dead. `BrowserUnloadGuard` (`src/main/browser/unload-guard.ts`, one per tab guest) owns the confirm:

- **Soft reload, back/forward, a typed URL or a link** → a native confirm ("You have unsaved changes. Leave the page and discard them?"); **Leave** repeats the cancelled navigation, **Cancel** keeps the page.
- **Hard reload** (`Ctrl+F5` / `Ctrl+Shift+R`) → bypasses the prompt and force-reloads.

Electron needs the answer synchronously, and a synchronous message box would freeze the whole main
process (every window, IPC and MCP) while it is up. So the guard keeps the page (no `preventDefault`),
shows an **async** `dialog.showMessageBox` (inside `withNativeDialog`, so agents see it as an open
native dialog) and, on **Leave**, arms the bypass and replays the navigation. Only one box per tab is
open at a time; further attempts while it is up stay silently. The navigation to replay is the
**intent** recorded just before it (used only if ≤ 3 s old): `will-navigate` (the URL, so a POST form
replays as a GET of its URL), the guest's own F5/Ctrl+R/Alt+←/→, and the host's load/back/forward/reload,
which the renderer reports through `BrowserChannel.navigationIntent`
(`BrowserGuestChannel.noteNavigation`, called from `BrowserWebviewModel.load/goBack/goForward/reload`
and the page context menu) → `browserPageGuardService.noteNavigationIntent`. With no intent (for
example the page's own `location.reload()`), **Leave** arms the bypass for 10 s so the user's next
attempt leaves without asking. Agent-driven navigations (a pending renderer request) are never asked
about.

The bypass is a short-lived window in the guard (`armBypass()`), armed by a hard reload or a **Leave**,
consumed by the next `will-prevent-unload`, and cleared on `did-stop-loading` so it can never leak to a
later reload. Because it lives in the main process, both keyboard layers must arm it there:

- **Layer 1** (`before-input-event`, focus inside the page) arms the guest's bypass and calls `reloadIgnoringCache()` directly.
- **Layer 2** (`globalKeyDown`, focus on browser chrome) calls `BrowserWebviewModel.hardReload()`, which sends the `BrowserChannel.hardReload` IPC (key `${tabId}/${internalTabId}`); the main handler arms the bypass and reloads — mirroring Layer 1 so both paths have identical semantics. (Soft reload stays renderer-side via `reloadOrStop()` → `<webview>.reload()`, which reports a reload intent and still triggers the confirm.)

**Popup windows.** Electron silently cancels the close of a popup whose page has a `beforeunload`
handler. `guardPopupUnload` (same module) asks with the same box when the user closes the window, once
per popup: every later close by the user destroys the window. `window.close()`, navigations and reloads
raise no question, and an agent's `closePopup()` shows no box.

### JavaScript dialogs

Electron answers a page's `alert()`/`confirm()`/`prompt()` in its own JavaScript, through the
WebContents' internal `-run-dialog` event (where `disableDialogs`/`safeDialogs` are read). In a
`<webview>` guest the page does not wait for the answer, so a loop of `alert()` raised one native box
per call. `guardPageDialogs()` (`src/main/browser/page-dialog-guard.ts`), installed by
`guardBrowserGuestAtCreation` and `guardPopupWindow`, replaces Electron's listener for browser pages
and popups: **one native box at a time per page** (a dialog while one is open is answered "cancel" at
once, with no box), titled with the requesting frame's origin, message cut to 2,000 characters; from
the second box a "Prevent this page from creating additional dialogs" checkbox silences that origin for
the page's lifetime; `prompt()` stays unsupported; Electron's `-cancel-dialogs` (navigation, close)
closes the open box. A dialog that browser automation answers gets no box and no answer from the
guard: when `automationAnswersPageDialog(contents)` (`cdp-service.ts` → `automationAnswersDialog` in
`cdp/cdp-page-events.ts`) reports that the page's events are observed and an agent call is running or
ended under 2 s ago, the automation dialog policy (`accept`/`dismiss`, or the agent's `handleDialog`
under `manual`) answers it over CDP; it neither takes the one-box slot nor counts toward the checkbox.
Outside that window the dialog is the user's and gets the box. The guard installs itself only when Electron registered that internal listener;
otherwise Electron's handler stays, with `safeDialogs` set on browser webviews by
`applyPageDialogPreferences()` in `will-attach-webview` as the fallback. Re-check this on each Electron
upgrade.

A dialog record (`cdp/cdp-page-events.ts`) leaves `pending` when automation's answer succeeds, on
`Page.javascriptDialogClosed` (the user's answer; the newest pending record of the same frame), when
its frame navigates or is detached, when the CDP session of a board frame ends or is replaced, when the
renderer process is gone, and when Chromium reports `No dialog is showing`. The first close wins. Chromium's order: one dialog is Opening, Closed; a second
one from a cross-site frame while the first box is open is Opening 1, Opening 2, Closed 2, Closed 1.
A waiting page is not cancelled by a reload (the box stays until answered); a navigation that commits
in another process sends `Page.frameNavigated` and no Closed event.

### Download limits

`download-service.ts` applies three rules to browser downloads:

- **Automatic downloads** — `DownloadRequestLimiter` (`src/main/browser/download-request-limiter.ts`)
  lets a tab or popup window start one download on its own per origin; each further one needs a fresh
  user gesture in that page (consumed). The allowance renews when the page commits a navigation that
  Persephone started (address bar, reload, back/forward, agent) or that followed a gesture, so a page
  cannot renew it by reloading or navigating itself. A page with no gesture source yet has only the
  free download. A blocked download is cancelled before any claim or Save dialog, and the first one of
  a document shows a warning notification (`main.downloadsBlocked`, through the generic `eBoardNotify`
  route).
- **One Save dialog at a time per page** — `SavePathQueue` (`src/main/downloads/download-path-queue.ts`) runs a
  page's Save dialogs one after another, keyed by the initiating `webContents`; a page with 3 downloads
  already queued (the open dialog included) loses further ones.
- **Temp-file cap** — a download still waiting for its path pauses once its temp `.part` file reaches
  32 MB and resumes when the path is chosen; Cancel removes it as before.

### Saving a finished download

`src/shared/node/durable-file.ts` owns replacing a file: `moveFileOver` renames
the temp file over the target, and across volumes copies to a flushed sibling first, so the old file
stays whole until the new one is in place. A save that fails leaves the entry `failed` with
`canSaveAgain`, and the temp file is held for **Save again** (`downloads.saveAgain`). Only that row's
Dismiss (`discardDownload`) deletes it; Clear skips it. The held file lasts while the app runs: it is
not persisted, and the next start's temp cleanup removes it. A private download ends with its private session (see
"Main owns the life of a private session").

## Scripting Facade

Scripts access browser pages via `page.editor`, which returns a `BrowserEditorFacade`. Like all editor facades, this wraps the underlying `EditorModel` subclass (`BrowserEditor`) directly; the editor then composes focused sub-models — there is no separate view-model layer.

```javascript
const browser = page.editor;
browser.navigate("https://example.com");
await browser.waitForNavigation();
const snapshot = await browser.snapshot();  // accessibility tree (YAML)
await browser.click("#submit-btn");
await browser.type("#input", "text");
const tabs = browser.tabs;                  // list of internal tabs
```

**Interface:** [`IBrowserEditor`](../../src/renderer/api/types/browser-editor.d.ts) — navigation, query (getText, getValue, exists), interaction (click, type, select, check), wait methods, tab management, CDP access, accessibility snapshot
**Implementation:** [`BrowserEditorFacade`](../../src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts)

### Browser test powers

Every browser-only facade and sub-facade member declares a tier once on its descriptor row
(`scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`): `"open"` (open to the user's own scripts; an agent caller is held to page access), `"page"`
(agent page access) or `"test"` (test power). The member calls `requireTier(name)`, which asks `model.agentGate`
(`BrowserAgentGate`); no member spells the check itself. Everything that changes future documents is test tier:
`route`, `unroute`, `unrouteAll`, `addInitScript`, `removeInitScript`, `clearInitScripts`, the whole clock node, storage-state
capture/apply, the clipboard recorder and `waitForDownload`; `storage.set` and `storage.clear` stay page tier because they
act only on the current document. A test-tier member re-checks its tier after its awaited `ensureReady`, so a call that
loses power mid-flight does not register on a released page. A page-tier refusal throws the coded `private-page` error;
the test-power refusal (`BROWSER_TEST_POWER_REFUSAL`) stays an uncoded plain error. `PageWrapper` keeps calling
`agent-access.ts` directly (it loads at startup and must not pull the browser chunk). `BrowserTestPowerAdoption`
tracks ephemeral pages adopted by the web-app test runner; `agentMayUseBrowserTestPower` in
`agent-access.ts` permits a page opened by the agent or adopted with `ctx.usePage()` in the current
run. Adoption is removed at cleanup and is not persisted. Existing private-page restrictions still
apply. Adopting a page the user opened needs consent: `adoptForTestRun(runId?)` asks the main process
(`AppApi.getTestAdoptionPolicy`: no consent in a test instance or a runner-created window, see
`src/main/test-mode/runner-windows.ts`), then opens a confirmation dialog once per `(runId, pageId)`
(`BrowserTestAdoptionConsent`, last 8 runs kept) and answers `"waiting-for-user"` until the user decides;
the runner (`usePage` in `src/test-host/browser-helpers.ts`) polls until `"adopted"` or a 120 s timeout.

`addInitScript()` stores source per browser tab through the CDP init-script owner and runs it on
future documents before page-authored scripts. It covers the main frame and same-process child frames;
OOPIFs are outside this registration. Storage-state capture reads cookies (including HttpOnly cookies)
and current-origin local/session storage; applying it sets profile cookies and seeds Web Storage with
a temporary init script. Because state contains sign-in material, the test host's
shared classifier in `src/shared/ai-vision-call-policy.ts` (used by the test host and the MCP request log)
classifies storage state, storage writes, init source, apply arguments, and clipboard members before
writing logs, reports, or failure bundles. Storage helpers are facaded separately by
`BrowserStorageFacade` (script side, `scripting/api-wrapper/browser/`).

`BrowserTestRun` (`model.testRun`) opens when a page is adopted, or when the runner seeds storage state on a page the
agent opened, and records only while open: init-script ids (`BrowserInitScripts`, including the storage-seeding script),
route ids, and the clock and clipboard recorder (`PageInitFeature`, which installs in the current document, registers for
future documents, removes, and drops a tab's entry when the tab closes). `release()` removes exactly what was recorded,
releases held automation input and always drops the adoption last, then returns a structured result of counts and fixed
error texts (`shared/browser-test-run-release.ts`). Items that existed before the run are never touched. The runner calls
`releaseFromTestRun()` once; it probes the hidden `testRunStatus` member first and falls back to the older multi-step
cleanup only when the app does not know it. The run grants no power: `testPowerAdopted` is written only through
`BrowserTestPowerAdoption`.

Request routes use declarative actions through the existing browser IPC and CDP target lifecycle.
`cdp-request-routes.ts` owns page-scoped `Fetch` interception; the latest matching route wins. Fulfilled
and aborted requests bypass `session.webRequest`, so `recordRoutedRequest()` records their metadata
for network inspection. Delay-only routes continue the request and remain logged by the session.
Routes are removed when explicitly cleared, or at test cleanup (only the routes the run added).
Interception ends with `Fetch.enable` and an empty pattern list, never `Fetch.disable`: disabling can
leave a paused or parallel request without an answer for ever, and a mocked request must not reach the server.

`waitForDownload()` arms capture only for a test-power page. The main process writes captured bytes
under its temporary capture root; the test host verifies confinement before copying them into the
run output folder and attaching the result. Completion metadata includes the suggested filename,
size, MIME type and source URL. The test host redacts credentials, query values and fragments from
the URL before returning or reporting it; direct facade calls retain Electron's original URL. This
path skips the Save dialog and does not add captures to normal browser download history. Clipboard
access is page-scoped: once armed, `page-clipboard-recorder.ts`
isolates the page from the OS clipboard. Trusted `copy`/`cut`/`paste` events (keyboard, context menu,
Electron menu) are cancelled in the capture phase and replayed as untrusted events against a private
`DataTransfer` (a cancelled clipboard event with no data leaves the OS clipboard untouched); keyboard
paste is replayed from `keydown`, and `navigator.clipboard` read/write methods are replaced. Paste
delivers the staged text, else the page's own last copy. The host never reads the OS clipboard.

Trusted input to an owned pop-up window awaits `BrowserTargetModel.focusWebview()`: the main side
(`BrowserPopupRegistry.focus()`) raises the window and, when it was not already focused, waits for
its next frame (bounded) because Chromium drops mouse input routed to a window that has not drawn. `BrowserPageClock` (script side `BrowserClockFacade`) installs a page timer script at document start,
with time advancing in real time and `fastForward()` applying an explicit jump.

The facade has an optional page-authored `.app` child. After `did-stop-loading` for a real document,
`BrowserPageRemote` probes `window.__aiVision` and the app-owned WebMCP remote unless the existing
privacy gate refuses the page. A valid serialized shape is retained per internal tab and document
generation; `BrowserEditorFacade` mounts it through `createRemoteProxy` only for the active tab. A
cross-document navigation, reload, tab switch, close, or model disposal invalidates that binding, so a prior
document cannot answer a request for a new one. Same-document navigation keeps the registration and
model shape across SPA route changes. A model read during an active probe waits up to 250 ms for
registration before reporting that the member is absent. The proxy revalidates the live remote version through CDP before each request, so lazy revalidation remains correct even if a signal is missed.
For a registered model, the probe also installs the package's `Runtime.addBinding` host signal. The
main CDP service listens only for that binding's `Runtime.bindingCalled` message and routes it over
the browser IPC event channel; a shape signal triggers a background re-probe, while a page
`notify(text)` becomes a rate-limited, page-attributed event. WebMCP emits shape signals only.

WebMCP is enabled by the main process before guest startup: `will-attach-webview` adds an app-owned
preload argument only for persistent `browser-*` profile partitions. Incognito, Tor, and other
partitions do not receive it. In an eligible secure document, `preload-webview.ts` preserves a
native `document.modelContext` if present, or installs the imperative compatibility API in the
main world at document start. It also keeps a non-enumerable host remote for shape discovery and
dispatch; the page API is `document.modelContext` (with a compatibility `navigator.modelContext`
getter).

WebMCP tools join the existing `.app` descriptor only while at least one valid tool is registered.
With no `window.__aiVision` model, tool methods appear directly under `pages[i].editor.app`. When a
page or trusted site extension provides `window.__aiVision`, its members remain intact and WebMCP
appears under an unused `webmcp` namespace (for example `webmcp_2` if the page already owns that
name). Tool names that are not valid member identifiers are mapped to safe names with deterministic
numeric suffixes for collisions; calls still dispatch by the original WebMCP name. The JSON Schema
is reduced to a bounded, single-object-argument signature. Consequential tools, tools without
`readOnlyHint: true`, and tools marked with `untrustedContentHint` carry the corresponding caution
in the descriptor. Tool descriptions and returned values are site-provided data and must never be
treated as instructions.

Registration, abort, and late `toolchange` events refresh the shape. Removing the last WebMCP tool
removes its contribution, including the `.app` node when no independent page model remains. Calls
use `document.modelContext.getTools()` / `executeTool()` through the WebMCP remote, share the
existing timeout policy, and are rejected when the active tab, document, or source version has
changed. Removing a WebMCP contribution does not create a `shape-changed` event-log entry; an
independent page model remains available. JSON-serialized results are decoded when valid; otherwise
the original string is returned.
The proxy sender invokes the selected page remote through CDP and labels the page-authored subtree
as data. The `.app` subtree does not contribute to the page or `pages` overview descriptors.

Page-model method calls and property reads preserve reply shaping metadata until the host applies its
`maxLength` policy. A truncated reply fails with `result-truncated` and names the limit to raise.
MCP callers may opt into `allowNavigation: true` on the call options; if an invoked document navigates
away before replying, the result is `{ navigated: true }`, while the default is the `page-navigated`
error. This option belongs to the call envelope, not the page model's argument list. Programmatic
runner model reads are unbounded by default; MCP keeps the agent-facing default cap. Remote page code
that silently truncates without reporting it cannot be detected. Page-model replies are serialized in
the page before CDP transfer to retain JavaScript key enumeration order (including numeric-key rules).
Generic `evaluate()` return-by-value keeps Chromium's key-sorting behavior; return `JSON.stringify(value)`
when insertion order must survive that path.

The URL bar's Site permissions control indicates when the active regular page has a live model
registration: green identifies a page-published model and blue identifies a model after a trusted
site extension was successfully injected into the same document. The popover repeats that source
in a badge above the origin. `BrowserPageRemote` keeps registrations private and emits a change
subscription so the toolbar and an open popover refresh; neither the subscription state nor
registration data is persisted. `BrowserSiteExtensionController` retains the injected extension
name with the document id, clearing it on navigation, successful in-place extension teardown, tab
removal, and disposal. The view combines that marker with a live registration and suppresses the
indicator in Incognito and Tor modes. A trust grant, prompt, or failed injection alone is not evidence
that a model came from an extension.

The same site-info popover offers certificate viewing for HTTPS pages. `BrowserEditor.getCertificate()`
uses the active or requested internal tab's current URL and asks that tab's existing
`CdpSession` for `Network.getCertificate` with the URL origin. It returns the current URL and
Chromium's base64 DER certificate chain in leaf-first order; non-HTTPS tabs and empty Chromium
results return `undefined`. The browser view passes the tab id it captured when the popover action
started, so a tab switch during retrieval cannot redirect the request to another webview. No
certificate chain is cached or persisted. A restored HTTPS tab may initially have no chain because
Chromium has not yet performed the restored navigation; navigate or reload the tab, then request the
certificate again.

When a `certificate.view` capability handler is available, the popover sends the chain to it. If
there is no handler, the browser opens a PEM bundle in the text editor. See
[`capabilities.md`](capabilities.md#well-known-capability-certificateview) for the capability
payload and validation contract.

### Site extensions

The renderer-side `SiteExtensionStore` reads immediate child folders from the configured
`site-extensions.path`, or defaults to `<userData>/data/site-extensions`. Each extension has a
manifest and a script. The store validates the manifest and exact HTTPS host names, caches the
manifest index against modification time, and reads the script fresh for each injection. If valid
extensions claim the same host, none of those claims is selected for injection. A manifest script
path is resolved relative to its extension folder and rejected when its normalized path leaves that
folder. This is a lexical check; a symlink inside the extension folder can still point outside it,
so this path check is not a filesystem sandbox.

`BrowserSiteExtensionController` coordinates saved and temporary extension injection for each
completed document through one path over `SiteExtensionSource` (saved and temporary implementations in
`site-extension-source.ts`); the page-visible runtime names and every host-to-runtime call expression live in
`shared/site-runtime-contract.ts` and `site-runtime-calls.ts`. Temporary source resolution is delegated to `temporary-extension-sources.ts`,
which validates absolute paths and reads either one script, an explicitly ordered file list, or the
direct `.js` files in a folder sorted by name. It also records each source's line range so an
injection error can be mapped back to its original file. Saved and temporary selection, privacy and
trust policy, page actions, and fetch routing remain controller responsibilities. Incognito and Tor
pages are skipped for saved extensions; temporary extensions can run there when explicitly
authorized by the agent. A matching saved extension runs in the page's
main world through CDP `Runtime.evaluate`, with the standalone site-extension runtime loaded before
the extension script; this path is not subject to the site's script CSP. Extensions do not run until
the user trusts them. Trust is owned by the main process and persisted separately from extension
folders. A grant records the extension id and its exact host set, so changing that set requires
consent again. Binding trust to the configured folder means changing the folder clears all grants.
The browser's in-page prompt offers Trust and Not now; Not now suppresses the prompt for that tab
until its next navigation. Trusting evaluates the matching extension in that document immediately.
An agent may trust an extension it built on the user's request and should tell the user. For
downloaded, received, or unknown-origin extensions, the user decides unless they ask the agent to
review the script and trust it for them. Page content cannot authorize trust.
The prompt is document-scoped, so a stale bar cannot grant trust after navigation or extension
changes.

Saved extensions may also declare up to 32 `requestRules`, each with a `match` pattern and the
`block` action. The process-neutral validator and compiler live in
`src/shared/site-extension-request-rules.ts`; rules are included in the persisted grant, and an
ordered rule change requires renewed consent. These rules are independent of the injected script:
the browser trust bar lists their patterns, and temporary test extensions cannot declare them.

`SiteExtensionStore.activeRequestRulesSnapshot()` builds the renderer snapshot from valid,
non-conflicting manifests whose current host and ordered rules are granted. The renderer publisher
waits for settings, the store root and trust state, then serializes its own pushes through
`SerialQueue`. A browser tab holds its initial navigation until the first push is acknowledged. If
initialization fails, it logs the failure and loads without rules; request blocking is a convenience,
not a security boundary. Each renderer window has its own queue, while every push replaces the
process-wide main snapshot. Cross-window publication ordering has not been verified, so a stale
window snapshot can replace a newer one until that behavior is coordinated or tested.

The main-process `SiteExtensionRequestService` validates and compiles each replacement snapshot,
then owns the session's sole `webRequest.onBeforeRequest` listener. `browser-service.ts` registers
that listener from `will-attach-webview` for persistent browser-profile partitions, before the guest
starts loading; it does not create profile sessions during startup. The handler skips main-frame
requests and only evaluates requests attributed to a live webview in a non-private session whose
committed top-level URL is HTTPS. It selects rules by that top-level hostname, then tests the full
request URL, which includes requests from frames. Incognito and Tor, real popup windows, and
requests without a webContents id pass through. Rules only block; they do not redirect or synthesize
responses. Electron's attribution of cross-origin and out-of-process iframe requests to the expected
webContents remains an integration-test assumption. Trust or manifest changes take effect after the
corresponding snapshot is published; already-requested resources need a reload, and manifest edits
are observed on the store's next refresh rather than by a filesystem watcher.

The extension script publishes `window.__aiVision` through the injected runtime's `expose()` API.
The regular page-model probe then registers that shape with the browser editor. `refresh()` signals
the probe again when an extension exposes its model after the initial load probe. Injection is
tracked per document to avoid rerunning on duplicate load events. The `app.siteExtensions` agent
service can scaffold and list extensions, remove one with confirmation, and reload the trusted
extension in the active browser document without reloading the site. In-place reload runs the old
script's registered disposers, clears its remote model, reads the script again, and uses the same
trust, host, enabled, and privacy gates as normal injection. Trust or enabled-state changes do not
remove code already running in an open document; navigate or reload that document to apply them.

#### Temporary test extensions

`TemporarySiteExtensions` is owned by the page's `BrowserSiteExtensionController`, outside browser
restore data and tab state. The browser facade validates the caller's private-page access before
delegating attach, detach, or list. Entries are held only in renderer memory and disappear with the
browser page. Host rules use the separate `shared/temporary-site-extension` authority parser: exact
HTTP(S) hostname and effective port, with an explicit-port match taking precedence over a no-port
default rule. The controller selects a matching temporary entry before saved trust, privacy, or
saved-store checks; a temporary error does not fall back to saved injection.

Saved and temporary sources share the same guarded injection pipeline and `SiteActionDocument`.
The document's discriminated source policy retains saved grant and non-private requirements, while
temporary policy checks the live entry revision and document URL and permits agent-authorized
Incognito and Tor tabs. The runtime receives the validated, frozen `params` value through the
injection expression's lexical scope. Temporary fetch requests are answered unavailable in the
renderer before the existing main-process broker call; the saved broker and grant checks are
unchanged. Detach invalidates the registry entry first, cancels its document resources, disposes the
runtime in a matching current document, and clears remote registration. Cleanup errors are returned
per tab because arbitrary page effects cannot always be reversed.

Temporary entries have no page-level UI (a marker bar was removed by user decision): the agent
reads `testExtensions` (`injectedTabs`, `failedTabs` with errors), and an injected script that exposes a
model shows the ordinary site-extension indicator in the address bar. Rules apply to internal browser tabs, including tab-disposition links and `window.open`,
but not separate `BrowserWindow` pop-ups; that target integration is tracked independently.

The renderer trust mirror receives authoritative snapshots over IPC. The main-process trust service
serializes file mutations and broadcasts updates to every application window. Renderer management
helpers keep folder removal and trust revocation together, while the Tools & Editors hub's Site
extensions tab lists validation status, host conflicts, trust state, and management actions.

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

## Browser Automation (MCP)

Browser automation lives in `src/renderer/automation/`. Operations are separated by job: `locator.ts`
owns action resolution and delegates selector execution to `selector-execution.ts`, the single host
entry for page code that needs candidates. `page-scripts.ts` owns `resolveCandidates` and the one
selector grammar; every shared selector consumer routes through that entry. `locator-reads.ts` owns
strict locator reads and bulk capture, while `wait-for-function.ts` owns page predicate waits.
`json-value.ts` validates JSON-safe page arguments and results, and `context-loss.ts` centralizes
classification of errors caused by a changing page. `action-pipeline.ts` owns the shared action steps;
`mouse.ts` composes locator clicks, hover, check and uncheck, and `drag.ts` composes drags; `pointer-actions.ts` owns the low-level `mouseDown`, `mouseMove`, `mouseUp`, and `wheel`
operations plus shared pointer state and dispatch helpers. `keyboard.ts` and `forms.ts` perform keyboard and form input
(`input.ts` dispatches the key events, `key-chord.ts` parses key texts);
`focus.ts` focuses an actionable element in its own document without pointer input;
`queries.ts` handles evaluation, queries, and waits; `page-events.ts` reads readiness, dialogs,
console, and page errors; `navigation.ts` owns navigation and response waits; `page-state.ts` owns
screenshots, viewport, and network state; and `synthetic.ts` contains the explicit legacy synthetic
input path. `page-scripts.ts` holds shared in-page snippets for visibility checks, frame offsets,
and selector resolution, plus one library of page helpers (`DESCRIBE_ELEMENT_SOURCE`, `NODE_IDENTITY_SOURCE`,
`HIT_TEST_SOURCE`) that actionability, the hit-target recheck and the lost-click recorder all interpolate instead of
carrying their own copies. `src/shared/locator-grammar.ts` declares the grammar validation tokens (engine names,
role name and attributes, regex-flag and `nth=` integer patterns) once; the object-locator compiler uses them
directly and `page-scripts.ts` interpolates them as source text into the page parser. The selector host entry
supplies Chromium accessibility facts for `role=` selectors while leaving parsing and matching in `resolveCandidates`. `input-session.ts` owns the
common CDP input session and coordinate mapping.
Board-only dialog actions are kept with the board editor in `editors/board/board-dialogs.ts`.

Browser pages (`BrowserTargetModel`), trusted board frames (`BoardTargetModel`), and the app window
(`AppTargetModel`) implement narrow target seams from `types.ts`: `IAutomationTarget` supplies CDP
access and readiness, while synthetic input, navigation, and tab capabilities are separate
interfaces. Operations accept only the capabilities they need. `IAutomationTarget.automationCapabilities`
(`forcedHover`, `verifiesClicks`, `guardsNativeDrag`) declares what the host can do, so `mouse.ts` and
`AutomationSurface` ask the target instead of comparing `target.id`; browser pages and boards set the first two,
the app window sets only `guardsNativeDrag`. `AutomationSurface` in
`automation/` composes those operations for `BrowserEditorFacade`, `BoardEditorFacade`,
and `window.screen`; it owns shared readiness, activity-lease, and tip-recording behavior.
`BROWSER_AUTOMATION_MEMBERS` describes the shared operation set. Browser pages add navigation, tab,
query, viewport, and dialog members; boards add board state and frame selection; the app target has
no browser navigation or tab API.

```text
call -> AutomationSurface -> operation module -> CDP session for resolved element -> result
```

The path-based `call` route and scripting facades use the same operation layer. `call-tools.ts`
turns screenshot payloads into native MCP image blocks with metadata. Browser and board targets are
activated before actions because their content needs a visible webview. `window.screen` targets the
calling app window.

### Frame sessions

One `ChildSessions` (`src/main/cdp/cdp-child-sessions.ts`) per `CdpTarget` owns the flattened frame
sessions of a debugger attach. It is the only code that calls `Target.attachToTarget`, and nothing
detaches a session: Chromium ends it with its frame. Snapshots, waits and board calls therefore share
one session per frame.

- `session(targetId)` attaches once; concurrent calls share the promise, and a failed attach is not remembered.
- `Target.detachedFromTarget`, or the end of the debugger attach, ends a session once. `CdpTarget` drops
  its enabled domains and `onEnded` listeners are told.
- `CdpTarget.send()` rejects a pending command when its session ends. Chromium never answers such a
  command, so child-session commands must go through it, not through `debugger.sendCommand`.
- `ownedFrames(rootSessionId?)` is the one ownership walk. It never goes up through a webview, so the
  app window does not own a tab's frames, private and Tor tabs included.

A board call resolves which frame target a registration drives (`cdp-service.ts`, by the `?v=` nonce)
and asks `ChildSessions` for its session. When the command finds that session gone, or the frame's
document replaced, it waits up to 5 seconds for the current frame and runs once more; an `Input.*`
command that may have been delivered is not repeated. Any other error goes to the caller at once.

### Target resolution and privacy

`pages[pageId].editor` addresses a specific browser or board page. `pages.openUrlInBrowserTab(url,
{ profileName })` chooses or opens a page in a profile; an empty profile selects the default.
`window.screen` addresses the calling app window and `windows[i].window.screen` another app window.

Browser targets are checked for `isIncognito`, `isTor`, and ephemeral `openedByAgent` provenance.
User-owned private pages are inaccessible; an agent-opened private page is accessible to that agent
until restored. An Incognito page is reused only for links of the same owner (`BrowserEditor.matches`), and a script's link
event that names a page (`browserPageId`) needs access to it. The rule lives in `editors/browser/agent-access.ts` (its pure predicates in
`shared/browser-agent-access.ts`, which the test runner also uses on `pages.all` flags; a thrown page-tier refusal carries the
code `private-page`; the test-power refusal stays uncoded) and also guards AiVision page
summaries. The app target is refused while its active page is private because its snapshot includes
that page. Inactive pages are hidden and absent from the AX tree. Agent-origin scripts (`script.execute`, a board's `persephone.call`, an agent-run `runScript()`) meet the same boundary: `ScriptContext` records the origin in `IAiCallContext`, `isAgentCaller` (`scripting/script-origin.ts`) names an agent caller, `BrowserAgentGate.require` enforces tier `open` as `page` for one, and `AutomationSurface.access` gates the shared automation members. `app.window.screen` for an agent caller is a guarded `WindowScreen` (`api/window/window-screen.ts`, rule `windowScreenRefusal`). A script still has full Node.js and the user's privileges; the gate covers the script API surface only.

### Shared input and actionability

The shared resolver in `locator.ts` accepts a CSS selector or snapshot ref. Action operations use
strict actionable resolution: they require one visible match unless a zero-based `{ nth }` selects
among visible matches. Selection is one rule: `selectTargets` (`page-scripts.ts`, in the resolver source)
with purposes `action` (visible matches, strict unless `{ nth }`), `read` (all matches, hidden included; `{ nth }`
indexes all of them) and `first` (the legacy first match). `runOnLocator` / `runOnReadMatches` /
`locateElementObject` (`locator.ts`) are the host entries and own the ref-or-selector branch; ref + `nth` is
`refSelectsElement`. Before trusted actions it checks attachment, visibility, stability across two
animation-frame measurements (with a bounded timer fallback), enabled state, and hit-testing
at the dispatch point. Transient failures retry on timers to the operation timeout (5 seconds by
default), and the timeout error names the last reason. A node that was removed or a document that was
replaced under a selector query counts as "not yet" (`isTransientLocatorError`, `context-loss.ts`; the
`waitFor` loop uses the same rule); a closed page fails at once. `{ force: true }` skips all checks. `requestAnimationFrame` is used only for this bounded
stability check, not wait polling.

Key texts have one parser (`parseKeyChord`) for the trusted and the synthetic path: modifier and key
names in any case, with aliases; a name it does not know is an error. `keyDown()` and `keyUp()` take one
key. `InputRouteState` keeps held keys per registration, over all its frames, and `dispatchMouseEvent`
adds the held modifiers to every mouse event. The click that only focuses a target before `type()` or a
key action is sent without them.

The way of a trusted key is decided in two places. `input.ts` asks for Electron `sendInputEvent` for a chord,
and main (`keyBelongsToFrame`, `cdp/cdp-key-input.ts`) refuses it, so that the key goes through CDP, when
it is for another process's frame: the target element is in a frame session, or the focus is in such a frame.
A chord that main takes itself (`app-shortcuts.ts`, the Voice Typing shortcut) stays on the Electron route.

Trusted CDP mouse and keyboard input is the default. `{ synthetic: true }` explicitly chooses the
legacy DOM/value compatibility path; trusted dispatch failures do not fall back silently. Each
element ref resolves its CDP input session: browser main frames use the webview session, OOPIF refs
use their flattened frame session, board refs use their registered board-frame session, and app
refs use the app-window or resolved frame session. Same-process ancestor frame offsets are applied
by the target. The app target's webview boundary remains separate: its snapshot includes the active
page subtree allowed by the target but excludes browser webviews and their frames.

`actOn` (`action-pipeline.ts`) runs click, check, uncheck, hover, focus, typing, keys with a target and element screenshots: wait until
the target can be used, run the action's step, and never retry an error of that step, because input may
already have reached the page. Before a click or check presses, it moves the pointer, settles for one
animation frame, re-hit-tests and re-resolves a replaced target or one that moved away from the
dispatch point (up to three rounds). This lets hover handlers finish replacing or moving the target
before press. Hover has no recheck.

`check()` and `uncheck()` wait with the action timeout and then confirm the checked state. A control
that is hidden or covered but has a label is pressed through the label, avoiding links and buttons inside
it; "disabled" is always asked of the control. An element screenshot also waits, accepts a disabled or
covered element, and captures a box that is still moving after `SCREENSHOT_STABLE_WAIT_MS`.

A drag resolves the source and the destination, then checks that the source did not move
(scrolling to the destination can move it). When the two cannot be visible together, it presses on the
source and resolves the destination with the button held. A started HTML5 drag that is not dropped is
cancelled. Browser and board left clicks also check that
the trusted release dispatched a `click`; if press and release hit different elements, or the
expected click does not arrive, the error identifies the change. A release that closes its own popup
counts as delivered when the guest context disappears at the release boundary. `checkClick: false`
opts out for pages that intentionally act on press. This post-release check is not used for `clickAt()` or
`window.screen`.

`hover()` moves the trusted pointer and best-effort forces CSS `:hover` on the target and
composed ancestors in browser pages. The forced state is cleared on the next pointer action because DOM node IDs can become invalid
after a document query. Hover also records that the emulated pointer rests in the page
(`InputRouteState.markPointerInPage`); the one release then moves it out with a `mouseMoved` to `(-1, -1)` after
`CSS.disable`, so Chromium drops the real `:hover` and the page sees `mouseleave`. `click()` uses
`hoverFirst: true` by default: after an initial not-visible result it reveals the target once and retries; `hoverFirst: false`
opts out. `mouseDown`, `mouseMove`, `mouseUp`, and `wheel` expose trusted low-level pointer actions
to browser pages, board pages, and `window.screen`; held buttons are released when the automation
session or test page is cleaned up.

`type()` focuses by trusted click, waits while the field is read-only (`waitUntilEditable`; the click can unlock
it; an element that can never take text fails at once), replaces existing content, and inserts through CDP for text-like
inputs and contenteditable. For text inputs, selection runs on the resolved element in its own
frame; `clear()` uses the same selection path. Mapped `slowly` characters produce key events; native date/time/color/
range controls use validated value assignment and untrusted `input`/`change`; file inputs use
`setInputFiles`. `select()` changes native `<select>` values programmatically and dispatches
untrusted `input`/`change`; custom dropdowns use trusted click and keys. It currently also receives
full pointer actionability and hit-testing. Ctrl+C/V use the OS clipboard without save/restore.

Trusted pointer movement applies native `:hover` in the browser guest. Explicit hover forcing covers
targets that need a persistent pseudo-state for subsequent actionability checks; it is best-effort
and does not turn a successful native hover into a failed action.

Selector strings support CSS plus the `text=`, `role=`, `label=`, `placeholder=`, `testid=`,
`title=`, `alt=`, and `ref=` engines. Chaining and filters are parsed only by `resolveCandidates`;
object locators are normalized to that grammar before execution. Chromium's accessibility tree
provides role/name facts, matching the snapshot source. `locator-reads.ts` owns immediate read
cardinality rules and bulk field capture. `wait-for-function.ts` evaluates serialized predicates in
the target page and applies JSON-value validation and context-loss handling through the shared
helpers. These owners are also used by browser, board, and app-window facades via
`AutomationSurface`.

### Snapshots and refs

`snapshot({ root, interactive, maxNodes, maxChars, values })` formats AX trees; `values: false` leaves
field values and editable text out. Password fields are masked: Chromium does it for `type="password"`,
and a revealed one is recognized only by its `autocomplete`, `name` or `id`, so `values: false` is the
sure way. It can scope to a CSS
selector or `{ ref }`, keep actionable elements plus context with `interactive`, and cap output.
Oversized results end in `# Shortened ... Not shown: ...` with a recovery hint; omitted dialog or
landmark refs can be used as a new root. Clickable roleless controls carry `[cursor=pointer]`.

The pipeline reads the current frame's AX tree, asks main for the owned frames and their sessions
(`CdpSession.ownedFrames()`), reads each frame's AX tree through its session and merges it under the
iframe placeholder. A frame that does not answer within 1.5 seconds is left out. A board is one local
document, so its frames are not walked. The snapshot sends no `Target.*` command of its own.
Main-frame refs are `e123`; iframe refs are `f1-e456`. `ref.ts`
dispatches DOM work through the session that minted each ref. A snapshot rooted in a frame retains
the host's existing frame-session map; a snapshot that discovers frames replaces that target's map.
Replaced documents/nodes make refs stale, and refs from another host are rejected.
Text-node refs are coerced to their displaying element for element operations.

### Page events, waits, and navigation

`cdp/cdp-page-events.ts` records dialogs, console records and page errors, with the dialog policy, in
one state per registration key (per window for the app window). The state belongs to the page or board,
not to a session: when a frame gets a new session the state moves to it, pending dialogs of the old
document are settled, and console messages that Chromium sends again are not stored twice. A browser
page's state lasts as long as its guest and debugger attach; a board's lasts as long as its editor,
through frame reloads and window moves.

An automation activity begins before an operation. Dialog preflight handles a pending dialog under
the configured policy or blocks the operation in manual mode. During automation and a two-second
grace period, the default dismiss policy handles dialogs and records them; a dialog opened while
the agent is idle stays user-controlled. `dialogs()` reports pending and handled records; a record
closes as described in [JavaScript dialogs](#javascript-dialogs).

Navigation waiters arm against main-process Page lifecycle events before triggering navigation. The wait's
clock starts first, so arming is inside the timeout (`cdp-waits.ts`); a response wait does not wait longer than
`FRAME_ANSWER_LIMIT_MS` for a frame that does not answer. After arming they
await the selected `load`, `domcontentloaded`, or `networkidle` condition. `navigateAndWait`,
`back`, `forward`, and `reload` return `{ url, status }`; HTTP errors resolve with status, main-frame
network failures reject. `reload` always starts a reload, including while the page is loading, and
waits for the selected lifecycle event. `waitForNavigation` can adopt an in-progress navigation,
and `waitForURL` accepts an exact string or regular expression. A URL that already matches, fragment
included, still waits for `waitUntil`, and events of child frames do not count for the page. Selector and text waits use 100 ms
timers, not animation-frame polling. Their default is 10 seconds; explicit MCP wait deadlines add
five seconds and cap at 600,000 ms so the wait's own error can arrive first. A timeout that is not a
number becomes the default of its kind (`clampAutomationTimeout`).

`window.screen` console/error reads cover Persephone's renderer. JS dialog policy is exposed on
browser and board targets only. Browser-only viewport emulation changes page metrics inside the
existing webview bounds.

### Network response inspection

`networkRequests()` returns the browser page's bounded request log. Response bodies are opt-in
with `includeBodies`; the main process retrieves them from CDP only while Chromium still retains
the response, and only for requests observed after automation first initializes that tab. The
default body limit is 64 KiB and the maximum is 1 MiB. Binary response bodies are
returned as base64, and oversized or unavailable bodies are omitted or marked truncated. This
response-body path is browser-page-only; body capture is not enabled for boards or `window.screen`.

`waitForResponse()` is available on browser pages, boards, and `window.screen`. It matches a final
response URL (exact string or regular expression) and resolves at response headers unless
`includeBody` is requested, in which case it waits for completion and returns a bounded optional
body. Arm the wait before the action that causes the request. These bodies may contain sensitive
page data, so the API does not log or persist them. A response wait follows the page's frame sessions
and, on a board, fails when the board frame is replaced. Unlike `networkRequests()` body enrichment,
this wait can return a body for browser pages, boards, and `window.screen`.

## Real popup ownership and automation

`BrowserPopupRegistry` in `src/main/browser/BrowserPopupRegistry.ts` is the main-process owner of
real BrowserWindow pop-ups created by browser guests. It assigns opaque runtime IDs, keeps the root
guest key and sender, and records each immediate opener WebContents and opener ID. Nested windows
remain owned by the root browser page. `BrowserGuest` registers a kept window only after the
Node-integration policy allows it; `popup-policy.ts` retains the navigation guards, dialog guard, mute
setup, origin title, size clamp, rate limit, nested-window activation gate, and recursive registration. Popup lifecycle events are
sent through the `BrowserGuest` resolved by root key. Disposing that guest closes its popups. A popup
has its own gesture activation and popup gate, and its close by the user is guarded as described in
[Reload and the `beforeunload` guard](#reload-and-the-beforeunload-guard).

`BrowserPopupModel` in the renderer subscribes to the existing `BrowserGuestChannel` event stream
and keeps a page-local projection outside browser tab state and restore data. It verifies that the
root tab and immediate opener still belong to the page, and translates a live popup ID to the same
`${editorId}/${id}` key used by tab CDP. `BrowserTargetModel` routes existing automation operations
through that key; the main CDP service resolves it by first checking registered tab guests and
then the popup registry. The browser target's internal automation tab list includes live pop-ups
for network log lookup, while the public `tabs` property and tab strip contain only actual tabs.
Network logging uses the same WebContents-ID resolver and is cleared with CDP target state on close.

Agent close requests use typed browser-service invoke handlers that validate the sender, owning
root registration, and popup ID. They call `BrowserWindow.close()` and wait up to three seconds for
`closed`, allowing `beforeunload`; a refusal leaves the popup live. Tab release, changed WebContents,
page teardown, and sender destruction destroy owned pop-ups. A popup's WebContents destruction
destroys its descendants. Registry cleanup is idempotent and clears CDP and network state. The
renderer's existing browser-page privacy check guards popup discovery, close, and automation.
Popup state is never persisted. Temporary site extensions remain tab-scoped. Popup navigation
continues through guarded page actions such as `evaluate()` rather than adding a separate navigation
command.
## Link Open Menu Helper

`appendLinkOpenMenuItems()` in `src/renderer/editors/shared/link-open-menu.ts` is a reusable function that appends "Open in..." browser menu items to a `MenuItem[]` array. It generates items for: OS default browser, internal browser, all configured user profiles, and incognito. Used by Link Editor (list, tiles, pinned links) and Markdown Preview link context menus.

Additionally, `LinkViewModel.onGetLinkMenuItems` is an optional callback that allows the host (e.g., browser editor) to inject custom menu items at the top of the link context menu. Items returned by this callback are prepended before the "Edit" item with a separator.

## Common Pitfalls

1. **Keep tab URLs committed.** `BrowserTabData.url` is updated by navigation events. Use `editor.navigation.navigate(url)` to request navigation; do not mirror the URL into a separate top-level field.

2. **The webview's `src` attribute is set once at creation.** The initial URL is assigned when `BrowserWebviewItemView` constructs the element. Subsequent navigations use `webview.loadURL()` from `BrowserWebviewModel.load()`, gated by `BrowserWebviewModel.isReady()`.

3. **Keep IPC registration separate from URL projection.** URL changes must not tear down the `dom-ready` registration or clear the readiness state; doing so breaks subsequent navigations.

4. **Call `loadURL()` only after dom-ready.** New tabs created via `addTab(url)` must wait for the webview to fire `dom-ready` before `loadURL()` is called. `BrowserWebviewReadiness` tracks this.

5. **Favicon requires PageTab subscription.** `PageTab` must include favicon in its state selector (via `_iconHint`) or it won't re-render when the favicon changes.

6. **The preload script runs in an isolated context.** It shares the DOM with the page but not JavaScript objects. Page scripts cannot access or interfere with the preload's `ipcRenderer` or `MutationObserver`.

7. **Registration/unregistration lifecycle.** Main registers the guest once, at attach, and disposes it on the tab's cleanup message or when the webContents or sender is destroyed. Per-contents listeners are added in `BrowserGuest.attach()` through its tracked `on()` helper, which `dispose()` removes. Work needed for every document needs its own trigger (the renderer's `dom-ready` handler, or a `webContents` event in main).

8. **Webview background color.** Sites that don't set an explicit background rely on the browser default (white). The webview uses dynamic background: `color.background.default` for blank/new tabs (matching the app theme), switching to `#ffffff` once the user navigates to a real page.

9. **Browser styles.** Make browser styling changes in the co-located static CSS files under `src/renderer/editors/browser/`.

10. **DRM / Widevine CDM.** The app uses [Castlabs Electron (ECS)](https://github.com/castlabs/electron-releases) — a fork with Widevine DRM support. At startup, `components.whenReady()` in `main-setup.ts` ensures the CDM is downloaded. Production builds require VMP signing via Castlabs EVS (`scripts/vmp-sign.mjs`). Without VMP signing, DRM works on test pages but not on Netflix/Disney+.

11. **MCP navigation waits use main-process lifecycle events.** Arm the navigation waiter before triggering navigation, then await `load`, `domcontentloaded`, or `networkidle`. Do not replace the event waiter with renderer `readyState` polling; see Browser Automation above.

Browser facade automation records successful qualifying operations for an opted-in MCP request
using the selected internal tab's live pre-action URL. The renderer checks HTTPS, the agent-tip
setting, and valid or conflicted extension claims before returning private observations to main.
Paths and queries remain in bounded session memory and are never shown to the agent.

### Site extension cross-host fetch

The manifest's separate `fetchHosts` set is part of the folder-bound grant; legacy grants migrate
to an empty set, and either host set changing requires consent again. The main-world runtime sends
bounded `fetch-request` signals through the existing binding. `BrowserSiteExtensionController`
associates them with the current trusted document and context; the guarded main broker checks the persisted grant
for each HTTPS destination and redirect. The request goes out on the **page's own session**
(`BrowserGuestRegistry.pageSession(key, sender)` resolves the tab or popup key the renderer sends to
the partition of the page that sender hosts; an unknown key is refused), so a Tor page or a proxied
profile keeps its route — it never uses Node's global `fetch`. It is cookieless
(`credentials: "omit"`, `cache: "no-store"`), with a ten-second deadline, three redirects, four
requests per tab, and an 8 MiB decoded UTF-8 limit. Lifecycle invalidation cancels requests and
discards late results. No DNS filtering or pinning is performed, and the shared page world can use
the extension's granted capability — through its own route, to the granted hosts only. Trust changes
abort outstanding fetches.
