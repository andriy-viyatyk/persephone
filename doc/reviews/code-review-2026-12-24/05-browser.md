# 05 Browser

Reviewed at HEAD `a1e2d0b09`. Finding prefix: BRW2. First round: [05-browser.md](../code-review-2026-12-21/05-browser.md).

## Summary

**Verdict: Good. Clearly better than the first round.** EPIC-252 and EPIC-260 fixed the bugs at their owners, not at
the call sites. I found no fix that broke something. One serious privacy hole was never looked for (DNS), and most of
the other findings are private or routed content that leaves the browser through a door the epics did not name.

**What is good:**

- A guest is registered once, in main, before its first request (`guest-registration.ts`). The old re-registration
  tricks (`previous`, `keepCdpState`) are gone.
- `private-session.ts` is a small and complete owner: open, end, refuse after the end, empty. The order "keep the route
  first, then empty" is right for Tor.
- The route state is fail-closed in two processes: the view mounts no webview, and `will-attach-webview` refuses one.
- `networkLogs.forHost` / `forAgent` make a new reader choose. `parseBrowserPartition` and `profileStorageKey` replaced
  five patterns.
- What a hostile page can reach in the host through the preload is still very small: ten parsed, size-limited messages.
- The subfolders of `editors/browser/` show the design now.

**The three biggest problems:**

1. **Two things a hostile page can do that no guard covers:** make a Tor or proxied page leak host names through the
   local DNS with one tag (B1, measured), and let an embedded frame cover the whole page through Cinema mode (B10).
2. **"Private" and "routed" are facts of the browser page only.** What is taken out of a Tor or proxied page is loaded
   directly (B4), a copy from an Incognito or Tor page goes into the clipboard history on disk (B2), and a link that the
   user opens in Incognito can land in an Incognito page that agents may read (B3).
3. **"A navigation started" is taken for "the document is gone".** A click on a download link removes the site
   extension's actions and answers an open permission request with "no" (B5).

## Coverage

**Read in full:** everything in `src/main/browser/`, `src/main/browser-session/`, `src/main/downloads/`,
`src/main/permissions/`, `src/main/network/` (`tor-service.ts` too, `tor-torrc.ts` not: agent 01),
`html-preview-protocol.ts`, `src/preload-webview*`, `src/site-extension-*.ts`, `src/shared/browser*`,
`src/shared/browser-session/`, `src/shared/site-*`, `src/ipc/browser-guest-messages.ts`, `src/renderer/api/browser-*`,
`browser-sessions/`, `downloads.ts`, `editors/html/`, `editors/video/` with `VideoView.ts`, and in `editors/browser/`
every model and controller, all of `site-extensions/`, `page-model/`, `session/`, `translation/` and `test-run/`. This
covers what the first round listed as not opened: `VideoView`, `browser-clock-script`, `page-clipboard-recorder` and
the small views (skimmed).

**Read because a trace led there:** `PageTransfer.ts`, `main/windows/page-move.ts`, `webcontents-lifetime.ts`,
`host-fullscreen-controller.ts`, `windows-sso.ts`, `clipboard-service.ts`, `snip-tool/src/clipboard_watch.rs`,
`site-extension-request-service.ts`, `page-session-privacy.ts`, `open-actions/browser.ts`, `favicon-cache.ts`,
`window-screen.ts`, `browser-profiles.ts` with its settings model, `main-process-metrics.ts` (part).

**Skimmed:** `BrowserToolbarView`, `BrowserTabsPanel`, `BrowserPromptBars`, `BookmarksDrawer`, `UrlSuggestionsDropdown`,
`PageZoomPopover`, `BrowserUrlDisplayView`, `BrowserPanelHost`, `BrowserSecondaryViews`, `ipc/browser-ipc.ts`.
**Not opened:** `tor-torrc.ts`, `main/media/*grant*` (only checked for change), CSS files.

**Measured.** Persephone was not started. Two questions could not be answered from the code, so I ran a throwaway Electron
script (the pinned 44.9.3, hidden window, own profile folder, loopback servers), as EPIC-260 did. In the first two runs
Electron's component updater contacted Google's update servers by itself, which I had not expected. The later runs had the
network blocked. No page content or user data was involved.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| BRW-B2 | holds, with a gap | Such pages are session only now. They do not know their route: see B4 |
| BRW-B3 | holds | Moves, closed windows, crashes and reloads end the session. A move or close stops its downloads, as documented |
| BRW-B8 | no bug | EPIC-260 measured that `getURL()` is the committed address |
| BRW-B9 | partly | Same-document changes are fixed. A navigation that never commits still denies the prompt: see B5 |
| BRW-B14 | holds | Checked: `location.reload()` has an initiator, so the allowance is not renewed |
| BRW-B18 | holds | Tor pages send loopback to the proxy. Name lookups were a second way around it: see B1 |

BRW-B1, B4 to B7, B10 to B13 and B15 to B17 hold; I read each changed path. No first-round bug was left unchecked. US-2427
(full-screen video) holds: the wrapper, the hidden observer and the Escape path agree with main's state.

## Bugs

### BRW2-B1: A page can make Tor and proxied sessions look up host names over the user's own DNS

- **Severity:** High   - **Status:** CONFIRMED (measured)   - **Origin:** older
- **Where:** nothing in `src/` turns it off; the route is set in `src/main/network/session-proxy.ts:37-40`; the only
  Chromium switches are `src/main/app/main-setup.ts:31` and `src/main/test-mode/media-capture.ts:12-20`
- **Trigger -> result:** A page opened in a Tor page, or in a profile or Incognito page with a proxy, contains a
  `dns-prefetch` link tag. Chromium resolves that name with the computer's own resolver, not through the proxy. The
  internet provider or company DNS sees the name. A site that uses a name made for this visit sees which resolver asked,
  so it can connect the Tor visit to the user's network. Many ordinary sites have such tags, so it also happens without
  bad intent.
- **Why it happens:** The proxy covers requests, not this hint. Chrome checks the proxy before it prefetches; Electron's
  handler does not. In the test, with the exact settings of a Tor session, the page, its image and a TURN server went to
  the proxy and the prefetched name went to the local resolver (`HOST_RESOLVER_MANAGER_REQUEST` from
  `NETWORK_SERVICE_HOST_RESOLVER`, with the DNS and system tasks). `preconnect`, links in the text and STUN servers were
  not resolved.
- **Fix:** `app.commandLine.appendSwitch("blink-settings", "dnsPrefetchingEnabled=false")` in `main-setup.ts`. I tested
  it: the lookup is gone and everything else stays the same. It is app-wide, but it only removes a small speed-up. Write
  the reason next to it and add the check to the Electron upgrade task (US-1757).

### BRW2-B2: Text copied in an Incognito or Tor page is saved in the clipboard history, where agents can read it

- **Severity:** Medium (the history is off by default)   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/main/clipboard/clipboard-service.ts:270-271,441-448`; `snip-tool/src/clipboard_watch.rs:450-451`;
  `src/renderer/editors/browser/webview-context-menu.ts:91,142,161`
- **Trigger -> result:** Clipboard history is on. The user copies something in a Tor page with Ctrl+C or the menu. The
  text is written to `data/clipboard/` in the app data folder, and an agent can read it through `clipboard`. The guide
  says that Incognito and Tor pages save nothing to disk (`assets/guides/editors/browser/index.md:38`).
- **Why it happens:** Chromium marks its own copies as "not for history". The watcher ignores that mark for every copy
  that Persephone's process owns (`--trusted-pid`), so that copies from Monaco are kept (US-1446). Nobody asks which page
  the copy came from. The menu items "Copy", "Copy link address" and "Copy image address" write through Electron's own
  clipboard, which sets no mark at all, so Windows' clipboard history gets them too. There a private page is less careful
  with the menu than with Ctrl+C.
- **Fix:** In `captureChange`, when the owner is Persephone, skip the event if the focused contents is a private page
  (`pageOwnerOf(...)?.isPrivate`). For copies made by the host, let `toClipboard` take a `private` option: main then
  remembers "do not record the next change". Content of session-only pages needs the same rule.

### BRW2-B3: A link the user opens in Incognito can open in an Incognito page that an agent owns

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older; EPIC-252 sends more links this way
- **Where:** `src/renderer/editors/browser/BrowserEditor.ts:104-109`; `browser-pages.ts:52-66`;
  `src/renderer/content/open-actions/browser.ts:36-46`
- **Trigger -> result:** An agent has opened an Incognito page and it is still in the window. The user chooses "Open in
  Incognito" for a link, or clicks a link in a page that came out of their own private page. The link opens as a new tab
  of the agent's page. The agent may read that tab, its cookies and its requests.
- **Why it happens:** `matches()` uses `!options.openedByAgent || state.openedByAgent`. An agent is kept out of the user's
  page, but the user is not kept out of the agent's. The access rule works per page, so every tab in it is readable.
- **Fix:** Require the same owner: `!!state.openedByAgent === !!options.openedByAgent`. When no page matches, a new one is
  created, which is right.

### BRW2-B4: Pages taken out of a Tor or proxied page load their content over the direct connection

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older; EPIC-260 names one part as a known limit
- **Where:** `src/renderer/editors/browser/BrowserPageLinkOpener.ts:41-50`; `src/main/app/html-preview-protocol.ts:14`
  with `src/main/app/main-services.ts:319`; `src/renderer/editors/html/HtmlResourcesButtonView.ts:42-54`;
  `src/renderer/content/open-actions/browser.ts:36-41`
- **Trigger -> result:** On a Tor page:
  - "View Source" or "View Actual DOM", then switch the page to Preview. The preview loads all images, styles and scripts
    of the site from the real address.
  - "Show Resources" in that source page opens a link list with thumbnails. They load at once, also directly.
  - Any link in such a page opens in an Incognito page, which uses the Incognito route, normally direct.

  The site that was visited over Tor then sees the real address, without a warning.
- **Why it happens:** A page taken out of a browser page keeps "private" (`SessionPrivacy`), but not "routed". Three
  places know the danger and handle it alone: `browser-page-menu.ts:77-80` removes thumbnails, `SiteActionResults.ts`
  refuses links and video, and `openImage` uses a session handle. A proxied profile is not private, so its pages carry no
  mark at all.
- **Fix:** Give the page a route fact next to its privacy (see BRW2-1). A page with that fact has no HTML or Markdown
  preview of remote content, no thumbnails, and asks before it opens a link outside the route. Until then: open the
  source and DOM of a routed page as plain text without the preview switch.

### BRW2-B5: Clicking a download link removes the site's actions and denies an open permission request

- **Severity:** Medium   - **Status:** CONFIRMED (event order measured)   - **Origin:** older; the rest of BRW-B9
- **Where:** `src/renderer/editors/browser/BrowserWebviewModel.ts:314-318`;
  `site-extensions/BrowserSiteExtensionController.ts:83-85,136-142`; `src/main/browser/BrowserGuest.ts:118-124`
- **Trigger -> result:** A trusted site extension shows its actions. The user clicks a link that downloads a file. The
  page stays, but the actions button disappears until the page is reloaded, and a running action or fetch of the extension is
  cancelled. If the site had just asked for the microphone, the request is denied and its bar goes away.
- **Why it happens:** `did-start-navigation` also comes for navigations that never replace the document: downloads, 204
  answers, and links that `will-navigate` refuses or hands to a board. In the test a download link gave
  `did-start-navigation` (main frame, new document), `will-navigate`, `did-stop-loading`, `will-download` and no
  `did-navigate`. The code clears at the start, and only `dom-ready` injects again, which does not come.
- **Fix:** Do this work at `did-navigate`, where `onNavigation()` already clears the same things. In main, settle requests
  at `did-navigate` too. See BRW2-2.

### BRW2-B6: Deleting a browser profile, or clearing its data, leaves its search history

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/api/browser-profiles.ts` (`remove`, `clearData`);
  `src/renderer/editors/browser/browser-search-history.ts:10-12`; `src/main/browser/browser-service.ts:255-263`
- **Trigger -> result:** Delete the profile "Work". The dialog promises that all browsing data of the profile will be
  permanently removed. `browserSearchHistory-Work.txt` stays in the data folder with every search and every visited host
  name (up to 2,000). A new profile named "Work" suggests them again. "Clear profile data" leaves them too.
- **Why it happens:** Main clears the Electron session and the permission file. The history belongs to the renderer and
  nobody calls its `clear()`, which has no caller. `clearProfileData` also leaves code caches, the host cache and saved
  HTTP logins, which `emptyPrivateSession` does clear (already noted in the first round).
- **Fix:** `browserProfiles.remove` and `clearData` also clear (and on remove, delete) the history. In main use one "empty
  a session" function for both cases.

### BRW2-B10: A frame inside a page can cover the whole page through Cinema mode

- **Severity:** Medium   - **Status:** CONFIRMED (by reading; not run)   - **Origin:** older
- **Where:** `src/preload-webview/cinema-mode.ts`: `parseMessage`, `handleMessage`, `handleChildEnter`
- **Trigger -> result:** A site embeds a third-party frame, such as an ad. The frame sends the Cinema mode "enter" message
  to its parent window. Persephone stretches that frame over the whole page and hides everything else, without a click.
  The address bar still names the trusted site, so the frame can show a false sign-in form there.
- **Why it happens:** The preloads of parent and child talk with `window.postMessage`. A page's own script can send the
  same message, and the parent checks only its shape and that it comes from a direct child frame. Nothing proves that it
  came from the child's preload, or that the user clicked the Cinema button.
- **Fix:** Do not use `postMessage` between the preloads. The child's preload tells main (a page cannot reach that
  channel), and main forwards "enter" or "exit" to `senderFrame.parent`. Main can also require the user's gesture, which
  `UserActivation` already tracks for the guest.

### BRW2-B7: A crashed web page shows an empty area with no message

- **Severity:** Low   - **Status:** CONFIRMED (the full-screen part is PLAUSIBLE)   - **Origin:** older
- **Where:** `src/main/browser/BrowserGuest.ts:125`; no renderer code handles a guest crash
- **Trigger -> result:** The renderer process of a page crashes or runs out of memory. The tab turns blank and keeps its
  title, sound icon, site actions and page model. The user does not learn that Reload helps. "View Actual DOM" and "Show
  Resources" never answer: in the test `executeJavaScript` on a crashed guest stayed pending, also after a reload. If the
  page was in full screen, main's `htmlFullscreen` may stay true; I could not establish whether Electron still sends
  `leave-html-full-screen`.
- **Fix:** On `render-process-gone`, main ends full screen and sends `guest-crashed`. The view shows a small panel with
  Reload (the network error panel has the right shape), and the tab's per-document state is dropped.

### BRW2-B8: The find bar shows the numbers of another tab

- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/browser/BrowserTabsModel.ts:70-87,88-119,187-202`
- **Trigger -> result:** Search in a tab, then open a link in a new tab or close the tab. The bar stays with "3 of 10"
  and Next does nothing in the new tab. With `switchTab` the bar closes, but the old tab keeps its highlighted matches.
- **Why it happens:** Only `switchTab` resets the find state, and it does not call `stopFindInPage` for the tab it leaves.
- **Fix:** `BrowserFindModel` listens to the change of the active tab itself and stops the search in the old one. The
  editor already detects that change for site extensions (`BrowserEditor.ts:187-192`).

### BRW2-B9: A download from a private page is added to Windows' list of recent files

- **Severity:** Low   - **Status:** PLAUSIBLE (that the Windows dialog adds the item unless told not to is documented by
  Electron's `dontAddToRecent` option; I did not run it)   - **Origin:** older
- **Where:** `src/main/downloads/download-service.ts:431-437`
- **Trigger -> result:** Save a file from an Incognito or Tor page. Its name and folder appear in the recent files of
  Windows. The comment in the function says that a private session leaves no trace, not even the folder.
- **Fix:** Pass `properties: ["dontAddToRecent"]` when `privateOwnerId` is set.

## Refactorings

### BRW2-1: One record for what a page inherits: privacy and route

- **Priority:** P1   - **Effort:** M   - **Where:** `src/renderer/api/pages/page-session-privacy.ts`,
  `BrowserPageLinkOpener.ts`, `browser-page-menu.ts:77-88`, `site-extensions/SiteActionResults.ts`
- **Problem:** `SessionPrivacy` ("user" or "agent") travels with every open. The route does not, so each opener must know
  the danger, and new ones forget it (B4). The user's guide and EPIC-260 list the gaps instead.
- **Refactor:** Let `page-session-privacy.ts` own `{ privacy?, routed? }` with the same inheritance rule as today.
  `BrowserPageLinkOpener` is the only writer. Three readers ask one predicate, `mayLoadDirectly(page)`: the previews, the
  link list's thumbnails, and `openBrowserAction`. Move "Show Resources" and the site-action results into
  `BrowserPageLinkOpener`, which finishes BRW-6; the two menus then only build items (view source and DOM are still
  written twice, and a page whose content policy forbids the fetch gives no message).
- **Payoff:** Fixes B4. A new "open …" feature is safe by default.
- **Risk / contracts:** The flag is persisted nowhere for private pages. For proxied profiles decide whether it is saved
  with the page; I recommend yes.

### BRW2-2: One "document left" signal per tab

- **Priority:** P2   - **Effort:** S   - **Where:** `BrowserWebviewModel.handleBrowserEvent` (`:271-347`),
  `BrowserEditor.tabReleased`
- **Problem:** `tabReleased` gave per-tab state one end. Per-document state still has a hand-kept list: translation, page
  model, site extensions, prompts and find are called one by one, some at the start of a navigation and some at its
  commit, and a reload calls two of them by hand (`:171-172,197-198`). B5 and B7 come from that.
- **Refactor:** `documentLeft: Subscription<tabId>` on the editor, sent at `did-navigate` and on a crash. Collaborators
  subscribe in their constructors, as they do for `tabReleased`. Remove `onNavigationStarted` and the manual calls.
- **Payoff:** Fixes B5, gives B7 its hook, and a new collaborator cannot be forgotten.
- **Risk / contracts:** An action that runs during a slow navigation now lives until the commit. That is right, because
  its page is still there. Keep the order "site extensions before page model".

### BRW2-3: The end of a private session also ends its downloads and handles

- **Priority:** P2   - **Effort:** S   - **Where:** `private-session.ts:46-57`, `download-service.ts:271-301`,
  `BrowserEditor.ts:206`, `api/downloads.ts:120-124`, `session-src-protocol.ts:58`
- **Problem:** Three parts end a private page's downloads: the editor (`discardUnsaved`), a listener on the host window
  (`discardWithPrivateHost`) and the quit handler. Each covers only files whose save failed. A file that still waits for
  its Save dialog at quit stays in the temp folder until the next start, although the comment at `:277` says otherwise.
  The entries with URL and file name stay in memory until the app exits. `session-src` handles of an ended Incognito
  session work for up to five minutes.
- **Refactor:** `endPrivateSession` announces the partition once. The download service removes the records and temp files
  of that owner, and `session-src` drops its handles.
- **Payoff:** One end for everything private. `watchingHost`, `discardWithPrivateHost`, `discardUnsaved` and a branch in
  `dispose` go away.
- **Risk / contracts:** A download whose Save dialog is open when the page closes: let that dialog finish.

### BRW2-4: Split the permission policy (BRW-4, still open)

- **Priority:** P2   - **Effort:** S   - **Where:** `src/main/permissions/permission-policy-service.ts:36-37,139-234`
- **Problem:** Unchanged since the first round: app window, boards and web pages in two functions, with two separate lists
  for "check" and "request". All but one of its 52 null-check errors still have one cause: the conditional types at lines
  36-37 read a parameter that can be `null`. `NonNullable<…>` around it, or two plain interfaces, removes them; line 278
  is the one real error.
- **Refactor:** As described in BRW-4. Start with the two types: that is ten minutes and lets the file join the strict
  list.
- **Payoff:** Null checks for the file that decides about camera, microphone and files.
- **Risk / contracts:** No behavior change; compare the two lists first (`keyboardLock` is only in one).

### BRW2-5: Split the download service

- **Priority:** P3   - **Effort:** M   - **Where:** `src/main/downloads/download-service.ts` (550 lines)
- **Problem:** One class holds board URL claims, the page rules, the transfer, the Save dialog, the Windows mark and the
  stored list. A record's state is spread over the entry's status and seven flags (`transferDone`, `finishing`,
  `heldForPath`, `choosingPath`, `watchingHost`, `canSaveAgain`, `targetPath`).
- **Refactor:** `mark-of-the-web.ts` (three functions, no state), and a `DownloadTransfer` class with one state value and
  the methods `choosePath`, `finish`, `fail`, `discard`. The service keeps the list and the rules. Do BRW2-3 first; it
  removes two of the flags.
- **Payoff:** The path from "bytes arrive" to "file is in place" can be read in one class.
- **Risk / contracts:** This code protects user files; run the download tests.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| BRW-1, 2, 3, 5, 7, 8 | done | As planned; the results are easy to read |
| BRW-4 | open | See BRW2-4 |
| BRW-6 | partly | `openText`, `openImage` and `openLink` share one owner. Resources and site results do not: BRW2-1 |
| BRW-9 | partly | `unregister` checks the owner. Mute, hard reload, DOM and log reads and prompt answers do not |
| BRW-10 | open | P3, unchanged |

## Small items

- `BrowserPageTranslationController.ts:72,163`: `stop()` sets `inFlight` to 0 and old batches still subtract, so more than
  four can run (first round, still open).
- `user-activation.ts:31-33`: Escape still counts as a gesture. Chrome excludes it.
- `VideoEditor.ts:181-187`: the comment without its method is still there.
- `BrowserEditor.ts:239-245`: closing one page of a profile still clears the service workers of its other open pages.
- `browser-pages.ts:35-39`: a link for a new Tor page is still lost when the first Tor start fails.
- `PageNetworkLog.ts`: the hops of a redirect share one id, so the first hop never gets a status and shows as "pending".
- `VideoStreamSession.ts:72`: a second submit with the same URL and new headers is ignored while the first one starts,
  even with `force`. Compare the request, not only the URL.
- `download-service.ts:378`: the fourth download that waits for a Save dialog is cancelled without a message.
- `SetBrowserSitePermissionRequest` carries no origin. Main uses the current page, so a page that redirects at the right
  moment gets the user's "allow" for another site. Send the origin that was shown and refuse a different one.
- `cinema-mode.ts:618` puts `data-persephone-cinema` on `<html>` of every page, Tor pages too. Any site can recognise
  Persephone by it.
- Decision to record: Tor pages may use protected media (`permission-policy-service.ts:165,219`). The license request may
  identify the device. I recommend denying `mediaKeySystem` for Tor sessions.
- Decision to record: private pages may show Windows notifications after "Allow". Windows can keep their text on disk.
- `browser-service.ts:1`: an import stands above the file comment; `validZoomPercent` only wraps `isValidPageZoom`.
- `NetworkResponseBody` (`ipc/browser-ipc.ts:245`) is unused.
- `DownloadButton.ts` and `api/downloads.ts` still compute the same progress with different filters.
- `BrowserToolbarView.onMount`, `BrowserEditorView` and `DownloadButton` still have whole methods on one line.
- `browser-editor.md:911` says that a new document settles a prompt. The code does it when a navigation starts (B5).
- Already in the backlog, not repeated: the popup's Save dialog, `BoardNotificationFocus`, the toolbar's state binding,
  "Allow" for `about:blank` popups, permissions of profiles deleted before v5.0.26.
