# US-2641: Split `browser-editor.md`

Epic: [EPIC-286](../../epics/EPIC-286.md).

## Goal

A reader finds the answer about the built-in browser in one read of one page, and the page says what the source does today.

## Background

- `doc/architecture/browser-editor.md` is 191,225 bytes (about 2,280 lines). The limit of EPIC-286 is 40,000 bytes for a page.
- The pattern is `doc/architecture/key-files.md` with `key-files/`: the old name stays as a router, the new pages are in `doc/architecture/browser/`.
- Proof that nothing is lost: `coverage.mjs browser-editor <new files and router>`, with the rows in `account/browser-editor.tsv`.

## Implementation plan

- [x] Create the eleven pages below by moving the text with a script.
- [x] Apply the corrections of "Wrong or outdated statements".
- [x] Turn `browser-editor.md` into the router.
- [x] Fix links, run `coverage.mjs` and `node scripts/docs-check.mjs`.
- [x] Add the numbers to this document.

### Map (old section -> new page, approximate size)

| New page | Old sections | Size |
|---|---|---|
| `browser/tabs-and-address-bar.md` | Tab Architecture (the three levels), Model Composition, toolbar order, reordering, grouping, activation history, creation and focus, URL bar, Favicon Handling, Page Tab Icons, Incognito Indicator | 10 KB |
| `browser/webviews-and-processes.md` | Overview, Process Architecture, Multi-Webview Rendering (all four parts), Data Flow 1-4, In-page translation, Why the Main Process Bridge, Why the Preload Script, Compatibility Shim, Build Configuration, User-Agent, Unseen mode, Common Pitfalls 1-10 | 19 KB |
| `browser/navigation-and-popups.md` | New Window Handling, rate limiting, Protocol blocking, `beforeunload`, JavaScript dialogs, Download limits, Saving a finished download | 17 KB |
| `browser/permissions.md` | Permission Policy | 10 KB |
| `browser/profiles-and-sessions.md` | Session Restore, Private sessions, Page owner, Profiles & Incognito, Partition Mapping, Windows SSO, Profile Settings, Clear Profile Data, Cache Cleanup | 13 KB |
| `browser/tor-and-proxy.md` | Tor Mode (all parts), Profile network, A missing profile | 20 KB |
| `browser/links-and-bookmarks.md` | Context Menu (all parts), Browser Panel Host, Link Integration (all parts), Bookmarks (all parts), Link Open Menu Helper | 20 KB |
| `browser/keys-and-view.md` | Keyboard Shortcuts (all parts), Page zoom, HTML Fullscreen, Cinema Mode | 16 KB |
| `browser/automation.md` | Scripting Facade, Browser Automation (MCP) and its parts, popup ownership and automation, pitfall 11 and the paragraph after it (agent tips) | 23 KB |
| `browser/test-powers-and-page-models.md` | Browser test powers: test run, storage state, routes, downloads, clipboard, clock; then page models (`.app`, WebMCP, site-info indicator, certificate) | 13 KB |
| `browser/site-extensions.md` | Site extension actions, Site extensions, Temporary test extensions, cross-host fetch | 11 KB |
| `browser-editor.md` (router) | What the subsystem is, three rules (routed pages fail closed; page-supplied URLs leave only through `BrowserPageLinkOpener`; main owns the guest and its policy), table "Question / Page" | 2.5 KB |

Removed: "Key Files" (19 KB). The key-files pages own the rows. One fact of its `events.ts` row is written nowhere else:
`browserUrlChanged` lets a handler claim a committed URL (board navigation return), and the tab then goes back. It goes into Data Flow 2.

### Wrong or outdated statements

Line numbers are of the old page. Files are under `src/`.

| Line | The page says | The source says | Correction |
|---|---|---|---|
| 58-64 | Toolbar order without zoom; a `controls` array is synced by position | `views/BrowserToolbarView.ts`: a zoom button follows the URL bar; there is no `controls` array | Add the zoom button, remove the array sentence |
| 87 | A typed URL creates a new tab group | `BrowserNavigationModel.navigate` uses the current tab | Remove "typed URL" |
| 197-201 | `preload-webview.ts` observes `<head>`; `browser-service.ts` attaches to the guest | `preload-webview/page-reporters.ts`; `main/browser/guest-registration.ts`, `BrowserGuest.ts` | Change the diagram text |
| 291-308 | `model.updateFromWebview(...)` | `BrowserGuestMessageRouter`, `BrowserEditor.updateTab` / `tabs.onFavicon` | Name the real methods |
| 381 | `registerAssetProtocol` in `main-setup.ts` | `registerAppAssetProtocol`, `main/app/app-asset-protocol.ts`, called by `main-services.ts` | Rename |
| 399-405 | `BrowserEditorView` handles the context-menu event | `BrowserWebviewModel.handleBrowserEvent` -> `showBrowserContextMenu` | Change the diagram text |
| 423-428 | Link and image items; Cut, Copy, Paste for every editable field | `webview-context-menu.ts`: also "Add to Bookmarks" and "Use Image for Bookmark"; the edit items depend on `editFlags`, and field Copy shows only without a selection | Complete the table |
| 650-662 | The shim and "the rest of the preload" are main-frame-only | `preload-webview.ts`: cinema, translation, exclusive access, visibility, notification click and protected media run in every frame | Correct the list |
| 716, 2241 | `PageTab` subscribes to favicons through `_iconHint` | No `_iconHint`; `BrowserEditor.getIconElement` draws Tor, Incognito or a globe in the profile colour, never a favicon | Remove the sentence and pitfall 5 |
| 876-917 | Media-key-system, among others, is allowed for every browser session; display capture is denied | `permissions/web-permission-rules.ts`: profile grants, Incognito uses the saved answer, Tor refuses. `permission-policy-service.ts`: the app session answers display media for the Transcript and audio-window grants, and has an audio-window microphone grant; a board frame gets media from its manifest grant | Make the prose agree with the rule table; correct the app-session paragraphs |
| 931-938 | File access refusals name Windows folders only | `file-system-access-policy-linux.ts` has its own list | Add one sentence |
| 1025 | `startButtons` prop on `TextField` | `InputView` `startSlot` | Rename |
| 1036 | Tor stops only after all consumers and the fetch grace period | `TorService.stopIfIdle`: the last page stops it at once; the 60 s grace follows only a fetch release | Correct |
| 1040 | Session restore brings Tor pages back | Private pages are never written to disk (`sessionOnly`); this state is for a moved or duplicated page | Keep it once, in the private-session text |
| 1076-1078 | The first webview mounts with `src` already set | `BrowserWebviewItemView`: `src` is set after the site-extension request rules are ready | Correct; the ordering reason stays |
| 1289-1291, 1308 | Clear data calls `clearStorageData` and `clearCache`; page close also clears service workers and CacheStorage | `browser-service.ts`: clear data uses `emptySession`; `clearCache` passes `storages: ["shadercache"]` only and keeps service workers and CacheStorage | Correct both |
| 1341-1347 | Only internal links search from the active page to the right, then left; Tor pages are always skipped | `browser-pages.ts`: the active page is tried first in both cases; `options.tor` reuses a connected Tor page of the same owner; a page with a failed route is skipped; a private or routed source picks the same route | Correct |
| 1404-1406 | An "Associate Bookmarks File" dialog | A "Bookmarks File" dialog with Select or Create; also shown when the configured file is gone | Correct |
| 1409-1414, 2229 | Callbacks `onLinkOpen` / `onGetLinkMenuItems` on `linkModel`; `BrowserEditor.addTab` | `LinkEditor.setEmbedding`: `adjustOpenLink`, `extraMenuItems`, `imageRoute`, `sourceSession`; `tabs.addTab` | Rewrite those lines |
| 1420, 1444 | The bookmarks drawer closes on a link click | Only Escape and the backdrop call `handleCloseBookmarks` | Remove "link click" (possible source bug, see Concerns) |
| 1426 | `meta[name="thumbnail"]` | `discoverImages`: `og:image`, `og:image:url`, `twitter:image`, `itemprop="image"`, `apple-touch-icon` | Correct the list |
| 1437 | Categories/Tags panel on the right of the drawer | `BookmarksDrawerView` puts the secondary views left of the list | Correct |
| 1466 | `MainPageView` sends `globalKeyDown` | `api/internal/KeyboardService.ts`, not while a modal dialog is open | Correct |
| 1470, 1484 | `Ctrl+F` is a root-only layer 3 shortcut | `BrowserShortcutTable`: scope `both` | Correct |
| 1474-1484 | Hotkey table | `main/app-shortcuts.ts`: zoom chords (`Ctrl` `+` `-` `0`) are taken in main too | Add the row |
| 1501-1506, 1521, 1768-1771 | Ctrl+F, Escape and WebMCP live in `preload-webview.ts` | `preload-webview/page-reporters.ts`, `preload-webview/webmcp-bridge.ts` | Rename |
| 2235 | `src` is set once, when the view is constructed | Set in `releaseInitialNavigation`, and again to recover a crashed tab | Correct |
| 2247 | Real pages get `#ffffff` | Theme token `color.background.webview` | Correct |

Names that no source file has but that are correct (`NEWNYM`, `ERR_PROXY_CONNECTION_FAILED`, `sendBeacon`,
`challenges.cloudflare.com`, `navigator.userAgentData`, `webmcp_2`, `windowOpenHandler`, `session.clearStorageData(...)`): the
backticks are removed or the real API name is used, so the name check of US-2639 passes.

History to remove: task ids (lines 113, 1175), "The renderer no longer rate-limits" (176), "Navigation changes no longer mirror" (466).

Repetitions to keep once, with a link: the navigation policy (626-634, again in Protocol blocking), the Tor restore (1040, 776),
the permission prose against the rule table (903-917), Escape in Cinema mode (1519-1521, 681-691).

### Checked and only moved

Checked against the source (main claims):

| Sections | Files read |
|---|---|
| Tabs, models, URL bar, toolbar | `BrowserEditor.ts`, `BrowserTabsModel.ts`, `BrowserNavigationModel.ts`, `url-display.ts`, `views/BrowserToolbarView.ts` |
| Webviews, data flow, preload, shim, UA | `BrowserWebviewModel.ts`, `views/BrowserWebviewItemView.ts`, `guest-registration.ts`, `BrowserGuest.ts`, `browser-service.ts`, `preload-webview/*` |
| Popups, protocol blocking, unload, dialogs, downloads | `popup-gate.ts`, `popup-policy.ts`, `navigation-scheme-guards.ts`, `browser-navigation-policy.ts`, `BrowserPageLinkOpener.ts`, `unload-guard.ts`, `page-dialog-guard.ts`, `download-request-limiter.ts` |
| Permissions, SSO | `main/permissions/*`, `session-partitions.ts`, `browser-partition.ts`, `session-request-hooks.ts`, `os/windows-sso.ts` |
| Tor, profile network, private sessions | `tor-service.ts`, `BrowserTorModel.ts`, `browser-network-service.ts`, `BrowserProfileNetworkModel.ts`, `private-session.ts`, `empty-session.ts`, `session-proxy.ts` |
| Links, context menu, bookmarks, keys | `browser-pages.ts`, `webview-context-menu.ts`, `BrowserBookmarksModel.ts`, `BrowserBookmarks.ts`, `BrowserPanelHost.ts`, `BrowserShortcutTable.ts`, `app-shortcuts.ts`, `KeyboardService.ts` |
| Automation timing and capability rules | `automation-timeouts.ts`, the automation target models, `cdp-child-sessions.ts`, `cdp-request-routes.ts` |

### Result

- Proof: `coverage.mjs` over the router and the 11 pages: 1,846 non-empty old lines, 1,620 kept, 101 reworded, 125 removed (the Key Files table), 0 without an account.
- Sizes (bytes): router 1,765; automation 24,034; links-and-bookmarks 20,619; tor-and-proxy 20,162; webviews-and-processes 18,517; navigation-and-popups 18,122; keys-and-view 15,600; test-powers-and-page-models 13,024; profiles-and-sessions 12,766; permissions 11,523; site-extensions 10,778; tabs-and-address-bar 9,964.
- Statements: the table above (27 rows) was corrected. The permission statements were compared entry by entry with `web-permission-rules.ts` and `permission-policy-service.ts`; three additions came from that (grant paths of the app session and board frames, the Linux file-access list, only the main frame raises the external-link bar).
- `docs-check.mjs`: no failure in these files. Two failures remain in `text-documents.md` and `overview.md`, which belong to other tasks.
- The stale comment in `src/renderer/core/state/events.ts` is fixed (comment only).

### Only moved, to be checked against the source

Names exist; behaviour was not traced. All paths are in `doc/architecture/browser/`.

| Page | Heading |
|---|---|
| `webviews-and-processes.md` | In-page translation; Unseen mode and guest visibility; Common Pitfalls 9 (DRM) |
| `keys-and-view.md` | Cinema Mode (Preload), the frame protocol |
| `automation.md` | Frame sessions; Shared input and actionability; Snapshots and refs; Page events, waits, and navigation; Network response inspection; Real popup ownership and automation; Automation pitfalls (agent tips) |
| `test-powers-and-page-models.md` | Browser test powers (test run, storage state, clipboard); Page models; Site permissions indicator and certificate |
| `site-extensions.md` | Site extension actions; Site extensions; Temporary test extensions; Site extension cross-host fetch |
| `links-and-bookmarks.md` | Exceptions; Markdown Link Context Menu; Encrypted Bookmarks |

## Concerns / Open questions

- Possible source bug: the bookmarks drawer stays open after a link click, while the page says that it closes. The page will say what
  the source does.
- Stale source comment: `renderer/core/state/events.ts` says that MainPage sends `globalKeyDown`; `KeyboardService` does.
- The page names differ from the suggested list: permissions and tab limits are two pages, and site-extension actions and page models
  are with their subjects, so that each page stays between 10 and 25 KB.

## Acceptance criteria

- Every new page is under 40,000 bytes; the router is at most 3,500 bytes.
- `coverage.mjs` ends with 0 lines without an account.
- `docs-check.mjs` reports no failure in these files.

## Links for the last pass

| File:line | Old link -> new link |
|---|---|
| `doc/architecture/scripting/app.md:163` | `../browser-editor.md` -> `../browser/site-extensions.md` |
| `doc/architecture/platform-capabilities.md:125` | `browser-editor.md` -> `browser/test-powers-and-page-models.md#site-permissions-indicator-and-certificate` |

The new pages link straight to `pages/page-model.md`, `pages/navigation.md` and `platform-capabilities.md`, which exist now.
`doc/standards/integration-tests.md:188` was changed by this task; `editor-guide.md:495` stays on the router.

## Files changed

| File | Change |
|---|---|
| `doc/architecture/browser-editor.md` | Becomes the router |
| `doc/architecture/browser/*.md` | 11 new pages |
| `doc/standards/integration-tests.md` | Link |
| `src/renderer/core/state/events.ts` | Stale comment |
| `doc/tasks/US-2641-split-browser-page/README.md` | This document |

## Second reading: automation

The claims of `automation.md`, `test-powers-and-page-models.md` and `site-extensions.md` (all in
`doc/architecture/browser/`) compared with `src/`.

| Page | Old statement | Correction | Source symbol |
|---|---|---|---|
| automation | `mouse.ts` and `AutomationSurface` ask for `automationCapabilities` | `action-pipeline.ts`, `mouse.ts`, `drag.ts` ask | `actOn`, `AutomationSurface.run` |
| automation | Browser and board targets are activated before actions | `ensureReady` loads the content; the page is not activated | `BrowserTargetModel.ensureReady`, `BoardTargetModel.ensureReady` |
| automation | The app target is refused while the active page is private | Any visible private page, a page from a user's private page, or a private dialog, menu or notification; agent callers only | `windowScreenRefusal` |
| automation | Stability across two animation-frame measurements | Three box measurements over two frames | `resolveActionablePoint` |
| automation | `requestAnimationFrame` is used only for the stability check | Also the pre-press settle and the default `waitForFunction` polling | `waitForTargetFrame`, `waitForFunction` |
| automation | Electron `sendInputEvent` for a chord | Control, Alt, Meta chords and keys, F5, F12 | `keyInputRoute` |
| automation | Hover forces `:hover` in browser pages | Browser pages and boards | `BoardTargetModel.automationCapabilities` |
| automation | `select()` gets pointer actionability and hit-testing | No pointer hit test | `selectOption` |
| automation | The default dismiss policy handles dialogs | The configured policy, `dismiss` by default | page dialog policy |
| automation | Dialog policy on browser and board targets | Boards read and answer dialogs; only browser pages take a policy | `BoardEditorFacade.dialogs` |
| test powers | Tiers are declared in `browser-editor-facade-definitions.ts` | Also in the sub-facade files | `BrowserClipboardFacade`, `BrowserClockFacade`, `BrowserStorageFacade` |
| test powers | Routes are removed when cleared or at test cleanup | Also when `times` is used up and when the tab closes | `cdp-request-routes.ts` |
| test powers | The host signal is installed for a registered model | Installed by every probe | `BrowserPageRemote.probeGeneration` |
| test powers | WebMCP calls use `getTools()` / `executeTool()` | Calls use `executeTool()` | `webmcp-bridge.ts` `handle` |
| test powers | Indicator suppressed in Incognito and Tor | Only on such pages the agent did not open | `BrowserPageRemote.indicator`, `agentMayAccessBrowserPage` |
| test powers | `BrowserEditor.getCertificate()` | `BrowserSitePermissionsModel.getCertificate()` | `BrowserSitePermissionsModel` |
| test powers | Tab id captured when the popover action started | Captured when the popover was opened | `BrowserSitePermissionsModel.open` |
| site extensions | Browser webview state accepts the context | `SiteActionDocument` accepts it | `SiteActionDocument.acceptsContext` |
| site extensions | Selection, privacy, trust, actions and fetch are controller work | Controller selects; sources hold policy; the document handles actions and fetch | `SiteExtensionSource.isAllowed`, `SiteActionDocument` |
| site extensions | Extensions do not run until trusted | Saved extensions; temporary ones need no trust | `TemporarySiteExtensionSource.isAllowed` |
| site extensions | An unknown page key is refused | A key of a page the sender does not host is refused | `BrowserGuestRegistry.pageSession` |

Not settled from the source:

- Chromium and Electron behavior: the runtime passing a site's script CSP, frame request attribution, clipboard events
  with no data, mouse input dropped before a window draws, a stopped frame session.
- Publication order of request rules between renderer windows (the page already says it is not verified).
- Popup rate limit and nested-window gate (`popup-gate.ts`), and every path named as destroying owned pop-ups.

## Second reading: other sections

Translation, unseen mode, cinema, bookmarks and link sections in `doc/architecture/browser/`, checked against `src/`.

| Page | Old statement | Correction | Source symbol |
|---|---|---|---|
| webviews-and-processes | Translation chooses a source language and the configured target | It chooses the source; the target comes from `browser-translate-target` | `BrowserTranslationController.activate` |
| webviews-and-processes | Unseen mode alone keeps guests visible | A browser-session guest is kept visible without the mode | `BrowserSessionNavigationLock`, `unseenMode.keepGuestVisible` |
| webviews-and-processes | Production builds require VMP signing | Windows and macOS builds; signs when `VMP_SIGN` is `true` | `scripts/vmp-sign.mjs` `afterSign` |
| links-and-bookmarks | Default Browser calls `shell.openExternal(href)` | `openRawLink` with `browserMode: "os-default"`, which ends there | `appendLinkOpenMenuItems`, `content/open-actions/browser.ts` |
| links-and-bookmarks | Internal, profile and Incognito items (other calls) | `openRawLink` with `browserMode` `internal`, `profile:<name>`, `incognito` | `appendLinkOpenMenuItems` |
| links-and-bookmarks | Local markdown links are intercepted | Only on a plain left click | `MarkdownBodyView.onLinkClickCapture` |
| links-and-bookmarks | `showPasswordDialog({ mode: "decrypt" })` | `ui.password({ mode: "decrypt" })` | `BrowserBookmarks.init` |
| links-and-bookmarks | `init()` returns `false` if the user cancels | Also when the password is wrong | `BrowserBookmarks.init` |

Not settled from the source:

- DRM without VMP signing working on test pages but not on Netflix or Disney+ (external behavior).
