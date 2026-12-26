# Key files: browser editor

The browser editor, its renderer APIs and the guest preload. Design: [browser editor](../browser-editor.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Typed guest-to-host browser messages | `/src/ipc/browser-guest-messages.ts` |
| Browser guest translation wire contract (frame-scoped scopes, units, detection samples, activation, and results) | `/src/ipc/browser-translation-messages.ts` |
| Browser guest preload (entry point and focused page reporters, WebMCP bridge, translation agent, and chrome shim) | `/src/preload-webview.ts`, `/src/preload-webview/page-reporters.ts`, `/src/preload-webview/webmcp-bridge.ts`, `/src/preload-webview/page-translation-agent.ts`, `/src/preload-webview/chrome-shim.ts` |
| Guest Cinema mode, and the pairing of a child frame's window message with main's notice | `/src/preload-webview/cinema-mode.ts`, `/src/preload-webview/cinema-enter-pairing.ts` |
| Browser profile persistence rules and permission-decision IPC used by Settings | `/src/renderer/api/browser-profiles.ts` |
| Browser-session page client and tab session list | `/src/renderer/api/browser-sessions/`, `/src/renderer/ui/tabs/PageTabSessionsButton.ts`, `/src/renderer/ui/tabs/BrowserSessionsPopoverView.ts` |
| Node.js HTTP proxy tunnels (SOCKS5 and HTTP CONNECT parsing, handshakes, and pooled agents) | `/src/renderer/api/proxy-tunnel.ts` |
| Trusted text-translation provider access and shared operation channel (provider discovery, describe/detect/translate/download, cancellation, and progress) | `/src/renderer/api/translation/TextTranslationProvider.ts` |
| Shared translation language routing, browser target discovery, and Monaco text-page translation workflow (route selection, model-language mapping, and model download prompts) | `/src/renderer/api/translation/TranslationWorkflow.ts`, `/src/renderer/editors/monaco/contributions/translate/TranslateTextPageController.ts`, `/src/renderer/editors/monaco/contributions/translate/translate-text-segmentation.ts` |
| Browser test-power access and adoption state (agent-opened or test-adopted page gate) | `/src/renderer/editors/browser/agent-access.ts`, `/src/renderer/editors/browser/test-run/BrowserTestPowerAdoption.ts` |
| Browser native overlays and URL suggestions (bookmarks drawer, blank-page links, downloads, Tor status, and URL history) | `/src/renderer/editors/browser/views/BookmarksDrawer.ts`, `/src/renderer/editors/browser/views/BrowserSecondaryViews.ts`, `/src/renderer/editors/browser/views/DownloadButton.ts`, `/src/renderer/editors/browser/views/TorStatusOverlay.ts`, `/src/renderer/editors/browser/views/UrlSuggestionsDropdown.ts` |
| Browser page opening: `showBrowserPage` (Tor armed before mount, fails closed) and `openUrlInBrowserTab` (address input, profile and tab reuse) | `/src/renderer/editors/browser/browser-pages.ts` |
| Browser profile, color, and bookmark-file resolution | `/src/renderer/editors/browser/browser-profile.ts` |
| Browser state and partition rules: defaults, tab and group ids, title policy, private-session ids | `/src/renderer/editors/browser/browser-state.ts` |
| Browser agent gate and member tiers (`open`/`page`/`test`: one gate, one tier per descriptor row) | `/src/renderer/editors/browser/BrowserAgentGate.ts`, `/src/renderer/scripting/api-wrapper/browser/browser-member-tier.ts` |
| Automation browser-menu suppression (per-tab consume-once guard for trusted right-clicks) | `/src/renderer/editors/browser/BrowserAutomationMenuGuard.ts` |
| Browser bookmark resource lifecycle and UI actions | `/src/renderer/editors/browser/BrowserBookmarksModel.ts` |
| Browser Downloads popup (progress, file actions, dismissal, and completed-download open actions; scoped by `downloadsInScope()` — a private page lists only its own downloads) | `/src/renderer/editors/browser/views/BrowserDownloadsPopup.ts` |
| Browser editor coordinator (restore, navigation, active-tab state, page creation and sub-model lifecycle) | `/src/renderer/editors/browser/BrowserEditor.ts` |
| Browser native view composition (toolbar, URL bar, webview host, prompts, permissions, zoom, and overlays) | `/src/renderer/editors/browser/BrowserEditorView.ts`, `/src/renderer/editors/browser/views/BrowserToolbarView.ts`, `/src/renderer/editors/browser/views/BrowserWebviewItemView.ts`, `/src/renderer/editors/browser/views/BrowserPromptBars.ts`, `/src/renderer/editors/browser/views/SitePermissionsPopover.ts`, `/src/renderer/editors/browser/views/PageZoomPopover.ts`, `/src/renderer/editors/browser/views/BrowserTabsPanel.ts` |
| Fullscreen / pointer-lock notice (origin + Esc; top-layer popover over a full-screen webview) and the guest pointer-lock reporter | `/src/renderer/editors/browser/BrowserExclusiveAccessModel.ts`, `/src/renderer/editors/browser/views/BrowserExclusiveAccessNotice.ts`, `/src/preload-webview/exclusive-access-reporter.ts` |
| Browser find-in-page state and commands | `/src/renderer/editors/browser/BrowserFindModel.ts` |
| Browser renderer IPC channel and guest registration keys | `/src/renderer/editors/browser/BrowserGuestChannel.ts` |
| Browser guest-message routing and per-tab lifetime with per-tab page-remote state | `/src/renderer/editors/browser/BrowserGuestMessageRouter.ts`, `/src/renderer/editors/browser/page-model/BrowserPageRemoteTabState.ts` |
| Browser navigation model (`editor.navigation`: address resolution, search engines, navigate, Home, nav history) | `/src/renderer/editors/browser/BrowserNavigationModel.ts` |
| Browser fake clock (CDP lifecycle and page timer script) | `/src/renderer/editors/browser/test-run/BrowserPageClock.ts`, `/src/renderer/editors/browser/test-run/browser-clock-script.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserClockFacade.ts` |
| The way out of a browser page (keeps privacy and route), page-supplied URL policy, board-claimed scheme prompt | `/src/renderer/editors/browser/BrowserPageLinkOpener.ts`, `/src/renderer/content/page-scheme-handoff.ts` |
| Browser page remote: page and WebMCP probing, registration, privacy checks, revalidation and remote requests | `/src/renderer/editors/browser/page-model/BrowserPageRemote.ts` |
| Browser page translation scheduler (frame-scoped unit queues, visible/near/background priority, bounded batches, revisions, and reversible activation lifecycle) | `/src/renderer/editors/browser/translation/BrowserPageTranslationController.ts` |
| Browser page profile network (renderer; apply before mount, follow settings edits, fail-closed `state.route`, image route for app-drawn resources) | `/src/renderer/editors/browser/BrowserProfileNetworkModel.ts` |
| Browser popup and site-permission prompt state/actions | `/src/renderer/editors/browser/BrowserPromptsModel.ts` |
| Browser request routing (page-scoped Fetch interception and routed-request log metadata) | `/src/renderer/editors/browser/test-run/BrowserRequestRoutes.ts` |
| Browser chrome shortcut registry and page menu | `/src/renderer/editors/browser/BrowserShortcutTable.ts`, `/src/renderer/editors/browser/browser-page-menu.ts` |
| Browser site-action popover content | `/src/renderer/editors/browser/views/BrowserSiteActionsView.ts` |
| Browser site-extension coordination (saved and temporary selection, trust, guarded injection/reload, page actions, and fetch routing) | `/src/renderer/editors/browser/site-extensions/BrowserSiteExtensionController.ts`, `/src/renderer/editors/browser/site-extensions/site-extension-source.ts`, `/src/renderer/editors/browser/site-extensions/site-extension-result.ts`, `/src/renderer/editors/browser/site-extensions/site-extension-trust-prompt.ts`, `/src/renderer/editors/browser/site-extensions/SiteActionDocument.ts`, `/src/renderer/editors/browser/site-extensions/SiteActionResults.ts`, `/src/renderer/editors/browser/site-extensions/TemporarySiteExtensions.ts`, `/src/renderer/editors/browser/site-extensions/TemporarySiteExtensionAttacher.ts`, `/src/shared/temporary-site-extension.ts` |
| Browser site-permission and certificate actions | `/src/renderer/editors/browser/BrowserSitePermissionsModel.ts` |
| Browser init scripts and storage state (document-start scripts, cookie/Web Storage capture and apply, redacted test logging) | `/src/renderer/editors/browser/test-run/BrowserStorageState.ts`, `/src/renderer/editors/browser/test-run/BrowserInitScripts.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserStorageFacade.ts`, `/src/test-host/storage-state-redaction.ts` |
| Browser internal-tab lifecycle, lazy materialization, committed URLs, favicon caches, mute/panel operations, and AiVision cleanup | `/src/renderer/editors/browser/BrowserTabsModel.ts` |
| Once-per-run user consent memory for adopting a user-opened page for tests (per run id and page, last 8 runs) | `/src/renderer/editors/browser/test-run/BrowserTestAdoptionConsent.ts` |
| Browser test-run owner (what a run added, one `release()`, structured result and `testRunStatus`) and the clock/clipboard install helper | `/src/renderer/editors/browser/test-run/BrowserTestRun.ts`, `/src/renderer/editors/browser/test-run/PageInitFeature.ts`, `/src/shared/browser-test-run-release.ts` |
| Browser Tor lifecycle model (fail-closed proxy arming, listeners/reconnect, window-close cleanup; consumes `BrowserEditor.partition`) | `/src/renderer/editors/browser/BrowserTorModel.ts` |
| Browser translation owner (provider availability, source detection/correction, target selection, model routing/download, and per-tab page translation lifecycle) | `/src/renderer/editors/browser/translation/BrowserTranslationController.ts` |
| Browser webview model (guest attachment, readiness, navigation commands; owns the guest-message router and the exclusive-access model) | `/src/renderer/editors/browser/BrowserWebviewModel.ts` |
| Browser page clipboard recorder and facade (page-produced copy text and scoped next-paste input) | `/src/renderer/editors/browser/test-run/page-clipboard-recorder.ts`, `/src/renderer/editors/browser/test-run/BrowserClipboardRecorder.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserClipboardFacade.ts` |
| Page-model marker conversion to ordinary CDP refs | `/src/renderer/editors/browser/page-model/page-model-refs.ts` |
| Page-model reply normalization (max-length enforcement, truncation errors, and navigation-context loss detection) | `/src/renderer/editors/browser/page-model/page-model-reply.ts` |
| Browser search-engine definitions and URL detection | `/src/renderer/editors/browser/search-engines.ts` |
| Temporary site-extension source validation, file-list/folder loading, concatenation, and source-location mapping | `/src/renderer/editors/browser/site-extensions/temporary-extension-sources.ts` |
| Browser URL-bar presentation: userinfo stripped, host emphasised over the field via `InputView`'s `display` slot, "Not secure" for non-loopback `http:` | `/src/renderer/editors/browser/url-display.ts`, `/src/renderer/editors/browser/views/BrowserUrlDisplayView.ts` |
| Browser webview context-menu builder (bounded DOM/SVG/resource probes and menu actions) | `/src/renderer/editors/browser/webview-context-menu.ts` |
| Bookmarks of a browser page: the bookmarks file as a text host with a `LinkEditor`, encryption prompt, auto-save | `/src/renderer/editors/browser/BrowserBookmarks.ts` |
| `IPageHost` of the bookmarks panels in the blank page and the bookmarks drawer (a host that is not a page; no Explorer) | `/src/renderer/editors/browser/BrowserPanelHost.ts` |
| Search history per profile, stored in a file (`searchHistoryManager`); a private page has none | `/src/renderer/editors/browser/browser-search-history.ts` |
| Network log to links with cURL text for Show Resources (`networkLogToLinks`) | `/src/renderer/editors/browser/network-log-links.ts` |
