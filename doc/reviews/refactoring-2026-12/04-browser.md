> Part of the [2026-12 refactoring review](../refactoring-review-2026-12.md). Reviewed at commit `37d0cde3` (2026-12-10); line numbers drift, so search by symbol when they no longer match.

# 04 Browser editor and browser services: refactoring review

## Summary

The security hardening (US-2140..US-2145) mostly landed in the right shape. Each main-process rule got its own small class: `UserActivation`, `BrowserPopupGate`, `DownloadRequestLimiter`, `BrowserUnloadGuard`, `guardPageDialogs`, `attachNavigationSchemeGuards`. Navigation and scheme policy lives once in `src/shared/browser-navigation-policy.ts`, and main and renderer both use it. The popup rate limiter moved from the renderer into main. Every new IPC entry point resolves its tab through `browserGuests.owned()`. Most of the previous round's target shapes also landed: `SiteActionDocument`, `isPrivateBrowserSession`, `siteExtensionTrust.isGranted`, `SiteExtensionTrustPrompt.from`, the `releaseTab` fan-out, and `BrowserGuestChannel`.

The drift is in two places. In main, page-scoped policy is keyed by membership in the guest registry. A popup window and a webview that has not registered yet are not members, so they quietly get weaker or different rules. One case is a privacy bug: a private download can be recorded as a normal one (B1). In the renderer, the site-extension controller and the page remote grew again. The new test-runner features added collaborators that sit in the editor folder but serve only the scripting facade, and each one spells its own access guard and teardown.

**The three biggest problems:**
1. **Main-process page policy decides "whose page is this" by guest-registry lookup** (BRW-1). Downloads, popup gating and permission prompts each fall back differently for popup windows and unregistered guests. This causes bugs B1 and B2.
2. **`BrowserSiteExtensionController` grew from 576 to 821 lines** (BRW-2). It branches on "saved or temporary" about 20 times in one method, and it still runs actions and the fetch proxy by changing `SiteActionDocument` fields from outside. This breaks the "god files only shrink" guardrail.
3. **The site-runtime contract is string literals in about eight host files, reached through three call paths** (BRW-3). The three paths have different timeout, error and "page navigated" conventions.

## Findings

### BRW-1: Main-process page policy is keyed by guest-registry membership, so popups and unregistered guests fall through
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Downloads: `src/main/download-service.ts:219-223` (`browserGuests.getByWebContents` miss → `handleOrdinaryDownload`, skipping the limiter, board URL claims and test capture), `:200-204` (`privateOwner` needs a registered guest), `:315`, `:429-431`
  - Popup gating: `src/main/browser/popup-policy.ts:83-98` (popup windows: `userActivated` set once on the first `focus` and never consumed) vs `src/main/browser/BrowserGuest.ts:161-179` + `src/main/browser/popup-gate.ts:28-32` (tabs: consumed gesture or the user's grant)
  - Permission prompts: `src/main/browser-service-composition.ts:6-14` (only guests can prompt; a popup's request is denied)
  - The guest-then-popup fallback, written three times: `src/main/browser-service-composition.ts:17-20`, `:41-44`, `:46-50`
  - The model that works: `src/main/browser-network-service.ts:186-198` (WebRTC policy keyed by session, and its comment says why)
- **Problem:** Each main-process policy finds the page behind a `WebContents` in its own way:
  - The download service asks `browserGuests`. A miss means "not a browser page", so the download is treated as an ordinary, non-private one.
  - The popup window guard keeps a separate gate. It ignores the tab's `UserActivation`, its `BrowserPopupGate` grant and the "Allow popups" answer. The blocked-popup bar is sent to the root tab, so clicking "Allow" there does nothing for opens that come from a popup window.
  - The permission prompt handler scans guests only.
  - CDP, network-log attribution and registration-key lookup each fall back from guests to popups by hand.

  A webview guest is registered only on `dom-ready` (`BrowserWebviewModel.ts:34-55`). So a tab whose first navigation becomes a download is never a member. Popup windows are never members. Each new page-scoped rule will hit the same question and answer it again.
- **Refactor:**
  - Add one resolver in `src/main/browser/`, for example `browserPageOf(contents) → { rootGuest, popupId?, activation, isPrivate }`. It checks `browserGuests`, then `browserPopups` (by root key), then `hostWebContents` for a webview that has not registered yet.
  - Make "private" mean `!contents.session.isPersistent()`. That is the session fact behind the incognito/Tor rule, not a registry fact.
  - The download service, the permission prompt handler and the three `browser-service-composition.ts` helpers call the resolver.
  - Popup windows get the same gate type as tabs. `guardPopupWindow` builds a `UserActivation` fed by the popup's own `before-input-event`/`before-mouse-event`, plus a `BrowserPopupGate`, instead of the `focus` flag.
  - Not verified: whether a popup's first document can raise a dialog before `did-create-window` installs `guardPageDialogs`. If it can, guard popup windows from `web-contents-created`, the same way `guardBrowserGuestAtCreation` guards webviews.
- **Risk / contracts:**
  - `DownloadEntry.privateOwnerId` is the editor id. The renderer filters on it (`downloadsInScope`, `DownloadButtonView`).
  - `recentDownloads.json` must never get private entries.
  - The agent-visible download list (`getDownloads()` with no viewer).
  - Popups that today open further windows without a gesture will start being blocked. That is the intended fix, but it changes behaviour that users can see.

### BRW-2: `BrowserSiteExtensionController` is a god class again (821 lines, saved/temporary branching inline)
- **Priority:** P1
- **Effort:** L
- **Where:**
  - `src/renderer/editors/browser/BrowserSiteExtensionController.ts:479-646` (`injectSelectedExtension`: about 20 `selection.kind === "saved" ? … : …` branches)
  - The saved-host page predicate literal, three times: `:393`, `:513`, `:594`. The temporary one is a helper, `SiteExtensionInjection.ts:15-20`.
  - "Is the tab still on that document", four ways: `currentDocument` `:176-184`, `pageIdentityCurrent` `:497-507`, `isAllowed` `:508-511`, and `reload`'s `isCurrent` `:358-360`
  - The "clear, then `pageRemote.clear`, then `pageRemote.resetForSiteExtensionReload`" sequence: `:256-258`, `:270-274`, `:398-400`, `:580-581`, `:602-604`
  - Action running, publish debounce and fetch proxy change `SiteActionDocument` fields from outside: `:666-716`, `:723-774`. The fields are `running`, `runVersion`, `cancelRun`, `timer`, `pending`, `items`, `lastPublish`, `fetchRequests` and `contextId`, all public at `SiteActionDocument.ts:21-36`.
- **Problem:**
  - Temporary extensions (EPIC-186) and board site scripts were added as a second source kind. Instead of a type for that, they became branches inside the existing method.
  - The rules that differ by source are scattered through one 170-line method: id, name, host, predicate, allowed check, source loading, error policy (`extension-error` vs `not-current`), hosts and fetch hosts.
  - The previous round's target was that `SiteActionDocument` owns its run, publish and fetch state. That only half happened: the class holds the fields, and the controller does the work.
- **Refactor:**
  - Add a `SiteExtensionSource` interface with `SavedSiteExtensionSource` and `TemporarySiteExtensionSource`. Members: `id`, `name`, `host`, `hosts`, `fetchHosts`, `params`, `pagePredicate()`, `matches(url)`, `isAllowed(documentId)`, `loadSource()`, `failureStatus(error)`.
  - Put `savedSiteExtensionPredicate(host)` next to `temporarySiteExtensionPredicate`.
  - `injectSelectedExtension` becomes one straight path over a source.
  - Move `runAction`'s body, `acceptActionPublication` and `acceptFetchRequest` into `SiteActionDocument` (`run(id)`, `acceptPublication(items, contextId)`, `acceptFetch(request, contextId)`), and make its fields private.
  - Replace the pageRemote call sequence with one `pageRemote.resetPageModel(tabId)`.
  - Target size: the controller under 450 lines.
- **Risk / contracts:** `SiteExtensionReloadResult` and `SiteActionOutcome` statuses are agent-facing. The page-visible `window.__persephoneSiteExtension` marker and the teardown results (`ok`, `none`, `host-mismatch`) must not change. Temporary extensions keep running in private sessions; saved ones do not.

### BRW-3: The site-runtime contract is spelled in about eight host files and reached by three call paths
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Contract literals (`__persephoneSiteRuntime`, `__ownsRemote`, `__beginInvocation`, `__finishInvocation`, `__hasModel`, `__callExposed`, `__lookupElement`, `invokeAction`, `resolveFetch`, `persephone-ref:` + 32 `x`):
    - `src/site-extension-runtime.ts:128-155` and `src/site-extension-helpers.ts:3-5`
    - `src/renderer/editors/browser/SiteExtensionInjection.ts` (10 uses)
    - `BrowserPageRemote.ts:351-366`
    - `page-model-refs.ts:3-5`, `:52-55`
    - `site-model-call.ts:13-29`
    - `BrowserSiteExtensionController.ts:733-743`
    - `SiteActionDocument.ts:83-85`
  - The three call paths:
    - Agent model calls: `BrowserPageRemote.request` (CDP evaluate, invocation bracket, `isAutomationContextLoss` → `page-navigated`)
    - Board session calls: `site-model-call.ts:47-67` (`webview.executeJavaScript`, a 10 s poll, and its own regex `/destroyed|navigated/` at `:37`)
    - Site actions: `BrowserSiteExtensionController.runAction` (CDP evaluate, 60 s timeout, its own message trimming at `:740` and `:749`)
- **Problem:** The runtime and its host callers share a private protocol, but nothing ties the two sides together. Renaming a runtime member breaks a host call silently. The ref-marker format is written on both sides with separate constants. Each call path decides on its own what counts as "the page navigated" and how an error is cut down. So the same page event can reach an agent as `page-navigated` on one path and as `script-error` on another.
- **Refactor:**
  - Add `src/shared/site-runtime-contract.ts` with the global name, the private member names and the ref-marker prefix and pattern. The runtime, the helpers and the host all import it.
  - Add one host module, `editors/browser/site-runtime-calls.ts`, that builds every host-side expression: invoke action, resolve fetch, call exposed, look up element, and the teardowns that `SiteExtensionInjection` already builds.
  - Use one navigation-loss classifier on all three paths: `isAutomationContextLoss`. Drop the regex.
- **Risk / contracts:** `window.__persephoneSiteRuntime` and its public members are the site-extension API (`site-extensions.d.ts`, guides), so keep the names exactly. Error codes reach agents and boards (`no-model`, `not-a-method`, `page-navigated`, `result-not-cloneable`).

### BRW-4: Tab and editor teardown are hand-kept lists again, with duplicate and diverging steps
- **Priority:** P2
- **Effort:** M
- **Where:**
  - `src/renderer/editors/browser/BrowserEditor.ts:199-236` (`releaseTab` calls nine collaborators; `dispose` repeats the registration-key computation)
  - `BrowserPopupModel.ts:75-93` releases the same popup inputs again. It uses a different rule: every popup with that `rootTabId`, where `BrowserEditor` uses only popups whose `openerId` is the tab.
  - Per-editor module `WeakMap`s with different lifetimes: `BrowserClipboardFacade.ts:12`, `:83-89` (released from `releaseTab`) vs `BrowserClock.ts:20`, `:127-141` (subscribes to editor state to prune itself)
  - `BrowserPageRemote.ts:73-83` (ten tab-keyed maps and sets), `:213-241`. `onTabReleased`, `clearViewLifecycle` and `dispose` each clear a different subset, and `probedGenerations` is never pruned.
- **Problem:**
  - The previous round's `releaseTab` fan-out is a list that `BrowserEditor` keeps by hand. Each new feature adds a line and sometimes a second copy. Input release for popups runs twice per closed tab, under two different "popups of this tab" rules.
  - Per-tab state in the page remote is spread across parallel maps, so teardown has to name each map, and some are missed.
  - The clipboard and clock registries are a third and fourth way to own tab-scoped state.
- **Refactor:**
  - Give `BrowserEditor` a `tabReleased` `Subscription<string>`. Each collaborator subscribes in its own constructor and is disposed through `TModel.own()`. `BrowserEditor.dispose` then emits once per tab and stops listing collaborators.
  - `BrowserPopupModel` alone owns popup input release.
  - Fold `BrowserPageRemote`'s per-tab maps into one `Map<tabId, PageRemoteTabState>` record that is deleted on release.
  - Move the per-tab init-script registrations (clipboard, clock) into `BrowserTargetModel`, for example `initScripts.ensure(tabId, owner, source)`. It releases them on `tabReleased`.
- **Risk / contracts:** Teardown order matters. Site extensions must cancel before the page remote clears, and `releaseAutomationInputs` must run before the guest goes. Keep the current order inside the subscription list.

### BRW-5: Test-runner page-environment collaborators sit in the editor folder, serve only the facade, and each spells its own guard
- **Priority:** P2
- **Effort:** M
- **Where:**
  - `src/renderer/editors/browser/BrowserClock.ts`, `BrowserStorageState.ts`, `BrowserRequestRoutes.ts`, `BrowserStorageFacade.ts`, `BrowserClipboardFacade.ts`, `BrowserDownloadCapture.ts`, `BrowserTestPowerAdoption.ts`. Their only importer is `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts:21-26`, `:202-207`. `BrowserClipboardFacade` is also called from `BrowserEditor`.
  - Guards:
    - Test power checked in the facade for routes: `BrowserEditorFacade.ts:625`, `:631`
    - Test power checked inside the class for the clipboard (`:59`), download capture (`:10`, `:19`) and storage-state apply (`BrowserStorageState.ts:51`)
    - Page access only for the clock (`BrowserClock.ts:121-124`) and storage writes (`BrowserStorageFacade.ts:37-40`)
- **Problem:**
  - These classes hold no editor state. They are agent-surface collaborators: AiVision descriptors, input validation, CDP calls. Living in `editors/browser/`, they widen the editor chunk and blur the editor/scripting boundary.
  - The rule "which agent operations need test power" is decided per class and written three ways. The tiers also look inconsistent. `clock.install()` registers an init script that persists across documents on a normal page the user opened, but it needs only page access, while `route()` needs test power. Not verified whether that split is intended.
- **Refactor:**
  - Move the facade-only classes next to the facade, for example `scripting/api-wrapper/browser/`. Coordinate with the scripting/automation review.
  - Add one guard to `agent-access.ts`: `requireBrowserPower(model, tier: "page" | "test", tabId?, method)`. It checks access, resolves the tab and asserts it is not a popup, then returns the tab id.
  - Declare each member's tier in one table next to the member descriptors.
- **Risk / contracts:** Refusal strings (`BROWSER_TEST_POWER_REFUSAL`, `privateBrowserRefusal`), `hidden` members, the web-app test runner's use of `applyStorageStateForTestRun` and `clearClipboardForTestRun`, and the MCP request-log classification (`request-log.ts:57`).

### BRW-6: The Windows and Linux file-access policies duplicate the containment engine
- **Priority:** P2
- **Effort:** S
- **Where:** `src/main/file-system-access-policy.ts:24-79` vs `src/main/file-system-access-policy-linux.ts:112-213`
- **Problem:**
  - Both files implement the same algorithm: a `{ blockAll, blockSelf }` folder list, a candidate list (the given path plus the realpath or the parent's realpath), and "inside or ancestor" containment checks.
  - Windows hand-rolls `comparable` and `isInside`. Linux uses the shared `comparePathKey`/`isKeyInside`, which already lower-case and normalize separators on Windows.
  - The two have already diverged. Linux resolves the protected folders' own symlinks (`protectedPathKeys`); Windows does not, so a junctioned `AppData` or `ProgramData` is compared only by its lexical path.
  - The blocked-extension check (`.lnk`, `.local`) is repeated per platform in the dispatcher (`:95`, `:99`).
- **Refactor:**
  - Keep one engine in `file-system-access-policy.ts`, built on `comparePathKey`/`isKeyInside`, with identity resolution on both sides.
  - Per-platform modules export only `sensitiveFolders()`, plus an optional `precheck(path)` (Windows: `DRIVE_PATH`).
- **Risk / contracts:** No contract change. Check Windows edge cases by hand: drive roots (`C:\` → `c:`), home as `blockSelf`, UNC refused by `DRIVE_PATH`.

### BRW-7: Small security rules are re-derived in main: "is this session routed" and "which origin to name"
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Routed session (Tor or proxy):
    - `src/main/download-service.ts:236-241` and `:272`, using `findActivePartitionForSession` (bootstrapped Tor only)
    - `src/main/client-certificate-policy.ts:22` and `src/main/browser-network-service.ts:196`, using `isTorSession` (armed, live or retired)
  - Origin label for host-drawn surfaces: `src/renderer/editors/browser/url-display.ts:59-64`, `src/main/browser/page-dialog-guard.ts:36-44`, `src/main/browser/popup-policy.ts:58-66`
- **Problem:**
  - "Does this session leave through Tor or a proxy" is composed at three call sites with two different Tor predicates. MOTW source recording (`recordSource`) uses the narrow one, so a retired or not-yet-bootstrapped Tor partition counts as direct there.
  - The anti-spoofing origin shown in notices, dialog titles and popup titles has three implementations with different fallbacks. The popup title falls back to the URL without its query; the other two fall back to the scheme.
- **Refactor:**
  - Add `isRoutedSession(ses)` to `browserNetworkService`, built on `torService.isTorSession`, and use it at all three sites.
  - Move `originLabel` to `src/shared/`, taking an optional frame origin, and use it in all three places.
- **Risk / contracts:** MOTW `ReferrerUrl`/`HostUrl` contents for routed downloads; dialog and popup window titles.

### BRW-8: Unseen-mode visibility is relayed main → renderer → guest, and the renderer holds frame state
- **Priority:** P2
- **Effort:** S
- **Where:** `src/main/browser/PageVisibilityOverride.ts:29-54`; `src/renderer/editors/browser/BrowserWebviewModel.ts:22-25`, `:245-254`, `:291-302`, `:376-390`; `src/preload-webview/page-visibility-shim.ts:68-85`; `src/main/browser-service.ts:175-178`
- **Problem:**
  - One state reaches the page through three channels: a launch argument, an Electron-internal rewrite in main, and a renderer relay.
  - The renderer keeps `visibilityModeByTab` and a per-tab frame list. It builds a fake `BrowserEvent`, a host-bound envelope with `tabId` and `internalTabId`, and sends it toward the guest.
  - Main already owns the state and the `WebContents`. The renderer hop exists only because the shim's document-start message goes to the host.
- **Refactor:** Make `PageVisibilityOverride` own the feature end to end. On a change it sends to `webContents.mainFrame.framesInSubtree` with `WebFrameMain.send`. The shim asks main for the current state at document start. Remove the renderer relay and the fake event.
- **Risk / contracts:** Electron internals (US-1757 note): check delivery to out-of-process subframes. Keep the launch argument for the first document.

### BRW-9: Guest-message routing is split between the view and the model
- **Priority:** P3
- **Effort:** S
- **Where:** `src/renderer/editors/browser/BrowserWebviewItemView.ts:34`, `:46`, `:80-89`, `:126-127`; `BrowserWebviewModel.ts:246` (`Exclude<GuestMessage, { channel: "pointer-lock" }>`); `browser-notification-focus.ts`
- **Problem:** The view decides what pointer-lock and notification-click messages mean. It also owns `BrowserNotificationFocus`, which switches tabs and raises the window, and that is model behaviour (`doc/standards/model-view-pattern.md`). Every other guest message goes to the model. The parsed-message type had to be narrowed to keep the two halves apart.
- **Refactor:** Route every parsed guest message through `BrowserWebviewModel` (or a small router). Keep exclusive-access notice state per tab in a model that the view renders. The editor owns notification focus.
- **Risk / contracts:** Fullscreen and pointer-lock notices must still show the origin before page content can draw over them.

### BRW-10: `BrowserEditor` still holds address resolution, search engines and nav history
- **Priority:** P3
- **Effort:** M
- **Where:** `src/renderer/editors/browser/BrowserEditor.ts:379-553` (`getSearchEngine`, `setSearchEngine`, `switchSearchEngine`, `navigate`, `setFutureUrl`, `commitNavigation`, `resolveAddressInput`, `goHome`, `addNavHistory`)
- **Problem:** The file grew from 525 to 560 lines. About 175 of its lines are the navigation and address model, which `BrowserUrlBarModel` and `browser-search-history.ts` partly own already. The editor class should compose collaborators, not run the address bar.
- **Refactor:** Move these methods into `BrowserUrlBarModel`, or into a new `BrowserNavigationModel` if the URL bar should stay view-facing. Keep thin delegates only where the facade or tests call `editor.navigate`.
- **Risk / contracts:** `editor.navigate` and `addTab` are called by the facade, `browser-pages.ts` and session pages; the per-mode search-engine setting keys.

### BRW-11: Minor duplicates in main
- **Priority:** P3
- **Effort:** S
- **Where:**
  - Filename sanitizer, two copies: `src/main/download-capture.ts:46-56`, `:208-211` vs `src/test-host/captured-downloads.ts:69-78`
  - Hand-rolled `did-navigate`/`destroyed` listeners where `onWebContentsGone` fits: `src/main/download-capture.ts:72-79`
  - The `${editorId}/${id}` key is built or parsed in four places: `src/main/browser-service.ts:97`, `BrowserPopupRegistry.ts:48-50`, `BrowserGuestRegistry.ts:465-471`, `BrowserGuestChannel.key`
  - The per-document reset on `did-navigate` is attached separately in `download-request-limiter.ts:40-43` and `BrowserGuest.ts:119-121`
  - The unused `sender` parameter of `guardPopupWindow` (`popup-policy.ts:77`)
- **Refactor:**
  - Put one `safeDownloadFilename` in `src/shared/`.
  - Use `onWebContentsGone(contents, cb, { events: ["did-navigate", "destroyed"] })`.
  - Add `browserGuestKey(editorId, id)` / `parseBrowserGuestKey(key)` in `browser-ipc.ts`.
  - Have `BrowserGuest` forward `did-navigate` to the download limiter the way it does for `popups.onNavigated`.
- **Risk / contracts:** The key format is the CDP and network-log key; keep it identical.

## Bugs found in passing

- **B1 (privacy, P1): a private download can be recorded as a normal one.**
  - Where: `src/main/download-service.ts:219-223` with `:200-204`.
  - Condition 1: the download comes from a popup window of an incognito or Tor page. Popup windows share the page's in-memory session (`browser-network-service.ts:186-193`) but are not in `browserGuests`.
  - Condition 2, likely but not verified: the download comes from a webview whose first navigation is the download, for example a `target=_blank` link to a file. Guests register only on `dom-ready`.
  - Either way `privateOwner()` returns `undefined`, and the entry has no `privateOwnerId`. Then:
    - it is broadcast to every window (`notify`)
    - it is listed to agents (`getDownloads()` with no viewer)
    - its filename and URL are written to `recentDownloads.json` (`persist`, `:429-431`)
    - the save folder is remembered (`:315`)
  - The same path also skips `downloadRequestLimiter`, board URL-mask claims and test capture.
  - Fix with BRW-1: decide "private" from `!session.isPersistent()` and resolve the owner through popups and `hostWebContents`.
- **B2 (security, P2): the popup-window gate needs no user gesture.**
  - Where: `src/main/browser/popup-policy.ts:83-98`.
  - `userActivated` is set by the popup window's first `focus` and is never reset or consumed.
  - Outside test mode the window is shown on creation (`popupWindowOptions`, `:45`). It most likely gets focus at that moment, so the flag is set without any gesture inside the popup. Verify with a popup that calls `window.open` on a timer.
  - After that, the popup can open new windows, and new browser tabs through `new-window`, limited only by the app-wide 3-per-2-seconds rate limit.
  - The tab gate (`popup-gate.ts:28-32`) consumes one gesture per open, so the two gates enforce different rules.
- **B3 (minor leak): `BrowserPageRemote.probedGenerations` grows for the editor's whole life.**
  - Where: `BrowserPageRemote.ts:77`, `:463`.
  - It gains a `${tabId}:${generation}` entry for every probed document and is cleared only in two site-extension reset paths.
  - `onTabReleased` (`:213-222`) also leaves `generations` and `registeredTabs` entries behind.
  - These are small strings, but long-lived pages accumulate them.

## What is already good

- `src/shared/browser-navigation-policy.ts` is the single scheme policy. Main's guest guards, the popup open handler and the renderer's `BrowserPageLinkOpener` all use `getNavigationScheme`/`getPageOpenAction`. `isWebImageUrl` covers favicons, bookmarks, profile images and Markdown.
- The small single-job guard classes in `src/main/browser/` (`UserActivation`, `BrowserPopupGate`, `DownloadRequestLimiter`, `BrowserUnloadGuard`, `guardPageDialogs`) are documented, testable by reading, and carried across re-registration through `BrowserGuest`'s `previous`.
- New IPC entry points (`browser-page-guard-service.ts`, `browser-popup-service.ts`) validate input and resolve ownership through `browserGuests.owned()` and nothing else.
- `download-capture.ts` uses `PendingRequests`, and `BrowserPopupRegistry` uses `onWebContentsGone`. The new main code adds no new correlator or ack window.
- Guest messages are parsed and capped in one place (`parseGuestMessage`, `capGuestTitle`, `capGuestFavicon`), and the preload is split into one module per reporter.
- `guardBrowserGuestAtCreation` closes the gap before a guest registers, for navigation and dialogs. BRW-1 asks for the same idea in the other page-scoped policies.
