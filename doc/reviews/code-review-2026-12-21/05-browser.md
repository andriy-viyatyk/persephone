> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 05 Browser

Reviewed at HEAD `0bdca988` plus the uncommitted US-2437 work (which does not touch this area). Finding prefix: BRW.

## Summary

**Verdict: Mixed, leaning Good.** The security design is strong, and the 2026-12 round landed as claimed. The
remaining bugs sit at the edges: who may read a private page's records, how long a private session lives, and what
happens when a guest registers again.

**What is good:**

- `pageOwnerOf()` (`src/main/browser/page-owner.ts`) really is the one answer to "whose page is this". Downloads,
  prompts, popups and process metrics use it.
- The small hardening classes (`UserActivation`, `BrowserPopupGate`, `DownloadRequestLimiter`, `BrowserUnloadGuard`,
  the page dialog guard) each do one job and are easy to read.
- `src/shared/browser-navigation-policy.ts` is one scheme policy used by both processes.
- `SiteExtensionSource` removed the saved/temporary branching; `BrowserSiteExtensionController` is 433 lines now.
- `tabReleased` and `PageRemoteTabState` fixed per-tab teardown. I found no per-tab map that survives a closed tab.
- `session-src` / `profile-src` handles, the client-certificate rule and the "retire, never set direct" Tor rule are
  careful and well explained in comments.
- The guest preload exposes no privileged function to the page. It only sends small, parsed messages to the host.

**The three biggest problems:**

1. **Private pages leak through side doors.** `main.networkLog` gives any agent the full URLs of the user's Incognito
   and Tor pages (B1). Content opened out of a private page becomes an ordinary saved page (B2). A private session
   stays alive when its page is moved or its window closes (B3).
2. **Re-registering a guest on every `dom-ready` cancels live state.** A permission request made while a page is still
   loading is denied, and its bar stays on screen but does nothing (B4). The same lifecycle needs `previous`,
   `keepCdpState` and the "pending" owner to work around it (BRW-3).
3. **Identity rules are derived twice.** The permission store reads the profile name from an on-disk folder name, while
   Settings uses the display name. For a profile whose name has a capital letter the two never match, so saved
   permissions cannot be listed or revoked (B5).

## Coverage

**Read in full:** all of `src/main/browser/` and `src/main/browser-session/`; `browser-service.ts`,
`browser-service-composition.ts`, `browser-network-service.ts`, `browser-dom-snapshot.ts`; the `download-*`,
`permission-policy-service`, `site-permission-store`, `media-grants`, `network-logger`, `session-proxy`,
`session-src-protocol`, `routed-fetch-protocol`, `html-preview-protocol`, `client-certificate-policy` and
`site-extension-*` files in main; `src/preload-webview*`; `src/site-extension-*.ts`; `src/shared/browser*` and the
session types; `src/ipc/browser-ipc.ts` and the guest message files; `src/renderer/api/` `browser-*`,
`browser-sessions/`, `downloads.ts`, `video-session-store.ts`; about 60 of the 83 TypeScript files directly in
`src/renderer/editors/browser/`, including every model and controller; `editors/html/`; `editors/video/` except
`VideoView.ts`.

**Read because a trace led there:** `tor-service.ts`, `windows-sso.ts`, the network and process parts of
`main/mcp/ai-vision/`, `BoardSourceInbox`, `page-scheme-handoff`, `open-request`, `recent.ts`, parts of
`PagesLifecycleModel`.

**Skimmed:** `one-shot-frame-grant.ts`, `file-system-access-policy.ts`, `browser-registration*.ts`,
`BrowserTabsPanel`, `BrowserBookmarks`, `BrowserPanelHost`, `site-extension-request-rules.ts`,
`site-extension-validation.ts`, `site-extension-hosts.ts`, `site-runtime-contract.ts`, `ipc/browser-network-ipc.ts`,
`doc/architecture/browser-editor.md` (the sections on private sessions, downloads, permissions, routing, unload).

**Not opened:** `VideoView.ts`, `UrlSuggestionsDropdown`, `BookmarksDrawer`, `browser-clock-script.ts`,
`page-clipboard-recorder.ts`, the bodies of `BrowserSiteActionsView`, `BrowserUrlDisplayView`, `PageZoomPopover` and
`BrowserTranslationPopoverContentView`, `src/main/cdp/` (area 06), CSS files.

Nothing was run. All findings come from reading code.

## Bugs

### BRW-B1: `main.networkLog` shows agents the URLs of the user's Incognito and Tor pages

- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/main/mcp/ai-vision/main-services.ts:185-196`; `src/main/network-logger.ts:262-282`; rows at
  `main-services.ts:75-79`
- **Trigger -> result:** The user browses in an Incognito or Tor page. An agent calls `main.networkLog.keys`, then
  `main.networkLog.get(key)`. It gets every request URL (with query), referrer, time and status of that page. `clear`
  also works on it.
- **Why it happens:** `logRequest()` stores entries for every registered guest and popup, private or not.
  `getNetworkLogSnapshot()` returns all keys and `getNetworkLogMetadata()` returns `url` and `referrer` with no owner
  check. The node adds no check either. Every other agent path refuses private pages: `main.runtime.processes` shows
  `[private page]` (`main-process-metrics.ts:7,57`), `getDownloads()` filters, and the browser facade uses
  `BrowserAgentGate`. This is the same kind of leak as BUG-3 of the 2026-12 review, in the next node.
- **Fix:** Give each page log its owner and an `isPrivate` fact when it is created. The agent functions skip private
  logs and answer an unknown key and a private key the same way. The renderer handler
  (`ipc/main/network-logger-handlers.ts`) keeps full access for the app window. `networkLogger` in the settings-gated
  `main.script` scope uses the same functions and gets the filter too. See BRW-1.

### BRW-B2: Content opened out of a private page becomes an ordinary page that is saved to disk

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/browser/browser-page-menu.ts:22-44,57-88`; `webview-context-menu.ts:231-277`;
  `BrowserPageLinkOpener.ts:46-58`; `src/main/download-service.ts:238-258` with
  `src/renderer/api/internal/RendererEventsService.ts:138-148`; `src/renderer/api/pages/PagesLifecycleModel.ts:406`
- **Trigger -> result:** In an Incognito or Tor page:
  - "View Source", "View Actual DOM" or "Open SVG" opens a normal text page with the page's content and title.
  - "Show Resources" opens a normal Link page. Its network links are full `curl` commands with the request headers,
    so they can hold session cookies.
  - "Open Image in New Tab" on a direct Incognito page opens an image page with the URL.
  - A download that matches a board's URL mask opens the board by itself, with the private URL.

  These pages are written to the window state and come back after a restart. An agent that may not read the private page
  can read them.
- **Why it happens:** Only `EditorId.browserView` declares `sessionOnly` (`register-editors.ts:166-168`). Text, Link,
  image and board pages do not know they came from a private page. For the board case, `createLinkData()` carries the
  URL, `cleanForStorage()` (`src/shared/link-data.ts:58`) removes the session handle but keeps the URL, and `openFile()`
  calls `recent.add(filePath)`, which writes the URL to `recentFiles.txt`. The board's `sourceRestoreBlocked` flag stops
  a later re-fetch, but not the write. US-2141 promises that private pages leave nothing in the app data folder.
- **Fix:** Add a "session only" flag to the page itself, set by the opener, and let `PagesPersistenceModel`, the recent
  list and the agent page rules respect it. Until then, skip `recent.add` when a `sessionHandle` is present, leave out
  cookie and authorization headers from "Show Resources" on private pages, and say in the menu that the result is saved.

### BRW-B3: An Incognito or Tor session outlives its page when the page moves to another window or its window closes

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/pages/PagesLifecycleModel.ts:553-567`; `src/renderer/editors/base/EditorModel.ts:199`;
  `src/renderer/editors/browser/BrowserProfileNetworkModel.ts:163-171`; `BrowserTorModel.ts:96-106,144-150`;
  `src/main/browser-network-service.ts:126-131`
- **Trigger -> result:**
  - Drag an Incognito page to another window: it starts there with a new partition, but the old one is never emptied.
    Its cookies, storage and cache stay in memory until the app quits.
  - Drag the only Tor page: the old partition stays in `activePartitions`, so `tor.exe` keeps running after the last
    Tor page closes, until the source window closes.
  - Close a window that shows an Incognito page while the app keeps running: that session is not emptied either.
- **Why it happens:** `movePageOut` disposes only editors whose `keepAliveOnNavigation()` is true. `BrowserEditor`
  inherits `false`, so its `dispose()` never runs. The settings watchers, the global key listener and the IPC listener
  of the old editor leak too. On a window close only `BrowserTorModel` listens to `windowClosing`; nothing sends
  `browser-network:release` for Incognito.
- **Fix:** Dispose every editor of a page that was moved out (the page is rebuilt from its descriptor). Move the end of
  a private session into main, tied to the host renderer, so a crash or a closed window also releases it. See BRW-2.

### BRW-B4: A permission request made while a page is loading is denied, and its bar stays on screen but does nothing

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/browser-service.ts:95`; `src/main/browser/BrowserGuest.ts:383-386`;
  `src/main/browser-service-composition.ts:6-11`; `src/renderer/editors/browser/BrowserWebviewModel.ts:33-55`
- **Trigger -> result:** A page asks for location or notifications from a script that runs before `DOMContentLoaded`.
  - In a tab that already showed a page: the prompt bar appears, then the page gets "denied" at `dom-ready`. The bar
    stays. Clicking **Allow** does nothing and saves nothing.
  - In a new tab: the request is denied at once with no bar.
- **Why it happens:** The renderer registers the guest again on every `dom-ready`. `registerWebview` calls
  `browserGuests.unregister(key)`, which disposes the old `BrowserGuest`, and `dispose()` calls
  `settlePermissionRequests(webContents)`, which denies every pending request of that webContents. The renderer clears
  its bars only on `did-start-navigation`, which has already passed. For a new tab the guest is not registered yet, so
  `owner.kind` is `"pending"` and the handler returns false.
- **Fix:** Do not settle requests when the same webContents registers again. Hold a request from a pending webview until
  it registers or navigates. BRW-3 removes the cause. Also tell the renderer when main settles a request, so a dead bar
  cannot stay.

### BRW-B5: Saved site permissions of a profile with a capital letter or a space cannot be listed, revoked or deleted

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/site-permission-store.ts:22,181-192`; `src/renderer/api/browser-profiles.ts:39-44,66-78`;
  `src/main/browser-service.ts:265-280`
- **Trigger -> result:** Create a profile named "Work", allow the camera for a site, then open Settings: no permission is
  listed, and "Revoke site permissions" does nothing. Delete the profile: the grant stays in
  `browser-permissions.json`. A new profile named "Work" (or "work") gets the camera grant back.
- **Why it happens:** `profileNameFor()` takes the name from the session's storage folder. Electron writes that folder
  in lower case with escapes (a read-only look at the local app data folder confirmed the lower case). Decisions are
  therefore stored under `work`. Settings asks for `"Work"`, so `hasSavedProfile()` is false and list, remove and clear
  return early.
- **Fix:** One function in `src/shared/browser-partition.ts` that turns a profile name into its storage key, used by
  both sides. Existing files already hold the lower-case keys, so no migration is needed. See BRW-5.

### BRW-B6: Results of a site action ignore the page's proxy or Tor route

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/browser/SiteActionResults.ts:14-35`; `src/renderer/editors/video/video-pages.ts:7-20`;
  `VideoStreamSession.ts:99-113`
- **Trigger -> result:** On a page of a proxied profile, run a site-extension action that returns a video, URL or link
  list. The video page asks main to stream the URL over a direct connection, so the site sees the real address. The
  same happens on a Tor page with a temporary extension.
- **Why it happens:** `openSiteActionResult()` is stateless and never looks at the page's route. The sibling "Open
  Image" path does (`BrowserPageLinkOpener.ts:51-57`), and "Show Resources" removes thumbnails for the same reason
  (`browser-page-menu.ts:78-81`). `fetchSiteExtensionText` also uses the page session on purpose.
- **Fix:** Pass the page's network model to the opener. On a routed page open `url` results as a tab in the same page,
  and refuse a video (or stream it through a session handle) with a clear message. See BRW-6.

### BRW-B7: A Tor page stays usable when its proxy could not be set

- **Severity:** Medium   - **Status:** PLAUSIBLE (the missing block is confirmed; I could not establish how often
  `setProxy` fails)
- **Where:** `src/renderer/editors/browser/BrowserEditor.ts:274-287`; `BrowserEditorView.ts:147-149`
- **Trigger -> result:** A Tor page is moved to another window or duplicated, and `tor:arm` rejects. The overlay shows
  the error, but the webview is still mounted and the URL bar still works. Typing an address loads it in a session that
  has no proxy, from the real address.
- **Why it happens:** With `retryOnFailure` false, `armTorProxy()` catches the error and only sets `torStatus` and the
  log. The view skips webviews only for `state.networkError`, which only profile and Incognito pages set. A profile page
  is fail-closed here; a Tor page is not. Main has no check that a `browser-tor-` partition is armed.
- **Fix:** Treat "Tor not armed" like `networkError`: no webview until arming succeeds. See BRW-7.

### BRW-B8: A page can use a permission of the site the user is going to

- **Severity:** Medium   - **Status:** PLAUSIBLE (depends on `webContents.getURL()` returning the pending address during
  a navigation the host started; that is how I remember Electron working, but the repo cannot prove it)
- **Where:** `src/main/permission-policy-service.ts:51-53,157-158,222-226`; also
  `src/main/browser/popup-gate.ts:34-45`
- **Trigger -> result:** The user is on site A and types the address of site B, which has a saved "Allow". While B is
  still connecting, A's script asks for the same permission. The check may use B's saved answer, and a prompt would name
  B.
- **Why it happens:** Both handlers take the top-level origin from `webContents.getURL()`. For a main-frame request
  `requesterIsTopOrigin()` returns true without comparing the origins.
- **Fix:** Use the committed document: `webContents.mainFrame.origin`, and require it to equal
  `normalizeOrigin(details.requestingUrl)` for main-frame requests. Put this in one helper, `committedTopOrigin()`, and
  use it in `BrowserPopupGate` too.

### BRW-B9: A same-document navigation cancels an open permission prompt

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/browser/BrowserGuest.ts:128-134`; `src/renderer/editors/browser/BrowserPromptsModel.ts:78-86`
- **Trigger -> result:** A single-page app asks for the microphone and then updates its URL with
  `history.replaceState`. The request is denied and the bar disappears before the user can answer. The site believes
  the user said no.
- **Why it happens:** `did-start-navigation` settles requests for every main-frame navigation; `inPlace` is known but
  not used. The renderer does the same. Chrome keeps prompts across same-document navigations.
- **Fix:** Settle only when `!inPlace`, and make `clearTab(tabId, true)` keep permission prompts.

### BRW-B10: A page can open a popup window that the user cannot close

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/browser/popup-policy.ts:74-108`; the only `will-prevent-unload` handler is
  `BrowserGuest.ts:140`
- **Trigger -> result:** A page opens a popup that has a `beforeunload` handler, and the user clicks inside it once. The
  window's X now does nothing, with no message. The popup goes away only when its tab closes.
- **Why it happens:** Electron silently cancels the close when nobody handles `will-prevent-unload` (our own document
  says this, `browser-editor.md:1445`). `BrowserUnloadGuard` is created only for tab guests.
- **Fix:** Handle the event in `guardPopupWindow`: ask once with the same message, and close on "Leave". A second click
  on X can simply close.

### BRW-B11: Typing `localhost:3000` in the URL bar searches the web

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/browser/BrowserNavigationModel.ts:107-125`
- **Trigger -> result:** Type `localhost:3000/admin` and press Enter. The text goes to the search engine and into the
  search history instead of opening the local page. `localhost` alone does the same. `127.0.0.1:3000` opens as `https:`
  and fails on a plain http server.
- **Why it happens:** `isHostWithPort` is computed only to say "this is not a scheme". The next test then asks for a dot
  in the text, and `localhost:3000` has none.
- **Fix:** Treat `isHostWithPort` and `localhost` as an address. Use `http://` for loopback hosts; `isLoopbackHost()`
  already exists in `url-display.ts:20` and can move to a shared place.

### BRW-B12: A failed save destroys both the old file and the new download

- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/download-service.ts:385-411`
- **Trigger -> result:** Save a download over an existing file on another drive that is full, or whose folder refuses the
  write after the delete. The old file is gone, and the finished download is deleted from the temp folder too.
- **Why it happens:** `finishDownloadMove()` removes the target first, then renames or copies. The `catch` branch
  deletes the temp file.
- **Fix:** Do not delete the target: `rename` replaces an existing file, and for another drive copy to a `.part` file
  next to the target and rename that. On failure keep the temp file and offer "Save as" again.

### BRW-B13: Clicking a link to a blocked address sends the tab back one page

- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/browser/BrowserWebviewModel.ts:311-317`; `src/main/browser/BrowserGuest.ts:219-221`
- **Trigger -> result:** Open a local HTML file in the browser after another page, and click a link to a second local
  file. The link is refused, as designed, and the tab also jumps back to the previous page.
- **Why it happens:** Main already prevents the navigation, so the page never left. The renderer then calls `goBack()`
  because `tabData.url !== data.url`, which is always true for a refused address. The code dates from the first version
  (US-026).
- **Fix:** Remove the `goBack()` block. Consider a small "this link was blocked" notice.

### BRW-B14: A page can renew its free automatic download by reloading itself

- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/browser/download-request-limiter.ts:41-44`
- **Trigger -> result:** A page starts a download on load and reloads itself in a loop. Each reload gives it another
  free download, so a new Save dialog follows each cancelled one.
- **Why it happens:** The allowance resets on every `did-navigate`, whoever caused it.
- **Fix:** Reset only when the navigation came from the host or followed a user gesture, or when the origin changed.

### BRW-B15: hls.js requests with custom headers are never cancelled

- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/video/NodeFetchHlsLoader.ts:36-71,98-103`
- **Trigger -> result:** Seek in a stream that was opened from a cURL command, or close the page. The old segment
  requests keep downloading, and their results are still handed to the player afterwards.
- **Why it happens:** `load()` creates an `AbortController` but does not pass its signal to `nodeFetch`, which supports
  one (`api/node-fetch.ts:60-65`). The code after the await does not check for an abort.
- **Fix:** Pass `signal`, and return early after each await when it is aborted.

### BRW-B16: "Allow" for blocked popups does nothing when a popup window asked

- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/browser/popup-policy.ts:84-94`; `src/main/browser/browser-page-guard-service.ts:21-23`
- **Trigger -> result:** A popup window tries to open another window without a gesture. The tab shows the "blocked" bar;
  the user clicks **Allow**; the popup is still blocked next time.
- **Why it happens:** A popup has its own `BrowserPopupGate`, but `allowPopups` grants only the tab's gate.
- **Fix:** Send the popup id with `popups-blocked` and grant that gate, or do not show the bar for popups.

### BRW-B17: The dismiss button of one failed download clears the whole list

- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/browser/BrowserDownloadsPopup.ts:285-293`
- **Trigger -> result:** Click × on one failed row: all completed, failed and cancelled rows disappear.
- **Why it happens:** The row button calls `clearCompleted()`, the same function as the "Clear" button.
- **Fix:** Add `removeDownload(id)` to the download service and use it here.

### BRW-B18: Tor pages can reach services on the user's own machine directly

- **Severity:** Low   - **Status:** PLAUSIBLE (I could not establish whether Chromium's own local-network checks already
  stop a public page in this Electron version)
- **Where:** `src/main/session-proxy.ts:25-32`
- **Trigger -> result:** A web page opened through Tor requests `http://127.0.0.1:<port>`. The request does not use Tor
  and reaches local servers. A site could use the answers to recognise the same machine in two Tor sessions.
- **Why it happens:** `proxyBypassRules: ""` keeps Chromium's built-in loopback and link-local exception. The document
  gives a good reason for proxied profiles (local development), but Tor pages use the same call.
- **Fix:** For Tor sessions pass `<-loopback>` as the bypass rule, which removes the exception. Keep profiles as they
  are.

## Refactorings

### BRW-1: A `PageNetworkLog` class with an owner, and a separate session request hook

- **Priority:** P1   - **Effort:** M   - **Where:** `src/main/network-logger.ts`
- **Problem:** One file holds four module-level maps, three resolver callbacks set at startup, the ring buffer written
  twice (`logRequest`, `recordRoutedRequest`), and the Windows sign-in header step, which has nothing to do with
  logging. Nothing in a log says whose page it is, which is why B1 happened. The comment "headers and bodies never leave
  this module" (line 266) is wrong: `getNetworkLog()` returns both. All 12 null-check errors here come from
  `Map.get()` after `Map.has()`.
- **Refactor:** `PageNetworkLog` (entries, pending requests, `owner`, `isPrivate`, `add()`, `complete()`). A
  `networkLogs` service with two named readers: `forHost(key)` for the app window and `forAgent()`, which never returns
  private logs. Move the single `onBeforeSendHeaders` hook to `session-request-hooks.ts`; it calls the sign-in module
  and the logger.
- **Payoff:** Fixes B1 at the owner. A new reader must choose a named view. The file can join the strict list.
- **Risk / contracts:** Agent-visible key format and the renderer's `NetworkLogEntry` shape stay the same.

### BRW-2: Main owns the life of a private session

- **Priority:** P1   - **Effort:** M   - **Where:** `browser-network-service.ts`, `tor-service.ts`,
  `BrowserProfileNetworkModel.dispose`, `BrowserTorModel.dispose` / `handleWindowClosing`
- **Problem:** The renderer must remember to end each private session, in two models with two IPC channels, and it
  forgets in the cases of B3. The cleanup itself is also written twice: `emptyClosedSession()` and
  `TorService.retirePartition()` clear nearly the same list.
- **Refactor:** `src/main/browser/private-session.ts` grows a small registry: `open(partition, host, onEnd)`, called
  from the two "arm" endpoints, and `end(partition)`. It listens with `onWebContentsGone(host)` and owns the one
  "empty this session" function. Tor passes "retire on the SOCKS port and stop the daemon when idle" as its `onEnd`.
- **Payoff:** B3 goes away for moves, closed windows and crashes. `BrowserTorModel` loses its window-closing code.
- **Risk / contracts:** A Tor session must never be set direct. A partition must not end while its page is alive; the
  renderer's explicit release stays as the normal path.

### BRW-3: Register a guest once

- **Priority:** P1   - **Effort:** M   - **Where:** `browser-service.ts:87-141`, `BrowserGuest.ts:55-79,383-402`,
  `BrowserWebviewModel.ts:27-57`
- **Problem:** Every document throws away the `BrowserGuest` and builds a new one. To survive that, the code needs
  `previous`, `keepCdpState`, a detach/attach event pair that `BrowserSessionNavigationLock` must see through
  (`BrowserSessionNavigationLock.ts:24`), and a "pending" owner for the time before the first `dom-ready`. B4 is the
  part that was missed.
- **Refactor:** Register when the guest attaches, once per webContents. `registerWebview` for a known webContents only
  updates `pageId` and zoom on the existing object. `dom-ready` stays a renderer matter (readiness, pending loads,
  extensions). The hooks object with nine callbacks can shrink to direct imports where there is no cycle.
- **Payoff:** The first document has a real owner, so its prompts, network log and downloads need no special case.
- **Risk / contracts:** Check on the pinned Electron that `getWebContentsId()` works at `did-attach`. Mute, zoom and
  the session-window lock rely on today's timing; run the browser and tor test areas.

### BRW-4: Split the permission policy into app-window and web-page policies

- **Priority:** P2   - **Effort:** S   - **Where:** `src/main/permission-policy-service.ts`
- **Problem:** Two handlers mix three unrelated policies (app window with media grants, board frames, web pages). The
  allow and deny lists are spelled separately for "check" and "request" (lines 163-164 and 218-220) and have drifted;
  `keyboardLock`, for example, is known only to the request side.

  **The 52 null-check errors have one cause.** `PermissionRequest` and `PermissionCheck` (lines 35-36) are conditional
  types over `Parameters<Session["set…Handler"]>[0]`. That parameter is "handler or null". With `strictNullChecks` the
  whole union does not extend the function type, so both types become `never` and every use is an error. With
  `NonNullable<…>` in both, or two plain interfaces, only one real error is left: `installAppDisplayMedia` may return a
  null frame at line 272.
- **Refactor:** `app-permission-policy.ts` (media grants, boards, display media) and `page-permission-policy.ts` (store,
  prompts, file access) with one shared table: permission name -> `allow`, `deny`, `prompt` or a function. Keep
  `installSession` as the entry. Use plain interfaces for the two request types.
- **Payoff:** One place per permission; the file can join the strict folder list; B8 and B9 get one home.
- **Risk / contracts:** Behaviour must stay the same for each permission; compare the two lists first.

### BRW-5: One module for browser partitions and profile keys

- **Priority:** P2   - **Effort:** S   - **Where:** `src/shared/browser-partition.ts`,
  `src/main/browser/browser-partition-policy.ts`, `browser-network-service.ts:39-41`, `site-permission-store.ts:22`,
  `windows-sso.ts:46`
- **Problem:** The partition format is built in one place and parsed with five separate patterns, two of them over
  folder names. B5 is the result.
- **Refactor:** `browser-partition.ts` exports `getPartitionString`, `parseBrowserPartition(partition)` (profile,
  Incognito or Tor) and `profileStorageKey(name)`. Main remembers the partition of a session when it arms or attaches
  it, instead of reading `getStoragePath()`.
- **Payoff:** Fixes B5. "Is this a saved profile" gets one answer.
- **Risk / contracts:** Keep the partition strings exactly as they are, or users lose their profiles.

### BRW-6: One owner for "open something out of this page"

- **Priority:** P2   - **Effort:** M   - **Where:** `browser-page-menu.ts`, `webview-context-menu.ts:225-277`,
  `SiteActionResults.ts`, `BrowserPageLinkOpener.ts`, `RendererEventsService.handleClaimedBrowserDownload`
- **Problem:** Six flows leave a browser page. Each must decide three things: may this address be opened, which route
  must it use, and may the result be saved. Only links and images do. "View Source" and "View Actual DOM" are also
  written twice, once per menu, and neither handles a rejected fetch.
- **Refactor:** Grow `BrowserPageLinkOpener` into the page's exit point: `openLink`, `openImage`, `openSource`,
  `openDom`, `openResources`, `openSiteResult`. The two menus only build items. The claimed-download handler passes a
  "private" mark to the open pipeline.
- **Payoff:** Fixes B6 and the browser half of B2. A new "open …" feature has one obvious home.
- **Risk / contracts:** Needs the page-level "session only" flag from the pages area. That flag is the larger decision;
  the consolidation is useful without it.

### BRW-7: One fail-closed route state for Tor, proxied and Incognito pages

- **Priority:** P2   - **Effort:** S   - **Where:** `BrowserEditor.ts:251-287`, `BrowserTorModel.ts`,
  `BrowserProfileNetworkModel.ts`, `BrowserEditorView.ts:144-149`
- **Problem:** "May this page load anything" is `networkError` for profiles and an overlay plus `torArmed` for Tor. Only
  the first is enforced (B7).
- **Refactor:** `editor.route`: `{ status: "arming" | "ready" | "failed"; error? }`, written by whichever model applies.
  The view mounts webviews only when it is `ready`.
- **Payoff:** Fixes B7. A future route kind is safe by default.
- **Risk / contracts:** A Tor page mounts while the daemon is still starting; "ready" means "proxy set", not
  "connected".

### BRW-8: Give `editors/browser/` subfolders

- **Priority:** P2   - **Effort:** S   - **Where:** `src/renderer/editors/browser/` (83 TypeScript files in one folder)
- **Problem:** A fresh agent sees 83 names, most starting with `Browser`. Three finished subsystems are spread among
  them, and nothing shows which file starts each flow.
- **Refactor:** Move files only:
  - `site-extensions/`: the controller, `SiteActionDocument`, `SiteActionResults`, `site-extension-*`,
    `Temporary*`, `temporary-extension-sources`, `site-runtime-calls`, `site-model-call`
  - `page-model/`: `BrowserPageRemote*`, `page-model-*`
  - `test-run/`: `BrowserTest*`, `BrowserInitScripts`, `BrowserRequestRoutes`, `BrowserStorageState`,
    `BrowserPageClock`, `browser-clock-script`, `BrowserClipboardRecorder`, `page-clipboard-recorder`,
    `PageInitFeature`
  - `translation/`: the two controllers and the popover
  - `views/`: the toolbar, bars, popovers, drawers and their CSS

  The editor, its state and the small models stay at the top.
- **Payoff:** The folder shows the design. No behaviour changes.
- **Risk / contracts:** `key-files.md`, the ESLint import zones and the dynamic imports need new paths. Do it alone, when
  no other browser task is open.

### BRW-9: Always check the owner in browser IPC

- **Priority:** P2   - **Effort:** S   - **Where:** `src/main/browser-service.ts:282-316`,
  `src/ipc/main/network-logger-handlers.ts:6`
- **Problem:** `setZoom`, permissions, popups and fullscreen resolve the key with `browserGuests.owned(key, sender)`.
  `unregister`, `setAudioMuted`, `exitHtmlFullscreen`, `hardReload`, `collectDom`, `collectLoadedResources` and
  `getNetworkLog` accept any key from any app window. Only app windows can call them, so this is not a hole today, but
  the rule is not visible.
- **Refactor:** One wrapper `withOwnedGuest(event, key, action)` for all of them.
- **Payoff:** A new endpoint copies the safe form. A late `unregister` from an old window cannot drop a page that has
  already registered in another window.
- **Risk / contracts:** `network-logger-handlers` also serves popup keys; resolve those through the popup registry.

### BRW-10: Simplify the one-shot media grants

- **Priority:** P3   - **Effort:** S   - **Where:** `src/main/one-shot-frame-grant.ts`, `src/main/media-grants.ts`
- **Problem:** `OneShotFrameGrant` has eleven options. Four of them (`clearBefore…`, `clearExpiredHas`,
  `validateBeforeClear`) only keep old differences in the order of "clear" and "check". `media-grants.ts` adds nine
  one-line wrappers.
- **Refactor:** Fix one order (clear, check eligibility, resolve and validate, store). Keep `bindFrame`, `isEligible`
  and `validateTarget`. Export the grant objects and drop the wrappers.
- **Payoff:** The rule can be read without a truth table.
- **Risk / contracts:** Touches voice typing, recording and the audio window; do it after US-2437 closes.

## Small items

- `network-logger.ts:153-190`: redirects are not handled (`onBeforeRedirect` has no listener), so I expect the first
  hop to stay without a status and show as "pending" in Show Resources.
- `doc/architecture/browser-editor.md` contradicts itself on popups and the download limiter: "Popup windows are not
  gated" (around line 1500) and "Popup downloads pass the same download limiter" (line 740). The code gates them.
- `browser-service.ts:292-300`: `clearProfileData` leaves code caches, the host cache and saved HTTP logins of the
  session. `emptyClosedSession` clears them. A deleted profile keeps its basic-auth logins until the app quits.
- `BrowserEditor.ts:240-242`: closing one browser page clears service workers and CacheStorage of the whole profile,
  even when other pages of that profile are open. This is documented, but offline sites and push lose their data.
- `BrowserPageTranslationController.ts:72,162-166`: `stop()` sets `inFlight` to 0, and old batches then subtract again,
  so more than four batches can run after a restart.
- `browser-pages.ts:33-37`: a link opened in a new Tor page is lost when the first Tor start fails; Reconnect opens a
  blank page.
- `browser-service.ts:133` and `BrowserGuestRegistry.ts:105`: `watchSender(sender, onBlur)` calls `onBlur` at once, to
  let the caller add its own blur listener. Rename it, or let the registry own the listener.
- `user-activation.ts:31-33`: Escape counts as a user gesture. Chrome excludes it.
- `VideoEditor.ts:181-187`: a doc comment without its method (editor switch list) sits above the comment of `reopen()`.
- `BrowserSiteExtensionController.reload()` is the one long flow left (65 lines, 13 "still current?" checks). A
  `whileCurrent(step)` helper would make it readable.
- `BrowserToolbarView.ts:117`, `BrowserTabsPanel.ts` and `DownloadButton.ts:30-34` put whole methods on one line of up to
  2,000 characters. Diffs and searches are hard to read. Let a formatter split them.
- `api/downloads.ts:100` (`aggregateProgress`) and `DownloadButton.ts:31` compute the same number with different status
  filters.
- `main/tor-service.ts:393-417`: `torrc` is written once with the SOCKS port. If the user changes the port setting
  later, the daemon keeps the old one and Tor pages fail (closed, not leaked) until the file is deleted.
- `NetworkResponseBody` (`ipc/browser-ipc.ts:244`) and the `export` of `isAudioFile` (`video-types.ts:16`) are unused.
- Decision to record: the HTML preview lets a previewed local file read any known path under its folder and also reach
  the web (`html-preview-protocol.ts:14,65-82`). US-1747 chose this so built apps work. For a file in the Downloads
  folder a stricter content policy, or a question before serving sibling files, would be safer.
- Already in the backlog, not repeated here: the popup Save dialog that outlives its popup, the copy
  `BoardNotificationFocus`, and the toolbar binding the whole browser state.
