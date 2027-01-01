---
title: "Browser Layout"
audience: both
summary: "How are the browser toolbar, URL bar, and page controls arranged and used?"
---

# Browser Layout

## Layout

```
+---------------------------------------------------------------------+
| [⌂][←][→][⟳]  [Proxy][Site permissions / Search engine][Not secure*][ address box ] [→][Site actions*][Translate][★] [100%][Bookmarks][Downloads][⋮][</>][×] | toolbar: navigation at left, address box across middle
|                                                                     |  (proxy chip inside it when routed, Not secure* on plain-HTTP pages), Go, Site actions* (when published), Translate and Add Bookmark at its right edge,
|                                                                     |  page zoom before Bookmarks, Downloads, More, DevTools and Close at the right
+---------------------------------------------------------------------+
| [Browser tabs] [Webview content]                                    |  browser content fills the page below the toolbar
| [Blocked popups]                                  [Allow] [Dismiss] |  blocked-popup bar at the top of browser content when present
| [!] [Origin requests permission for access] [Allow] [Block]         |  attention bar for the active inner tab when present
| [!] [Site extension wants to run on this host] [Trust] [Not now]   |  attention bar when an extension matches the regular page
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Home → `toolbar-home`
- Back → `toolbar-back`
- Forward → `toolbar-forward`
- Reload → `toolbar-reload`
- Translate (when a provider is available) → `toolbar-translate`
- Address box → `url-input`
- Site permissions (HTTP(S) page, while no address text has been typed) → `url-site-permissions`
- Not secure (plain `http:` page other than localhost, while no address text has been typed) → `url-not-secure`
- Proxy chip (shown when the page's network is a proxy) → `url-proxy-indicator`
- Go → `url-navigate`
- Site actions (when the active page has published actions) → `toolbar-site-actions`
- Bookmark → `url-bookmark-toggle`
- Page zoom → `toolbar-page-zoom`
- Bookmarks → `toolbar-bookmarks`
- Tor info (shown only on Tor pages) → `toolbar-tor-info`
- Downloads → `toolbar-downloads`
- More → `toolbar-more`
- DevTools → `toolbar-devtools`
- Close → `toolbar-close`
- Browser tabs → `browser-tabs-root`
- Blocked popups → `popup-blocked-bar`
- Permission request (active inner tab only) → `browser-permission-prompt`
- Permission request origin → `permission-origin`
- Allow / Block permission request → `permission-allow`, `permission-block`
- Site extension Trust (when available) → `site-extension-trust`
- Page navigation and Editor switch → no entry: this custom browser toolbar draws neither control
- Webview page controls → no entry: third-party browser content

### How the URL bar shows a page

While the URL bar is not focused, the site's host is drawn in the stronger text colour and the
scheme and path are dimmed. A long path is shortened first; a host too long for the bar is shortened
from the left, so the end of its domain stays visible. A `user:password@` part is never shown, and
focusing the bar shows the full address for editing. A plain `http:` page (other than `localhost`
and `127.0.0.1`) shows **Not secure** at the start of the bar: what you send or receive there can be
read or changed on the network.

A typed `localhost` or loopback address, or a name without a dot followed by a port
(`myserver:8080`), opens over HTTP (HTTPS on port 443). After a name without a dot, a port below 1000
other than 80 or 443 needs a trailing `/`.

### Browser tabs

Close a tab with its **×** or the middle mouse button, and drag it to move it. The active tab has a
border in the accent color. In a narrow tab panel only the icons show, and a tab opens out while the mouse is on it. With the focus in the tabs, the arrow keys switch,
`Delete` closes, and `Ctrl+Up` / `Ctrl+Down` move the tab. A line joins the tabs that belong together.

### When URL suggestions are open

```
+---------------------------------------------------------------------+
| [Address box] [URL suggestions]                                     |  address field with its transient suggestion surface
+---------------------------------------------------------------------+
```

### When the search-engine menu is open

```
+---------------------------------------------------------------------+
| [Address box] [Search engine choices]                               |  search-engine menu anchored to the address field
+---------------------------------------------------------------------+
```

### When the page menu is open

```
+---------------------------------------------------------------------+
| [More] [Page menu]                                                  |  page menu opened from the toolbar's More control
+---------------------------------------------------------------------+
```

### When page zoom is open

```
+---------------------------------------------------------------------+
| [Page zoom] [Slider] [200%]                                        |  page zoom popover below the toolbar control
|             [Slider] [150%]                                        |
|             [Slider] [100%]                                        |
|             [Slider]  [75%]                                        |
|             [Slider]  [50%]                                        |
+---------------------------------------------------------------------+
```

### When the downloads popup is open

```
+---------------------------------------------------------------------+
| [Downloads] [Downloads popup]                                       |  popup with download entries and their available actions
+---------------------------------------------------------------------+
```

While this transient popup is open, Cancel uses `downloads-cancel`, failed or cancelled rows use
`downloads-dismiss`, and completed rows use `downloads-show-in-folder`. A row whose save failed also
has `downloads-save-again`; its `downloads-dismiss` deletes the unsaved file. The popup itself is also
transient and is not a permanent shell element.

The **×** on any other failed or cancelled row removes only that row. Closing or moving an Incognito or
Tor page asks before [its downloads are lost](network-and-agent.md#what-a-page-may-open-download-and-show).

When the translation popover is open, its transient popover root is
`[data-name="translation-source-popover"]` and its source-language selector is
`[data-name="translation-source-language"]`. These selectors are available through
`window.screen` while the popover is open; they are outside the page-scoped browser element list.

### When site permissions are open

```
+---------------------------------------------------------------------+
| [Site permissions] [Origin]                                         |  popover below the address box control
| [Built-in or site-extension ai-vision badge, when available]        |  model source shown above the origin when registered
| [Permission switches, with Ask for undecided entries]               |
| [Reset permissions] [Reload the page to apply] [Reload]             |
+---------------------------------------------------------------------+
```

The Site permissions button appears for HTTP(S) pages while no address text has been typed.
It takes the search-engine selector's place when that selector is available. The popover lists
permissions for the current origin; undecided permissions show **Ask**. Changing a switch saves an
Allow or Block choice. **Reset permissions** returns that origin's saved choices to Ask, and
**Reload** applies changed choices to the current page. On regular pages, the icon is green when a
registered model comes from the page, and blue when a trusted site extension has successfully run
in the current document and a model is registered. The popover labels the source as **built-in
ai-vision** or **site extension ai-vision**, with the extension name when applicable. Trust alone
does not show an indicator, and no indicator appears without a registered model. Incognito and Tor
pages never show it.

On HTTPS pages, the site-info popover also has **View certificate**. It opens the certificate chain
Chromium received for that tab in the highest-priority `certificate.view` board. If no viewer board
is installed, Persephone opens the leaf-first PEM bundle as text in Monaco; the button tooltip
explains that a certificate viewer board can decode it. Install the **Certificate Viewer** board
from the Boards catalog for a decoded certificate view. A restored browser tab may not yet have a
certificate chain available from Chromium; if you see the “not available yet” message, reload the
page and try **View certificate** again. Agents can inspect the same chain with
`pages[i].editor.getCertificate()`, which returns `{ url, certificates }` (base64 DER, leaf first)
or `undefined` for a non-HTTPS page or when Chromium has no chain yet. The curated browser element
`site-certificate-view` targets this button while the HTTPS site-info popover is open.

### When a page asks for permission

```
+---------------------------------------------------------------------+
| [!] [Origin] wants permission to access [requested capabilities] [Allow] [Block] |  attention bar above browser content
+---------------------------------------------------------------------+
```

Only requests from the active inner tab show here. The warning tint, icon, and brief pulse draw
attention to a new request; **Allow** is the primary action. Allow and Block remember the choice for
that site in a regular browser profile. Incognito and Tor keep choices only for the life of their
session. The bar stays while the page changes its address without loading a new page.

As in Chrome, an embedded frame from another site can't ask for notifications or external links,
and it can't use the permission you gave the page around it. Camera, microphone, location and
similar access reaches an embedded frame only when the page delegates it; the bar then names the
page's site, which is the site the choice is saved for.

When a site asks to edit files in a folder you picked, view the files in a folder, or save changes
to a file, the bar names the site and the path. **Allow** and **Block** answer that one request and
are not saved. Sites can't pick a drive root, your user folder, AppData, Windows, Program Files, or
Persephone's own folders, or a folder that a link or junction leads into one of these — those picks fail without a prompt.

When a site asks to open a link in a board (a link whose scheme a trusted board registered), the bar
names the site, the scheme and the board; hover the text to see the link. **Allow** is the primary
action, and the bar briefly pulses for a new or repeated request. The answer is kept for that site
and scheme until Persephone restarts, in every profile.

### When a page is full screen or hides the pointer

```
+---------------------------------------------------------------------+
|        [Origin is now full screen. Press Esc to exit full screen.]  |  notice at the top centre for a few seconds
+---------------------------------------------------------------------+
```

The same notice reads "... has hidden your mouse pointer. Press Esc to show it." when the page
locks the pointer. It is drawn by Persephone, ignores the mouse, and disappears after a few seconds
or when the page leaves full screen → `browser-exclusive-access-notice`.

### When the bookmarks drawer is open

```
+---------------------------------------------------------------------+
| [Browser tabs] [Bookmarks drawer] [Webview content]                 |  browser content with the bookmarks drawer at the left
+---------------------------------------------------------------------+
```

### When popups are blocked

```
+---------------------------------------------------------------------+
| [Blocked popups]                                  [Allow] [Dismiss] |  blocked-popup bar with actions at the right
+---------------------------------------------------------------------+
```

The bar counts tabs and windows the page tried to open without a click in it. **Allow** lets the tab
that was blocked open them from its current site until that tab moves to another site; other tabs and
sites are not affected. If a pop-up window of that tab was blocked too, **Allow** also covers that
window on its current site. A pop-up window follows the same rule: it needs a fresh click or key press inside
it for each tab or window it opens, and just gaining focus does not count.

### When the Tor overlay is open

```
+---------------------------------------------------------------------+
| [Tor status] [Reconnect]                                  [Close]   |  Tor overlay: status and reconnect left, close at top-right
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Page navigation and Editor switch — no entry: the measured browser toolbar draws neither generic control.
- URL suggestion, search-engine, page, page-zoom, downloads-popup, bookmarks-drawer, and Tor popup contents — no entry: transient surfaces. The browser facade separately lists `site-certificate-view`, which is available in the HTTPS site-info popover.
- Webview page controls — no entry: third-party browser content.

## Session-only pages

View Source, View Actual DOM, Show Resources, an image, a link from such a page, or a download a board
claimed opens a **session-only** page, marked with the Incognito icon on its tab. It is not saved or
listed in recent files, is gone when Persephone closes, and cannot be moved to another window or
duplicated. **Save As** writes a file that stays, but the page remains session only. A link followed
from it opens in Incognito, or in Tor when it came from a Tor page, unless you choose another destination. **Add to bookmarks** on a private page still
saves the bookmark.
Text you copy in a session-only page is not kept in Persephone's clipboard history.
