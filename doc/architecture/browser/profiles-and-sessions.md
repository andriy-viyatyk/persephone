# Browser profiles and sessions

Profiles, Incognito, partitions, private sessions, restore and clearing of data. Proxy routes: [Tor and proxies](tor-and-proxy.md).

## Session Restore

`getRestoreData()` saves each internal tab with its committed URL. Navigation events update `tab.url` directly, so restore data and the active-tab summary do not depend on a separate current-URL map or top-level URL mirror. `applyRestoreData()` restores them with fresh internal tab IDs and ensures each tab has a `groupId` (assigning a new one if missing for backward compatibility). The active tab is identified by index position during restore and is the only restored tab initially materialized; other tabs retain saved URL, title, favicon, and settings until activation or explicit guest automation access. Transient loading, audible, and back/forward flags reset on restore because they describe live guest state. Mute intent and zoom are retained and applied when a guest is created. The profile name is also saved/restored.

Navigation history (`navHistory` on each `BrowserTabData`) is persisted as part of the tab state via `getRestoreData()`. Search history is stored separately per profile in the app data folder using `SearchHistoryStorage` (file-based, max 2000 entries).
The file is the truth: each write reads it first, so a window with an old list cannot bring removed entries back. "Delete
profile" and "clear data" remove it (`searchHistoryManager.delete`), and main empties the session with `emptySession`. A
profile that is no longer listed keeps no history, and its open pages load nothing (see
[A missing profile](tor-and-proxy.md#a-missing-profile)).

### Private sessions stay off disk

Incognito and Tor pages (`isPrivateBrowserSession()` in `agent-access.ts` is the one rule) leave
nothing in the app data folder, matching Chrome:

- **Window state.** The browser row in `register-editors.ts` declares
  `EditorDefinition.sessionOnly`; `PagesPersistenceModel` drops every page holding such an editor
  when it writes `openFiles<N>.json` (with any grouping or active-page reference to it) and when it
  reads one written by an older build. A private page therefore never reaches the file — not even
  before a crash — and does not reopen after a restart. `getRestoreData()` itself still returns the
  full state, because dragging a page to another window and Duplicate use it in memory; a Tor page
  arriving that way starts with one blank tab, `torStatus: "disconnected"` and the Reconnect overlay (no auto-connect).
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
`text.open` capability. See [Private and routed pages](../pages/page-model.md#private-and-routed-pages).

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

### Clear Profile Data

The renderer can clear all browsing data for a partition via `ipcRenderer.invoke(BrowserChannel.clearProfileData, partition)`. The main process handler (`browserService.clearProfileData`) empties a persistent browser-profile session with `emptySession` (connections, storage, caches, code cache, shared dictionaries, host resolver cache, auth). This is used in two places:
- "Clear data" button on each profile row in Settings
- Profile deletion (confirmation dialog). The data is emptied first, so a failure keeps the profile; then the entry is
  removed, which stops the profile's open pages in every window, and main retires the partition and empties it again
  once those pages are gone, with its saved site permissions. A new profile with the same name waits for that: its
  first page gets its route after the old data is gone. Data shared with another profile's folder is kept

### Automatic Cache Cleanup on Page Close

When a browser page is closed (disposed), its HTTP cache, V8 code cache, shared dictionary cache
and GPU shader cache are automatically cleared via
`BrowserChannel.clearCache`. The clear is scoped to page caches; cookies, localStorage, IndexedDB,
File System, and sessionStorage are preserved so users stay logged in. Service workers and CacheStorage are kept too: another open page of the profile uses them.

The `clearCache` IPC handler runs four operations in parallel:
- `session.clearCache()` — HTTP disk cache (scripts, images, stylesheets)
- `session.clearCodeCaches({})` — V8 compiled bytecode cache
- `session.clearSharedDictionaryCache()` — shared compression dictionaries
- `session.clearStorageData({ storages: ["shadercache"] })` — GPU shader cache

Skipped for incognito and Tor pages since they use non-persistent partitions (no `persist:` prefix = memory-only).

**Disposal lifecycle:** `page.dispose()` is called from the `onClose` callback in `PagesModel.ts`, which fires when the user closes a tab, and by `PageTransfer` for a page that moved to another window. For a moved page `BrowserEditor` has `movedOut` set and keeps the profile caches, which the page in the target window uses.
