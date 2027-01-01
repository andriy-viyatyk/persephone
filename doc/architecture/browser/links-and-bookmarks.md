# Browser context menu, links and bookmarks

The page context menu, where an opened link goes, and bookmarks.

## Context Menu

The webview's right-click context menu is intercepted in the main process and relayed to the renderer for display as the app's popup menu.

### Flow

```
Main Process                          IPC                       Renderer
─────────────                    ──────────────          ────────────────────────
webContents                      BrowserChannel          BrowserWebviewModel
  context-menu event         →     .event            →     handleBrowserEvent
  event.preventDefault()           type: "context-menu"     → showBrowserContextMenu (SVG probe)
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
| `linkURL` present | Open Link in New Tab (through `BrowserPageLinkOpener`, page-open policy), Copy Link Address, Add to Bookmarks |
| `srcURL` + `mediaType === "image"` | Open Image in New Tab (through `BrowserPageLinkOpener`; local sources refused), Copy Image Address, Use Image for Bookmark |
| `selectionText` present | Copy (uses the renderer's main-process clipboard helper) |
| `isEditable` | Cut and Paste per `editFlags`; Copy too when there is no selection (uses `webview.cut/copy/paste()` with `webview.focus()`) |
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
- **Copy for selections:** Uses the renderer's helper, which writes through main-process IPC, instead of `webview.copy()` because the webview loses focus when the popup menu opens. Renderer-owned writes should use the native path for focus independence and compatibility with other history tools; see [Clipboard writes](../../standards/coding-style.md#clipboard-writes). Native webview editing commands, including a page's own Ctrl+C, are still captured by the clipboard watcher: Chromium owns those writes through Electron's main-process pid, which the watcher trusts only for its `CanIncludeInClipboardHistory` marker. Its explicit `ExcludeClipboardContentFromMonitorProcessing` marker remains authoritative.
- **Popup dismissal:** Webview clicks don't bubble to the renderer DOM. A transparent overlay (`data-webview-click-overlay`) lies over the webview area while a popup menu is open, so that a click reaches the renderer's `document` and the kit closes the menu.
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
identities because `panelEditors` returns a fresh array. It is mounted in both `BlankPageLinksView` and `BookmarksDrawerView`.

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
1. **Prefer the active page** if it is already a matching browser tab
2. If not, search pages to the **right** of it, then to the **left**
3. If still not found: create a new Browser page (using the default profile) as the last tab

**External links** (IPC from main process via `eOpenExternalUrl`, e.g. default browser registration):
1. **Prefer the active page** if it's already a matching browser tab
2. If not, search **all pages** (left to right) for a matching browser tab
3. If still not found: create a new Browser page (using the default profile) as the last tab

For existing browser tabs: if the tab has only one empty (`about:blank`) internal tab, `navigate(url)` reuses it; otherwise `addTab(url)` creates a new internal tab.

**Matching criteria:** by default a page takes a link only when it is not private (no Incognito or Tor). With `options.incognito` only an Incognito page of the same owner (`openedByAgent`) matches; with `options.tor` only a connected Tor page of the same owner. A page whose route failed with a reason is skipped. A link from a private or routed page keeps that route (`sameRouteOptions`), and a missing named profile is refused.

Pages transiently owned by a board's Run action are excluded from both internal- and external-link
searches. They are opened through the board page lifecycle using
`persephone.openRawLink(url, { editor: "browser-view", reuseKey })`, which scopes reuse to the
board root and key. Reopening the same URL hard-reloads the active Browser tab so regenerated local
HTML is picked up; changing the URL navigates the owned page instead. URL identity is case
sensitive for web paths and queries, while scheme and host are normalized for comparison (and file
URL paths are case folded).

### Markdown Link Context Menu

Right-clicking a link in Markdown Preview shows additional items for external URLs (http/https) via the shared `appendLinkOpenMenuItems()` helper:
- "Open in Default Browser" — `openRawLink` with `browserMode: "os-default"`, which ends in `shell.openExternal`
- "Open in Internal Browser" — `openRawLink` with `browserMode: "internal"`, then `openUrlInBrowserTab`
- Per-profile items — `browserMode: "profile:<name>"` for each configured browser profile
- "Open in Incognito" — `browserMode: "incognito"`

### Exceptions

- **About card links** (repository, issue reporting, and downloads) continue to use the OS default browser or the update flow as appropriate. The About guide browser handles application-guide links in-pane; its **Open in tab** action uses the `persephone-guide://` content pipeline.
- **HTML Preview** follows links to a `#` address of the previewed document and blocks all other link navigation
- **Browser Editor** has its own link handling (new internal tabs, context menu) — not affected
- **Local markdown links in Markdown Preview** are, on a plain left click, intercepted in the renderer and navigate the **current page** in place (with a per-page Back history) — they never reach the main-process `will-navigate` → new-tab path above. Only non-markdown and external links from the Markdown view use the routing described here. See [Pages Architecture → Markdown in-page navigation](../pages/navigation.md#markdown-in-page-navigation).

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
its resource and the resolved bookmark-file path. If no path exists, or the configured file is gone, it shows the
"Bookmarks File" dialog (Select a file or Create file). It then creates `BrowserBookmarks(filePath)` and initializes it with a password dialog
when needed. `resolveBrowserProfile(state).setBookmarksFile(path)` persists the selected path to the
same setting or profile that supplied it.

After initialization, `BrowserBookmarksModel.configureBookmarks` calls `linkEditor.setEmbedding`:
- `adjustOpenLink` modifies the link event data before it enters the `openRawLink` pipeline: sets
  `target: "browser"` and `browserPageId` to the owning browser page, and `browserTabMode: "navigate"` when the
  active tab is blank. The HTTP resolver's browser branch then routes the URL to that page (otherwise a new tab).
- `extraMenuItems` returns an "Open in New Tab" item that calls `tabs.addTab(url)`. These items are prepended to
  the link context menu (before "Edit").
- `imageRoute` and `sourceSession` give the editor the page's route and privacy.

### Three Entry Points

- **Blank page overlay** — when a tab shows `about:blank` and bookmarks are loaded (not encrypted), the `BlankPageLinksView` renders the Link Editor over the empty webview. Has its own toolbar (with breadcrumb, view mode, search). Disappears when user navigates to a URL.
- **Star button (☆)** in the URL bar — quick bookmark add/edit. Empty star when URL not bookmarked, filled star when bookmarked. Opens Edit Link Dialog with URL/title prefilled and discovered images. Everything the handler does before the dialog is async (bookmark-file setup, favicon caching, the page image probe), so it is guarded by a `starClickBusy` flag: without it, a user clicking again because nothing has appeared yet gets one dialog per click, all opening together once the awaits settle.
- **"Open Links" button** on the toolbar — opens the `BookmarksDrawerView`, a right-anchored overlay with the full Link Editor. Link clicks navigate to the URL (in current tab if `about:blank`, otherwise new internal tab).

### Image Discovery

Images for bookmarks are collected from multiple sources:

1. **Meta tags** — `og:image`, `og:image:url`, `twitter:image`, `itemprop="image"` and `apple-touch-icon` extracted via `executeJavaScript` on the webview, bounded by `IMAGE_DISCOVERY_TIMEOUT` (1 s) — see [Bounding page probes](#bounding-page-probes)
2. **Click tracking** — the preload script captures all `<img>` URLs inside clicked `<a>` elements and sends them via `ipcRenderer.sendToHost("clicked-images", urls)`
3. **Per-tab image tracking** — `trackedImagesRef` stores discovered images per internal tab with navigation levels (level 0 = current page, level 1 = previous page, level 2 = two pages back; levels > 2 are dropped)
4. **Context menu** — "Use Image for Bookmark" pushes an image URL to level 0; "Add to Bookmarks" captures href, imgSrc, and title from the right-clicked element

All discovered images are merged (deduplicated) and passed to the Edit Link Dialog.

Only source 1 reads the live page, and it is the one that can be slow. The URL, title and favicon the dialog needs all come from the browser's own tab state, so a page that cannot answer costs image *suggestions* and nothing else.

### BookmarksDrawer

A right-anchored native overlay that renders the Link Editor with Categories/Tags panel on the left of the list. Key behaviors:

- Initial width = 60% of the browser page, resizable with the kit's `Splitter`, which leaves 60 pixels beside it
- The width is in the state of the browser page
- The parent builds drawer props at use time. The drawer may recover a zero initial width during
  `mount()` by writing the measured width back to browser state, so a post-mount update must read
  the current state rather than reuse a pre-mount props snapshot.
- Closes on Escape or backdrop click

### Embedded Link Editor Composition

The browser embeds native Link Editor views for toolbar, body, secondary views, and footer content.
To support multiple simultaneous instances (blank page overlay + BookmarksDrawer), each native
composition owns its own DOM hosts while the shared `TextFileModel` remains the data source.

### Encrypted Bookmarks

If the `.link.json` file is encrypted, `BrowserBookmarks.init()` detects this via `isEncrypted(content)` and calls `ui.password({ mode: "decrypt" })`. This is the same async password dialog used by the text editor's encryption feature. If the user cancels or the password is wrong, `init()` returns `false` and the bookmarks are not loaded. The `silent: true` option skips the dialog entirely (used by eager preload).

## Link Open Menu Helper

`appendLinkOpenMenuItems()` in `src/renderer/editors/shared/link-open-menu.ts` is a reusable function that appends "Open in..." browser menu items to a `MenuItem[]` array. It generates items for: OS default browser, internal browser, all configured user profiles, and incognito. Used by Link Editor (list, tiles, pinned links) and Markdown Preview link context menus.

Additionally, `LinkEditorEmbedding.extraMenuItems` lets the host (e.g., browser editor) inject custom menu items at the top of the link context menu. Items returned by it are prepended before the "Edit" item with a separator. Tree context menus (`ui/link-menus/tree-context-menus.ts`) use the helper too.
