# Key files: pages and shell

Pages, tabs, the window shell, sidebar, dialogs views and icons. Design: [pages](../pages-architecture.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Renderer entry and composition root: `bootstrap` initializes services and pages, opens cold-start input, returns `mount` | `/src/renderer.ts`, `/src/renderer/index.ts` |
| The pages singleton (`app.pages`), layout and grouping, and page queries | `/src/renderer/api/pages.ts`, `/src/renderer/api/pages/PagesLayoutModel.ts`, `/src/renderer/api/pages/PagesQueryModel.ts` |
| Page/editor descriptor migrations (dated migrations for legacy editor IDs, board paths/links, pin state, legacy Explorer panel ownership and Markdown-only page history) | `/src/renderer/api/pages/descriptor-migrations.ts` |
| Typed editor↔page host contract (editor membership, sidebar operations, optional main-editor navigation and history) | `/src/renderer/api/pages/IPageHost.ts` |
| Page open request construction and shared open hints (source link, path, title, editor target, session context, fragment/line/text reveal and diff revisions) | `/src/renderer/api/pages/open-request.ts` |
| Input check of `pages.openUrl` (file path, http, file or data URL, or a registered scheme) and of the browser-tab opener | `/src/renderer/api/pages/open-url-validation.ts` |
| What a page inherits from its source page (privacy, Tor or proxy route): `pageSourceSession`, `mayLoadDirectly`; record: `shared/source-session.ts` | `/src/renderer/api/pages/page-source-session.ts` |
| Asking before a move or window close ends private sessions with unsaved downloads (`confirmSessionLoss`) | `/src/renderer/api/pages/session-loss.ts` |
| Shared page-tab projections and page-action predicates (active/grouped state, sound/menu availability, drag, pin, grouping, close, detach, and duplicate guards) | `/src/renderer/api/pages/page-tab-state.ts` |
| Page navigation history (bounded per-page Back/Forward stacks, capture, persistence snapshots, replay and failure reporting) | `/src/renderer/api/pages/PageHistory.ts` |
| Leaving a page's document: newest navigation wins, one "save changes?" question per document, its remembered answer (`leaveThen`, `hold`) | `/src/renderer/api/pages/PageLeave.ts` |
| Page container (tab): typed editor membership, sidebar composition, page-wide history, restore guard and restore collaborators | `/src/renderer/api/pages/PageModel.ts` |
| Page navigation (`navigatePageTo`): release confirm, singleton and same-file reuse, missing-file fallbacks, preview or explicit target | `/src/renderer/api/pages/PageNavigator.ts` |
| Recovery page reconstruction and identity-checked replacement | `/src/renderer/api/pages/PageRecovery.ts` |
| Deferred page restore attempts (status, cancellation, readiness, typed retry callback and after-ready hooks) | `/src/renderer/api/pages/PageRestore.ts` |
| Page creation/opening (including assigning the Link editor as main for `openLinks`), generic open-interceptor registration and dispatch, close, deferred-open retry (`retryOpen`) | `/src/renderer/api/pages/PagesLifecycleModel.ts` |
| Page/tab management (page arrays, mutation primitives, lazy entrypoints, router and standalone pages); `openPath` / `openHref` share `sendRawLink` | `/src/renderer/api/pages/PagesModel.ts` |
| Page activation and next/previous visible-tab navigation (right-pinned pages are skipped) | `/src/renderer/api/pages/PagesNavigationModel.ts` |
| Window session save and restore (`openFiles{windowIndex}.json`): restore save gate, persisted history and panels, `sessionOnly` pages are never written | `/src/renderer/api/pages/PagesPersistenceModel.ts` |
| Both ends of a page move between windows (departing registry, restore of a failed move) and Duplicate | `/src/renderer/api/pages/PageTransfer.ts` |
| Composite panel-key construction and parsing | `/src/renderer/api/pages/panel-key.ts` |
| Failed session-restore placeholder (retained descriptor, retry/close coordination and cache protection) | `/src/renderer/api/pages/RecoveryPlaceholder.ts` |
| Reactive sidebar layout model (open state, width and active panel) | `/src/renderer/api/pages/SecondaryViewsModel.ts` |
| Fixed-ID standalone page registry (lazy editor/custom page builders, text-host log pages, stable persisted IDs and after-show actions) | `/src/renderer/api/pages/standalone-pages.ts` |
| Startup page restore gate (persisted placeholders, `acknowledgeWindowReady` renderer-ready release, `retryPage`, `whenRestored` settled signal) | `/src/renderer/api/pages/StartupPageRestore.ts` |
| Board icon cache (module-level SVG/PNG/ICO → data URL cache) | `/src/renderer/components/icons/board-icon-cache.ts` |
| Tree-provider item icon and HTTP favicon cache (directory/provider icons plus shared favicon lookup for link and browser surfaces) | `/src/renderer/components/icons/favicon-cache.ts` |
| Editor icon resolver for tabs and panel headers (`getIconElement`), the folder icon (`createFolderIconElement`), and the builder-backed SVG and IMG icon bridge | `/src/renderer/components/icons/icon-elements.ts` |
| File/language icon resolver (language, compound-extension, system, board, and default precedence) | `/src/renderer/components/icons/language-icon-resolver.ts` |
| Application page host and popover: lazy activation, grouping, compare mode, right-pinned popover geometry, focus and Escape | `/src/renderer/components/page-manager/AppPageManagerView.ts`, `/src/renderer/components/page-manager/AppPageManagerView.css` |
| Page groups: pane layout by coordinates, and the handle between two grouped pages | `/src/renderer/components/page-manager/GroupContainer.ts`, `/src/renderer/components/page-manager/SplitLayout.ts`, `/src/renderer/components/page-manager/GroupSplitter.ts` |
| Hidden page and inner-tab slots that are drawn behind the visible one (counted leases, the placement of such a slot) | `/src/renderer/components/page-manager/offstage-leases.ts` |
| Whether an element is in a slot that is drawn behind, and the mark of such a slot | `/src/renderer/core/utils/offstage.ts`, `/src/shared/offstage-slot.ts` |
| Browser internal-tab native host (append-only placeholders and retained per-tab native views) | `/src/renderer/components/page-manager/PageManagerView.ts` |
| Page-manager placeholder ownership bridge (stable page slots with one native view arm and detach-before-dispose teardown) | `/src/renderer/components/page-manager/PageSlot.ts` |
| What a page can show (restore, then document load): `pageLoadState`, `subscribePageLoadState`, `retryPageLoad` | `/src/renderer/api/pages/page-load-state.ts` |
| Pipe status snapshots and loading/status UI (page badge/popover, stage list, loading shell) | `/src/renderer/components/pipe-status/` |
| Page-pipe resolution shared by the pipe status and the provider badge (`subscribePagePipe`) | `/src/renderer/components/pipe-status/page-pipe.ts` |
| App and board-window header compositions and app-only status controls | `/src/renderer/ui/app/AppHeaderView.ts`, `/src/renderer/ui/app/BoardWindowHeaderView.ts`, `/src/renderer/ui/app/HeaderStatusIndicatorsView.ts`, `/src/renderer/ui/app/RecordingControlsView.ts`, `/src/renderer/ui/app/GlobalMuteButtonView.ts`, `/src/renderer/ui/app/header-buttons.ts` |
| Header quick-settings popover (snip/record actions, live MCP/Mneme/clipboard and Keep Screen Awake switches, settings subscription, and focus/dismissal lifecycle) | `/src/renderer/ui/app/HeaderQuickSettingsPopover.ts`, `/src/renderer/ui/app/HeaderQuickSettingsPopover.css` |
| App shell composition root (header selection, tab strip, page host, sidebar, and overlay lifecycle) | `/src/renderer/ui/app/MainPageView.ts` |
| Native editor error view (message + optional stack for failures in the native editor path) | `/src/renderer/ui/app/NativeEditorErrorView.css` |
| Native editor failure view (message + optional stack for failures in the native editor path) | `/src/renderer/ui/app/NativeEditorErrorView.ts` |
| Native page/editor views (page host, editor dispatch, async editor island, and page-content lifecycle) | `/src/renderer/ui/app/PagesView.ts`, `/src/renderer/ui/app/RenderEditorView.ts`, `/src/renderer/ui/app/AsyncEditorView.ts`, `/src/renderer/ui/app/PageContentView.ts` |
| Board browser-session page renderer | `/src/renderer/ui/app/SessionWindowView.ts`, `/src/renderer/editors/browser/session/` |
| Native dialog/popper hosts and shell-time registration | `/src/renderer/ui/dialogs/DialogsView.ts`, `/src/renderer/ui/dialogs/poppers/PoppersView.ts`, `/src/renderer/ui/dialogs/register-dialog-views.ts` |
| Shared keyed dialog/popper slot lifecycle; a view that throws is removed, reported and its model closed | `/src/renderer/ui/dialogs/ModelViewSlotHost.ts` |
| Native application popup-menu view | `/src/renderer/ui/dialogs/poppers/AppPopupMenuView.ts` |
| Native sidebar/menu views (Menu Bar with its folder list, panels, lists) | `/src/renderer/ui/sidebar/*View.ts` |
| Menu Bar folder presentation table and right-view adapters | `/src/renderer/ui/sidebar/menu-bar-folder-ui.ts`, `/src/renderer/ui/sidebar/MenuBarView.ts` |
| Tools & Editors sidebar panel: Editors tree and Tools tabs, open-in-tab button | `/src/renderer/ui/sidebar/ToolsEditorsPanelView.ts` |
| New-tab categorized editor popover | `/src/renderer/ui/tabs/EditorCategoriesPopoverView.ts` |
| Page-tab shared contract (tab props, sizing constants, and menu/drag support helpers) | `/src/renderer/ui/tabs/PageTab.ts` |
| Native left and right tab strips plus shared tab view (keyed DOM reuse, zone-specific drag/reorder behavior, popover toggle, and activation scroll projection) | `/src/renderer/ui/tabs/PageTabsView.ts`, `/src/renderer/ui/tabs/RightPageTabsView.ts`, `/src/renderer/ui/tabs/PageTabView.ts` |
