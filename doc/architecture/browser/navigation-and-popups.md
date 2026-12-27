# Browser navigation and popups

What a page may navigate to or open, and how popups, dialogs, `beforeunload` and downloads are limited. Site permissions: [permissions](permissions.md).

## New Window Handling

| Source | Disposition | Behavior |
|--------|------------|----------|
| `target="_blank"` link click, `window.open(url)` without features | `foreground-tab` / `background-tab` | Opens as new internal tab in same browser page |
| `window.open()` with window features | `default` / `new-window` | Opens as real popup BrowserWindow |

The main process intercepts these via `setWindowOpenHandler()` on the webContents. Every request first
passes the page-open policy (`getPageOpenAction()`, see [Protocol blocking](#protocol-blocking)): only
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

## Popup/Tab Rate Limiting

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
inside it. The popup's activation is kept in its `PopupEntry`. `BrowserPageLinkOpener.openLink(..., "page")` opens what main relayed.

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

## Protocol blocking

The scheme rules live in one module shared by both processes,
`src/shared/browser-navigation-policy.ts`:

- `getNavigationScheme(url)` classifies a URL as `blocked` (`file:`, `app-asset:`), `chromium`
  (`http`, `https`, `about`, `blob`, `mailto`, `tel`), `external` (anything else — `data:`,
  `javascript:`, Persephone's and boards' schemes) or `invalid`.
- Both functions take the address of the **document that asks** (`sourceUrl`). A `file:` page may open a
  `file:` URL, as in Chrome, so `blocked` becomes `chromium` / `open`. Without a source, or from any other
  page, local files stay blocked. Stricter than Chrome: a network path (`file://host/…`) opens only from a page
  on the same host, so a page on disk cannot make the computer sign in to a server it names. The source is the
  initiating frame for navigations (`navigationSourceUrl`), the top document for `window.open` (Chromium itself
  refuses a web frame's local URL there), and the frame that holds the link for the context menu.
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

**`BLOCKED_PROTOCOLS` is a navigation guard only.** It stops a web page from *navigating* (main frame,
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
never registered on a browser page's session.** `registerAppAssetProtocol` (`src/main/app/app-asset-protocol.ts`, called from `main-services.ts`)
installs it on the app partition and the file-access partition only, while browser pages run in
`persist:browser-*`, incognito, or Tor partitions — where the scheme simply has no handler and
every request fails. Boards are the deliberate exception: their frames live in the app session,
so board content *can* read `app-asset:`.

Keep both mechanisms in mind when changing either. Removing `app-asset:` from
`BLOCKED_PROTOCOLS` as "redundant" would re-open top-level navigation to it, and adding a
protocol to that list does **not** make it unreadable from page script.

The main process owns navigation policy as well as event forwarding. Page-initiated navigation to
`file:` (except from a `file:` page) and `app-asset:` is denied; other non-Chromium schemes, including Persephone's internal
schemes, are prevented from navigating the page and are handed to the host only after a recent user
activation, where only a registered board claim can consume them. The scheme guards are attached when
the guest is created, before registration. App-initiated navigation such as restoring a local page is
separate from page-initiated navigation; URLs the renderer opens on a page's behalf go through
`BrowserPageLinkOpener` and the same shared rule. Popup windows receive their own guards: they cannot
navigate to local files (except from a local page) or non-Chromium schemes, cannot open non-Chromium URLs, and a popup that enables
Node integration is destroyed.

## Reload and the `beforeunload` guard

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

## JavaScript dialogs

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
A dialog left for `handleDialog` also ends the agent call that waits on that tab
([automation](automation.md#page-events-waits-and-navigation)).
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

## Download limits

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

## Saving a finished download

`src/shared/node/durable-file.ts` owns replacing a file: `moveFileOver` renames
the temp file over the target, and across volumes copies to a flushed sibling first, so the old file
stays whole until the new one is in place. A save that fails leaves the entry `failed` with
`canSaveAgain`, and the temp file is held for **Save again** (`downloads.saveAgain`). Only that row's
Dismiss (`discardDownload`) deletes it; Clear skips it. The held file lasts while the app runs: it is
not persisted, and the next start's temp cleanup removes it. A private download ends with its private session (see
"Main owns the life of a private session" in [Tor and proxies](tor-and-proxy.md)).
