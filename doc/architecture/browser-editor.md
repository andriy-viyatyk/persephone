# Browser Editor Architecture

The browser editor shows web pages in Chromium `<webview>` elements, with its own internal tabs. It spans three
processes (guest page, app renderer, main). Read the page that answers your question before you change it.

Rules that every change must keep:
- A page with a proxy route or Tor fails closed: no traffic goes direct when the route is down.
- A URL that a page supplies leaves it only through `BrowserPageLinkOpener`.
- Main owns the guest, its navigation policy and its permissions; the renderer presents them.

| Question | Page |
|---|---|
| Tabs, models, toolbar, URL bar, icons | [Tabs and address bar](browser/tabs-and-address-bar.md) |
| Processes, webview creation, data flow, preload, User-Agent, pitfalls | [Webviews and processes](browser/webviews-and-processes.md) |
| Protocol blocking, popups, dialogs, downloads | [Navigation and popups](browser/navigation-and-popups.md) |
| Site permissions | [Permissions](browser/permissions.md) |
| Profiles, Incognito, partitions, private sessions, Windows SSO, clearing | [Profiles and sessions](browser/profiles-and-sessions.md) |
| Tor and proxied profiles | [Tor and proxies](browser/tor-and-proxy.md) |
| Context menu, link opening, bookmarks | [Links and bookmarks](browser/links-and-bookmarks.md) |
| Shortcuts, zoom, fullscreen, Cinema mode | [Keys and view](browser/keys-and-view.md) |
| Automation, scripting facade | [Automation](browser/automation.md) |
| Test powers, page models (`.app`, WebMCP) | [Test powers and page models](browser/test-powers-and-page-models.md) |
| Site extensions | [Site extensions](browser/site-extensions.md) |

Files of the subsystem: [browser editor](key-files/browser-editor.md), [browser in main](key-files/browser-main.md).
