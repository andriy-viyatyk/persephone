# Browser tabs and address bar

How the browser's internal tabs, its models, toolbar, URL bar and icons work. Webviews: [webviews and processes](webviews-and-processes.md).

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
Home, Back, Forward, Reload, URL bar, Zoom, Bookmarks, Tor info, Downloads, Page Menu, DevTools,
and Close Tab. Inside the URL bar's end slot the order is Navigate, Site actions, Translate, and
the bookmark star; Site actions sits there because its actions belong to the current site. The Tor-info control remains in the DOM when Tor is inactive but is hidden and
zero-sized, preserving the same layout contract in both modes.

### Tab Reordering

Internal browser tabs are reordered by dragging, in the kit's tab list (`BrowserTabsPanelView`); on drop, `BrowserTabsModel.moveTab(fromId, toId)` splices the tab from its source position and inserts it at the target position. Since webviews are rendered through `PageManagerView` with stable native DOM placeholders, reordering the `state.tabs` array doesn't cause webview reloads. If a tab is dragged into a different group (see Tab Grouping below), it receives a new group ID.

### Tab Grouping

Each `BrowserTabData` has a `groupId` field (e.g. `bg-1`, `bg-2`). Tabs opened from the same parent share a group:

- **Manual actions** (plus button, bookmark click) create a new group.
- **Link-opened tabs** (`target="_blank"`, "Open Link in New Tab" context menu) inherit the parent tab's `groupId` and are inserted after the active tab.

`BrowserTabsPanelView` gives the `groupId` to the kit's tab list as the `group` of the tab: tabs of one group are joined
by a line, and a group of one tab has none.

Group IDs are persisted in `getRestoreData()`. `applyRestoreData()` assigns fresh group IDs to restored tabs that lack one (backward compatibility).

The tabs panel is made narrow with the splitter beside it. Then only the icons are seen, and a tab shows its title and
buttons above the page while the mouse is on it. The kit's list does that by itself
(`ui-kit/packages/advanced/docs/components/tab-list.md`).

### Tab Activation History

`BrowserTabsModel` maintains a private `activeTabHistory` stack (array of tab IDs, most recent last). When `switchTab()` or `addTab()` changes the active tab, the previous active tab ID is pushed onto the stack. When `closeTab()` closes the active tab, it pops from the stack to find the most recent still-existing tab to activate, falling back to an adjacent tab if history is empty. The stack is cleaned up when tabs are closed (`closeTab`, `closeOtherTabs`, `closeTabsBelow`).

### Tab Creation and Focus

`BrowserEditor.addTab()` is the editor-level entry point for creating internal tabs. It delegates
tab state to `BrowserTabsModel`, then focuses the URL bar when the new tab is blank
(`about:blank`). The tabs panel's "New tab" button uses this facade so a blank tab added to an existing
browser page receives the same URL-bar focus as the initial blank tab. Tabs opened with a URL keep
focus on the loading webview instead of stealing it for the URL bar. The initial blank tab asks
`BrowserUrlBarModel.asksForAddress`: not while an address is on its way, which `navigate` has before
Chromium reports it and a Tor page keeps until Tor is connected.

### URL bar presentation

A page controls its URL, so the URL bar never shows it raw. The rules live in
`url-display.ts`: `BrowserUrlBarModel.syncFromUrl` (and Escape) store the committed URL with its
`user:password@` removed (`stripUrlUserinfo`, as in Chrome), so the editable text never reads as
another site. While the field is not focused, `BrowserToolbarView` passes the `InputView` a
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

## Favicon Handling

Favicons use a caching strategy to avoid showing the globe icon during same-origin navigations:

1. The preload reports the last `icon` link of the page; its `apple-touch-icon` only when it has no other (`page-reporters.ts`)
2. When a favicon is received (from preload), it's cached by origin: `model.tabs.cacheFavicon(url, favicon)`
3. On `did-navigate`, the cached favicon for the new URL's origin is applied immediately
4. The preload script then fires with the actual favicon, updating if different

The `getIconElement()` method on `BrowserEditor` builds the current DOM glyph synchronously from the
browser mode and profile color; it never draws the page's favicon.

### Page Tab Icons

| Mode | Icon |
|------|------|
| Default profile (no name) | GlobeIcon tinted with `DEFAULT_BROWSER_COLOR` or default profile's color |
| Named profile | GlobeIcon tinted with the profile's color |
| Incognito | IncognitoIcon |
| Tor | TorIcon (purple onion, branded colors) |

`resolveBrowserProfile(state)` resolves the selected or default profile and its color, falling back to `DEFAULT_BROWSER_COLOR`. Tor and Incognito icons are selected before profile color is used.

### Incognito Indicator

Incognito pages show an `IncognitoIcon` inside the URL bar's left edge, in the `startSlot` of the URL bar's `InputView`.
