# Key Files Index

A lookup table from *purpose* to *file path* for the whole codebase — the fastest way to find
the file that owns a given behavior, and to read the reasoning behind a design without opening
the source.

This index is deliberately **not** loaded into every session. Consult it when you need to locate
the owner of a subsystem or recall why something works the way it does. The root
[doc/agents-common.md](../agents-common.md) carries only a short starting-point list; everything else lives here.

Related maps: [folder-structure.md](folder-structure.md) for the directory tree,
[overview.md](overview.md) for how the layers fit together.

| Purpose                  | File                                              |
|--------------------------|---------------------------------------------------|
| Shared types (IEditorState)| `/src/shared/types.ts`                            |
| Shared platform identity, OS predicates, helper executable filenames, and `toForwardSlashPath` | `/src/shared/platform.ts` |
| Per-concern backend selection by feature id (`selectPlatformBackend`; unsupported backend throws `unsupported-platform`; missing slot throws) | `/src/shared/platform-backend.ts` |
| Shared application shortcut identities, matching and labels | `/src/shared/keymap.ts` |
| Automatic integration-test platform requirements | `/src/shared/test-requirements.ts` |
| Static platform feature availability table (`getPlatformFeature`, the `"probed"` slot via `platformFeatureSupport`) and reason lookup (`featureUnavailableReason`, `translatedFeatureUnavailableReason`, `isFeatureRequirementMet`) | `/src/shared/platform-features.ts` |
| Platform-specific window readiness, position restore and position persistence policy | `/src/main/window-platform-policy.ts` |
| ESLint platform-check rule (`process.platform`, `os.platform()`, `isLinux` / `isWindows` / `isMac`; `platformChecks` allowlist of `{ max, reason }`; backend exemptions) | `/eslint.config.mjs` |
| Cross-process file, URL, and diff launch-input contract | `/src/shared/launch-input.ts` |
| ILinkData helpers (pipeline fields and persistence-safe `cleanForStorage()` boundary) | `/src/shared/link-data.ts` |
| Cross-process helpers (`debounce` with idempotent `cancel()`; `concatChunks`; `errMessage(e, fallback?)` — the one way to turn a caught `unknown` into a message, in `shared/` because main, renderer and the board shim all need it) | `/src/shared/utils.ts` |
| Inclusive byte-range parsing and response-header helpers for board pipes | `/src/shared/range-utils.ts` |
| Board-pipe IPC limits (1 MiB reply chunks and 256 MiB fallback buffer) | `/src/shared/board-pipe-constants.ts` |
| Shared filename-extension to MIME-type lookup for board files, pipes, and media | `/src/shared/mime-types.ts` |
| Browser URL glob matcher (case-insensitive whole-URL compiler anchored at both ends) | `/src/shared/browser-url-masks.ts` |
| Shared board manifest schema, normalization and queries (service declarations, settings, editor/content associations, permissions, root and stable identity helpers) | `/src/shared/board/board-manifest-schema.ts`, `/src/shared/board/board-manifest-queries.ts`, `/src/shared/board/board-service-declarations.ts`, `/src/shared/board/board-settings-declarations.ts`, `/src/shared/board/board-permissions.ts`, `/src/shared/board/board-masks.ts`, `/src/shared/board/normalize-string-list.ts`, `/src/shared/board/board-stable-identity.ts` |
| Shared bundled-board replacement selection and catalog retirement visibility policy | `/src/shared/board/board-bundled-replacement.ts`, `/src/shared/board/board-retirement.ts` |
| Shared Git catalog engine policies (kind-neutral bounded catalog validation, release-tag selection and version-field reading; per-kind catalog files, paths, tags, IDs and manifest checks; board source normalization, error classification and result contracts) | `/src/shared/catalog/catalog-kind.ts`, `/src/shared/catalog/catalog-kinds.ts`, `/src/shared/catalog/catalog-format.ts`, `/src/shared/catalog/catalog-release.ts`, `/src/shared/catalog/catalog-manifest.ts`, `/src/shared/board/catalog-kind.ts`, `/src/shared/board/catalog-format.ts`, `/src/shared/board/catalog-release.ts`, `/src/shared/board/catalog-source.ts`, `/src/shared/board/catalog-result.ts`, `/src/shared/board/catalog-error.ts` |
| Shared Git board publish and release rules (catalog paths, file exclusions, request/result contracts and release validation; the shared release-manifest validator `parseReleaseManifest` and manifest/catalog byte caps live in `board-checkout.ts` and `catalog-format.ts`, source-key checks in `catalog-source.ts`) | `/src/shared/board/board-publish.ts` |
| Shared mapped-checkout contracts, board update-offer policy, and editor-claim priority (checkout refs/status/errors, `installedBoardRef`, release matching, explicit-release selection with `ExplicitReleasePolicy`, pin state, ZIP/Git choice, and source-order tie breaking) | `/src/shared/board/board-checkout.ts`, `/src/shared/board/board-offer.ts`, `/src/shared/board/board-editor-priority.ts` |
| Multi-source published-catalog projection (enabled-source entries, source-qualified board identity, and release-manifest metadata) | `/src/shared/board/published-catalog-projection.ts` |
| Board root value object (absolute-path validation, platform-aware canonical comparison key and stable digest inputs) | `/src/shared/board/board-root.ts` |
| Board permission grant value object (legacy and explicit grants, policy projection, comparison, widening and reduction) | `/src/shared/board/board-grant.ts` |
| Board browser-session manifest declarations, host validation, and board API contract | `/src/shared/board/board-browser-sessions.ts`, `/src/shared/board/board-browser-session-api.ts` |
| Board-owned browser-session authorization, lifecycle, window host, and hidden-navigation policy | `/src/main/board-host/BoardBrowserSessions.ts`, `/src/main/browser-session/BrowserSessionService.ts` (one record per session with the opaque `readSiteScript` and `context`; state carries `frameSessionId` and the real `pageId`), `/src/main/browser-session/BrowserSessionWindow.ts`, `/src/main/browser-session/BrowserSessionNavigationLock.ts` |
| Browser-session page client and tab session list | `/src/renderer/api/browser-sessions/`, `/src/renderer/ui/tabs/PageTabSessionsButton.ts`, `/src/renderer/ui/tabs/BrowserSessionsPopoverView.ts` |
| Board-page Explorer root fallback policy (working folder, claim, edited-file folder, then board root) | `/src/shared/board/board-explorer-root.ts` |
| Shared request/reply correlation with timeout, abort and metadata-filtered settlement | `/src/shared/pending-requests.ts` |
| Shared serialized asynchronous mutation queue | `/src/shared/serial-queue.ts` |
| Shared error code and wire-error conversion helpers | `/src/shared/coded-error.ts`, `/src/shared/wire-error.ts` |
| Typed main-to-renderer RPC method map and channels (including capability open, cancel channel and no-timeout mode) | `/src/ipc/renderer-rpc.ts`, `/src/main/renderer-rpc.ts` |
| Main-to-renderer RPC request lifecycle (readiness, pending requests, cancellation, timeout selection, renderer lifetime) | `/src/main/renderer-rpc.ts` |
| Renderer RPC server and bootstrap | `/src/renderer/api/renderer-rpc.ts`, `/src/renderer/api/renderer-rpc-bootstrap.ts` |
| Shared path containment check | `/src/shared/path-containment.ts` |
| Shared local MCP endpoint URL format (IPv4 loopback and `/mcp` path) | `/src/shared/mcp-endpoint.ts` |
| First-owner claim registry shared by main and renderer; callers normalize keys and clear claims by origin | `/src/shared/ownership-registry.ts` |
| Renderer Vite configuration (preserves Node `process.env` in renderer builds and sets the dev-server port/watch exclusions) | `/vite.renderer.config.ts` |
| Excalidraw board library snapshot generator (manual, pinned-vendor copy plus dependency import-map scan and validation; not part of the Persephone build) | `/scripts/build-board-lib.mjs` |
| App object model and renderer startup orchestration (services, pages, events, and launch-input dispatch) | `/src/renderer/api/app.ts` |
| Renderer core bootstrap (guard reporter and app-backed `OsFile` / `ILink` trait registrations) | `/src/renderer/api/core-bootstrap.ts` |
| Ordered renderer startup phase table and sequencing constraints (published board catalog, install registry and Git catalog mirror load as background work) | `/src/renderer/api/app-startup.ts` |
| App service descriptor table | `/src/renderer/api/app-service-registry.ts`       |
| Renderer UI Object Model service (dialogs, notifications, progress, highlights, and alert projection) | `/src/renderer/api/ui.ts` |
| App capabilities script client and legacy result projection | `/src/renderer/api/capabilities/CapabilitiesClient.ts` |
| Renderer service-channel port routing (claim by channel ID, close unclaimed ports after 10 seconds) | `/src/renderer/api/service-channel-ports.ts` |
| App window model (`app.window` actions, live display listing and window movement/fullscreen, menu bar, screen automation, global mute inspection/release, and Keep Screen Awake state) | `/src/renderer/api/window.ts`, `/src/renderer/api/window-screen.ts` |
| Shared Keep Screen Awake state mirror (subscription-before-snapshot initialization and stale-snapshot guard) | `/src/renderer/api/keep-screen-awake.ts` |
| Unified capability architecture (registry, router, clients, agent surface and legacy projections) | `/doc/architecture/capabilities.md` |
| Missing image/diagram capability feedback (user-facing no-handler messages) | `/src/renderer/api/capability-feedback.ts` |
| Per-owner main capability invocation client (request validation, duplicate ids, cancellation, lifetime and errors) | `/src/main/capability-client.ts` |
| Main capability router (resolution, authorization and method dispatch) and the guard around one call (limits, deadline, watches) | `/src/main/capability-router.ts`, `/src/main/capability-invocation.ts` |
| Capability backend interface and board-service/audio adapters | `/src/main/capability-backend.ts`, `/src/main/board-service-backend.ts`, `/src/main/audio-backend.ts` |
| Typed renderer capability-open handler and platform payload validators | `/src/renderer/api/capabilities/open-dispatch-server.ts`, `/src/renderer/api/capabilities/platform-payload-validators.ts` |
| Lazy built-in capability open-handler table | `/src/renderer/api/capabilities/builtin-open-handlers.ts` |
| Board open-intent dispatch (caller-window page reuse/open, FIFO routes, frame readiness, cancellation and result assembly) | `/src/renderer/api/capabilities/BoardCapabilityDispatcher.ts` |
| Shared renderer capability error type and normalization | `/src/renderer/api/capability-error.ts` |
| Shared capability IPC request, outcome and board intent types | `/src/ipc/capability-bus-channels.ts` |
| Main capability registry (platform and eligible board provider index) | `/src/main/capability-registry.ts` |
| Main capability authorization, resolution and routing | `/src/main/capability-router.ts` |
| Main audio capability channel owner (authorization rechecks, hidden window lifecycle, per-caller channels and capture indicator count) | `/src/main/audio-service.ts`, `/src/main/audio-capture-state.ts` |
| Platform terminal capability backend adapter and channel/session owner | `/src/main/terminal-backend.ts`, `/src/main/terminal-service.ts` |
| Main-owned channel table (quota reservations, finish-once, owner-gone watch, re-authorization) shared by audio and terminal | `/src/main/main-channel-table.ts` |
| Abort-aware promise race (`abortable`) | `/src/shared/abortable.ts` |
| Platform terminal resume routing and owner release | `/src/main/capability-resume/resumable-open.ts`, `/src/main/capability-resume/PageChannelOwners.ts`, `/src/main/board-host/BoardOwnerLifetime.ts` |
| Local terminal utility-process host (PTY sessions, headless screen mirror, resumable session registry, shell discovery, message protocol and teardown) | `/src/terminal-host/index.ts`, `/src/terminal-host/session.ts` (`TerminalSession` class), `/src/terminal-host/session-launch.ts` (shell resolution and PTY spawn), `/src/terminal-host/session-output.ts`, `/src/terminal-host/session-registry.ts`, `/src/terminal-host/screen-mirror.ts`, `/src/terminal-host/session-kill.ts`, `/src/terminal-host/shells.ts`, `/src/terminal-host/terminal-messages.ts` |
| Global audio mute lease owner (composes board leases with local webContents mute state and applies effective mute across managed application contents) | `/src/main/global-mute-service.ts` |
| Hidden audio renderer host and capture-source pool, playback, source subscriptions, speech gate, and capture worklet loading | `/src/renderer/audio/audio-window.ts`, `/src/renderer/audio/CaptureSourcePool.ts`, `/src/renderer/audio/PlaybackChannel.ts`, `/src/renderer/audio/dsp/ComputerAudioGate.ts`, `/src/renderer/audio/dsp/PcmAudioCapture.ts`, `/src/renderer/audio/dsp/StereoPcmCapture.ts`, `/src/renderer/audio/dsp/audio-worklet-loader.ts` |
| DTLN microphone cleaning pipeline, timestamped loopback alignment, and worker | `/src/renderer/audio/dsp/DtlnAudioPipeline.ts`, `/src/renderer/audio/dsp/DtlnEngine.ts`, `/src/renderer/audio/dsp/LoopbackReference.ts`, `/src/renderer/audio/dsp/dtln-cleaning-worker.ts`, `/src/renderer/audio/dsp/echo-tuning.ts`, `/src/renderer/audio/dsp/PcmAudioCapture.ts` |
| Shared microphone capture and live speech service channel/session client; reopens the current default input on device loss or change | `/src/renderer/api/speech/MicrophoneCapture.ts`, `/src/renderer/api/speech/SpeechSessionClient.ts`, `/src/renderer/api/speech/SpeechTranscriptionProvider.ts`, `/src/renderer/api/speech/LiveSpeechSessionCoordinator.ts` |
| Shared microphone-cleaning types, tuning defaults, range, and settings normalization | `/src/shared/microphone-cleaning-types.ts` |
| Service channel protocol (data/ack/close, window, size rule, codes) | `/src/shared/service-channel.ts`, `/src/shared/service-channel-node.ts` |
| Service-channel delivery target wire type and decoder guard | `/src/shared/service-channel-target.ts` |
| Service channel port delivery and receiver ownership routing | `/src/main/channel-delivery.ts`, `/src/renderer/api/service-channel-ports.ts` |
| One-shot app media grants and frame-bound hidden audio-window grants | `/src/main/one-shot-frame-grant.ts`, `/src/main/media-grants.ts` |
| Browser site permission policy and persistent/private decision store | `/src/main/permission-policy-service.ts`, `/src/main/site-permission-store.ts` |
| Browser File System Access requests (one containment engine, same-origin requester, one-shot prompt data; per-OS sensitive-folder roots in the backends) | `/src/main/file-system-access-policy.ts`, `/src/main/file-system-access-policy-windows.ts`, `/src/main/file-system-access-policy-linux.ts` |
| Capability declarations, normalization and shared contract | `/src/shared/capability-contract.ts` |
| Capability deadlines, payload and concurrency limits | `/src/shared/capability-limits.ts` |
| Named capability proxy builder | `/src/shared/capability-client.ts` |
| Platform capability provider metadata | `/src/shared/platform-capabilities.ts` |
| Agent capability discovery and method nodes | `/src/renderer/scripting/ai-vision/namespaces/capabilities.ts` |
| Main-process stdout/stderr broken-pipe guard for closed parent consoles | `/src/main/stdio-guard.ts` |
| Agent board API method nodes (including board service request, start and stop operations) | `/src/renderer/scripting/ai-vision/namespaces/boards.ts` |
| Main-owned scalar UI preferences and renderer cache (snapshot load, synchronous reads, best-effort writes) | `/src/main/ui-preferences.ts`, `/src/renderer/api/ui-preferences.ts` |
| Page/tab management (shared page arrays and state; mutation primitives; lazy-loading entrypoints; router and standalone-page composition) | `/src/renderer/api/pages/PagesModel.ts` |
| Page container (tab; typed editor membership, sidebar composition, page-wide history owner, inert recovery guard, media-pipe owner readiness, and page-level restore/recovery collaborators) | `/src/renderer/api/pages/PageModel.ts` |
| Page navigation history (bounded per-page Back/Forward stacks, capture, persistence snapshots, replay and failure reporting) | `/src/renderer/api/pages/PageHistory.ts` |
| User-initiated page history controls (active-page eligibility, Browser exclusion and handled toolbar/gesture actions) | `/src/renderer/api/internal/PageHistoryControls.ts` |
| Shared page-tab projections and page-action predicates (active/grouped state, sound/menu availability, drag, pin, grouping, close, detach, and duplicate guards) | `/src/renderer/api/pages/page-tab-state.ts` |
| Deferred page restore attempts (status, cancellation, readiness, typed retry callback and after-ready hooks) | `/src/renderer/api/pages/PageRestore.ts` |
| Failed session-restore placeholder (retained descriptor, retry/close coordination and cache protection) | `/src/renderer/api/pages/RecoveryPlaceholder.ts` |
| Startup page restore gate (persisted placeholders, `acknowledgeWindowReady` renderer-ready release, `retryPage`, `whenRestored` settled signal) | `/src/renderer/api/pages/StartupPageRestore.ts` |
| Recovery page reconstruction and identity-checked replacement | `/src/renderer/api/pages/PageRecovery.ts` |
| Reactive sidebar layout model (open state, width and active panel) | `/src/renderer/api/pages/SecondaryViewsModel.ts` |
| Composite panel-key construction and parsing | `/src/renderer/api/pages/panel-key.ts` |
| Typed editor↔page host contract (editor membership, sidebar operations, optional main-editor navigation and history) | `/src/renderer/api/pages/IPageHost.ts` |
| Fixed-ID standalone page registry (lazy editor/custom page builders, text-host log pages, stable persisted IDs and after-show actions) | `/src/renderer/api/pages/standalone-pages.ts` |
| Page creation/opening (including assigning the Link editor as main for `openLinks`), generic open-interceptor registration and dispatch, close, deferred-open retry (`retryOpen`) | `/src/renderer/api/pages/PagesLifecycleModel.ts` |
| Both ends of a page move between windows (departing registry, restore of a failed move) and Duplicate | `/src/renderer/api/pages/PageTransfer.ts` |
| Departed-page rule for reading window-state files (`movingTo`) | `/src/shared/window-state.ts` |
| Session-only pages (opened out of a private page): the flag's rules, `pageSessionPrivacy`, `resolveSessionPrivacy` | `/src/renderer/api/pages/page-session-privacy.ts` |
| Page activation and next/previous visible-tab navigation (right-pinned pages are skipped) | `/src/renderer/api/pages/PagesNavigationModel.ts` |
| Editor construction (text-host attachment, editor-by-id/file/folder creation, Monaco synchronous floor and board editor routing) | `/src/renderer/editors/editor-factory.ts` |
| Board page routing (single-instance interception, source-context handoff, bundled board pages, capability-handler pages, Run pages and board queries) | `/src/renderer/api/boards/board-page-router.ts` |
| Window session save/restore (`openFiles{windowIndex}.json`; restore save gate; page history stacks persist in descriptors; legacy `draw-view` descriptors normalize to the bundled board; board and folder restoration retain their specialized data; persisted active panels are validated against composed keys; pages with a `sessionOnly` editor — incognito/Tor browser — are never written and are dropped on restore) | `/src/renderer/api/pages/PagesPersistenceModel.ts` |
| Failed persisted-page restore placeholder and retry/close recovery | `/src/renderer/editors/restore-failed/` |
| Page navigation (`navigatePageTo` as named steps: confirm-release-unless-survives, singleton-target reuse, normalized same-file reuse and reveal, build with missing-file/error fallbacks, preview-vs-explicit-target selection, shared show/focus-unless-sidebar/save exit) | `/src/renderer/api/pages/PageNavigator.ts` |
| Leaving a page's document (newest navigation wins, abort signal, one "save changes?" question per document and its remembered answer) | `/src/renderer/api/pages/PageLeave.ts` |
| Page open request construction and shared open hints (source link, path, title, editor target, session context, fragment/line/text reveal and diff revisions) | `/src/renderer/api/pages/open-request.ts` |
| Page/editor descriptor migrations (dated migrations for legacy editor IDs, board paths/links, pin state, legacy Explorer panel ownership and Markdown-only page history) | `/src/renderer/api/pages/descriptor-migrations.ts` |
| Browser page opening (`showBrowserPage` — Tor gate + arm-before-mount fail-closed sequence; `openUrlInBrowserTab` — address-input resolution, profile matching + nearest-tab reuse, skipping board-owned Run pages. Lives beside the browser editor so the startup-loaded pages model has no static import of the browser chunk; the lifecycle reaches it via dynamic import) | `/src/renderer/editors/browser/browser-pages.ts` |
| Board browser-session page renderer | `/src/renderer/ui/app/SessionWindowView.ts`, `/src/renderer/editors/browser/session/` |
| Linux desktop entry serialization (shared by the browser handler and board shortcuts) | `/src/main/linux-desktop-entry.ts` |
| Default-browser registration owner and backends (Windows registry; Linux XDG registration/check/removal) | `/src/main/browser-registration.ts`, `/src/main/browser-registration-windows.ts`, `/src/main/browser-registration-linux.ts` |
| Board shortcut owner and backends (`createBoardShortcut`; launch arguments as `flag, value` pairs, rendered as a quoted `.lnk` command line or `--flag=value`; verified Linux `.desktop` launcher) | `/src/main/board-shortcut.ts`, `/src/main/board-shortcut-windows.ts`, `/src/main/board-shortcut-linux.ts`, `/src/renderer/editors/board/linux-board-shortcut-options.ts` |
| Launcher executable path (`getLauncherPath`, shared by shortcuts and registration) | `/src/main/launcher-path.ts` |
| Editor switch dispatch (catalog candidate selection plus first-match strategy dispatch; reached via dynamic import from `PageModel`) | `/src/renderer/editors/base/editor-switch.ts`, `/src/renderer/editors/base/editor-switch-strategies.ts` |
| Explorer provisioning for a page (`toggleNavigator`, auto-init of an Explorer beside a mandatory sidebar, root-folder derivation from panel editors, and explicit root option for board pages) | `/src/renderer/editors/explorer/page-explorer.ts` |
| Explorer model's file-tree provider, navigation state, search state, listing/open operations, and tree-host trait | `/src/renderer/editors/explorer/ExplorerEditorModel.ts`, `/src/renderer/editors/base/tree-provider-host.ts` |
| Clipboard history state, monitoring lifecycle, typed IPC operations, and request-generation guards | `/src/renderer/api/clipboard-history.ts` |
| Clipboard panel editor and view | `/src/renderer/editors/clipboard/ClipboardPanelEditorModel.ts`, `/src/renderer/editors/clipboard/ClipboardSecondaryView.ts` |
| Boards panel editor, Explorer-root binding, and board/toolset operations | `/src/renderer/editors/board/BoardsPanelEditorModel.ts`, `/src/renderer/editors/board/BoardsSecondaryView.ts` |
| File operations          | `/src/renderer/api/fs.ts`                         |
| Archive I/O (ZIP/RAR/7z/TAR) | `/src/renderer/api/archive-service.ts`          |
| Node.js HTTP client (board requests enforce manifest network permissions and `appScripting`; direct requests DNS-pin each hop to prechecked addresses) | `/src/renderer/api/node-fetch.ts` |
| Redirect rule shared by Node HTTP followers (`redirectHop`: web targets only, credential headers dropped on an origin change) | `/src/shared/http-redirect.ts` |
| Shared board network address policy and DNS-pinned lookup callback | `/src/shared/board-network-guard.ts` |
| Node.js HTTP proxy tunnels (SOCKS5 and HTTP CONNECT parsing, handshakes, and pooled agents) | `/src/renderer/api/proxy-tunnel.ts` |
| Platform-native path utilities (archive-aware; POSIX backslashes remain filename characters) | `/src/renderer/core/utils/file-path.ts` |
| Platform-aware application shortcut handling | `/src/renderer/api/internal/KeyboardService.ts`, `/src/shared/keymap.ts` |
| Element-wise identity comparison for freshly allocated model arrays (`sameItems`) | `/src/renderer/core/utils/utils.ts` |
| Renderer clipboard helpers (text, HTML + plain text, and PNG via main-process IPC; native writes in `system-clipboard.ts`) | `/src/renderer/api/clipboard.ts`, `/src/renderer/editors/shared/image-actions.ts`, `/src/ipc/main/clipboard-handlers.ts`, `/src/ipc/main/media-handlers.ts`, `/src/main/system-clipboard.ts` |
| Native CSS property type contract shared by core and UIKit | `/src/renderer/core/native-css-properties.ts` |
| File copy and move operations for local tree providers (`isAlreadyInFolder` is the "already there" rule) | `/src/renderer/api/copy-files.ts` |
| Renderer file and directory watchers | `/src/renderer/api/file-watcher.ts` |
| State primitives         | `/src/renderer/core/state/`                        |
| Vanilla view lifecycle and ownership (`VanillaView`, `IOwnedView`, `IMountableView`, guarded `bind`/`listen` with early-release handles, owner-bound scheduling, `ownSubscription`, FIFO cleanup, single-owner claims, and a disposed child leaving its owner) | `/src/renderer/uikit/shared/vanilla-view.ts` |
| Keyed DOM reconciliation (duplicate-safe keyed records, cursor-based minimal moves, reusable `clear`, and inert `dispose`) | `/src/renderer/uikit/shared/keyed-list.ts` |
| Conditional subtree ownership (stable `PropertyKey` keys, replacement-before-disposal, and root detachment) | `/src/renderer/uikit/shared/subtree-swap.ts` |
| Shared repaint input diffing (separate row, global, and local prop keys by identity) | `/src/renderer/uikit/shared/repaint-tracker.ts` |
| Shared pooled-row host (RenderGrid wrapper pool, retained row views, event routing, and lifecycle) | `/src/renderer/uikit/shared/pooled-row-host.ts` |
| Shared loading/empty/real list shell transitions | `/src/renderer/uikit/shared/list-shell-arms.ts` |
| Shared RenderGrid cell geometry and coordinate attributes | `/src/renderer/uikit/shared/cell-style.ts` |
| Stable repaint/dependency identity gate for fixed-length signatures | `/src/renderer/uikit/shared/deps-gate.ts` |
| Shared DOM id allocation for generated component elements | `/src/renderer/uikit/shared/element-id.ts` |
| Native slot-content bridge (`SlotContent`; host ownership and superseded cleanup) | `/src/renderer/uikit/shared/fill-slot.ts` |
| Native attributes/events and DOM-prop helpers (`applyRestProps`, targeted `setRestProp`, `setOrRemoveAttr`, `toggleAttr`, `cssLength`; `splitProps` plus `CompleteKeys` checks component-owned prop key tuples) | `/src/renderer/uikit/shared/dom-props.ts` |
| Dropdown focus rule (`focusLeftDropdown`: focus left both the field and its floating list, so the dropdown closes) | `/src/renderer/uikit/shared/dropdown-focus.ts` |
| Shared list filtering (`matchLabel` and parallel item/source filtering) | `/src/renderer/uikit/shared/list-filter.ts` |
| Shared list keyboard navigation (clamp/wrap choice, page movement, enabled-row scan, and empty-active-row rules) | `/src/renderer/uikit/shared/list-navigation.ts` |
| Overlay focus owner (`captureFocus` / `release` keeps the stack of open dialogs and menus; `restoreFocus` marks programmatic focus for `isRestoringFocus`) | `/src/renderer/uikit/shared/focus-restore.ts` |
| Component and dialog model lifecycle (initial prop pump, explicit `mount`/`update`/`dispose`, model-owned cleanup, derive-on-write fields, `TDialogModel.runBusy`) | `/src/renderer/core/state/model.ts` |
| Component command mailbox | `/src/renderer/core/state/ComponentQueue.ts`      |
| "Latest request wins" helper for async loads (`LatestRequest`) | `/src/renderer/core/utils/latest-request.ts` |
| State dispatch boundary (module-global depth, FIFO `afterDispatch()` queue, and error-isolated drain) | `/src/renderer/core/state/dispatch.ts` |
| Shared listener registration core (active unsubscribe, snapshot traversal, sync/async dispatch, and disposal) | `/src/renderer/core/state/listener-list.ts` |
| Shared cleanup store (function/object disposables, child stores, early release, ordered error-isolated drain) | `/src/shared/disposable-store.ts` |
| Owner-bound scheduling helpers (`OwnerScheduler`, first/settled layout waits, paint-boundary callbacks, and focus-after-paint cancellation) | `/src/renderer/core/utils/scheduling.ts` |
| Exact self-write echo guard (`createEchoGuard`, bounded token matching with clear-on-nonmatch) | `/src/renderer/core/utils/echo-guard.ts` |
| Renderer event primitive (`Emitter<T>`, `Event<T>`, and disposable compatibility `Subscription<T>` broadcasts) | `/src/renderer/core/state/events.ts` |
| Framework-free virtualization engine (render-window calculation, pooled cells, sticky regions, scroll/resize handling, and scheduled repaint) | `av-grid` via `/src/renderer/uikit/DataGrid/index.ts` |
| Markdown link resolution (relative → `file://`; Azure DevOps wiki root-relative pages + `.attachments`) | `/src/renderer/core/utils/path-utils.ts` |
| Guide link resolution (`persephone-guide://` validation and relative guide href resolution) | `/src/shared/guides/guide-links.ts`, `/src/renderer/editors/markdown/markdown-nav.ts` |
| Shared guide corpus index (search, front matter, tree, and layout extraction) | `/src/shared/guides/index.ts`, `/src/shared/guides/` |
| Mounted guide source (composes the packaged corpus with isolated, dynamically resolved trusted-board guide roots) | `/src/shared/guides/mounted-source.ts` |
| Git-root detection for Markdown wiki links (walk up to nearest `.git`, cached) | `/src/renderer/editors/markdown/detect-git-root.ts` |
| Markdown heading anchors (GitHub-style slug ids + `-1`/`-2` dedupe; exports `slugifyHeading`, reused by `MarkdownBlock.scrollToAnchor` to match a `#fragment` against heading text so Azure-DevOps and GitHub dialects meet) | `/src/renderer/editors/markdown/rehypeHeadingIds.ts` |
| Shared path-watch service (main-process `fs.watch` ownership, classified move events, file-identity matching, and bounded diagnostics) | `/src/main/path-watch-service.ts` |
| Recycle Bin / Trash owner (`trashPath` moves a local path to the bin or says why not; releases the app's watches first and bounds the wait; serves the `moveToTrash` endpoint and board `trashFile`) | `/src/main/file-trash.ts` |
| Windows pre-checks before the OS trash (items Windows would destroy or confuse: no bin, bin off, file over capacity, name ending in a dot or space) | `/src/main/file-trash-windows.ts` |
| Path-watch IPC handlers (window-owned subscriptions and cleanup on sender navigation/destruction) | `/src/ipc/main/path-watch-handlers.ts` |
| Renderer path-watch client (local reference-counted subscriptions and opt-in folder recovery over IPC) | `/src/renderer/api/path-watch.ts` |
| JSON parsing helpers (`tryParseJson<T>` parse-or-fall-back; `parseObject` / `parseJSON5`) | `/src/renderer/core/utils/parse-utils.ts` |
| Toast-on-failure wrapper (`guard(label, fn, level?)` — the "try, notify, carry on" handler shape) | `/src/renderer/core/utils/guard.ts` |
| App settings runtime store and typed per-key subscriptions | `/src/renderer/api/settings.ts` |
| App settings schema (ordered defaults, normalization, migrations, options and ranges) | `/src/renderer/api/settings-schema.ts` |
| Settings side effects (MCP, Mneme, clipboard, scripting, capabilities, SSO, and microphone) | `/src/renderer/api/settings-effects.ts` |
| Shared localization runtime (`t()`, English `englishMessage()`, deliberate-English `untranslated()`, pack validation/layering, pseudo-locale, and active locale) | `/src/shared/i18n/` |
| English source-message catalog areas (common, settings, dialogs, shell, editors, menus, API, browser, board, Explorer, links, Git, Mneme, About, tools, UIKit, and Log View) | `/src/shared/i18n/en/` |
| Renderer startup locale and language-pack loading (before first UI paint; installs localized UIKit defaults) | `/src/renderer/i18n/startup.ts` |
| Synchronous startup environment (profile data folder and parsed `appSettings.json`) | `/src/renderer/core/startup-environment.ts` |
| UIKit's standalone English defaults and app-supplied text overrides (`uikitText()` / `setUikitText()`) | `/src/renderer/uikit/shared/uikit-text.ts` |
| Monaco widget message localization (explicit supported-language imports; awaited before Monaco modules load) | `/src/renderer/i18n/monaco-nls.ts`, `/src/renderer.ts` |
| Editor-owned page-tab presentation titles (default `EditorModel.displayTitle` and editor-id formatter registry) | `/src/renderer/editors/base/EditorModel.ts`, `/src/renderer/editors/tab-title-registry.ts` |
| Optional editor sound-control contract | `/src/renderer/editors/base/audible-editor.ts` |
| Main-process locale and pack loading (tray and native dialogs) | `/src/main/i18n-locale.ts` |
| Locale-aware date, relative-time, number, unit, and byte-size formatting | `/src/renderer/core/utils/format.ts` |
| Language setting and picker (including completeness and reload-all) | `/src/renderer/editors/settings/sections/LanguageSection.ts`, `/src/renderer/api/settings.ts` |
| Agent language-pack API (`app.languages`: inspect English messages and packs, audit, validate, save/delete user packs, validate board packs, and apply a locale) | `/src/renderer/api/languages.ts`, `/src/renderer/api/types/languages.d.ts` |
| Windows installer languages and localized NSIS custom pages/fallback strings | `/electron-builder.yml`, `/build/installer.nsh` |
| Language pack validation command (`npm run i18n:check`) | `/scripts/i18n-check.mjs`, `/scripts/i18n-check-entry.ts` |
| Site-extension store (manifest validation, exact-host index/conflicts, configured/default root, fresh script reads, and trusted request-rule snapshot derivation) | `/src/renderer/api/site-extensions.ts` |
| Site-extension request-rule publisher (startup readiness, serialized renderer snapshot pushes, and settings/trust refresh triggers) | `/src/renderer/api/site-extension-request-rules.ts` |
| Site-extension trust mirror (renderer snapshot, injection/fetch host-set and ordered request-rule comparison, folder binding, enable/revoke/trust operations) | `/src/renderer/api/site-extension-trust.ts` |
| Site-extension agent API (`app.siteExtensions`: list/create/reload/remove; scaffold never grants trust) | `/src/renderer/api/site-extensions-agent.ts` |
| Site-extension management helpers (extension-folder containment check, confirmation, directory removal, and trust revocation) | `/src/renderer/api/site-extension-management.ts` |
| Stable board identity namespace (manifest `author/name`, bundled fallback, and registration collision checks) | `/src/renderer/api/boards/board-namespace.ts` |
| Board settings store (renderer-owned scalar values in `board-settings.json`, serialized mutations, and change notifications) | `/src/renderer/api/board-settings/BoardSettingsStore.ts` |
| Board settings bridge (manifest declaration normalization, effective defaults, validation, reset, legacy Excalidraw migration, and frame subscriptions) | `/src/renderer/api/board-settings/board-settings-bridge.ts` |
| Board settings types (declarations, scalar values, persisted file/change payloads, and multiselect codec) | `/src/renderer/api/board-settings/types.ts` |
| Menu Bar model (reactive openness, folder discovery/selection, strict model opener, and legacy opener bridge) | `/src/renderer/api/menu-bar.ts` |
| Sidebar folder collection and folder-add action | `/src/renderer/api/menu-folders.ts` |
| Event channel system (FIFO `send`, LIFO async pipeline, disposable subscriptions/channels) | `/src/renderer/api/events/EventChannel.ts` |
| App events namespace     | `/src/renderer/api/events/AppEvents.ts`           |
| Trait system core (`resolveTraited`, `resolveTraitedOne`, and `resolveTraitAccessor`) | `/src/renderer/core/traits/traits.ts` |
| Trait registry + TraitTypeId | `/src/renderer/core/traits/TraitRegistry.ts`  |
| Drag-and-drop utilities (trait payloads honoured only for drags this document started — per-drag nonce, US-2145) | `/src/renderer/core/traits/dnd.ts`                |
| ILink trait definition   | `/src/renderer/core/traits/linkTraits.ts` |
| Content pipe (including moved-source cloning) | `/src/renderer/content/ContentPipe.ts` |
| Pipe status snapshots and loading/status UI (page badge/popover, stage list, loading shell) | `/src/renderer/components/pipe-status/` |
| Content-pipe rate sampling | `/src/renderer/content/RateMeter.ts` |
| Content pipe registry and script-provider shape validation (first-construction validation, cached verdicts, and registration diagnostics) | `/src/renderer/content/registry.ts` |
| Board provider factory (constructs the renderer-side service delegate) | `/src/renderer/content/board-provider-factory.ts` |
| Tree provider factory (maps built-in and accepted board tree types to providers) | `/src/renderer/content/tree-providers/tree-provider-factory.ts` |
| Board tree provider (validated listing/stat, writable-tree file creation through a transfer-resolved content href, optional mutations, and board-owned folder watch subscriptions) | `/src/renderer/content/tree-providers/ProxyTreeProvider.ts`, `/src/renderer/content/tree-providers/board-tree-watches.ts`, `/src/module-service-host/tree-provider-dispatch.ts`, `/src/module-service-host/provider-watch-subscriptions.ts`, `/src/module-service-host/provider-status-subscriptions.ts` (throttled status subscriptions) |
| Renderer notification when a board tree provider becomes available again for a service lease | `/src/renderer/api/module-service-tree-availability.ts` |
| Cross-tree copy/move engine (entry point and owner; per-call phases in `TransferRun`; per-file content copy in `copyPipeContent`; public types and helpers in the model file) | `/src/renderer/content/tree-providers/TreeTransfer.ts`, `/src/renderer/content/tree-providers/TransferRun.ts`, `/src/renderer/content/tree-providers/copy-pipe-content.ts`, `/src/renderer/content/tree-providers/tree-transfer-model.ts` |
| Tree stat link-kind rule shared by the host and `ProxyTreeProvider` (`treeStatLinkKind`) | `/src/ipc/module-service-channels.ts` |
| Board provider write sessions (lease-scoped transactional chunk writes and cleanup; the shared session lifecycle and chunk/error helpers) | `/src/module-service-host/provider-write-sessions.ts`, `/src/shared/write-session-lifecycle.ts`, `/src/renderer/content/providers/file-write-session.ts`, `/src/renderer/content/providers/proxy-write-session.ts`, `/src/renderer/content/providers/provider-write-chunk.ts`, `/src/renderer/content/providers/provider-operation-error.ts` |
| Board provider host dispatch (request validation and routing; the operation handler table keyed by provider operation) | `/src/module-service-host/provider-dispatch.ts`, `/src/module-service-host/provider-operations.ts` |
| Board provider wire client (one renderer request, result parsing and error mapping shared by `ProxyProvider`, `ProxyTreeProvider` and the write session; status copy shared with the host) | `/src/renderer/content/providers/provider-client.ts`, `/src/ipc/provider-wire.ts`, `/src/shared/provider-status.ts` |
| Board tree page opening and descriptor identity (validates caller ownership, reuses matching Explorer pages, and restores board tree roots) | `/src/renderer/editors/explorer/board-tree-pages.ts`, `/src/renderer/content/tree-providers/tree-provider-identity.ts`, `/src/shared/board/board-tree-request.ts` |
| Board tree request and path validation (`board-tree-path.ts` owns the path rules: valid path and entry name, `joinBoardTreePath`, `boardTreePathContains`, credential-free href checks) | `/src/shared/board/board-tree-request.ts`, `/src/shared/board/board-tree-path.ts` |
| Accepted board tree provider lookup (`acceptedBoardTreeProvider(type)` returns the trusted, tree-capable, accepted owner of a provider type) | `/src/renderer/content/registry.ts` |
| Accepted tree provider tracker (follows the board that owns a tree provider type and reports owner changes after one settle; shared by the Explorer, folder pages and board tree watches) | `/src/renderer/content/tree-providers/accepted-tree-provider-tracker.ts` |
| Tree path semantics (parent, basename, equality, item key and input-path-to-href rules a provider declares through `pathSemantics`; `parentWithin` for a path strictly below the root; local and posix variants) | `/src/renderer/content/tree-providers/tree-path-semantics.ts` |
| Tree live source (resolves the owned, page-independent source and its transfer capability for clipboard and drop actions, with caller-chosen unavailable wording) | `/src/renderer/components/tree-provider/tree-live-source.ts` |
| URL scheme registry (`isOwnedBoardHref` tells whether a board currently owns an href's declared scheme) | `/src/renderer/content/scheme-registry.ts`        |
| Board link-handler claims (normalization against each board's own open capabilities and registry refresh after content-provider claims) | `/src/renderer/api/boards/board-link-handler-registry.ts`, `/src/shared/board/board-link-handlers.ts` |
| Board link-handler target-window selection (reuse focused board pages across windows; reserve a caller window for concurrent cold opens) | `/src/main/board-link-window-router.ts` |
| Window focus order and reveal (focus history; `openWindows` owns it) | `/src/main/window-focus-history.ts`, `/src/main/open-windows.ts` |
| Built-in URL-scheme hooks | `/src/renderer/content/builtin-schemes.ts`       |
| File provider (including typed moved-source watch events) | `/src/renderer/content/providers/FileProvider.ts` |
| Guide provider (read-only packaged guide content; scheme identity and front-matter stripping) | `/src/renderer/content/providers/GuideProvider.ts` |
| Board provider delegate (read/write, optional ranged read, stat and watch over the renderer service lease; operation deadlines and control cap are policy-driven) | `/src/renderer/content/providers/ProxyProvider.ts` |
| Board pipe content-type helper (logical extension and archive-entry MIME mapping for ranged resource responses) | `/src/renderer/content/board-pipe-utils.ts` |
| Shared text codec (`decodeBuffer` / `encodeString`; platform and locale fallback) | `/src/renderer/core/utils/text-encoding.ts` |
| Link parsers (Layer 1)   | `/src/renderer/content/parsers.ts`                |
| Typed link-action dispatch (clears caller input and executes the action recorded by each parser/resolver step) | `/src/renderer/content/open-actions/dispatch.ts` |
| Non-content link actions (browser routing, folder pages, pinned board capabilities and notices) | `/src/renderer/content/open-actions/` |
| Scheme hand-off handled-state sequence | `/src/renderer/content/link-handoff.ts` |
| Pipe rebuild from persisted source data (`pipeFromSourcePath` and descriptor-first `pipeFromPersistedSource`) | `/src/renderer/content/rebuild-pipe.ts` |
| Shared content-pipe source watching and moved-source rebuilding | `/src/renderer/content/source-watch.ts` |
| Typed provider-error reporting for source recovery | `/src/renderer/content/source-recovery.ts` |
| Pipe resolvers (Layer 2; HTTP content extensions and eligible board claims inform browser-vs-content routing; `.pdf` retains its browser fallback) | `/src/renderer/content/resolvers.ts` |
| Link resolution and URL path/fragment helpers, including virtual-pipe source detection | `/src/renderer/content/link-utils.ts` |
| Open handler (Layer 3)   | `/src/renderer/content/open-handler.ts`           |
| HTTP provider (content-only default User-Agent; `nodeFetch` remains header-neutral) | `/src/renderer/content/providers/HttpProvider.ts` |
| cURL/fetch parser        | `/src/renderer/core/utils/curl-parser.ts`         |
| Open URL dialog model    | `/src/renderer/api/dialogs/OpenUrlDialog.ts`     |
| Script `io` namespace    | `/src/renderer/scripting/api-wrapper/IoNamespace.ts` |
| Script library service and folder selection/unlink actions | `/src/renderer/api/library-service.ts` |
| Script autoloading       | `/src/renderer/scripting/AutoloadRunner.ts`       |
| Script execution and line offset | `/src/renderer/scripting/script-engine.ts` |
| What a script returns, renderer and main | `/src/shared/script-compiler.ts` |
| Script globals and generated execution prefixes | `/src/renderer/scripting/script-globals.ts` |
| A script's `ui`: lazy facade, Log View page, console forwarding | `/src/renderer/scripting/script-ui.ts` |
| Script library preparation and cache invalidation (re-required modules are removed from both `require.cache` and their parent's `children`) | `/src/renderer/scripting/ScriptLibrary.ts`, `/src/renderer/scripting/library-require.ts`, `/src/renderer/scripting/ScriptContext.ts` |
| Script origin predicates (`isAgentCaller`, `originOpensAgentPages`, `scriptRunOrigin`) | `/src/renderer/scripting/script-origin.ts` |
| Agent `app.window` view (guarded `screen` for agent callers) | `/src/renderer/scripting/api-wrapper/AgentWindowView.ts` |
| Script execution orchestration and unhandled-rejection window | `/src/renderer/scripting/ScriptRunner.ts` |
| MCP agent-tip session registry and request-scoped browser observations | `/src/main/mcp/agent-tips.ts`, `/src/renderer/scripting/ai-vision/agent-tip-collector.ts` |
| AiVision core package (help search, result shaping, and path resolution; external npm dependency 2.x) | `ai-vision` npm package |
| Renderer AiVision root and namespace descriptors (the renderer side of path calls, including bounded `script.execute`/`script.result` handles) | `/src/renderer/scripting/ai-vision/` |
| AiVision descriptor extensions (descriptor-owned `provide` for computed members, returned-node identity, and curated UI-element declarations with optional spatial phrases) | `ai-vision` npm package |
| Remote AiVision timeout precedence (per-call, remote-declared, session `boards.callTimeoutMs`, and built-in fallback) | `/src/shared/ai-vision-timeout.ts` |
| Forwarded `call` member policy: wait members' bridge deadline, startup-restore decision, descriptor `wait` rows (`classifyCall`, `CALL_MEMBER_POLICY`); sensitive members, per-kind summaries and the one classifier for the request log and the test runner (`sensitiveKindOfPath`, `SENSITIVE_KIND_RULES`) | `/src/shared/ai-vision-call-policy.ts` |
| Renderer dialog AiVision adapters (safe fields, button actions, cancellation, password privacy) | `/src/renderer/scripting/ai-vision/dialogs/` |
| Renderer popup-menu AiVision adapter (`menus[0]`, nested item paths, click/close) | `/src/renderer/scripting/ai-vision/menus/` |
| Menu Bar AiVision descriptor (live folders/selection, strict ID-based open, and curated Menu Bar elements) | `/src/renderer/scripting/ai-vision/namespaces/menu-bar.ts` |
| Settings AiVision descriptor (catalog sections/keys, lifecycle-aware highlighting, browser-profile projections, and call-only self-severing guards) | `/src/renderer/scripting/ai-vision/namespaces/settings.ts` |
| Clipboard AiVision namespace (opt-in stored history discovery, paged previews, payload reads, and explicit destructive removal) | `/src/renderer/scripting/ai-vision/namespaces/clipboard.ts` |
| Page sidebar-panels AiVision node (live panel projection, bare-ID expansion, persisted width control, Explorer path expansion/collapse, and curated elements) | `/src/renderer/scripting/ai-vision/page-panels.ts` |
| Page editor-switches AiVision node (current editor, toolbar-identical options, verified switching, and switch control elements) | `/src/renderer/scripting/ai-vision/page-editor-switches.ts` |
| Page compare-mode AiVision node (active pairs, enter/exit actions, and page-scoped compare controls) | `/src/renderer/scripting/ai-vision/page-compare.ts` |
| Page content-pipe AiVision status node (`stages` and `summary`) | `/src/renderer/scripting/ai-vision/content-pipe.ts` |
| Curated element visibility and named highlight protocol | `ai-vision/dom`, `/src/renderer/scripting/ai-vision/namespaces/ui.ts` |
| Agent-visible alert AiVision node (list/count/dismiss projection over the renderer alert bar) | `/src/renderer/scripting/ai-vision/namespaces/ui-alerts.ts` |
| TypeScript transpilation | `/src/renderer/scripting/transpile.ts`            |
| Async worker (renderer)  | `/src/renderer/scripting/worker/WorkerRunner.ts`  |
| Async worker (main)      | `/src/main/worker-host.ts`                        |
| Script API types         | `/src/renderer/api/types/*.d.ts`                  |
| Programmatic call result-size policy (unbounded defaults for `app.call()` and board `persephone.call()`; explicit bounds remain honored) | `/src/renderer/scripting/ai-vision/call-limits.ts`, `/src/shared/ai-vision-call-limits.ts` |
| Shared `pending` script-result shape, the one producer `pendingScriptResult` / `pendingScriptMarker`, and the `isPendingScriptResult` guard (used by the ai-vision call path, the MCP call tool tips, the test host and the script node) | `/src/shared/ai-vision-script-result.ts` |
| Main-owned root table (`windows`, `main`, `guides`: reach, routing and per-view wording; read by `routeCallPath`, the board router, the main and board root descriptors, the renderer root hint and the test-window owner) | `/src/shared/ai-vision-main-roots.ts` |
| Capability API types (`ICapabilities`) | `/src/renderer/api/types/capabilities.d.ts`      |
| Certificate capability payload validation and DER-to-PEM conversion | `/src/renderer/api/certificate-view.ts` |
| Script-facing page wrapper and current-editor facade factory (page-identified wrapper for every open tab, including editorless pages; `workspaceFolder`; read-only discriminated facade union with a GenericEditorFacade fallback) | `/src/renderer/scripting/api-wrapper/PageWrapper.ts`, `/src/renderer/scripting/api-wrapper/GenericEditorFacade.ts` |
| Shared editor-facade identity, attachment checks, and AiVision descriptor assembly | `/src/renderer/scripting/api-wrapper/EditorFacadeBase.ts` |
| Editor facade registration table and registration bootstrap (maps editor IDs to lazy facade factories before page lookup) | `/src/renderer/scripting/api-wrapper/editor-facade-registry.ts`, `/src/renderer/scripting/api-wrapper/register-editor-facades.ts` |
| Shared browser-like script automation surface (readiness, activity lease, tip recording, agent access hook, and operation dispatch) | `/src/renderer/automation/AutomationSurface.ts`, `/src/renderer/automation/automation-methods.ts`, `/src/renderer/api/types/automation.d.ts` |
| Script-facing page collection wrapper (tab-ordered page projection and folder/workspace-aware page summaries) | `/src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` |
| Image editor facade (source and annotation state/actions, bounded composed-PNG read, PNG/original export, image-edit handoff, and clipboard actions) | `/src/renderer/scripting/api-wrapper/ImageEditorFacade.ts` |
| Image annotation state and persistence (mark geometry, validated versioned cache, remembered tool preferences, and native-size composition) | `/src/renderer/editors/image/ImageAnnotationModel.ts`, `/src/renderer/editors/image/ImageAnnotationStore.ts`, `/src/renderer/editors/image/ImageAnnotationExport.ts` |
| Video/audio editor facade (model state, live media state, model-owned play/pause/seek and source actions) | `/src/renderer/scripting/api-wrapper/VideoEditorFacade.ts` |
| File Diff editor facade (revision identity and shared text controls) | `/src/renderer/scripting/api-wrapper/FileDiffEditorFacade.ts` |
| Env vars editor facade (namespaces, profiles, variables, lock status; a locked file returns no variables) | `/src/renderer/scripting/api-wrapper/EnvVarsEditorFacade.ts` |
| Archive editor facade (entry listing, open, cautioned extract) | `/src/renderer/scripting/api-wrapper/ArchiveEditorFacade.ts` |
| Log View editor facade — the agent output channel (`push`, `dialogResult`), reachable as `pages.logView` | `/src/renderer/scripting/api-wrapper/LogViewEditorFacade.ts` |
| Singleton Log View lookup shared by `pages.logView` and the script `ui` global | `/src/renderer/api/mcp/log-view-access.ts` |
| Log View dialog specs and validation shared by `pages.logView.push` and script UI | `/src/renderer/api/mcp/ui-push-validation.ts` |
| Shared Log View entry handle for text, markdown, Mermaid, grid, and progress outputs | `/src/renderer/scripting/api-wrapper/LogEntryHandle.ts` |
| Folder View editor facade (current root, capped item list) | `/src/renderer/scripting/api-wrapper/FolderViewEditorFacade.ts` |
| Git Tree editor facade (read-mostly: bounded history, refs, changes; no repository mutation) | `/src/renderer/scripting/api-wrapper/GitTreeEditorFacade.ts` |
| Browser editor facade (browser navigation, inner tabs, guest HTML fullscreen, shared automation operations, certificate retrieval, browser chrome elements, page/WebMCP `.app` descriptors with guarded remote dispatch, and hidden Playwright aliases) | `/src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`, `/src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`, `/src/renderer/scripting/ai-vision/browser-playwright-aliases.ts` |
| Browser agent gate and member tiers (`open`/`page`/`test`: one gate, one tier per descriptor row) | `/src/renderer/editors/browser/BrowserAgentGate.ts`, `/src/renderer/scripting/api-wrapper/browser/browser-member-tier.ts` |
| Browser test-run owner (what a run added, one `release()`, structured result and `testRunStatus`) and the clock/clipboard install helper | `/src/renderer/editors/browser/BrowserTestRun.ts`, `/src/renderer/editors/browser/PageInitFeature.ts`, `/src/shared/browser-test-run-release.ts` |
| Remote `.app` call timeout and agent-visible timeout errors shared by the browser and board facades | `/src/renderer/scripting/ai-vision/remote-app-call.ts` |
| Board editor facade (board metadata, trust/render state, secondary views, shared automation operations, conditional trusted-board `.app`, status, busy/frame state, normalized manifest snapshot, and reload; no trust-granting member) | `/src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` |
| Board manifest facade projections (normalized manifest and nested declarations copied into isolated script-facing snapshots) | `/src/renderer/scripting/api-wrapper/board-manifest-projection.ts` |
| App-window screen adapter and shared window-recording state machine (automation operations, viewport-coordinate click/drag, MediaRecorder capture/crop, status-chrome visibility, recording lifecycle, and stopping output and media tracks on cancel; `windowScreenRefusal` is the one private-page rule, and a guarded `WindowScreen` serves agent callers) | `/src/renderer/api/window-screen.ts`, `/src/renderer/api/window-recording.ts`, `/src/renderer/scripting/ai-vision/namespaces/window-screen.ts` |
| Board Info editor facade (install/properties snapshots, Git ref/status lists, ref switches, tracked-change discard, and reviewed Publish/Push/Release operations; lifecycle actions remain on `app.boards`) | `/src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` |
| Toolset editor facade (registered toolset identity/validation state and open/refresh actions) | `/src/renderer/scripting/api-wrapper/ToolsetEditorFacade.ts` |
| Tools & Editors hub facade (active tab state and tab selection) | `/src/renderer/scripting/api-wrapper/ToolsHubEditorFacade.ts` |
| Mneme configuration facade (connection, roots, model, reindex state and model-backed actions) | `/src/renderer/scripting/api-wrapper/MnemeConfigEditorFacade.ts` |
| Mneme root facade (root/search/filter state, result snapshots and search actions) | `/src/renderer/scripting/api-wrapper/MnemeRootEditorFacade.ts` |
| Sidebar panel nodes under `page.panels` (live children; reading never provisions a panel; Boards exposes its merged roots and permitted-state records) | `/src/renderer/scripting/ai-vision/page-panels.ts` |
| Script-facing `app` wrapper (whitelists one getter per namespace — a namespace added to `IApp` is invisible to scripts until it gets a getter here; a type-only `Exclude<keyof IApp, keyof AppWrapper>` check at the bottom of the file fails the build on omission, since the wrapper's richer return types rule out a real `implements IApp`) | `/src/renderer/scripting/api-wrapper/AppWrapper.ts` |
| Monaco setup (languages, theme, keybindings, compiler and IntelliSense configuration; custom language tokenizers live beside the setup module; construction is delegated to the shared hosts) | `/src/renderer/api/setup/configure-monaco.ts`, `/src/renderer/api/setup/monaco-languages/*.ts`     |
| Shared typed editor IDs and dynamic board-editor ID shape | `/src/shared/editor-ids.ts`, `/src/shared/board/board-editor-id.ts` |
| Editor registry (definitions + lazy module cache, typed modules, ranked matcher queries, descriptor restore dispatch, folder claimants, standalone file/folder factories, `isSessionOnly()` for descriptors kept off disk) | `/src/renderer/editors/base/editorRegistry.ts` |
| File→editor and folder→editor matcher rules and named tiers; registry query rules define each query's axes, direction, selection and stable tie behavior | `/src/renderer/editors/base/editor-matchers.ts`, `/src/renderer/editors/base/editorRegistry.ts` |
| Editor catalog and source composition (built-in and extension resolution, candidate labels/transitions, switch candidates, and subscriptions) | `/src/renderer/editors/base/editor-catalog.ts` |
| Runtime board editor source adapter (keeps trust/manifest matching in board registries and contributes resolution and switch candidates to the catalog) | `/src/renderer/api/boards/board-editor-source.ts` |
| Editor switch strategy registry and shared host-transfer, folder-factory and rebuild strategies | `/src/renderer/editors/base/editor-switch-strategies.ts` |
| Editor switch with a content host as one step with rollback (`transferHostInto`, the only spelling of the sequence; `restoreOpenedEditor` for a newly opened document) | `/src/renderer/editors/base/host-transfer.ts` |
| Renderer editor switch strategy registration order (base, Board Info, Category, Board) | `/src/renderer/editors/register-switch-strategies.ts`, `/src/renderer/api/app-startup.ts` |
| Internal editor IDs and the set of navigation sources that carry board context | `/src/renderer/editors/base/editor-ids.ts` |
| Synchronous Git marker probe used by folder resolution (enabled setting plus `.git` basename and `HEAD`/`objects` markers; the only direct renderer `fs` exception for this matcher contract) | `/src/renderer/editors/base/folder-markers.ts` |
| Storybook editor and story contract (native gallery shell, browser, property editor, live preview, and heterogeneous typed story registry) | `/src/renderer/editors/storybook/StorybookEditorView.ts`, `/src/renderer/editors/storybook/storyTypes.ts`, `/src/renderer/editors/storybook/storyRegistry.ts` |
| Story prop preparation (single path for managed values, empty enum cleanup, synthetic icon controls, and generated children; shared by the live preview and verification) | `/src/renderer/editors/storybook/story-props.ts` |
| Renderer entry and application composition root (`bootstrap()` initializes services/pages/events, opens cold-start file/URL input, then returns the native `mount(container)` callback) | `/src/renderer.ts`, `/src/renderer/index.ts` |
| App shell composition root (header selection, tab strip, page host, sidebar, and overlay lifecycle) | `/src/renderer/ui/app/MainPageView.ts` |
| App and board-window header compositions and app-only status controls | `/src/renderer/ui/app/AppHeaderView.ts`, `/src/renderer/ui/app/BoardWindowHeaderView.ts`, `/src/renderer/ui/app/HeaderStatusIndicatorsView.ts`, `/src/renderer/ui/app/RecordingControlsView.ts`, `/src/renderer/ui/app/GlobalMuteButtonView.ts`, `/src/renderer/ui/app/header-buttons.ts` |
| Per-window audio-capture count and revision-guarded IPC subscription | `/src/renderer/api/audio-capture-state.ts` |
| Screen snip-to-new-page workflow | `/src/renderer/api/shell/snip-to-new-page.ts` |
| App-level Voice Typing service and per-session capture, insertion, auto-stop, and overlay | `/src/renderer/api/speech/voice-typing/VoiceTypingService.ts`, `/src/renderer/api/speech/voice-typing/VoiceTypingSession.ts`, `/src/renderer/api/speech/voice-typing/LiveTextInserter.ts`, `/src/renderer/api/speech/voice-typing/SpeechAutoStop.ts`, `/src/renderer/ui/voice-typing/VoiceTypingOverlayView.ts` |
| Per-window main Voice Typing shortcut/session controller and guest input forwarding | `/src/main/voice-typing-controller.ts`, `/src/main/open-window.ts`, `/src/main/browser-service.ts` |
| Transcript controller and Monaco toolbar contribution (page-scoped live capture sessions, append-only transcript edits, replaceable microphone and loopback streams, and source menu) | `/src/renderer/editors/monaco/contributions/transcript/TranscriptController.ts`, `/src/renderer/editors/monaco/contributions/transcript/TranscriptToolbarContributionView.ts`, `/src/renderer/api/speech/MicrophoneCapture.ts`, `/src/renderer/api/speech/SpeechSessionClient.ts` |
| Shared live speech provider discovery/describe cache, microphone settings, private loopback and per-window session lease | `/src/renderer/api/speech/SpeechTranscriptionProvider.ts`, `/src/renderer/api/speech/microphone-settings.ts`, `/src/renderer/api/speech/private-loopback.ts`, `/src/renderer/api/speech/LiveSpeechSessionCoordinator.ts` |
| Trusted text-translation provider access and shared operation channel (provider discovery, describe/detect/translate/download, cancellation, and progress) | `/src/renderer/api/translation/TextTranslationProvider.ts` |
| Shared translation language routing, browser target discovery, and Monaco text-page translation workflow (route selection, model-language mapping, and model download prompts) | `/src/renderer/api/translation/TranslationWorkflow.ts`, `/src/renderer/editors/monaco/contributions/translate/TranslateTextPageController.ts`, `/src/renderer/editors/monaco/contributions/translate/translate-text-segmentation.ts` |
| Text-page Translate toolbar contribution and dialog | `/src/renderer/editors/monaco/contributions/translate/TranslateTextToolbarContributionView.ts`, `/src/renderer/editors/monaco/contributions/translate/TranslateTextDialogView.ts` |
| Voice Typing shortcut normalization shared by settings and main-process key routing, including right Ctrl and Shift+right Ctrl tap bindings | `/src/shared/voice-typing-shortcut.ts` |
| Header quick-settings popover (snip/record actions, live MCP/Mneme/clipboard and Keep Screen Awake switches, settings subscription, and focus/dismissal lifecycle) | `/src/renderer/ui/app/HeaderQuickSettingsPopover.ts`, `/src/renderer/ui/app/HeaderQuickSettingsPopover.css` |
| Native page/editor views (page host, editor dispatch, async editor island, and page-content lifecycle) | `/src/renderer/ui/app/PagesView.ts`, `/src/renderer/ui/app/RenderEditorView.ts`, `/src/renderer/ui/app/AsyncEditorView.ts`, `/src/renderer/ui/app/PageContentView.ts` |
| Native editor failure view (message + optional stack for failures in the native editor path) | `/src/renderer/ui/app/NativeEditorErrorView.ts` |
| Native left and right tab strips plus shared tab view (keyed DOM reuse, zone-specific drag/reorder behavior, popover toggle, and activation scroll projection) | `/src/renderer/ui/tabs/PageTabsView.ts`, `/src/renderer/ui/tabs/RightPageTabsView.ts`, `/src/renderer/ui/tabs/PageTabView.ts` |
| Editor-specific localized page-tab title formatters | `/src/renderer/editors/tab-title-registry.ts`, `/src/renderer/editors/*/*-tab-title.ts` |
| Page-tab shared contract (tab props, sizing constants, and menu/drag support helpers) | `/src/renderer/ui/tabs/PageTab.ts` |
| Dialog/popper state and the one end of a dialog or popper (first close wins, `model.dispose()`, then the promise settles); `isModalOpen` / `isPageAutoFocusBlocked` | `/src/renderer/api/dialogs/dialogs-state.ts` |
| Dialog/popper data and model contracts | `/src/renderer/api/dialogs/dialog-types.ts` |
| Dialog/popper view registry | `/src/renderer/api/dialogs/dialog-view-registry.ts` |
| Confirmation and input dialog models (`initialConfirmationButton` picks the focused button, the one that changes nothing unless `defaultButton` names another; InputDialog `submit` runs work before closing and keeps the dialog open with the error) | `/src/renderer/api/dialogs/ConfirmationDialog.ts`, `/src/renderer/api/dialogs/InputDialog.ts` |
| Dialog Enter rule (`isDialogSubmitKey`: Enter submits only from a single-line text input) | `/src/renderer/uikit/Dialog/dialog-keys.ts` |
| Dialog frame (title, body, footer buttons, first focus on the cancel button or none, Escape, X, Enter) | `/src/renderer/uikit/Dialog/DialogFrameView.ts` |
| Shared keyed dialog/popper slot lifecycle | `/src/renderer/ui/dialogs/ModelViewSlotHost.ts` |
| Native dialog/popper hosts and shell-time registration | `/src/renderer/ui/dialogs/DialogsView.ts`, `/src/renderer/ui/dialogs/poppers/PoppersView.ts`, `/src/renderer/ui/dialogs/register-dialog-views.ts` |
| Application popup-menu model/state and callback activation | `/src/renderer/api/dialogs/showPopupMenu.ts` |
| Native application popup-menu view | `/src/renderer/ui/dialogs/poppers/AppPopupMenuView.ts` |
| Native editor error view (message + optional stack for failures in the native editor path) | `/src/renderer/ui/app/NativeEditorErrorView.ts`, `/src/renderer/ui/app/NativeEditorErrorView.css` |
| UI element addressing contract (the `data-name` convention, `data-name` vs `data-type`/`data-part`/state attributes, and the shell selector table that MCP UI guides quote — renaming a listed name is a documentation change) | [`ui-element-contract.md`](ui-element-contract.md) |
| Secondary view registry (single native `VanillaView` panel loader; exact and prefix resolution) | `/src/renderer/editors/base/secondary-views/secondary-view-registry.ts` |
| Clipboard secondary view (renders model state; flavour-resolved icons, time/Copy controls, selection/open navigation, disabled state, and listener health) | `/src/renderer/editors/clipboard/ClipboardSecondaryView.ts` |
| Clipboard row time formatter (local-calendar badge and tooltip text for today and older captures) | `/src/renderer/editors/clipboard/clipboard-date.ts` |
| Native sidebar view host (layout/model state and composite panel-key helpers are in `api/pages/`) | `/src/renderer/editors/base/secondary-views/SecondaryViewsView.ts`, `/src/renderer/editors/base/secondary-views/secondary-view-registry.ts` |
| Native shared sidebar panel header (DOM title/badge/actions adoption, `data-part="header-buttons"` action protection, show-main control, and late `headerHost` reparenting) | `/src/renderer/editors/base/secondary-views/SideBarPanelHeaderView.ts` |
| Native secondary-panel loader (cancellable dynamic import, vanilla panel mount, semantic error host, and explicit retirement cleanup) | `/src/renderer/editors/base/secondary-views/LazySecondaryViewView.ts` |
| Native sidebar/menu views (Menu Bar, panels, lists, pinned rail, and folder rows) | `/src/renderer/ui/sidebar/*View.ts` |
| Menu Bar folder presentation table and right-view adapters | `/src/renderer/ui/sidebar/menu-bar-folder-ui.ts`, `/src/renderer/ui/sidebar/MenuBarView.ts` |
| Shared global overlay host | `/src/renderer/uikit/shared/overlayLayer.ts` |
| Native toolbar styling and DOM helpers (toolbar layout, separators, and static toolbar CSS contract) | `/src/renderer/uikit/Toolbar/toolbar-style.ts`, `/src/renderer/uikit/Toolbar/ToolbarView.ts` |
| Editor registration (table-driven: one `EDITORS` row per editor with a literal `import()` per row for code splitting; matchers derive from `EDITOR_MATCHERS`; row order breaks equal-tier matches; ends with the `preloadContentHostModules()` warm-up) | `/src/renderer/editors/register-editors.ts` |
| Editor base class        | `/src/renderer/editors/base/EditorModel.ts`       |
| Text-host editor adapter (preserves the subclass API for ordinary text-bearing editors and delegates host lifecycle to `ContentHostSlot`; subclass hooks: `displayName`, `adoptHost`, `onHostAttached`, `onHostExtracted`, `untitledName`) | `/src/renderer/editors/base/TextHostEditorModel.ts` |
| Content-host owner slot (owns host transfer, restore sequence, subscriptions, echo guard, settings mirror, persistence, release/save/dispose; configured through owner options and used by text and board editors) | `/src/renderer/editors/base/content-host-slot.ts` |
| Editor traits (content-host, text-selection/navigation, reopen, fragment-navigation, and fresh-empty capabilities) | `/src/renderer/editors/base/editor-traits.ts` |
| Tree-provider host trait, provider/navigation/reveal state owner, and mounted-tree reveal scheduler | `/src/renderer/editors/base/tree-provider-host.ts` |
| Typed mounted-view registration for model access to view-owned handles | `/src/renderer/editors/base/view-port.ts` |
| Board-owned transient open-context trait and payload | `/src/renderer/api/boards/board-open-context.ts` |
| Text-editor page shell (retained body and contribution slots composed into host-aware chrome) | `/src/renderer/editors/base/TextEditorPageView.ts`, `/src/renderer/editors/base/text-chrome-contributions.ts` |
| Native text-host chrome (toolbar, focus/key handling, script panel, footer, overlay, and DOM slot projection) | `/src/renderer/editors/base/TextChromeView.ts` |
| Page toolbar native view and editor catalog switch projection (File Explorer, page-history buttons, catalog subscription, toolbar slots, and toolbar/node option parity) | `/src/renderer/editors/base/PageToolbarView.ts`, `/src/renderer/editors/base/editor-switch-options.ts` |
| Page Back/Forward toolbar buttons (reactive destination titles, enabled state, and shared user-action routing) | `/src/renderer/editors/base/PageHistoryButtonsView.ts` |
| Native editor toolbar view | `/src/renderer/editors/base/EditorToolbarView.ts` |
| Shared editor status bar / footer (`script` toggle · optional board start/end slots · legacy contributions slot · pipe status · source-only provider badge · encoding label; mounted by `TextChromeView`, `BoardEditorView`, Image, Video and Archive) | `/src/renderer/editors/base/EditorStatusBarView.ts` |
| Page-pipe resolution shared by the pipe status and the provider badge (`subscribePagePipe`) | `/src/renderer/components/pipe-status/page-pipe.ts` |
| Image-export capability (`exportPng`/`suggestedImageName`; Mermaid/SVG/Image/HTML) | `/src/renderer/editors/base/IImageExport.ts` |
| Shared image actions and toolbar (PNG copy/save, open/edit actions, and editor-specific failure handling) | `/src/renderer/editors/shared/image-actions.ts`, `/src/renderer/editors/shared/ImageActionsToolbarView.ts` |
| Pure image raster and Blob conversions (canvas→PNG, bounded dimension metadata, buffer/data URL conversion) | `/src/renderer/core/utils/image-raster.ts` |
| Reusable image viewport (view-owned zoom/pan DOM, transformed overlay and floating slots, optional any-button pan, and clipboard copy for Image/SVG/Mermaid previews) | `/src/renderer/uikit/ImageViewport/` |
| Reusable minimap (view-owned source mirror/observation, model-owned geometry, drag navigation, and viewport indicator) | `/src/renderer/uikit/Minimap/` |
| ISO date input view and public prop type (`DateInputView`, `DateInputProps`) | `/src/renderer/uikit/DateInput/DateInputView.ts` |
| Page-tab context-menu builders (`textFileMenuItems` / `filePathMenuItems` / `openInBrowserMenuItems` — "Open in Browser" for HTML files via `target: "browser"`; consumed via `EditorModel.onGetMenuItems()`) | `/src/renderer/editors/shared/editor-menu-items.ts` |
| Monaco widget hosts (VanillaView owners for single and diff Monaco widgets; imperative content writes replace only the changed span, model ownership, file-backed project URIs and deferred disposal) | `/src/renderer/editors/shared/MonacoEditorHostView.ts`, `/src/renderer/editors/shared/MonacoDiffEditorHostView.ts` |
| Monaco host geometry (separate root classes and flex-child width rules for single and diff widgets) | `/src/renderer/editors/shared/MonacoEditorHostView.css`, `/src/renderer/editors/shared/MonacoDiffEditorHostView.css` |
| Content host model       | `/src/renderer/editors/content-host/TextFileModel.ts`   |
| Draft files of unsaved work (`EditorDraftStore`, `DraftReadError`) | `/src/renderer/api/editor-draft-store.ts` |
| Page cache files (read, copy, delete, protection, memory-only ids) | `/src/renderer/api/editor-cache.ts` |
| Save, reload and source-change checks of a text document (baseline, stamp, document queue) | `/src/renderer/editors/content-host/SourceSync.ts` |
| Document snapshot and kind (plain, locked, unlocked) | `/src/renderer/editors/content-host/document-state.ts` |
| Save conflict and encoding dialogs, Compare with the disk version | `/src/renderer/editors/content-host/save-questions.ts` |
| Refused script/agent save errors | `/src/renderer/editors/content-host/save-errors.ts` |
| Text file content actions | `/src/renderer/editors/content-host/TextFileActionsModel.ts` |
| Script panel model and native view | `/src/renderer/editors/base/script-panel/ScriptPanel.ts`, `/src/renderer/editors/base/script-panel/ScriptPanelView.ts` |
| Text editor keymap (F5 script execution) | `/src/renderer/editors/base/TextPageKeymap.ts` |
| Page script execution and script-library actions | `/src/renderer/scripting/run-page-script.ts`, `/src/renderer/scripting/script-library-actions.ts` |
| Monaco editor            | `/src/renderer/editors/monaco/MonacoEditor.ts`    |
| Monaco editor body (native `VanillaView`, host lifecycle, project binding and per-page diagnostics) | `/src/renderer/editors/monaco/MonacoBodyView.ts` |
| Monaco editor view, word-wrap and project-diagnostics toolbar contributions | `/src/renderer/editors/monaco/MonacoEditorView.ts` |
| Grid editor model and column-key utilities | `/src/renderer/editors/grid/GridEditor.ts`, `/src/renderer/editors/grid/GridColumnSettings.ts` (remembered column settings), `/src/renderer/editors/grid/utils/grid-utils.ts`, `/src/renderer/editors/grid/utils/grid-format.ts` |
| Grid codecs (JSON, JSONL, and CSV; each parse returns a `GridDocument` that writes itself back) | `/src/renderer/editors/grid/formats/`, `/src/renderer/editors/grid/formats/GridCodec.ts` |
| Numbers a double cannot hold, kept as source text in the Grid | `/src/renderer/editors/grid/utils/exact-numbers.ts` |
| Native grid page and body (text page shell, toolbar, and UIKit `DataGridView`) | `/src/renderer/editors/grid/GridEditorView.ts`, `/src/renderer/editors/grid/GridBodyView.ts` |
| HTML editor model (live-pipe-derived local resource root and browser source URL; iframe capture/export) | `/src/renderer/editors/html/HtmlEditor.ts` |
| Native HTML preview body (sandboxed iframe loaded from the isolated `html-preview://` origin, host-content and pipe-state binding) | `/src/renderer/editors/html/HtmlBodyView.ts` |
| HTML editor page view and resource button (sandboxed preview, toolbar, and source-resource action) | `/src/renderer/editors/html/HtmlEditorView.ts`, `/src/renderer/editors/html/HtmlResourcesButtonView.ts` |
| Native SVG page view and preview body (text page shell, host-content binding, and `ImageViewportView`) | `/src/renderer/editors/svg/SvgEditorView.ts`, `/src/renderer/editors/svg/SvgBodyView.ts` |
| Native Markdown page view and body (text page shell, find bar, minimap, scroll projection, and MarkdownBlock lifecycle) | `/src/renderer/editors/markdown/MarkdownEditorView.ts`, `/src/renderer/editors/markdown/MarkdownBodyView.ts` |
| Video/audio editor (pipe-backed media playback and editor state) | `/src/renderer/editors/video/VideoEditor.ts` |
| Video stream session lifecycle (request ids, range-resource registration, source recovery, and IPC) | `/src/renderer/editors/video/VideoStreamSession.ts` |
| Markdown body host/model contract reused by embedded guide rendering; standalone body factory for the About guide | `/src/renderer/editors/markdown/MarkdownBodyModel.ts` |
| Shared Markdown find-bar state transitions (open/close, text, match count, next/previous wrap-around) | `/src/renderer/editors/markdown/MarkdownSearchState.ts` |
| Native Markdown block renderer (unified/remark pipeline, HAST overrides, and owned interactive nodes) | `/src/renderer/editors/markdown/MarkdownBlockView.ts` |
| Markdown sanitize schema and content-origin policy (which documents may load local resources or render diagrams) | `/src/renderer/editors/markdown/markdown-sanitize.ts` |
| Markdown block hover toolbar shared by code blocks, Mermaid diagrams, images and tables (Copy with check-mark feedback, Open) | `/src/renderer/editors/markdown/MarkdownBlockActionsView.ts` |
| Markdown table block (Copy as HTML + tab-separated text; Open as a CSV grid with the header row as column names) | `/src/renderer/editors/markdown/TableBlock.ts` |
| Markdown `<details>` body wrapper for expanded-block styling | `/src/renderer/editors/markdown/rehypeDetailsBody.ts` |
| Hand-written HAST-to-DOM property and namespace conversion | `/src/renderer/editors/markdown/hast-dom.ts` |
| Log View editor and JSONL document (entry collection, rendering invalidation, tolerant parse, line count, and stable entry ID bookkeeping) | `/src/renderer/editors/log-view/LogViewEditor.ts`, `/src/renderer/editors/log-view/JsonlLogDocument.ts` |
| Log View entry type catalog (DOM-free type metadata, push validation rules, and derived entry predicates) | `/src/renderer/editors/log-view/log-entry-types.ts` |
| Native Log View page composition | `/src/renderer/editors/log-view/LogViewEditorView.ts` |
| Syntax-highlighted code (Monaco colorize) | `/src/renderer/editors/shared/ColorizedCodeView.ts` |
| Find bar (native input/buttons) | `/src/renderer/editors/shared/FindBarView.ts` |
| Converted compare editor (native diff host and compare model orchestration) | `/src/renderer/editors/compare/CompareEditor.ts` |
| Image editor view and toolbar (native page surface and toolbar actions) | `/src/renderer/editors/image/ImageView.ts`, `/src/renderer/editors/image/ImageToolbarView.ts` |
| Archive editor view (native page toolbar and archive content surface) | `/src/renderer/editors/archive/ArchiveEditorView.ts` |
| Category editor view (native page toolbar and provider-backed category surface) | `/src/renderer/editors/category/CategoryEditor.ts` |
| Board Info editor view (native install/properties surface) | `/src/renderer/editors/board-info/BoardInfoEditorView.ts` |
| Native Mermaid page view and preview body (text page shell and image viewport) | `/src/renderer/editors/mermaid/MermaidEditorView.ts`, `/src/renderer/editors/mermaid/MermaidBodyView.ts` |
| Mermaid page look/layout option types, validation and classic/dagre defaults | `/src/renderer/editors/mermaid/mermaid-options.ts` |
| Converted Toolset editor view (native standalone editor view) | `/src/renderer/editors/toolset/ToolsetEditorView.ts` |
| Native Explorer Search panel (vanilla secondary view over `FileSearchView`) | `/src/renderer/editors/explorer/SearchSecondaryView.ts` |
| FileSearch native view and pooled result row | `/src/renderer/components/file-search/FileSearchView.ts`, `/src/renderer/components/file-search/FileSearchRowView.ts` |
| DOM-first editor icon resolver (tab + sidebar panel headers; `getIconElement`/file-icon fallback, returning `Element` or `null`) | `/src/renderer/components/icons/icon-elements.ts` |
| DOM icon resolvers (file/language/board icon elements; no renderer `react-dom/server` dependency) | `/src/renderer/components/icons/icon-elements.ts`, `/src/renderer/theme/language-icons.ts`, `/src/renderer/components/icons/board-glyph-element.ts` |
| Tree-provider item icon and HTTP favicon cache (directory/provider icons plus shared favicon lookup for link and browser surfaces) | `/src/renderer/components/icons/icon-elements.ts`, `/src/renderer/components/icons/favicon-cache.ts` |
| Settings page composition and section models | `/src/renderer/editors/settings/` |
| Browser profile persistence rules and permission-decision IPC used by Settings | `/src/renderer/api/browser-profiles.ts`, `/src/shared/browser-partition.ts` |
| Site-extension listing/trust join and summary shared by Settings and the Tools hub | `/src/renderer/api/site-extensions.ts` |
| Focusable contextual help icon and tooltip | `/src/renderer/uikit/HelpIcon/HelpIconView.ts` |
| Native settings page composition (shell-owned section descriptors and headers, height-constrained panel stack, fixed two-level Content tree, and lifecycle ownership) | `/src/renderer/editors/settings/SettingsView.ts`, `/src/renderer/editors/settings/settings-catalog.ts`, `/src/renderer/editors/settings/SettingsLayoutModel.ts` |
| Settings navigation and reusable field views (scroll settling, settings stores, and built-in/board controls) | `/src/renderer/editors/settings/ScrollSpy.ts`, `/src/renderer/editors/settings/fields/` |
| Built-in settings sections and board-declared controls | `/src/renderer/editors/settings/sections/` |
| Clipboard settings section (enable toggle, item cap, and on-disk storage warning) | `/src/renderer/editors/settings/sections/ClipboardSection.ts` |
| Native link editor page composition, body, and chrome (list/tiles switching, pinned links, and tooltip content) | `/src/renderer/editors/link-editor/LinkEditorView.ts`, `/src/renderer/editors/link-editor/LinkBody.ts`, `/src/renderer/editors/link-editor/PinnedLinksPanelView.ts` |
| Link editor model lifecycle (host-backed structured data, pending-serialize dirty state, release and host-extraction flushes) | `/src/renderer/editors/link-editor/LinkEditor.ts` |
| Link editor data owner (parse/serialize, collection indexes, filtering, view modes, pins, and mutations; id and field normalization on parse; `isInCategory` and `movedCategoryPath`) | `/src/renderer/editors/link-editor/link-collection.ts` |
| Link editor folder scan and duplicate-aware import | `/src/renderer/editors/link-editor/link-importer.ts` |
| Shared Link editor list/tile items and row actions | `/src/renderer/editors/link-editor/LinksItemsView.ts`, `/src/renderer/editors/link-editor/link-item-actions.ts`, `/src/renderer/editors/link-editor/FaviconRowTracker.ts` |
| Shared Link editor Tags/Hostnames navigation panel | `/src/renderer/editors/link-editor/LinkFilterNavigationPanelView.ts` |
| Environment-variables editor page composition | `/src/renderer/editors/env-vars/EnvVarsEditorView.ts` |
| File-diff editor page composition (toolbar, revisions, and diff body) | `/src/renderer/editors/file-diff/FileDiffEditorView.ts` |
| Browser editor coordinator (restore, navigation, active-tab state, page creation and sub-model lifecycle) | `/src/renderer/editors/browser/BrowserEditor.ts` |
| Browser test-power access and adoption state (agent-opened or test-adopted page gate) | `/src/renderer/editors/browser/agent-access.ts`, `/src/renderer/editors/browser/BrowserTestPowerAdoption.ts` |
| Once-per-run user consent memory for adopting a user-opened page for tests (per run id and page, last 8 runs) | `/src/renderer/editors/browser/BrowserTestAdoptionConsent.ts` |
| Windows the test runner created (no consent prompt for adoption in them) | `/src/main/test-mode/runner-windows.ts` |
| Private sessions in main: which Tor or Incognito session is open for which window, when it ends and how it is emptied; and the one "private page session" rule (Tor, or in-memory and not the app session) used by downloads, client certificates and process metrics | `/src/main/browser/private-session.ts` |
| Browser init scripts and storage state (document-start scripts, cookie/Web Storage capture and apply, redacted test logging) | `/src/main/cdp/cdp-init-scripts.ts`, `/src/main/cdp/cdp-storage-state.ts`, `/src/renderer/editors/browser/BrowserStorageState.ts`, `/src/renderer/editors/browser/BrowserInitScripts.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserStorageFacade.ts`, `/src/test-host/storage-state-redaction.ts`, `/src/shared/ai-vision-call-policy.ts` |
| Browser request routing (page-scoped Fetch interception and routed-request log metadata) | `/src/main/cdp/cdp-request-routes.ts`, `/src/main/network-logger.ts` (`recordRoutedRequest`), `/src/renderer/editors/browser/BrowserRequestRoutes.ts` |
| Browser captured downloads (test-page capture, MIME/URL metadata and run-folder attachment) | `/src/main/download-capture.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserDownloadCapture.ts`, `/src/test-host/captured-downloads.ts`, `/src/test-host/url-redaction.ts` |
| Browser page clipboard recorder and facade (page-produced copy text and scoped next-paste input) | `/src/renderer/editors/browser/page-clipboard-recorder.ts`, `/src/renderer/editors/browser/BrowserClipboardRecorder.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserClipboardFacade.ts` |
| Browser fake clock (CDP lifecycle and page timer script) | `/src/renderer/editors/browser/BrowserPageClock.ts`, `/src/renderer/editors/browser/browser-clock-script.ts`, `/src/renderer/scripting/api-wrapper/browser/BrowserClockFacade.ts` |
| Browser state and partition rules (state/defaults, tab/group IDs, title policy; shared partition helper; `BrowserEditor` owns stable private-session IDs and the resolved partition) | `/src/renderer/editors/browser/browser-state.ts`, `/src/shared/browser-partition.ts`, `/src/renderer/editors/browser/BrowserEditor.ts` |
| Browser search-engine definitions and URL detection | `/src/renderer/editors/browser/search-engines.ts` |
| Browser translation owner (provider availability, source detection/correction, target selection, model routing/download, and per-tab page translation lifecycle) | `/src/renderer/editors/browser/BrowserTranslationController.ts` |
| Browser page translation scheduler (frame-scoped unit queues, visible/near/background priority, bounded batches, revisions, and reversible activation lifecycle) | `/src/renderer/editors/browser/BrowserPageTranslationController.ts` |
| Browser webview model (guest attachment, readiness, navigation commands; owns the guest-message router and the exclusive-access model) | `/src/renderer/editors/browser/BrowserWebviewModel.ts` |
| Browser site-extension coordination (saved and temporary selection, trust, guarded injection/reload, page actions, and fetch routing) | `/src/renderer/editors/browser/BrowserSiteExtensionController.ts`, `/src/renderer/editors/browser/site-extension-source.ts`, `/src/renderer/editors/browser/site-extension-result.ts`, `/src/renderer/editors/browser/site-extension-trust-prompt.ts`, `/src/renderer/editors/browser/SiteActionDocument.ts`, `/src/renderer/editors/browser/SiteActionResults.ts`, `/src/renderer/editors/browser/TemporarySiteExtensions.ts`, `/src/renderer/editors/browser/TemporarySiteExtensionAttacher.ts`, `/src/shared/temporary-site-extension.ts` |
| Page-visible site runtime names and ref marker (spelled once) and every host-to-runtime call expression | `/src/shared/site-runtime-contract.ts`, `/src/renderer/editors/browser/site-runtime-calls.ts` |
| Browser navigation model (`editor.navigation`: address resolution, search engines, navigate, Home, nav history) | `/src/renderer/editors/browser/BrowserNavigationModel.ts` |
| Browser guest-message routing and per-tab lifetime (`tabReleased`, `guestDetached`, per-tab page-remote state) | `/src/renderer/editors/browser/BrowserGuestMessageRouter.ts`, `/src/renderer/editors/browser/BrowserPageRemoteTabState.ts` |
| Temporary site-extension source validation, file-list/folder loading, concatenation, and source-location mapping | `/src/renderer/editors/browser/temporary-extension-sources.ts` |
| Browser real-popup lifecycle and agent targets (main ownership, renderer projection, lifecycle operations, and CDP target routing) | `/src/main/browser/BrowserPopupRegistry.ts`, `/src/main/browser/browser-popup-service.ts`, `/src/renderer/editors/browser/BrowserPopupModel.ts`, `/src/renderer/editors/browser/BrowserTargetModel.ts` |
| Browser site-action popover content | `/src/renderer/editors/browser/BrowserSiteActionsView.ts` |
| Browser page remote (page/WebMCP probing, registration, privacy checks, revalidation, and remote requests; preserves models across same-document navigation and bounds reads during re-probe) | `/src/renderer/editors/browser/BrowserPageRemote.ts` |
| Page-model reply normalization (max-length enforcement, truncation errors, and navigation-context loss detection) | `/src/renderer/editors/browser/page-model-reply.ts` |
| Automation browser-menu suppression (per-tab consume-once guard for trusted right-clicks) | `/src/renderer/editors/browser/BrowserAutomationMenuGuard.ts` |
| Browser find-in-page state and commands | `/src/renderer/editors/browser/BrowserFindModel.ts` |
| Browser popup and site-permission prompt state/actions | `/src/renderer/editors/browser/BrowserPromptsModel.ts` |
| Browser chrome shortcut registry and page menu | `/src/renderer/editors/browser/BrowserShortcutTable.ts`, `/src/renderer/editors/browser/browser-page-menu.ts` |
| Site-action contract validation (bounded action trees, identifiers, labels and icons shared across the main-world runtime and renderer) | `/src/shared/site-extension-actions.ts` |
| Site-action result validation and dispatch (closed result union and opens in existing editors) | `/src/renderer/editors/browser/site-extension-actions.ts` |
| Site-extension request-rule grammar, canonical ordered comparison, and bounded matcher compiler shared by manifest, trust, IPC, and main request enforcement | `/src/shared/site-extension-request-rules.ts` |
| Site-extension trust persistence (main-owned grants bound to extension folder, injection hosts, fetch hosts, and ordered request rules; serialized atomic writes and cross-window broadcasts) | `/src/main/site-extension-trust-service.ts` |
| Site-extension request enforcement (validated immutable host matcher snapshot and one synchronous webRequest listener per persistent browser session) | `/src/main/site-extension-request-service.ts` |
| Persistent browser profile partition policy reused at webview attachment for request listener registration | `/src/main/browser/browser-partition-policy.ts` |
| Browser guest identity in the `<webview>`'s `webpreferences` (format and validator) | `/src/shared/browser-guest-identity.ts` |
| Browser guest registration at attach: pairs the identity with the new webContents, creates the `BrowserGuest`, refuses key conflicts | `/src/main/browser/guest-registration.ts` |
| Browser partition strings, parsing and profile storage keys; the partition main remembers for each browser session | `/src/shared/browser-partition.ts`, `/src/main/browser/session-partitions.ts` |
| Site-extension fetch broker (cookieless HTTPS requests on the requesting page's own session — so Tor and profile proxies apply — checked against persisted fetch-host grants, redirect limits, timeout, concurrency and response-size bounds) | `/src/main/site-extension-fetch-service.ts` |
| Standalone site-extension runtime (main-world `expose()`, `setActions()`, `fetchText()` and `onDispose()` API bundled for browser-page injection) | `/src/site-extension-runtime.ts` |
| Browser internal-tab lifecycle, lazy materialization, committed URLs, favicon caches, mute/panel operations, and AiVision cleanup | `/src/renderer/editors/browser/BrowserTabsModel.ts` |
| Browser bookmark resource lifecycle and UI actions | `/src/renderer/editors/browser/BrowserBookmarksModel.ts` |
| Browser profile, color, and bookmark-file resolution | `/src/renderer/editors/browser/browser-profile.ts` |
| Browser site-permission and certificate actions | `/src/renderer/editors/browser/BrowserSitePermissionsModel.ts` |
| Browser renderer IPC channel and guest registration keys | `/src/renderer/editors/browser/BrowserGuestChannel.ts` |
| Typed guest-to-host browser messages | `/src/ipc/browser-guest-messages.ts` |
| Browser native view composition (toolbar, URL bar, webview host, prompts, permissions, zoom, and overlays) | `/src/renderer/editors/browser/BrowserEditorView.ts`, `/src/renderer/editors/browser/BrowserToolbarView.ts`, `/src/renderer/editors/browser/BrowserWebviewItemView.ts`, `/src/renderer/editors/browser/BrowserPromptBars.ts`, `/src/renderer/editors/browser/SitePermissionsPopover.ts`, `/src/renderer/editors/browser/PageZoomPopover.ts`, `/src/renderer/editors/browser/BrowserTabsPanel.ts` |
| Browser native overlays and URL suggestions (bookmarks drawer, blank-page links, downloads, Tor status, and URL history) | `/src/renderer/editors/browser/BookmarksDrawer.ts`, `/src/renderer/editors/browser/BrowserSecondaryViews.ts`, `/src/renderer/editors/browser/DownloadButton.ts`, `/src/renderer/editors/browser/TorStatusOverlay.ts`, `/src/renderer/editors/browser/UrlSuggestionsDropdown.ts` |
| Browser Downloads popup (progress, file actions, dismissal, and completed-download open actions; scoped by `downloadsInScope()` — a private page lists only its own downloads) | `/src/renderer/editors/browser/BrowserDownloadsPopup.ts` |
| Browser internal-tab native host (append-only placeholders and retained per-tab native views) | `/src/renderer/components/page-manager/PageManagerView.ts` |
| Application page host and popover behavior (native page constructor arm, lazy activation, grouping, compare mode, right-pinned stable-slot popover geometry/resize, and click-away/focus/Escape handling) | `/src/renderer/components/page-manager/AppPageManagerView.ts`, `/src/renderer/components/page-manager/AppPageManagerView.css`, `/src/renderer/ui/app/PagesView.ts` |
| Application page-group splitter and absolute pane layout | `/src/renderer/components/page-manager/GroupContainer.ts`, `/src/renderer/components/page-manager/SplitLayout.ts`, `/src/renderer/uikit/Splitter/SplitterView.ts` |
| Page-manager placeholder ownership bridge (stable page slots with one native view arm and detach-before-dispose teardown) | `/src/renderer/components/page-manager/PageSlot.ts` |
| Browser Tor lifecycle model (fail-closed proxy arming, listeners/reconnect, window-close cleanup; consumes `BrowserEditor.partition`) | `/src/renderer/editors/browser/BrowserTorModel.ts` |
| Browser webview context-menu builder (bounded DOM/SVG/resource probes and menu actions) | `/src/renderer/editors/browser/webview-context-menu.ts` |
| Browser guest preload (entry point and focused page reporters, WebMCP bridge, translation agent, and chrome shim) | `/src/preload-webview.ts`, `/src/preload-webview/page-reporters.ts`, `/src/preload-webview/webmcp-bridge.ts`, `/src/preload-webview/page-translation-agent.ts`, `/src/preload-webview/chrome-shim.ts` |
| Browser guest translation wire contract (frame-scoped scopes, units, detection samples, activation, and results) | `/src/ipc/browser-translation-messages.ts` |
| Browser main-process composition/API, dependency wiring, guest DOM snapshots, guest and popup lifecycle registries, and per-window fullscreen coordination | `/src/main/browser-service.ts`, `/src/main/browser-service-composition.ts`, `/src/main/browser-dom-snapshot.ts`, `/src/main/browser/BrowserGuest.ts`, `/src/main/browser/BrowserGuestRegistry.ts`, `/src/main/browser/BrowserPopupRegistry.ts`, `/src/main/host-fullscreen-controller.ts` |
| Embedded browser top-document Page Visibility override (Electron's guest visibility message; main owns unseen-mode delivery to every frame and the document-start answer) | `/src/main/browser/PageVisibilityOverride.ts`, `/src/preload-webview/page-visibility-shim.ts` |
| Browser navigation scheme policy and page-open rule (shared by main and renderer), guest/popup scheme guards attached at guest creation, and popup policy (size clamp to the work area, origin in the window title) | `/src/shared/browser-navigation-policy.ts`, `/src/main/browser/navigation-scheme-guards.ts`, `/src/main/browser/popup-policy.ts` |
| Browser page guards: recent user activation, the popup/tab gate with the per-tab "Allow popups" origin grant, the async `beforeunload` confirm with navigation-intent replay, the one-box-at-a-time JS dialog guard (replaces Electron's internal `-run-dialog` handler), the automatic-download limiter, and the IPC entry for the host's grant and intents | `/src/main/browser/user-activation.ts`, `/src/main/browser/popup-gate.ts`, `/src/main/browser/unload-guard.ts`, `/src/main/browser/page-dialog-guard.ts`, `/src/main/browser/download-request-limiter.ts`, `/src/main/browser/browser-page-guard-service.ts` |
| Opening page-supplied URLs (context-menu link/image, `target=_blank`) under the page-open policy, and the board-claimed scheme hand-off with its once-per-origin prompt (renderer-local prompt in `BrowserPromptsModel.askBoardScheme`) | `/src/renderer/editors/browser/BrowserPageLinkOpener.ts`, `/src/renderer/content/page-scheme-handoff.ts`, `/src/renderer/editors/browser/BrowserPromptsModel.ts` |
| Browser URL-bar presentation: userinfo stripped, host emphasised over the field via `InputView`'s `display` slot, "Not secure" for non-loopback `http:` | `/src/renderer/editors/browser/url-display.ts`, `/src/renderer/editors/browser/BrowserUrlDisplayView.ts`, `/src/renderer/uikit/Input/InputView.ts` |
| Origin label for host-drawn browser surfaces (popup titles, page dialogs, prompts, notices) | `/src/shared/origin-label.ts` |
| Browser page owner: the one resolver from a WebContents to its tab/popup/pending owner (`pageOwnerOf`, lazy `isPrivate`, `logPageOfId` for the network log, registration-key lookup, guest-IPC sender policy `requireBrowserGuestPage`) | `/src/main/browser/page-owner.ts`, `/src/ipc/browser-ipc.ts` (`browserGuestKey`, `parseBrowserGuestKey`) |
| Guest-frame IPC registration with an explicit sender policy (`guardedGuestIpcOn`) | `/src/main/ipc-sender-guard.ts` |
| Safe file name for captured downloads (automation capture, test host) | `/src/shared/safe-download-filename.ts` |
| Fullscreen / pointer-lock notice (origin + Esc; top-layer popover over a full-screen webview) and the guest pointer-lock reporter | `/src/renderer/editors/browser/BrowserExclusiveAccessModel.ts`, `/src/renderer/editors/browser/BrowserExclusiveAccessNotice.ts`, `/src/preload-webview/exclusive-access-reporter.ts` |
| CDP service composition and routing for browser, board-frame and app-window targets; a board command lost to a frame reload runs once more (`Input.*` that may have been delivered does not) | `/src/main/cdp-service.ts` |
| Attached frame sessions of one debugger attach: the only `Target.attachToTarget` caller and frame-ownership walk, session end, commands that reject when their session ends | `/src/main/cdp/cdp-child-sessions.ts` |
| CDP page test features (init scripts, routes, storage state, downloads) and once-per-attach restore | `/src/main/cdp/cdp-page-test-features.ts` |
| CDP debugger attach/detach lifecycle (attach hooks, `cdpAttach` / `cdpDetach`) | `/src/main/cdp/cdp-lifecycle.ts` |
| URL-pattern rules for waits and routes (`compileWirePattern`) | `/src/main/cdp/url-pattern.ts` |
| Per-WebContents lifecycle subscriptions sharing one native listener per WebContents and event | `/src/main/webcontents-lifetime.ts` |
| Per-WebContents CDP debugger lifecycle, domain state, and event dispatch | `/src/main/cdp/CdpTarget.ts` |
| CDP page events and dialogs | `/src/main/cdp/cdp-page-events.ts` |
| CDP document-start init-script registration and per-target cleanup | `/src/main/cdp/cdp-init-scripts.ts` |
| CDP storage-state cookie capture and application | `/src/main/cdp/cdp-storage-state.ts` |
| CDP page-scoped Fetch request routing, declarative matches, and outcome logging | `/src/main/cdp/cdp-request-routes.ts` |
| CDP navigation and response waits, including cancellation when a board frame is replaced | `/src/main/cdp/cdp-waits.ts` |
| CDP network collection, drag interception, and AiVision binding | `/src/main/cdp/cdp-network-collector.ts`, `/src/main/cdp/cdp-drag-intercept.ts`, `/src/main/cdp/cdp-ai-vision-binding.ts` |
| Browser and app media permission policy (main-owned session classification, Electron permission request/check handlers, board-origin rules, and grant/store composition) | `/src/main/permission-policy-service.ts`, `/src/main/media-grants.ts`, `/src/main/site-permission-store.ts` |
| Per-kind one-shot media grant lifecycle (expiry, optional frame/target binding, and destroyed cleanup) | `/src/main/one-shot-frame-grant.ts` |
| Persistent browser site decisions and memory-only private-session decisions | `/src/main/site-permission-store.ts`, `/src/main/json-file-store.ts` |
| Browser request log (bounded per-tab HTTP metadata, CDP response bodies, routed fulfill/abort outcomes via `recordRoutedRequest`, metadata-only AiVision summaries, `networkLogs.forHost`/`forAgent` views, the session `webRequest` listeners with their Windows SSO step, and redacted request headers) | `/src/main/network-logger.ts`, `/src/main/PageNetworkLog.ts`, `/src/main/session-request-hooks.ts` |
| Browser captured-download lifecycle (armed test-page capture, confined temporary files, and completion metadata) | `/src/main/download-capture.ts`, `/src/test-host/captured-downloads.ts` |
| Windows SSO adapter (global opt-in policy, eligible-session/origin checks, snip-tool process invocation, header mapping, and request-log redaction) | `/src/main/windows-sso.ts`, `/src/main/session-request-hooks.ts` |
| Browser download interception (main-process `will-download`; generation-checked accepted browser-URL claims are matched before download UI, bytes stage in a temp file (paused at 32 MB) while an async Save As dialog is open — one dialog at a time per page via `download-path-queue.ts`, and a page's extra automatic downloads are refused by `DownloadRequestLimiter` — test instances use a profile-local downloads folder, and completed downloads carry Windows Mark-of-the-Web from the final redirected URL; incognito/Tor downloads carry `privateOwnerId`, are never persisted and reach only their page's window) | `/src/main/download-service.ts` |
| Test-instance browser download destination (`<userData>/test-downloads/`, collision-safe filenames, native Save dialog bypass) | `/src/main/test-mode/downloads.ts` |
| Browser-session source capability (`session-src://` binds one HTTP(S) URL to its session; board-bound handles enforce the granted network policy and DNS-pin each redirect hop; renderer receives only an opaque handle) | `/src/main/session-src-protocol.ts` |
| Environment variables editor and native grid body | `/src/renderer/editors/env-vars/EnvVarsEditor.ts`, `/src/renderer/editors/env-vars/EnvVarsBodyView.ts` |
| File diff editor and native revision/diff views | `/src/renderer/editors/file-diff/FileDiffEditor.ts`, `/src/renderer/editors/file-diff/FileDiffBodyView.ts`, `/src/renderer/editors/file-diff/RevisionPickerView.ts`, `/src/renderer/editors/file-diff/FileDiffToolbarView.ts` |
| Native Git tree view used by revision selection | `/src/renderer/components/git-tree/GitTreeView.ts` |
| MCP Inspector editor coordinator and request session (connection lifecycle, request timing, and generation-based stale-response guards) | `/src/renderer/editors/mcp-inspector/McpInspectorEditorModel.ts`, `/src/renderer/editors/mcp-inspector/McpSession.ts` |
| MCP Inspector tool, resource, and prompt state models | `/src/renderer/editors/mcp-inspector/McpToolsModel.ts`, `/src/renderer/editors/mcp-inspector/McpResourcesModel.ts`, `/src/renderer/editors/mcp-inspector/McpPromptsModel.ts` |
| MCP Inspector stdio argument splitting (double-quoted arguments) | `/src/renderer/editors/mcp-inspector/stdio-args.ts` |
| MCP Inspector list pagination (reads every page, stops on a repeated cursor) | `/src/renderer/editors/mcp-inspector/mcp-list-pages.ts` |
| Native MCP Inspector page and panels (connection, capability panels, result branches, and teardown) | `/src/renderer/editors/mcp-inspector/McpInspectorView.ts`, `/src/renderer/editors/mcp-inspector/*.ts` |
| Native Mneme editor views (root search and configuration/progress branches) | `/src/renderer/editors/mneme-root/MnemeRootEditorView.ts`, `/src/renderer/editors/mneme-config/` |
| About editor and guide browser (fixed page, split version card/contents layout, in-pane guide rendering, navigation, and update-status branches) | `/src/renderer/editors/about/AboutEditor.ts`, `/src/renderer/editors/about/AboutView.ts`, `/src/renderer/editors/about/AboutGuideBrowserView.ts`, `/src/renderer/editors/about/AboutGuidePageView.ts` |
| Fixed-height framework-free virtualization view | `av-grid`'s `RenderGrid`, exposed by `/src/renderer/uikit/DataGrid/index.ts` |
| Measured-height framework-free virtualization view | `av-grid`'s `MeasuredRowGrid`, exposed by `/src/renderer/uikit/DataGrid/index.ts` |
| av-grid mounting boundary | `/src/renderer/uikit/DataGrid/index.ts`, `/src/renderer/uikit/DataGrid/DataGridView.ts` |
| Virtualized list view (DOM rows, keyed reconciliation, selection/scroll projection, additive `onItemDoubleClick` row events, residual-prop hygiene, and pooled-row host integration) | `/src/renderer/uikit/ListBox/ListBoxView.ts` |
| ListBox plain props model and repaint scope calculation (no component driver) | `/src/renderer/uikit/ListBox/ListBoxModel.ts` |
| ListBox props including caller-owned selection invalidation signal | `/src/renderer/uikit/ListBox/types.ts` |
| Virtualized tree view (DOM rows, keyed reconciliation, controlled or local expansion, opt-in secondary-label and trailing slots, explicit global `repaintSignal`, DnD/keyboard integration, and `RenderGrid` integration) | `/src/renderer/uikit/Tree/TreeView.ts` |
| Dropdown composite views (`Select`, `MultiSelect`, and `Autocomplete`) | `/src/renderer/uikit/Select/SelectView.ts`, `/src/renderer/uikit/MultiSelect/MultiSelectView.ts`, `/src/renderer/uikit/Autocomplete/AutocompleteView.ts` |
| Native input view (controlled field projection, residual DOM attributes, and targeted live event-prop updates) | `/src/renderer/uikit/Input/InputView.ts` |
| Controlled accessible switch primitive (role switch, keyboard activation, checked state, and compact size) | `/src/renderer/uikit/Switch/SwitchView.ts`, `/src/renderer/uikit/Switch/Switch.css` |
| PathInput suggestion field (input model plus suggestion-popover lifecycle; click reopens a closed popover while the field remains focused) | `/src/renderer/uikit/PathInput/PathInputModel.ts`, `/src/renderer/uikit/PathInput/PathInputView.ts` |
| Select and PathInput own-prop contracts, separated from native root attributes | `/src/renderer/uikit/Select/SelectProps.ts`, `/src/renderer/uikit/PathInput/PathInputProps.ts` |
| Popover floating view (required mountable native content factory; root residual props and floating lifecycle) | `/src/renderer/uikit/Popover/PopoverView.ts`, `/src/renderer/uikit/Popover/PopoverModel.ts` |
| Tree keyboard interaction (arrow/Home/End/Page/Enter gestures and the transient multi-selection range anchor; selection itself remains controlled by the consumer) | `/src/renderer/uikit/Tree/TreeKeyboardHandler.ts` |
| Tree trait/native-file drag-and-drop interaction (drag state, nested enter/leave handling, and delayed hover expansion) | `/src/renderer/uikit/Tree/TreeDndModel.ts` |
| Multi-list-box selection and filtering model (controlled selected values, local search/active-row state, and trait-aware source mapping) | `/src/renderer/uikit/MultiListBox/MultiListBoxModel.ts` |
| Nested native drag enter/leave counter (per-target accounting that prevents descendant transitions from flickering a drop target) | `/src/renderer/uikit/shared/drag-enter-counter.ts` |
| Tree expansion state (supports consumer-controlled `expanded` maps and internal state when uncontrolled; `onExpandedChange` receives the full proposed map, while `onExpandChange` reports individual row changes) | `/src/renderer/uikit/Tree/TreeModel.ts`, `/src/renderer/uikit/Tree/tree-expansion-map.ts`, `/src/renderer/uikit/Tree/types.ts` |
| UIKit library            | `/src/renderer/uikit/`                            |
| UIKit authoring rules    | `/src/renderer/uikit/CLAUDE.md`                   |
| Focus-aware list selection contract (Explorer two-state look — blurred gray / focused blue via `:focus-within` + `data-focus-selection`. Keyed off each row's own `[data-selected]`, so a multi-selection paints with no styling change; `[data-active]` stays singular). Each owner keeps a scoped copy so the rules do not depend on cross-file stylesheet order | `/src/renderer/uikit/ListBox/ListItem.css`, `/src/renderer/uikit/Tree/Tree.css` + `TreeItem.css`, `/src/renderer/uikit/SelectableRow/SelectableRow.css`, `/src/renderer/ui/sidebar/FolderItem.css` |
| Selectable-row primitive (Rule-7-clean bespoke-row host for the focus-aware selection; `selected`/`active` props) | `/src/renderer/uikit/SelectableRow/SelectableRowView.ts` |
| Tree multi-selection gestures (opt-in `multiSelect`: Ctrl/Shift+click, Ctrl+A, Shift+Arrow/Home/End/PageUp/Down; the Tree stores NO selection — it derives the current set via `isSelected` per visible row, holds only a transient `anchorValue`, and emits the result through `onSelectionChange` for the consumer to store. Row visuals need nothing extra: N rows carry `[data-selected]`, one carries `[data-active]`) | `/src/renderer/uikit/Tree/TreeModel.ts` |
| Color tokens             | `/src/renderer/theme/color.ts`                    |
| Active theme state shared by React and non-React consumers (`themeState`; `{ id, isDark }`, synchronous `get`/`subscribe` path) | `/src/renderer/theme/theme-state.ts` |
| Theme registry, color resolution, preview and initial token installation | `/src/renderer/theme/themes/index.ts` |
| Theme setting watcher and application service | `/src/renderer/api/theme-service.ts` |
| Quick-switch theme slot settings, assignment, and read-only fallback resolution | `/src/renderer/api/default-themes.ts`, `/src/renderer/api/settings-schema.ts` |
| Shared miniature theme preview and theme-color mapping | `/src/renderer/uikit/ThemePreview/ThemePreviewView.ts`, `/src/renderer/api/theme-preview-colors.ts` |
| Custom-theme catalog reading and validation (shared sync first-paint and async paths) | `/src/renderer/theme/custom-theme-catalog.ts` |
| Custom theme file schema, validation, palette derivation, built-in forking, and contrast reports | `/src/renderer/theme/custom-theme-types.ts`, `/src/renderer/theme/custom-theme.ts`, `/src/renderer/theme/custom-theme-palette.ts`, `/src/renderer/theme/color-math.ts`, `/src/renderer/theme/theme-color-vars.ts` |
| Saved custom theme persistence and change watching (validated theme files, serialized writes, and cross-window reload) | `/src/renderer/api/custom-theme-storage.ts` |
| Script/MCP theme service (`app.themes`: discover, derive, preview, persist, and apply themes) | `/src/renderer/api/themes.ts`, `/src/renderer/api/types/themes.d.ts` |
| Board theme-edit capability and permission-gated bridge (`theme.edit`, `themes` grant, and per-frame preview cleanup) | `/src/renderer/api/theme-edit.ts`, `/src/renderer/editors/board/frame/board-host-events.ts`, `/src/board-shim.ts`, `/src/main/board-trust-service.ts` |
| Board trust permission disclosure copy (human-readable labels for each manifest permission flag) | `/src/renderer/api/boards/board-permission-copy.ts` |
| Trust-dialog agent guidance (permission lines and when an agent may accept a board it is building) | `/src/renderer/scripting/ai-vision/dialogs/trust-board.ts` |
| App design-token CSS variables (`APP_TOKEN_VARS`, numeric scale mapper, idempotent `:root` installation) | `/src/renderer/theme/token-vars.ts` |
| UIKit design token values (spacing, sizing, radius, font size, gaps, and heights) | `/src/renderer/theme/tokens.ts` |
| Static CSS cascade-layer order | `/src/renderer/theme/style-layers.css` |
| Static application-root geometry (absolute/flex `#root` layout, loaded before shell measurement) | `/src/renderer/theme/root.css` |
| Native global-style installer (theme-dependent stylesheet and live theme subscription) | `/src/renderer/theme/global-styles.ts` |
| SVG icon registry and builder contract (`IconName`, required `createElement`, `createIconElement`, visible invalid-name placeholder, and the `IconName \| Node` slot contract) | `/src/renderer/theme/icon-registry.ts`, `/src/renderer/theme/icons.ts`, `/src/renderer/uikit/shared/slots.ts` |
| Builder-backed icon bridge (native SVG/IMG builders, registry resolution, and runtime placeholder handling) | `/src/renderer/components/icons/icon-elements.ts`, `/src/renderer/theme/icons.ts` |
| File/language icon resolver (language, compound-extension, system, board, and default precedence) | `/src/renderer/components/icons/language-icon-resolver.ts`, `/src/renderer/components/icons/icon-elements.ts` |
| App theme cycling (`cycleAppTheme(direction)` — cycle + persist to settings; shared by the host `KeyboardService` shortcut and the `board:cycleTheme` message forwarded out of a board frame, so both paths behave identically) | `/src/renderer/api/cycle-app-theme.ts` |
| Theme definitions        | `/src/renderer/theme/themes/`                     |
| Sidecar process lifecycle (main; shared spawn → stdout-readiness → stop machinery for helper executables — Tor, Mneme, and the clipboard watcher. Owns the parts that are easy to get subtly wrong: in-flight start dedupe (`pending` registered synchronously, so concurrent restarts join one attempt instead of racing two daemons onto the same on-disk state), readiness timeout, the stale-child guard on `close` (a replaced process's late close must not null out its healthy successor), `onUnexpectedExit` for post-readiness deaths only, and stop-and-wait before respawn. Services keep every domain concern and feed `log`/`isReady`/status callbacks) | `/src/main/sidecar-process.ts` |
| Tor service (main; tor.exe lifecycle + restart-based reconnect, per-partition SOCKS5 proxy, exit-IP/geo lookup through the partition's session. **Fails closed**: `armPartition` applies the proxy *before* the daemon exists — awaited from `BrowserEditor.restore()`, the one path every Tor page takes (session restore included) and always ahead of `addPage`, because an unproxied Electron session is DIRECT and the first webview mounts with `src` already set, so the bootstrap window would otherwise leak the opening navigation; `settleStart` re-applies it on failure too, so a daemon that never bootstraps can't leave a page browsing normally; `armTorProxy` is idempotent because `restore()`/`showBrowserPage`/`reconnectTor` each must guarantee it independently. The `SocksPort` line of `torrc` follows the port setting (`tor-torrc.ts`). Arming stays out of `activePartitions` — `isActiveTorPartition` means "live and *bootstrapped*" for `tor-src://`/`checkIp`. Closing a page retires its partition: it stays on the SOCKS port, never direct, and its storage and Electron caches are cleared) | `/src/main/tor-service.ts`, `/src/main/tor-torrc.ts` |
| `tor-src://` scheme policy (main; requires a Tor-shaped host, a live partition and an `http(s)` target; target travels in `?u=` because Chromium canonicalizes standard-scheme paths) | `/src/main/tor-src-protocol.ts`, `/src/main/routed-fetch-protocol.ts` |
| Routed image-src resolver (renderer; `ImageRoute` + `resolveRoutedSrc` rewrite remote `src` → `tor-src://` or `profile-src://` for a Tor or proxied browser page, pass local schemes through, render nothing while a Tor circuit is down. Lives in `link-editor/` to keep the `browser` → `link-editor` import one-way) | `/src/renderer/editors/link-editor/routed-src.ts` |
| Piped image-src resolver (`resolvePipeImageSrc` — an archive-entry `imgSrc` like `deck.pptx!ppt/media/img.png` is unloadable by `<img>`, so it is read through `pipeFromSourcePath` into a blob URL; `http(s)`/`data:`/`blob:`/`file://` **and plain local paths** pass through untouched, since the renderer loads those natively and piping them would force a full in-memory read per visible image. Capped blob-URL cache with oldest-first eviction + `revokeObjectURL`, because tile grids are virtualized and every scroll would otherwise re-read the archive. Runs BEFORE `resolveRoutedSrc` so the resulting `blob:` counts as local and is never proxied) | `/src/renderer/editors/link-editor/pipe-image-src.ts` |
| Routed-page connection info dialog model (Tor: exit IP + location + `check.torproject.org` verdict, Reconnect restarts tor.exe; proxy mode: egress IP + location) | `/src/renderer/api/dialogs/TorInfoDialog.ts` |
| Profile network (main; per-partition proxy for browser profiles and Incognito pages — idempotent apply, `profile-src://` token policy, WebRTC policy for every contents of a routed session (guests and popups), egress check, `session-src` hand-off, and clearing closed Incognito sessions) | `/src/main/browser-network-service.ts`, `/src/ipc/browser-network-ipc.ts`, `/src/main/routed-fetch-protocol.ts` |
| Session proxy primitives shared by Tor and profile networks (one proxy, no `direct://` fallback, close connections; set direct; geo lookup) | `/src/main/session-proxy.ts` |
| TLS client-certificate policy (no certificate for Tor, proxied and in-memory browser sessions; persistent direct sessions keep Electron's selection) | `/src/main/client-certificate-policy.ts` |
| Browser page profile network (renderer; apply before mount, follow settings edits, fail-closed `state.route`, image route for app-drawn resources) | `/src/renderer/editors/browser/BrowserProfileNetworkModel.ts` |
| Native-dialog folder memory (last-used directory per dialog kind — `open`/`save`/`folder` — persisted in `electronStore` under `dialog.lastDir.<kind>`. `resolveDefaultPath` owns the precedence: a caller `defaultPath` **carrying a directory** is an explicit choice and wins (so text Save As opens beside the original and a settings picker opens at the configured value), else the remembered directory, else the weak `location?: CommonFolder` param, else the caller's value as-is — a bare file name in `defaultPath` is only a suggested name and gets placed into whichever directory wins. A remembered directory that no longer exists is ignored. Lives in `main/` rather than inside the dialog handlers because `will-download` demands a synchronous dialog, so `download-service` can't route through them) | `/src/main/dialog-folder-memory.ts` |
| File-search walk (worker thread; the directory walk, picomatch include/exclude matchers, per-file line matching, batching and the matched-line cap. Bundled as its OWN entry to `.vite/build/search-worker.js` and loaded by `search-service` as **source** — the walk is entirely synchronous `fs` I/O, so running it on the main-process event loop froze the window message pump and, worse, made cancellation structurally impossible: the cancel IPC handler could not run until the search it was meant to stop had finished. Two constraints follow from `{ eval: true }` — it must never import `electron`, and the bundle must externalize only node builtins so `picomatch` stays inlined) | `/src/main/search-worker.ts` |
| File-search host (main; one worker per sender `webContents`, relays batches/progress/complete to the renderer. Cancel — from the panel, a changed query, a replacing search, or the window closing via `sender.once("destroyed")` — is `worker.terminate()`, not a flag, because a blocked worker would never read one. `getWorkerSource()` reads the worker bundle beside `main.js` with `fs.readFileSync` and caches it only when `app.isPackaged`: `new Worker(path)` can't be trusted to resolve an entry inside the packaged asar, while `readFileSync` is asar-aware — the same trick `board-protocol-service` uses for the board shim, and the dev-time skip lets a rebuilt worker apply without restarting Electron) | `/src/main/search-service.ts` |
| Application profile parsing and renderer metadata/default-port helpers | `/src/main/application-profile.ts`, `/src/shared/application-profile.ts` |
| Product UI test controller, instance options, browser-profile checks, test-mode console/network logging, exact-fingerprint HTTPS fixture trust, test-instance-only loopback catalog URL, fake media switches plus optional WAV input, and profile-local `%LOCALAPPDATA%` inherited by child processes (only owned Windows test instances redirect it; `--open`/attach retain the real value) | `/src/main/test-mode/`, `/src/main/test-mode/certificates.ts`, `/src/main/test-mode/published-boards-catalog.ts`, `/src/main/test-mode/media-capture.ts`, `/src/main/test-mode/local-app-data.ts` |
| Linux test-app spawn environment (removes Electron's inherited `CHROME_DESKTOP`) | `/src/test-host/launcher.ts` |
| Owned test-window desktop selection and activation-suppression guards (`--desktop`, pre-show placement) | `/src/main/test-mode/desktop-placement.ts`, `/src/main/test-mode/arguments.ts` |
| Windows virtual desktop enumeration, COM placement/current-desktop probe, and koffi adapter | `/src/main/virtual-desktop-manager.ts` |
| Platform session-lock state and live per-window desktop visibility | `/src/main/desktop-awareness.ts`, `/src/main/desktop-awareness-linux.ts` |
| Process-wide unseen-mode throttling and attached browser guest lifecycle | `/src/main/unseen-mode.ts`, `/src/main/browser/PageVisibilityOverride.ts` |
| Product test-suite initializer (`--init` argument handling and starter-suite asset copying) | `/src/main/test-mode/arguments.ts`, `/src/main/test-mode/init-suite.ts`, `/assets/test-suite-template/` |
| Product test host (MCP client, test-window ownership and path scoping, session pages, failure bundles, context and matchers, test selection and retries, file hooks, isolated attempt lifecycle, cleanup, status reports and logs) | `/src/test-host/` |
| Product test-host run orchestration (`RunSession` holds the run's configuration, timeouts, launcher, log, output folder, `--test-setup` module and test window, and is the one place that follows the current MCP client across restarts; `RunPlan` selects and orders files and tests; `runner.ts` drives them) | `/src/test-host/run-session.ts`, `/src/test-host/run-plan.ts`, `/src/test-host/runner.ts` |
| Product test-host scoped phase (what a test attempt and a file hook share: scaled timeout, lifetime, context, page-ownership baseline, `--test-setup`, restart wait and failure capture, source location) | `/src/test-host/scoped-phase.ts` |
| Product test-host run summary (status set, labels, totals, failing check and exit code) | `/src/test-host/run-summary.ts` |
| Product test-host reporters (`json-lines-reporter.ts` owns the stdout event stream, including stream-only fallback events; `human-reporter.ts` owns the console summary) | `/src/test-host/json-lines-reporter.ts`, `/src/test-host/human-reporter.ts` |
| Product test-host attached session (`--attach` runs: saves and restores the app's unseen mode, disposes the created test window or checks the selected window's identity) | `/src/test-host/attached-session.ts` |
| Automation timeout limits (default bridge window, short-wait 28 s and long-wait 595 s ceilings tied to the `call` limit, per-kind default/min/max, poll intervals) | `/src/shared/automation-timeouts.ts`, `/src/shared/ai-vision-call-policy.ts` |
| Test-instance option builders and parser, host configuration encode/decode, reporter names and run options | `/src/ipc/test-host-protocol.ts` |
| Product test-host matcher implementation and safe assertion previews | `/src/test-host/expect.ts` |
| Product test-host shared polling loop (deadline, samples, quiet logging and final wait diagnostics) | `/src/test-host/poll.ts` |
| Product test-host async polling matcher adapter and `Expect` / `PollMatchers` types | `/src/test-host/poll-expect.ts` |
| Test-runner whole-value read limit (unbounded default, with explicit caller caps preserved) | `/src/test-host/model-call-options.ts` |
| Test-window owner (selects/creates the run window, including named windows, scopes app paths, and validates its live identity) | `/src/test-host/test-window.ts` |
| Test-runner attention policy (one decision table for structured `persephone/attention` items and the legacy text fallback; `UnexpectedAttentionError`; stops on environment failures) | `/src/test-host/attention-policy.ts` |
| Structured `call` result `_meta`: key names, wire types and the validated reader `readCallMeta` (`persephone/blocks`, pending, attention, truncated, error, resultType); the runner reads it instead of the prose | `/src/shared/mcp-result-type.ts` |
| Building the `call` `_meta` and merging native with renderer attention (`mergeAttention`, `fillWindowIndex`, `buildCallMeta`) | `/src/main/mcp/tools/call-result-meta.ts` |
| Pure agent-access predicates for browser pages (`agentMayAccessBrowserPage`), shared by the renderer's `agent-access.ts` and the test runner | `/src/shared/browser-agent-access.ts` |
| Per-attempt failure bundle (page screenshots and bounded, redacted page/console/network diagnostics) | `/src/test-host/failure-bundle.ts` |
| One isolated test attempt (context/setup, failure capture, cleanup and source location) | `/src/test-host/test-attempt.ts` |
| Test-file hook export validation and per-attempt hook phases, step attribution, and hook logging | `/src/test-host/file-hooks.ts` |
| Bounded file-hook contexts, setup extensions, failure capture, and pseudo-results | `/src/test-host/file-hook-run.ts` |
| File sequencing, runnable selection, file page ownership, afterAll cleanup, and environment stops | `/src/test-host/test-file-run.ts` |
| Attempt aggregation, expected-failure/flaky classification, and result construction | `/src/test-host/test-result.ts` |
| Matching test stack frames to a source file and formatting displayed paths | `/src/test-host/source-location.ts` |
| UI integration suite wrapper, generated test audio WAV, fixtures, tests, aggregate reports and runner contract (tests requiring owned instances, including board-service tests, declare `launch`; published-sample helper paths are relative to `fixtures/boards-samples/`; browser modules include automation, page models, page tools, popups, profiles, site extensions and Tor; board modules include catalog, published checkout, Excalidraw, REST Client, published document viewers and published apps opened without samples; capability modules cover `proc`, `terminal`, `proxy`, `module-service`, `translate` and `speech`, with provider, terminal and HTTP fixtures under `fixtures/`; test-host call errors restore codes from the agent-message suffix; tests can host and must close loopback servers/proxies) | `/integration-test/run.mjs`, `/integration-test/test-setup.mjs`, `/integration-test/lib/`, `/integration-test/lib/tls/`, `/integration-test/fixtures/http/browser/`, `/integration-test/fixtures/boards-catalog/`, `/integration-test/fixtures/boards-samples/`, `/integration-test/fixtures/boards/audio/`, `/integration-test/fixtures/boards/voice/`, `/integration-test/fixtures/boards/module-service/`, `/integration-test/fixtures/boards/translate/`, `/integration-test/fixtures/boards/speech/`, `/integration-test/fixtures/capabilities/terminal/`, `/integration-test/fixtures/http/translate/`, `/integration-test/tests/browser/`, `/integration-test/tests/boards/`, `/integration-test/tests/capabilities/`, `/integration-test/tests/published-boards/`, `/integration-test/tests/helpers/boards.mjs`, `/integration-test/tests/helpers/published-boards.mjs`, `/integration-test/README.md`, `/doc/standards/integration-tests.md` |
| Agent guide for authoring and diagnosing web-app test files | `/assets/guides/agents/web-app-tests/index.md` |
| Per-profile instance endpoint (Windows named pipe or Linux Unix-domain socket) | `/src/main/pipe-server.ts` |
| One launch dispatcher (pipe messages, second-instance, startup row, `openBoardWindowRequest` and `openNewWindow` IPC entries; `parseLaunchArguments`, `resolveBoardRoot`) | `/src/main/launch-dispatch.ts`, `/src/main/launch-inputs.ts` |
| Launch argument parsing and open-path validation (including local `file://` operand conversion) | `/src/main/utils.ts`, `/src/main/launch-operand.ts` |
| Window creation and persisted bounds (main; BrowserWindow setup and collaboration with per-window controllers; `window-geometry.ts` owns geometry) | `/src/main/open-window.ts`, `/src/main/window-geometry.ts`, `/src/main/window-platform-policy.ts` |
| Voice Typing target ownership and shortcut/session routing (main; per-window shortcut handling including right Ctrl tap detection, and captured-WebContents insertion with clipboard fallback) | `/src/main/voice-typing-controller.ts` |
| Window close / hide / quit arbitration and test-window lifecycle (main; the `eBeforeQuit` round-trip, close-to-tray, persistent normal-window names, and test-window creation, selection, identity, and disposal) | `/src/main/open-windows.ts`, `/src/main/window-names.ts`, `/src/main/mcp/ai-vision/test-window-operations.ts` |
| Board-window and shortcut identity (root hash, stable ICO path, launcher selection for packaged/dev builds, and quoted launch-root normalization) | `/src/main/board-window-identity.ts` |
| System tray service (Show App / Quit menu, tray-click visibility, the single answer to "can the last window hide to the tray"; Windows always available, Linux probes for a StatusNotifier host) | `/src/main/tray-service.ts`, `/src/main/tray-service-windows.ts`, `/src/main/tray-service-linux.ts`, `/src/main/open-windows.ts` |
| MCP HTTP listener policy and lifecycle | `/src/main/mcp-http-server.ts`, `/src/main/mcp/private-session-endpoints.ts` |
| Shared MCP transport-session lifecycle and request helpers | `/src/main/mcp/mcp-session-host.ts` |
| Shared Tor/profile routed-URL parsing and fetch response handling | `/src/main/routed-fetch-protocol.ts` |
| Tor routed-fetch scheme policy | `/src/main/tor-src-protocol.ts` |
| Profile and session routed-fetch policy | `/src/main/browser-network-service.ts`, `/src/main/session-src-protocol.ts` |
| Shared main-process IPC sender authorization (`guardedIpcOn` / `guardedIpcHandle`; validates app partition, live main frame, and owning BrowserWindow) | `/src/main/ipc-sender-guard.ts` |
| Domain IPC contracts (request signatures and event payload maps, composed as `Api` / `EventApi`) | `/src/ipc/contracts/`, `/src/ipc/api-types.ts`, `/src/ipc/event-types.ts` |
| Renderer IPC client (contract-keyed requests, shared pending-request handling, default timeout, and convenience port adapters) | `/src/ipc/renderer/api.ts` |
| Main IPC endpoint binder (guarded endpoint reply/error path and domain contract binding) | `/src/ipc/main/endpoint-registry.ts` |
| Main IPC registrar composition (per-domain handlers and renderer event listeners) | `/src/ipc/main/controller.ts`, `/src/ipc/main/*-handlers.ts`, `/src/ipc/main/renderer-events.ts` |
| Ordered main-process service startup table, required rows and the disposer list | `/src/main/main-services.ts` |
| App-wide display-sleep blocker lifecycle and state broadcast | `/src/main/keep-screen-awake.ts` |
| Main-process lifecycle composition root (setup/ready boundaries, Electron listeners, failed start) | `/src/main/main-setup.ts` |
| Start, quit and disposal state (launch hold, quit cancel, the one disposal run) | `/src/main/app-lifecycle.ts` |
| Window readiness (loading, ready, gone; the one wait for a window, through `openWindows.waitUntilReady`) | `/src/main/window-readiness.ts` |
| Close handshake of one window (`eBeforeQuit`, its answers, the limits after which a window is destroyed) | `/src/main/window-close.ts` |
| Isolated HTML preview origin (per-preview content and storage lifecycle; live root HTML plus folder-confined sibling resources under a preview CSP) | `/src/main/html-preview-protocol.ts` |
| MCP server definition — instructions, guides, tools | `/src/main/mcp/`             |
| Main-process AiVision roots and service descriptors, including read-only path-watch diagnostics, per-process runtime metrics, and the settings-gated main script node | `/src/main/mcp/ai-vision/` |
| Main-script access to the Git board catalog, publish and release services | `/src/main/mcp/ai-vision/main-script.ts`, `/src/main/mcp/ai-vision/main-services.ts` |
| Electron process metrics snapshot (memory, CPU, uptime, and owning window/webview/frame URLs) | `/src/main/mcp/ai-vision/main-process-metrics.ts` |
| MCP tool definitions (the `call` tool — the whole manifest — as data) | `/src/main/mcp/tools/` |
| MCP server factory (manifest assembly and guide-resource registration) | `/src/main/mcp/server-factory.ts` |
| MCP `call` routing and result formatting (renderer forwarding, per-session hint dedupe/reset, timeout/attention handling, script-specific pending results, path prefixing, native image content blocks, and the structured `_meta` of every result) | `/src/main/mcp/tools/call-tools.ts` |
| Main-process JSON persistence (validated load, `notice` message for a kept file, `locked` result, serialized atomic writes, synchronous save path) | `/src/main/json-file-store.ts` |
| Atomic writer and data-file read states for main and renderer (`writeFileAtomic`, `readDataFile`, `keepAside`, `replaceFile`, `moveFileOver`, stale temporaries) | `/src/shared/node/durable-file.ts` |
| "Not read yet" state of a main list that must not be replaced by an empty one | `/src/main/locked-list.ts` |
| Messages about unreadable data files, and cleanup of temporary files at start | `/src/main/data-file-notices.ts`, `/src/main/data-temporaries.ts` |
| Renderer data files: per-path queue, shutdown flush, keep aside and report | `/src/renderer/api/data-files.ts`, `/src/renderer/api/data-file-report.ts` |
| Data file that other windows or programs change too (pending changes, echo guard, debounce, merge); settings file parse and serialize | `/src/renderer/api/watched-data-file.ts`, `/src/renderer/api/settings-file.ts` |
| Main-process electron-store wrapper (lazily creates the per-profile `config.json` store after the active `userData` path is applied) | `/src/main/e-store.ts` |
| Per-window native dialog tracking, attention snapshots, and cancellation through the native dialog helper | `/src/main/native-dialog-tracker.ts` |
| Video/audio player editor view | `/src/renderer/editors/video/VideoView.ts` |
| Video playback view (native media controls; hls.js for HLS; stable media nodes) | `/src/renderer/editors/video/VPlayer.ts` |
| Video streaming server (main-side HTTP range sessions for local, HTTP, and renderer-pipe sources; shares range response handling with faststart and plain-file paths; a session ends with its page or its window document, with no idle timer) | `/src/main/video-stream-server.ts` |
| VLC launcher             | `/src/main/vlc-launcher.ts`                       |
| External executable lookup (Tor, VLC, terminal: configured path validation, default install locations and PATH search, `desktop.executableLookup` backend; detached launch) | `/src/main/external-executable.ts`, `/src/main/external-executable-windows.ts`, `/src/main/external-executable-linux.ts`, `/src/main/tor-executable.ts`; `/src/shared/windows-executable-lookup.ts` owns the Windows PATH-only rule (never the current folder) and the System32 program paths, `/src/main/linux-executable-lookup.ts` the same rule on Linux |
| External executable settings (renderer; setting keys and descriptors for `tor.exe-path`, `vlc-path`, `terminal.command`, `terminal.open-in`) | `/src/renderer/api/external-executable-settings.ts` |
| Terminal launcher (main; owner with request validation, plus Windows console and Linux terminal backends) | `/src/main/terminal-launcher.ts`, `/src/main/terminal-launcher-windows.ts`, `/src/main/terminal-launcher-linux.ts`, `/src/main/terminal-startup-command.ts` |
| Terminal open helper (renderer; chooses the bundled Terminal board or configured external launcher for "Open Terminal here", and supplies the configured terminal to the board bridge) | `/src/renderer/api/terminal.ts`, `/src/renderer/api/terminal-rpc.ts` |
| Guide AiVision node (guide tree, page reads, layout extraction, and text search) | `/src/main/mcp/ai-vision/guides.ts` |
| Main-process board guide mounts (trusted-board discovery and isolated guide roots for MCP) | `/src/main/mcp/ai-vision/board-guide-mounts.ts` |
| Renderer board guide mounts (trusted-board discovery and isolated guide roots for About/F1) | `/src/renderer/guides/board-guide-mounts.ts` |
| Packaged guide corpus and MCP resource aliases | `/assets/guides/`, `/src/main/mcp/manifest.ts` |
| Board security-review guide (trust capabilities, code-review checklist, and safe update cautions) | `/assets/guides/agents/board-review.md` |
| Renderer AiVision event log (one 200-entry ring per renderer window; producer helpers for shape changes, navigation, page activation, dialogs, guide buttons, remote notifications, and error/warning alert events) | `/src/renderer/scripting/ai-vision/event-log.ts` |
| Renderer alert watcher (mount-time subscription that forwards each new error/warning toast into the AiVision event log) | `/src/renderer/scripting/ai-vision/alert-watch.ts` |
| Renderer AiVision `events` namespace (`recent`, `since`, `count`, and bounded cursor-based `wait`) | `/src/renderer/scripting/ai-vision/namespaces/events.ts` |
| Renderer AiVision page-attention state (agent-addressed page tracking, closed-page pruning, and synchronous activation suppression) | `/src/renderer/scripting/ai-vision/page-attention.ts` |
| Renderer MCP call attention (blocking surfaces and inline Log View dialog notices) | `/src/renderer/scripting/ai-vision/attention.ts` |
| Pending `call` results (run ids, result/dialog/time race, expiry, `script.result`) | `/src/renderer/scripting/ai-vision/pending-calls.ts` |
| Renderer AiVision page-activation observer (mount-scoped page-model subscription and `page-activated` producer) | `/src/renderer/scripting/ai-vision/page-activation.ts` |
| Renderer AiVision UI walkthrough (`ui.guide.step` / `end`) and its curated-control provider | `/src/renderer/scripting/ai-vision/namespaces/ui-guide.ts`, `/src/renderer/scripting/ai-vision/namespaces/ui.ts` |
| Agent highlight overlay (the package's dependency-free ring and explanation card; `window.__aiVisionHighlight`; fixed accent palette; visibility-based removal keeps rings from surviving hidden controls; the source remains ASCII-only for injection into contexts without a module graph) | `ai-vision/dom` |
| Highlight API (`app.ui.highlightElement` / `clearHighlights`; lazily installs and caches the package overlay, resetting the loader promise on failure so a retry is possible) | `/src/renderer/api/ui.ts` |
| Renderer MCP `call` RPC handler and request history/log (redacts through the shared sensitive-member classifier) | `/src/renderer/api/mcp/mcp-call-rpc.ts`, `/src/renderer/api/mcp/request-log.ts` |
| Board-host RPC handlers (board calls/themes, per-frame `events.wait` cursors, validated link opening including host-page navigation, board opening, TypeScript project registration) | `/src/renderer/api/boards/board-host-rpc.ts`, `/src/renderer/api/ts-project-registry.ts` |
| Board service settings and environment-variable RPC registration and renderer client | `/src/renderer/api/board-service-settings.ts`, `/src/renderer/api/board-service-vars.ts` |
| Agent Tools call-tree node and typed search/toolset operations | `/src/renderer/scripting/ai-vision/namespaces/tools.ts`, `/src/renderer/api/tools/tool-search.ts`, `/src/renderer/api/tools/toolset-operations.ts` |
| Shared browser-like automation operations (locator resolution settles after pointer movement before clicks; mouse, focus, keyboard, forms, queries, page events, navigation, synthetic input, and screenshot/viewport/network state) | `/src/renderer/automation/locator.ts`, `/src/renderer/automation/mouse.ts`, `/src/renderer/automation/pointer-actions.ts`, `/src/renderer/automation/focus.ts`, `/src/renderer/automation/keyboard.ts`, `/src/renderer/automation/forms.ts`, `/src/renderer/automation/queries.ts`, `/src/renderer/automation/page-events.ts`, `/src/renderer/automation/navigation.ts`, `/src/renderer/automation/synthetic.ts`, `/src/renderer/automation/page-state.ts` |
| Shared in-page snippet library (element description, node identity, hit test) and CDP input session coordinate mapping | `/src/renderer/automation/page-scripts.ts`, `/src/renderer/automation/input-session.ts` |
| Shared selector execution entry and one page-side selector grammar (`resolveCandidates`, including Chromium AX facts for role selectors) and the one target-selection rule (`selectTargets`: `action`, `read`, `first`) | `/src/renderer/automation/selector-execution.ts`, `/src/renderer/automation/page-scripts.ts` |
| Locator grammar validation tokens shared by the host object-locator compiler and the page parser | `/src/shared/locator-grammar.ts` |
| Locator read members and capped bulk capture | `/src/renderer/automation/locator-reads.ts` |
| In-page predicate polling and navigation/context-loss mapping | `/src/renderer/automation/wait-for-function.ts`, `/src/renderer/automation/context-loss.ts` |
| Click event and target-change verification | `/src/renderer/automation/lost-click.ts` |
| The action steps shared by click, check, hover and element screenshots (`actOn`: wait, move, check, act) | `/src/renderer/automation/action-pipeline.ts` |
| Locator and coordinate drag, HTML5 drag-and-drop, app-window native drag guard | `/src/renderer/automation/drag.ts` |
| Key table, modifier bits and the one parser of key texts (`parseKeyChord`) | `/src/renderer/automation/key-chord.ts` |
| Held browser input state (keys per registration; buttons, last point, forced `:hover`, pointer resting in the page per route) and its one release | `/src/renderer/automation/input-route-state.ts` |
| Best-effort browser CSS hover pseudo-state forcing | `/src/renderer/automation/hover-pseudo-state.ts` |
| JSON-safe automation values | `/src/renderer/automation/json-value.ts` |
| Shared browser-like AiVision members (common automation descriptor for browser, board, and app-window hosts) | `/src/renderer/scripting/ai-vision/browser-automation-members.ts` |
| Trusted key dispatch (CDP or Electron route) and the release entry point for held input | `/src/renderer/automation/input.ts` |
| Browser ref resolution and per-host iframe-session stores (a snapshot ref is a `backendDOMNodeId`; `StaticText` refs are coerced to their nearest element, and frame maps are keyed by the host registration key) | `/src/renderer/automation/ref.ts` |
| Page-model marker conversion to ordinary CDP refs | `/src/renderer/editors/browser/page-model-refs.ts` |
| Site-extension page-model helpers and temporary element-ref registry | `/src/site-extension-helpers.ts` |
| Shared page-side visibility and native input-value primitives | `/src/shared/automation-page-primitives.ts` |
| CDP session wrapper      | `/src/renderer/automation/CdpSession.ts`           |
| Accessibility snapshot   | `/src/renderer/automation/snapshot.ts`              |
| App-window automation target (`IAutomationTarget` plus app-window operations; `APP_WINDOW_CDP_KEY` routes to the calling window's own webContents in `cdp-service`; snapshot includes the active page while hidden page content is excluded by the AX tree) | `/src/renderer/automation/AppTargetModel.ts` |
| Shared virtual board editor ID construction and parsing | `/src/shared/board/board-editor-id.ts` |
| Rust launcher            | `/launcher/src/main.rs`                           |
| Rust screen snip, clipboard, and Windows SSO helper (Linux interactive Screenshot portal capture; Windows GDI snip and `clipboard-read`/`clipboard-write`/`clipboard-watch`/`sso-cookies` subcommands; CF_HDROP interop, JSON-lines watcher protocol, and proof-of-possession cookie retrieval) | `/snip-tool/src/main.rs`, `/snip-tool/src/screenshot_linux.rs`, `/snip-tool/src/clipboard.rs`, `/snip-tool/src/clipboard_watch.rs`, `/snip-tool/src/sso_cookies.rs` |
| Screen snip service (main; spawns the platform-named helper, returns PNG data URL; optionally hides windows for the capture) | `/src/main/snip-service.ts`, `/src/shared/platform.ts` |
| Window recording file service (main; owner-checked sessions, serialized chunk writes, one-shot media permission grant, finalization, and seven-day cleanup) | `/src/main/recording-service.ts`, `/src/main/media-grants.ts` |
| Clipboard history service (main; platform capture backend and serialized operations; unavailable on Linux) | `/src/main/clipboard-service.ts`, `/src/main/clipboard-watch-ping.ts`, `/src/main/clipboard-history-store.ts`, `/src/shared/platform-features.ts` |
| File-clipboard service (main; Windows CF_HDROP via snip and Linux `text/uri-list` plus GNOME cut convention) | `/src/main/clip-service.ts`, `/src/main/clip-service-linux.ts`, `/src/main/clip-service-windows.ts` |
| Native file drag-out backend (Linux Electron `startDrag`) | `/src/main/os-drag-service.ts`, `/src/main/os-drag-service-linux.ts` |
| Shared notification-click observation and browser/board focus restoration | `/src/shared/notification-click-observer.ts`, `/src/preload-webview/notification-click.ts`, `/src/renderer/editors/browser/browser-notification-focus.ts`, `/src/renderer/editors/board/frame/board-notification-focus.ts` |
| Linux desktop executable lookup and optional external-tool discovery | `/src/main/linux-executable-lookup.ts` |
| Native OS file drag-out service (main; platform dispatch to Linux `startDrag` and Windows CF_HDROP, with shell icon lookup on Windows) | `/src/main/os-drag-service.ts`, `/src/main/os-drag-service-linux.ts` |
| Provider-backed tree view model (the Explorer, Archive, Mneme, Script-library and link-category trees; controlled expansion, debounced search projections, provider watch refresh, selection and actions) | `/src/renderer/components/tree-provider/TreeProviderViewModel.ts`, `/src/renderer/components/tree-provider/provider-tree-watch-controller.ts` |
| Provider tree data store (root builds and optional provider-supplied root icon hints, expansion-triggered child listing, generation guards, and serialized watch-batch refresh) | `/src/renderer/components/tree-provider/provider-tree-store.ts`, `/src/renderer/components/tree-provider/provider-tree-node.ts`, `/src/renderer/components/tree-provider/provider-tree-folder-watches.ts` |
| Provider tree expansion and search projection (saved expanded paths, normal/deep-search expansion, visible hrefs, and filtered tree construction) | `/src/renderer/components/tree-provider/provider-tree-expansion.ts`, `/src/renderer/components/tree-provider/tree-search-filter.ts` |
| Native provider-tree and folder-content views (their prop/model contracts are exported through the live model modules; provider trees push hover changes directly, replace the selection predicate when its set changes, adapt optional secondary row content with per-href reusable-node caching, and retain the bounded editor-rendering island in CategoryView) | `/src/renderer/components/tree-provider/TreeProviderView.ts`, `/src/renderer/components/tree-provider/TreeProviderViewModel.ts`, `/src/renderer/components/tree-provider/CategoryView.ts`, `/src/renderer/components/tree-provider/CategoryViewModel.ts` |
| File-search native view (progress bindings, first-changed-row invalidation, and `RenderGrid` cell renderer) | `/src/renderer/components/file-search/FileSearchView.ts` |
| Provider-tree plural selection (`state.selectedValues` — flat visible order, last entry is the primary row; fed by the Tree's `onSelectionChange` when the consumer opts into `multiSelect`. `operationItems`/`operationNodes` prune any selected item living inside a selected folder before EVERY plural action — a folder-level action already covers its descendants; `pruneSelectionToVisible` drops selections hidden by a collapse, wired to `onExpandChange(false)` + the `collapseAll` ref path but deliberately NOT to `buildTree`, where it would race `adoptSelection`/`revealItem`. `dragItemsFor(node)` decides what a drag carries — the whole selection when the row is in it, else that row alone — and feeds both the native OS drag-out and the in-process trait payload. The set-shaped work itself is not tree-specific and lives in the two shared modules below; this model supplies the nodes and re-lists afterwards) | `/src/renderer/components/tree-provider/TreeProviderViewModel.ts` |
| Shared plural tree-provider actions (`pruneNestedItems` drops items already covered by a selected folder; `buildMultiItemMenuItems` builds the plural clipboard/delete menu) | `/src/renderer/components/tree-provider/plural-actions.ts` |
| Shared tree-provider drop actions (`moveItemsInto` / `importFilesInto` / `dropOsFilesInto`, all taking a `DropTarget` of `{ path, title }` rather than a tree node — which is what lets the Explorer tree and the folder page share them. `moveItemsInto`'s branch order is load-bearing: `provider.moveToCategory` first, then a batched same-source file move onto `copyPathsInto`, then a single-item `provider.rename` for providers like Mneme) | `/src/renderer/components/tree-provider/tree-drop-actions.ts` |
| Folder-content view model (the page a folder opens into; list/tile rendering state, search, and — where the provider allows it — Ctrl/Shift multi-selection, plural menus, Ctrl+A/Delete/Escape, drops, and native OS drag-out. Its selection is `state.selectedHrefs`, deliberately transient and NOT persisted: a folder page re-lists from scratch each time it opens, while `props.selectedHref` stays the singular "primary" item the Explorer tree shares. `DropTargetTracker` owns nested drag-enter counts and one pending hover callback so child-element leave events do not flicker the whitespace highlight. See [secondary-views.md](secondary-views.md) §12) | `/src/renderer/components/tree-provider/CategoryViewModel.ts` |
| Folder-content view (provider-backed folder state/actions plus an editor-supplied item renderer; props and model in `CategoryViewModel.ts`, native shell, and toolbar projection in `CategoryView.ts`) | `/src/renderer/components/tree-provider/CategoryViewModel.ts`, `/src/renderer/components/tree-provider/CategoryView.ts` |
| Shared tree-provider item actions (create file/folder, rename, and OS-clipboard paste with caller-provided refresh) | `/src/renderer/components/tree-provider/item-crud-actions.ts` |
| Delete questions and flow of tree-provider views (`deleteItemAction`, `deleteItemsBatch`; trees with a trash capability move to the Recycle Bin / Trash and ask separately before a permanent delete) | `/src/renderer/components/tree-provider/delete-actions.ts` |
| Shared tree-provider item/background menus (single-item operations, writable-provider gates, and terminal/open actions) | `/src/renderer/components/tree-provider/item-menus.ts` |
| Shared provider-item controller (CRUD context, item/background and plural menus, drag items, OS drag-out, Delete/F2/clipboard keys, and batch delete for tree and folder views) | `/src/renderer/components/tree-provider/provider-item-controller.ts` |
| Tree-provider trait-drop dispatcher (`resolveTraitDrop` picks same-source move, link import or file import while applying self/descendant guards; `executeTraitDropAction` is the one executor, reached through `ProviderItemController.canDrop` / `drop` by both the tree and the folder page) | `/src/renderer/components/tree-provider/drop-dispatch.ts` |
| Tree-provider href helpers (`hrefKey` and `treeItemKey(provider, href)` give item identity under the provider's path semantics; selection equality and normalized self/descendant-drop comparisons) | `/src/renderer/components/tree-provider/href-utils.ts` |
| Tree-provider watch batch contract and capability predicates (`isWatchable`, `isIncremental`, `watchTreeFolder` for per-folder subscriptions, and `treeActionPolicy(provider)`, the one answer to which clipboard, drop, delete and create actions a tree allows, including `canDeleteItem`; computed per call, never cached; `TreeLinkCapability` / `isLinkCategory` for link trees) | `/src/renderer/content/tree-providers/tree-provider-capabilities.ts` |
| Tree drop overwrite confirmation (`confirmOverwriteClashes` asks once about name clashes before a drop, paste or copy, and stops when the target cannot be listed; `itemsToBring` leaves out items already in the target) | `/src/renderer/components/tree-provider/tree-drop-actions.ts` |
| New name in a tree folder (`resolveNewChild`: the one rule for New File, New Folder and Rename, valid and not taken; a case-only rename is not a clash) | `/src/renderer/components/tree-provider/tree-provider-path.ts` |
| Parent row and local name rules (`parentRowFor` / `isParentRowOf`: the folder page's `..` row, never listed by a provider; it can be opened and dropped on, never selected or acted on; `assertLocalEntryName`: names the local file system accepts) | `/src/renderer/content/tree-providers/parent-row.ts`, `/src/renderer/content/tree-providers/local-entry-name.ts` |
| File tree provider (filesystem listing, shared root/child folder presentation, click-time folder-editor resolution, and watch classification) | `/src/renderer/content/tree-providers/FileTreeProvider.ts` |
| Compacted tree builder shared by the boards and tools trees (path roots to folder and labeled-leaf nodes) | `/src/renderer/components/roots-tree-build.ts` |
| UIKit nested drag-target and hover tracker (enter/leave counts plus a cancellable pending hover callback) | `/src/renderer/uikit/shared/drop-target-tracker.ts` |
| Explorer tree OS-clipboard actions (Cut/Copy/Paste ⇄ Windows Explorer — context menu + Ctrl+C/X/V; file provider only; recursive copy/move via `api/copy-files.ts`. `copyPathsToOsClipboard(paths, cut)` is the real entry point — N paths in one CF_HDROP write — with `copyPathToOsClipboard` a single-path shim over it) | `/src/renderer/components/tree-provider/os-clipboard.ts` |
| Open-with-default-app helper (`shell.openPath` over `Endpoint.openPath`; used by the tree and Recent Files "Open with" submenu's **Default App** leaf and the Explorer panel's file double-click. `shell.openPath` reports failure by RESOLVING with an error string rather than throwing, so this reports it as a toast — the older `showFolder`/`showItemInFolder` endpoints discard it, which is why a separate endpoint exists. See [context-menu.md](context-menu.md) for the files-only rule) | `/src/renderer/content/open-with-default-app.ts` |
| Local-file Persephone open helper (determines whether an extension resolves to a built-in editor, installed board, or Monaco language; reveals an already-open page or opens the file through the raw-link pipeline) | `/src/renderer/content/open-in-persephone.ts` |
| File "Open with" candidate list and action (pre-open built-in and board choices; revalidates on selection, switches an already-open page in place, or opens a fresh page with the explicit editor target) | `/src/renderer/editors/base/editor-switch-options.ts`, `/src/renderer/ui/link-menus/open-with-editor.ts` |
| Sidebar-focus guard (`isFocusInSidebar` — navigation from a sidebar panel doesn't steal editor focus; page activation still autofocuses) | `/src/renderer/core/utils/focus-utils.ts` |
| Mneme service (Rust)     | `/mneme/` (knowledge-base service; see `/mneme/README.md`) |
| Mneme shared MCP connection (single auto-reconnecting client; refcounted subscriptions → per-document watchers) | `/src/renderer/api/mneme-connection.ts` |
| Mneme status prober + reactive status (drives sidecar launch + indicators; auto-opens the config editor once per session when active but unprovisioned) | `/src/renderer/api/mneme-status.ts` |
| Typed Mneme MCP client and shared tool result types (tool names, timeouts, parsing, progress parsing, and index inventory) | `/src/renderer/api/mneme-client.ts`, `/src/renderer/api/mneme-types.ts` |
| Mneme content provider (read/write/edit a document, live-refresh) | `/src/renderer/content/providers/MnemeProvider.ts` |
| Mneme tree provider (browse a root like a filesystem; create/rename/delete; drag-drop import) | `/src/renderer/content/tree-providers/MnemeTreeProvider.ts` |
| Mneme link traits (`MnemeLink`: `LINK` + `FILE_LINK`) | `/src/renderer/content/tree-providers/mnemeLinkTraits.ts` |
| `mneme-folder://` link format (encode/decode a root) | `/src/renderer/content/mneme-folder-link.ts` |
| Payload codec of `scheme://base64(JSON)` links (keeps saved Latin-1 bytes; `v1.` UTF-8 above U+00FF) | `/src/renderer/content/link-payload.ts` |
| Folder-editor link routing (UTF-8-safe `folder-editor://` payloads for board editor ids plus mapping of built-in folder editors to their existing category, Git Tree, or Mneme schemes) | `/src/renderer/content/folder-editor-link.ts` |
| `mneme://` document scheme — canonical href ⇄ MCP address (`toMnemeHref`/`toMnemeAddress`) | `/src/renderer/content/mneme-link.ts` |
| Mneme config & monitoring editor (roots, include/ignore, reindex + progress, model, log) | `/src/renderer/editors/mneme-config/MnemeConfigEditorModel.ts` |
| Mneme root/search editor (+ Explorer-like tree sidebar; Pattern B per-folder singleton) | `/src/renderer/editors/mneme-root/MnemeRootEditorModel.ts` |
| VMP signing (build hook) | `/scripts/vmp-sign.mjs`                           |
| "Does a dev server use this build folder now?", asked by `dev.mjs`, `build-prod.mjs` and the UI test wrapper | `/scripts/lib/dev-build-guard.mjs` |
| Packaged Electron fuses (disable RunAsNode, Node environment/inspector overrides; enable cookie encryption and asar integrity) | `/electron-builder.yml` |
| Git working-copy reads (main; status, refs, ahead/behind, identity, repository detection, and history; NUL-based parsers, none throws; every command goes through `runWorkingCopy`) | `/src/main/git/working-copy-status.ts`, `/src/main/git/working-copy-log.ts` |
| Git working-copy changes (stage, unstage, discard, commit, switch, create branch, fetch, push, pull; none throws; every command goes through `runWorkingCopy`, path lists through `withPaths`) | `/src/main/git/working-copy-mutations.ts` |
| What "Reset" may destroy (the check before discard: unselected files under a folder that stands at a file, links and junctions, unmerged paths) | `/src/main/git/working-copy-discard-guard.ts` |
| Git binary selection and simple-git factories (system/bundled detection, version floor compared with `compareVersions`, bundled environment, working-copy and catalog roles; catalog fetch can disable lazy object fetch) | `/src/main/git-binary.ts` |
| Main-process Git plumbing, independent of boards (`runGit`/`runGitInDirectory`/`runGitCatFileBinary` over a `GitTarget` with deadlines and `gitErrorOutput`; NUL-list, tree-entry and batch-check parsers; temp-index `withTempIndex`; `pushRefspecs` with atomic/`didLand`, `classifyPushRejection`, `retryOnceWhenMoved`; never imports `board-catalog/` or `shared/board/`) | `/src/main/git/git-runner.ts`, `/src/main/git/git-output.ts`, `/src/main/git/git-temp-index.ts`, `/src/main/git/git-push.ts` |
| Working-copy Git runner (`runWorkingCopy`: only exit 0 is success, deadline for network commands only; `acceptExit` for a normal "no"; `withPaths` builds every path list) | `/src/main/git/git-runner.ts` |
| Git object-id check (`isGitObjectId`) | `/src/shared/git-object-id.ts` |
| Main-process shared Git catalog snapshot engine and manifest batching (policy-injected source keys, branches, kind descriptors and manifest limits; detects remotes without refs, treats a missing catalog file as empty; per-source blob-less clone, safe tag fetch, tree lookup and strict-UTF-8 batched blobs) | `/src/main/catalog/catalog-repository.ts`, `/src/main/catalog/catalog-manifest-batch.ts` |
| Toolset and site-extension checkout (per-item index, verified install, switch and rollback) | `/src/main/catalog/catalog-checkout.ts`, `/src/main/catalog/catalog-index-store.ts`, `/src/main/catalog/toolset-checkout-policy.ts` |
| `CatalogInstallStore`: the one install record per kind and id (`installedToolsets.json`, `installedSiteExtensions.json`) | `/src/main/catalog/catalog-install-store.ts`, `/src/shared/catalog/catalog-install.ts` |
| `CatalogInstallService`: install, update, revert, uninstall and detach transactions; follows a moved extensions folder and drops records of deleted folders | `/src/main/catalog/catalog-install-service.ts`, `/src/main/catalog/catalog-install-kinds.ts` |
| Folder of a recorded catalog item (`locate`) and the check that it is safe to write or delete (`assertSafeItemRoot`) | `/src/main/catalog/catalog-item-root.ts` |
| Main-process kind-neutral catalog publish and release services (file review, source branch push, namespaced release tags, conflict checks, remote update and pull-request support) | `/src/main/catalog/catalog-publish.ts`, `/src/main/catalog/catalog-publish-review.ts`, `/src/main/catalog/catalog-publish-kind-service.ts`, `/src/main/catalog/catalog-publish-kinds.ts`, `/src/main/catalog/catalog-release.ts`, `/src/main/catalog/catalog-remote-update.ts`, `/src/main/catalog/host-pull-request.ts` |
| Catalog publish request and path rules, shared owner of the default exclusions and the never-published secret paths (`isSecretPath`) | `/src/shared/catalog/catalog-publish.ts` |
| Main-process on-demand catalog loading (per-kind manifest reads and batched release summaries; no scheduled fetch) | `/src/main/catalog/on-demand-catalog-repository.ts`, `/src/main/catalog/on-demand-catalog-service.ts` |
| Main-process Git board catalog adapter and refresh service (board catalog shape and release validation, board branch refs, versioned source registry with order/name/enabled state and v1 migration, persisted results and source lifecycle) | `/src/main/board-catalog/catalog-service.ts`, `/src/main/board-catalog/source-registry.ts`, `/src/main/board-catalog/catalog-repository.ts`, `/src/main/board-catalog/refresh-flow.ts`, `/src/main/board-catalog/result-store.ts` |
| Test-owned global Git config routing for local catalog fixtures (used by catalog and working-copy Git in the explicit test profile) | `/src/main/test-mode/git-config.ts`, `/src/main/git-binary.ts`, `/integration-test/run.mjs` |
| Main-process mapped board checkout engine (per-root Git index and installed pin; install, switch with rollback, local-change status/discard, ZIP adoption and list queries) | `/src/main/board-catalog/board-checkout.ts` |
| Main-process private board index store (index location and pin resolution, catalog/board Git targets, omission marking, index refresh and install with backup/restore and pin move) | `/src/main/board-catalog/board-index-store.ts` |
| Main-process board location (validated catalog board location from a request) | `/src/main/board-catalog/board-location.ts` |
| Main-process board tree builder (folder tree, replacement commit, snapshot, catalog reads at a tip) | `/src/main/board-catalog/board-tree-builder.ts` |
| Main-process board remote update (push with retry marker, remote tag/branch checks, refresh-and-link with per-flow link errors) | `/src/main/board-catalog/board-remote-update.ts` |
| Main-process mapped board publish flow (file review and the publish IPC methods; construction and push live in the tree builder and remote update) | `/src/main/board-catalog/board-publish.ts`, `/src/main/board-catalog/board-publish-review.ts` |
| Main-process Git board Push/Release engine (release IPC methods over the tree builder and remote update, atomic branch/tag push and tag-only release) and GitHub pull-request adapter | `/src/main/board-catalog/board-release.ts`, `/src/main/catalog/host-pull-request.ts`, `/src/main/board-catalog/board-branch-ref.ts` |
| Main-process Git catalog refresh scheduler and operation serialization | `/src/main/board-catalog/catalog-scheduler.ts`, `/src/main/board-catalog/catalog-operation-queue.ts` |
| Fetch, SHA-256 verify, and extract the pinned dugite-native Git bundle into the local cache | `/scripts/fetch-git.mjs` |
| Git Integration settings section (binary preference and active Git status) | `/src/renderer/editors/settings/sections/GitIntegrationSection.ts` |
| Catalog Settings section (entry point to the Tools & Editors Repositories tab) | `/src/renderer/editors/settings/sections/CatalogsSection.ts` |
| Catalog source management (add with trust confirmation, remove with installed-board handling, enable/disable, move, refresh) | `/src/renderer/api/boards/board-catalog-sources.ts` |
| Git IPC types            | `/src/ipc/git-ipc.ts`                             |
| Clipboard IPC types and renderer event payloads (`ClipboardHistoryItem.dropEffect` for file lists) | `/src/ipc/clipboard-ipc.ts` |
| Board trust URL-claim and Git catalog/checkout/publish IPC contracts and endpoints | `/src/ipc/contracts/boards.ts`, `/src/ipc/renderer/api.ts`, `/src/ipc/main/board-handlers.ts`, `/src/ipc/main/endpoint-registry.ts` |
| Git renderer API         | `/src/renderer/api/git.ts`                        |
| Native Git Tree view | `/src/renderer/components/git-tree/GitTreeView.ts` |
| Git Tree layout preferences (full-mode column order/widths and bottom-panel height) | `/src/renderer/editors/git-tree/git-tree-preferences.ts` |
| Git Tree native view       | `/src/renderer/components/git-tree/GitTreeView.ts` |
| Git ref palette bridge   | `/src/renderer/components/git-tree/git-ref-color.ts` |
| Base of the three Git models: read gate, overtaken answers, error state, busy flags | `/src/renderer/components/git-tree/GitRepoModel.ts` |
| Paths touched by stage / unstage / reset, and which resets delete a file | `/src/renderer/components/git-tree/git-change-paths.ts` |
| Git read error line (one per Git surface) | `/src/renderer/components/git-tree/git-read-error-line.ts` |
| Git Tree model (load/paginate) | `/src/renderer/components/git-tree/GitTreeModel.ts` |
| Git changes (status) model + stage/unstage/reset/commit (+ branch, identity) | `/src/renderer/components/git-tree/GitChangesModel.ts` |
| Git refs (branches/remotes/tags) model + fetch / push / pull / ahead-behind | `/src/renderer/components/git-tree/GitBranchesModel.ts` |
| Refs-tree builder (Branches/Remotes/Tags nodes, `/`-folding, historical/alpha order) | `/src/renderer/components/git-tree/git-refs-tree.ts` |
| Git history date formatter (shared) | `/src/renderer/components/git-tree/git-date.ts` |
| Git diff L/R side-select cell renderer and owner (`GitTreeView`) | `/src/renderer/components/git-tree/side-select-cell.ts`, `/src/renderer/components/git-tree/GitTreeView.ts` |
| Swimlane lane layout     | `/src/renderer/components/git-tree/swimlane-layout.ts` |
| Git Tree editor          | `/src/renderer/editors/git-tree/GitTreeEditorModel.ts` |
| Git Tree editor view (toolbar + grid + bottom panel) | `/src/renderer/editors/git-tree/GitTreeEditorView.ts` |
| Git "Git" panel — merged secondary view (container: "Git (N)" header, Refresh + "x" close + "Show Git Tree" zone, Changes/Branches/Tags SegmentedControl + body-toolbar AZ toggle for refs segments; persists `gitPanelTab`) | `/src/renderer/editors/git-tree/GitPanelSecondaryView.ts` |
| Git "Changes" segment body (stage/unstage/reset + Commit button — buttons, double-click, context menu; header-less) | `/src/renderer/editors/git-tree/GitChangesView.ts` |
| Git "Branches"/"Tags" segment body (`show="branches"` → Branches + Remotes refs tree; `show="tags"` → flat tags; head-green active branch, AZ/historical order, click-to-reveal, Switch context menu; header-less) | `/src/renderer/editors/git-tree/GitRefsView.ts` |
| Commit dialog model (message + author Name/Email + branch; "Commit" / "Commit & Push" actions; `showCommitDialog`) | `/src/renderer/api/dialogs/CommitDialog.ts` |
| Git Tree "Commit" bottom panel (commit metadata + message) | `/src/renderer/editors/git-tree/CommitInfoPanel.ts` |
| Git Tree "Diff" bottom panel (changed-file list + inline Monaco diff) | `/src/renderer/editors/git-tree/CommitDiffPanel.ts` |
| File Diff editor (single shared `fileTree` model) | `/src/renderer/editors/file-diff/FileDiffEditor.ts` |
| Git Diff "File History" panel | `/src/renderer/editors/file-diff/GitDiffRevisionsSecondaryView.ts` |
| Flat file list (icons + single-click; stable selection predicate replacement when the selected path changes; core model/types plus native view) | `/src/renderer/components/file-list/FileList.ts`, `/src/renderer/components/file-list/FileListView.ts` |
| DataGrid-based file list (range select + sorting + range-copy; core types plus native view) | `/src/renderer/components/file-grid/FileGrid.ts`, `/src/renderer/components/file-grid/FileGridView.ts` |
| Process execution (`app.proc.execute` — renderer client; supplies the `ipcRenderer` transport plus the compile-time drift guard against the script-facing types) | `/src/renderer/api/proc.ts` |
| Process execution (script-facing types `IProc`/`IExecuteHandle`) | `/src/renderer/api/types/proc.d.ts` |
| `execute()` handle state machine (`createExecuteHandle`, `RunnerError`) — one implementation for both clients, which pass only an `ExecuteTransport` (`send` + `subscribe`), so the renderer IPC path and the board `MessagePort` path cannot drift. Lives in `shared/` and stays dependency-free because the board shim bundles it into a browser IIFE | `/src/shared/execute-handle.ts` |
| Command runner wire types + IPC channels (`RunnerChannel`, the `IExecuteHandle` contract, and the inbound/outbound message unions) | `/src/ipc/runner-channels.ts` |
| Command runner (main-process spawn service; whole-tree kill; jobId registry; shared `JobProcess` contract for child and utility processes; jobs carry an optional caller `name` + `getJobsBySinkIds` query for board job re-association; `startJobTo` handles spawned commands and `startNodeJobTo` runs board Node scripts in a utility process) | `/src/main/command-runner.ts` |
| Windows env backfill (`reconstructWindowsEnv` — restores missing standard folder/system vars at startup so spawned children get a full env even when launched from a degraded shell; win32-only, backfill-only; called first in `setupMainProcess()`) | `/src/main/windows-env.ts` |
| Renderer board registry (MainSnapshotMirror of main-published trusted and enabled bundled entries, keyed by exact BoardRoot.key; synchronous permission, grant, compatibility, and file-access lookups) | `/src/renderer/api/boards/board-registry.ts` |
| Board lifecycle + catalog API (`app.boards` - create/open/register/rename, `openBoard` reuses this window's existing board tab, trusted-board shortcut creation and standalone-window opening, plus published-catalog operations; registration is the user-consent path) | `/src/renderer/api/boards.ts` |
| Board removal and rename orchestration (release pages before stopping the service; then disk/trust/install updates and display-text invalidation) | `/src/renderer/api/boards/board-lifecycle.ts` |
| Board trust request flow (short-circuits bundled and already-trusted roots; preflights normalized permission and service-use grant changes, supplies manifest disclosure, checks namespace collisions, and writes trust only after user acceptance) | `/src/renderer/api/boards/request-board-trust.ts` |
| Shared board shortcut creation core and UI notification wrapper | `/src/renderer/editors/board/board-shortcut.ts` |
| Board lifecycle script types (`IBoards`) | `/src/renderer/api/types/boards.d.ts` |
| Single-instance board declaration and typed source-context delivery contract | `/src/shared/board/board-manifest-schema.ts`, `/src/renderer/api/boards/board-page-router.ts`, `/src/renderer/editors/base/EditorModel.ts` |
| Board manifest file I/O (board identity detection, parse through shared schema, creation and update; keep a template's author when no default author is configured) | `/src/renderer/api/boards/board-manifest-io.ts` |
| Board language-pack loading and validation (active/base/default fallback, placeholder checks against the default pack, `en-XA` pseudo-text, and registration-time locale/table context) | `/src/renderer/api/boards/board-i18n.ts` |
| Local board manifest display-text cache (`manifest.*` translations loaded from board packs, with refresh/invalidation events and English fallback) | `/src/renderer/api/boards/board-display-text.ts` |
| Shell board identity service (shared display-name warming, English manifest-name snapshots, glyph creation, and text/icon change notifications) | `/src/renderer/editors/board/board-identity.ts` |
| Board-window identity owner (document title and existing window identity IPC lifecycle) | `/src/renderer/editors/board/board-window-identity.ts` |
| Board environment-variables store (session-singleton over the settings-configured `.env.json`; tolerant runtime reads share the format parser with the strict editor validator; reuses `shell.encryption`/`ui.password`/`TextFileModel.decrypt` for optional password encryption — no new crypto) | `/src/renderer/api/board-vars/BoardEnvStore.ts` |
| Board environment-variable file format, shared parser, and strict editor-shape validator | `/src/renderer/api/board-vars/types.ts` |
| Board vars namespace resolution (`resolveBoardNamespace` uses shared `boardIdentity`: manifest `author/name`, then `bundled:<id>` for bundled boards, then the local root path; `findNamespaceCollision`/`confirmNamespaceNotColliding` — advisory at registration) | `/src/renderer/api/boards/board-namespace.ts`, `/src/shared/board/board-stable-identity.ts` |
| Board vars bridge orchestration (routes page and service `persephone.var.*` requests against the caller's namespace; serializes store prompts and returns coded decline/unavailable errors) | `/src/renderer/api/board-vars/board-vars-bridge.ts`, `/src/renderer/editors/board/frame/settings-and-vars-bridge.ts` |
| Agent-facing admin API (`app.boardVars` — unrestricted-namespace `get`/`set`/`list`/`listNamespaces`/`namespaceFor`/`show`; unlike the board-side bridge, not limited to the calling board's own namespace since `script.execute` already carries full app trust) | `/src/renderer/api/board-vars/admin-api.ts` |
| Board vars script types (`IBoardVars`) | `/src/renderer/api/types/board-vars.d.ts` |
| "Create environment variables storage" dialog model (first-use prompt; default path = data folder, editable) | `/src/renderer/api/dialogs/CreateBoardVarsStorageDialog.ts` |
| Namespace collision dialog model (non-blocking advisory at board registration; Register-anyway / Cancel) | `/src/renderer/api/dialogs/NamespaceCollisionDialog.ts` |
| `*.env.json` built-in editor (namespace list + profile tabs + a DataGrid name/value editor per profile; target of `persephone.var.show()` / `app.boardVars.show(namespace)`) | `/src/renderer/editors/env-vars/EnvVarsEditor.ts` |
| Board snapshot broadcast and typed wire contract | `/src/main/board-snapshot-broadcaster.ts`, `/src/ipc/board-snapshot-channels.ts` |
| Custom-editor registry (reactive file/folder map over trusted or bundled boards; `refresh()` collects provider, scheme, capability, settings, and browser-URL-mask issues before a generation guard, then synchronously rebuilds board claims and reports newly appearing issues; Board Info receives one row per current issue; dynamic board IDs use the shared board ID helper; `resolveEditorIdForFile` and `resolveEditorIdForFolder` merge built-in + board candidates; disabled bundled boards are removed from masks, providers, schemes, and capabilities; folder switch candidates preserve built-ins-first order) | `/src/renderer/api/boards/custom-editor-registry.ts`, `/src/shared/board/board-editor-id.ts` |
| Board navigation-return service (nonce-scoped `.invalid` return URLs for native and board frames; query/hash decoding; active claims delivered to the owning page/frame; retired claims consume late returns and restore the browser navigation when possible) | `/src/renderer/api/board-navigation-return.ts` |
| `persephone-board://` link scheme (encode/decode; dispatched by the registered-scheme adapter to `target: "board-view"`) | `/src/renderer/content/persephone-board-link.ts` |
| Board editor model (single-board lifecycle, trust projection, page state and composition of frame/model collaborators; file/folder sources keep installed `boardRoot` separate from `filePath`/`folderPath`; folder boards expose `getFolderPath()` and use stable `board-view` persistence; busy keep-alive and file materialization) | `/src/renderer/editors/board/BoardEditorModel.ts` |
| Board frame registry (per-tab frames, loaded tabs, active tab id, frame-load waiters, and declared-secondary-view lookup) | `/src/renderer/editors/board/model/BoardFrameRegistry.ts`, `/src/renderer/editors/board/BoardTargetModel.ts` |
| Board frame session (one iframe's generation, host registration, port handshake, current-frame checks, and reason-specific retirement) | `/src/renderer/editors/board/frame/BoardFrameSession.ts`, `/src/renderer/editors/board/frame/board-frame-retire-messages.ts` |
| Board frame request/reply endpoint (shared pending-request correlation, generation checks, typed handlers, event dispatch) | `/src/renderer/editors/board/frame/BoardFrameEndpoint.ts` |
| Board host-frame router and feature bridges (declarative trust/permission gates; content host/open, page state, source, settings/vars, shared state, chrome, AiVision, notifications, working-folder declaration, and fetch handlers) | `/src/renderer/editors/board/frame/board-host-router.ts`, `/src/renderer/editors/board/frame/board-frame-composition.ts`, `/src/renderer/editors/board/frame/working-folder-bridge.ts`, `/src/renderer/editors/board/frame/` |
| Board working-folder declaration (absolute-directory validation, trusted main-frame generation lifetime, and transient per-editor state) | `/src/renderer/editors/board/model/BoardWorkingFolder.ts` |
| Shared board source-context contract and snapshot builder (bounded Explorer/Link Editor context used by board and media editors) | `/src/shared/board-source-context.ts`, `/src/renderer/editors/shared/source-context.ts` |
| Plain-board dirty state and release lifecycle (`setModified`, generation-owned async save handler, and save/discard/cancel result handling for close, navigation, editor switch, and reload) | `/src/renderer/editors/board/BoardEditorModel.ts`, `/src/renderer/editors/board/model/BoardFrameChrome.ts`, `/src/board-shim.ts` |
| Board pipe page lifecycle and resource resolution (stream-host no-cache policy, `content.open()` resources, live/restored pipe selection, URL eligibility) | `/src/renderer/editors/board/BoardContentEditorModel.ts`, `/src/renderer/editors/board/model/BoardContentResources.ts` |
| Board pipe resource server (owning renderer; resolves page pipes and opaque content resources, including video-session resources, parses ranges, streams direct and `readRange` providers, and buffers transformed/fallback providers) | `/src/renderer/content/pipe-resource-server.ts` |
| Board stream-host editor model (owns stream-pipe resolution and URL eligibility) | `/src/renderer/editors/board/BoardStreamEditorModel.ts` |
| Board editor factory (`createBoardEditor` resolves the association and editor kind once for plain, file, folder, and restore construction) | `/src/renderer/editors/board/index.ts` |
| Content-host board model (`BoardContentEditorModel extends BoardEditorModel` — composes a `TextFileModel` via `CONTENT_HOST_TRAIT`; manifest `editorKind: "content-host"`; switches with built-in editors by transferring the shared host — no reload; delegates save/dirty to the host, `skipSave=false`; persists the host descriptor in `getRestoreData` — `d.host` on a `board-view` descriptor is the content-host discriminator; no busy — host transfers out on switch; content over the `persephone.host.*` bridge; always reports the `board-editor:<root>` editorId + falls back to the page title as the file name when path-less, so the switch appears and round-trips on an untitled page renamed to a matching name; `override get modified()` delegates to the host so `page.modified` / `pages` report a dirty content-host board correctly) | `/src/renderer/editors/board/BoardContentEditorModel.ts` |
| Busy-boards reactive registry (busy board roots → Boards panel "running" dot) | `/src/renderer/api/boards/busy-boards.ts` |
| Board editor view (native four-way branch host; renders footer status items and `EditorStatusBarView` below the iframe, plus `ScriptPanel` when `model.contentHost` is set) | `/src/renderer/editors/board/BoardEditorView.ts` |
| Board toolbar and status chrome ownership (catalogs, text slots, mute state, save handler, generation-scoped cleanup) | `/src/renderer/editors/board/model/BoardFrameChrome.ts`, `/src/renderer/editors/board/chrome/board-chrome-protocol.ts` |
| In-board toolbar (File Explorer root fallback from declared working folder through claim, file folder, and board root; existing sidebar toggle; page history and board controls) | `/src/renderer/editors/board/BoardToolbar.ts`, `/src/shared/board/board-explorer-root.ts` |
| Board-declared toolbar control view (the seven control types, focus/caret/scroll-preserving reconciliation and live element declarations) | `/src/renderer/editors/board/BoardToolbarControls.ts`, `/src/renderer/editors/board/model/BoardFrameChrome.ts` |
| Board-declared footer status-bar view (native rendering, action delivery, and live element declarations) | `/src/renderer/editors/board/BoardStatusBarItems.ts`, `/src/renderer/editors/board/BoardStatusBarItems.css`, `/src/renderer/editors/board/model/BoardFrameChrome.ts` |
| Board toolbar icon resolution (a descriptor's `{ name }` registry icon, `{ svg }` inline markup, or `{ file }` path confined to the board root; SVG is rebuilt element-by-element against an allowlist with `DOMParser`, concrete colors rewritten to `currentColor` unless `preserveColors`, raster files rendered through `<img>`; file contents cached by board root plus path and dropped when the frame's controls are retired) | `/src/renderer/editors/board/board-toolbar-icon.ts` |
| Board file-icon bridge resolver (`persephone.icons.forFiles()`; uses Persephone's language, board, system, and default file-icon resolution and returns deduplicated `data:` URLs) | `/src/renderer/editors/board/board-file-icons.ts` |
| Board module + factory (boardModule + required native `EditorModule.View`) | `/src/renderer/editors/board/index.ts` |
| Board secondary-view panel (generic native provider for the whole `board-secondary:*` family; reads its `panelId` → view id → `secondaryViewDefs` entry → native header and `BoardWebview` `isMain=false` frame; per-board trust-gated) | `/src/renderer/editors/board/BoardSecondaryView.ts` |
| Board secondary-view panel-id family helpers (`BOARD_SECONDARY_PREFIX`, `boardSecondaryPanelId`/`isBoardSecondaryPanelId`/`parseBoardSecondaryPanelId`) | `/src/renderer/editors/board/board-secondary.ts` |
| Board host frame view (native locked-down cross-origin iframe; constructs its session and composition) | `/src/renderer/editors/board/BoardWebview.ts`, `/src/renderer/editors/board/BoardEditorView.ts` |
| Board frame composition and feature lifecycle (installs endpoint handlers and connects the session, router and model collaborators) | `/src/renderer/editors/board/frame/board-frame-composition.ts` |
| Board settings frame routing (per-board effective reads plus host-to-frame change pushes for `persephone.settings.get` / `onChange`) | `/src/renderer/editors/board/frame/settings-and-vars-bridge.ts`, `/src/renderer/api/board-settings/board-settings-bridge.ts` |
| Board capability frame adapter (intent dispatch, capability list/invoke, outcome shaping and error conversion) | `/src/renderer/api/capabilities/board-capability-frame-adapter.ts`, `/src/renderer/editors/board/frame/board-host-router.ts` |
| `board://` scheme handler (single host-routed `protocol.handle` on the shared session, `host → board root`; serves board files with shared MIME lookup + CSP; injects `--p-*` palette + boot context + the bridge shim `<script>` into served HTML `<head>` so first paint is themed and `window.persephone` exists before the first author script) | `/src/main/board-protocol-service.ts` |
| Board log writer (single main-process path resolver and serialized writer for all board `ui.log` entries; bundled boards resolve under `userData/board-logs/<id>`, logs cap at 256 KiB and trim toward the last ~128 KiB) | `/src/main/board-log.ts` |
| Board-pipe service (main; page and exclusive resource ownership, renderer request/reply correlation, destruction cleanup, and pending-read settlement) | `/src/main/board-pipe-service.ts` |
| Board-pipe range reader (main; resolves ranges, validates replies, and reads bounded continuation chunks for protocol and video-stream responses) | `/src/main/board-pipe-range-reader.ts` |
| Untrusted-board placeholder (Trust board button) | `/src/renderer/editors/board/UntrustedBoardView.ts` |
| Board-not-found placeholder (stale trusted/pinned path) | `/src/renderer/editors/board/BoardNotFoundView.ts` |
| Trust board dialog model (`showTrustBoardDialog`; RCE wording) | `/src/renderer/api/dialogs/TrustBoardDialog.ts` |
| Create-board dialog model (folder picker + name + live target-location label; defaults folder to the Explorer root; both inputs required) | `/src/renderer/api/dialogs/CreateBoardDialog.ts` |
| Explorer-sibling "Boards" panel (cached discovery of direct `.boards` children merged with trusted roots under the Explorer root; watches live changes and projects permitted state) | `/src/renderer/editors/board/BoardsPanelEditorModel.ts`, `/src/renderer/editors/board/BoardsPanelDiscovery.ts`, `/src/renderer/api/boards/board-panel-discovery.ts`, `/src/renderer/editors/board/BoardsSecondaryView.ts` |
| Commit-diff panel data loading and generation guards | `/src/renderer/editors/git-tree/CommitDiffPanelModel.ts` |
| Board theme contract (`computeBoardThemePalette`, `BOARD_TOKEN_VARS`, `--p-*`) | `/src/renderer/editors/board/board-theme.ts` |
| Board icon cache (module-level SVG/PNG/ICO → data URL cache) | `/src/renderer/components/icons/board-icon-cache.ts` |
| Reusable boards tree (folder-compacted; single-root + multi-root; board-click / trailing-action / context-menu slots) | `/src/renderer/editors/board/BoardsTreeView.ts` |
| Shared boards/tools roots-tree builder (path list → compacted folder/labeled-leaf node tree; VS Code-style single-child folder compaction) | `/src/renderer/components/roots-tree-build.ts` |
| Board bridge composition root (boot context, trust gate, feature creation order, synchronous `window.persephone` assignment, and bridge lifecycle) | `/src/board-shim.ts` |
| Board shim status-bar API (`persephone.statusBar.set` / `update` / `onAction`; frame-local declarations and action callback subscription) | `/src/board-shim/chrome-api.ts` |
| Board shim shared primitives (`SettledValue`, `Listeners`, and descriptor-preserving API composition) | `/src/board-shim/primitives.ts` |
| Board main-port channel (queue, typed RPC, calls/events, runner/watch/theme routing, service-port delivery, and disposal) | `/src/board-shim/main-port-channel.ts`, `/src/board-shim/service-port-inbox.ts` |
| Board page and source APIs (page lifecycle, save/discard, busy, voice typing, source events, file paths, working-folder declaration, and content opening) | `/src/board-shim/page-api.ts`, `/src/board-shim/source-api.ts` |
| Board page-title bridge (trusted main-frame title requests, host-frame routing and page-title state) | `/src/board-shim/page-api.ts`, `/src/ipc/board-bridge/frame-protocol.ts`, `/src/renderer/editors/board/frame/page-title-bridge.ts`, `/src/renderer/editors/board/model/BoardPageTitle.ts` |
| Board host-content and shared-state APIs | `/src/board-shim/host-content-api.ts`, `/src/board-shim/shared-state-api.ts` |
| Board chrome, settings, themes, and localization APIs | `/src/board-shim/chrome-api.ts`, `/src/board-shim/settings-api.ts`, `/src/board-shim/themes-api.ts`, `/src/board-shim/i18n-api.ts` |
| Board file and service APIs (file access, watches, TypeScript projects, board opening, services, and providers) | `/src/board-shim/files-api.ts`, `/src/board-shim/service-api.ts` |
| Board capability and fetch APIs (intent, capability clients, fetch requests, and stream lifecycle) | `/src/board-shim/capability-api.ts`, `/src/board-shim/fetch-api.ts` |
| Board AiVision API (exposure, element registry, remote requests, and disposal) | `/src/board-shim/ai-vision-api.ts` |
| Board storage, execution, icon, dialog, and bridge-action APIs (including tree refresh) | `/src/board-shim/storage-api.ts`, `/src/board-shim/execute-api.ts`, `/src/board-shim/icons-api.ts`, `/src/board-shim/dialogs.ts`, `/src/board-shim/bridge-actions-api.ts` |
| Board shim terminal API (`persephone.openTerminal` request routing) | `/src/board-shim/terminal-api.ts` |
| Board frame behavior installers (keyboard forwarding, external-link routing, overlay dismissal, context menu, and diagnostics) | `/src/board-shim/frame-behaviours.ts`, `/src/board-shim/board-context-menu.ts`, `/src/board-shim/board-console-mirror.ts` |
| Board host lifecycle orchestration (mount/unregister board, theme propagation, port and frame lifecycle endpoints) | `/src/main/board-host/BoardHostService.ts`, `/src/ipc/main/board-handlers.ts` |
| Mounted board-frame identity registry (sender, board host, frame session id, tab, real page id and title; owns the frame key via `mainFrames`, `findFrame` and `findByFrameSession`, never parses it; frame lookups for dialogs, CDP and board pipes; registration changes cancel waits on a replaced frame) | `/src/main/board-host/BoardFrameRegistry.ts`, `/src/main/cdp-service.ts`, `/src/main/board-pipe-service.ts`, `/src/main/board-protocol-service.ts` |
| Main-side board port connection lifecycle (one connection per transferred port; owns watches, capability client, TypeScript projects, folder cursors, watchdog, stale-connection checks, and a `BoardConnectionScope` that runs each resource's own cleanup, port closed last) | `/src/main/board-host/BoardBridgeConnection.ts`, `/src/main/board-host/BoardBridgeConnections.ts` |
| Resource scopes in main (`ResourceScope` base; `BoardScope` extends it and holds the board scope table; `BoardConnectionScope` per frame, `BoardOwnerScope` per board editor; log-and-continue cleanup, `add`/`addOnce`) | `/src/main/resource-scope.ts`, `/src/main/board-host/BoardScope.ts`, `/src/main/board-host/BoardConnectionScope.ts`, `/src/main/board-host/BoardOwnerScope.ts` |
| Board process-job retention (busy-owner retention, per-port sink disposal, whole-owner and host reaping) | `/src/main/board-host/BoardJobRetention.ts` |
| Board page owner lifetime and cross-window hand-off (owner release runs the owner scope; a move has no deadline and ends with confirm, roll-back or fail) | `/src/main/board-host/BoardOwnerLifetime.ts` (also `boardOwnerIds`) |
| Cross-window page move in main (order of the steps, outcome when a window is lost; calls `BoardOwnerLifetime.beginTransfer` for board owners) | `/src/main/page-move.ts`, `/src/main/drag-model.ts`, `/src/renderer/api/pages/page-tab-transfer.ts` |
| Board id vocabulary and frame key (`BoardOwnerId`, `BoardFrameSessionId`, `PageId`, `BoardFrameTab`, `BoardFrameKey`; `boardFrameKey`, `boardTabOfView`, `boardSecondaryPanelId` are the only constructors; no key is parsed) | `/src/shared/board/board-ids.ts` |
| Board var request parsing (`parseBoardVarRequest` for service settings requests; per-method renderer request policy in `RENDERER_REQUEST_POLICY`) | `/src/shared/board/board-var-request.ts`, `/src/main/module-service/board-settings-adapter.ts` |
| Plain board page predicate (`isPlainBoardPage`) and browser-session tab options (`sessionBrowserOptions`) | `/src/renderer/editors/board/board-page-source.ts`, `/src/renderer/api/browser-sessions/session-browser-options.ts` |
| Board main-side port composition root (creates the port pair and composes connection, retention and RPC domains) | `/src/main/board-bridge.ts` |
| Board RPC domains and dispatch (typed handler table assembled from app, file, watch, service, capability and storage domains; central permission and live-frame enforcement) | `/src/main/board-host/rpc/table.ts`, `/src/main/board-host/rpc/` |
| Board terminal RPC (execute-or-service grant, live-frame and grant rechecks, renderer terminal-setting lookup and launch validation) | `/src/main/board-host/rpc/terminal.ts`, `/src/main/board-host/rpc/dispatch.ts`, `/src/renderer/api/terminal-rpc.ts` |
| Board TypeScript project bridge lifetime (authorizes registered project roots and releases each registration when its board port is disposed) | `/src/main/board-host/rpc/app.ts`, `/src/renderer/api/ts-project-registry.ts` |
| Board file-access policy (canonical path validation and permission-scoped board/picked/full reads and writes, plus the exact hosted-document read exception) | `/src/main/board-file-access.ts` |
| Node-script host (runs `persephone.executeNode()` scripts in an Electron utility process because packaged builds disable RunAsNode; supplies Node-style argv and fed stdin, and exits when work is idle) | `/src/node-script-host/index.ts` |
| Product test host utility-process protocol (shared marker, startup config, and test-instance option recognition) | `/src/ipc/test-host-protocol.ts` |
| Board `call` routing (main port handler answers `guides` in main, rejects MCP-only `main`/`windows`, and forwards the rest to the hosting renderer; renderer rechecks trust and returns only a shaped JSON value, with an unbounded programmatic default unless the caller supplies `maxLength`) | `/src/main/board-host/rpc/app.ts`, `/src/main/board-host/rpc/main-owned-call.ts`, `/src/renderer/api/boards/board-host-rpc.ts`, `/src/ipc/board-bridge/port-protocol.ts` |
| Board tree refresh RPC (authorizes in the caller renderer, then refreshes matching trees in normal app windows) | `/src/main/board-host/rpc/refresh-tree.ts`, `/src/renderer/editors/explorer/explorer-tree-refresh.ts` |
| Board bridge contracts (boot context; typed board↔main RPC method params/results and event maps; frame request/event maps and envelopes; UI catalog and reserved board-origin routes) | `/src/ipc/board-bridge/boot.ts`, `/src/ipc/board-bridge/port-protocol.ts`, `/src/ipc/board-bridge/frame-protocol.ts`, `/src/ipc/board-bridge/ui-catalog.ts`, `/src/ipc/board-bridge/origin-routes.ts` |
| Native open/save/folder dialogs shared by IPC handlers and board RPC handlers | `/src/main/native-dialogs.ts`, `/src/ipc/main/dialog-handlers.ts`, `/src/main/board-host/rpc/app.ts` |
| Shim-side board frame channel (`HostFrameChannel`, request correlation, event delivery and load queue) | `/src/board-shim/board-host-frame-channel.ts`, `/src/board-shim.ts` |
| Board bridge shim methods (`openBoard`, `registerTypeScriptProject` / `unregisterTypeScriptProject`) | `/src/board-shim/files-api.ts`, `/src/board-shim.ts` |
| Board host-frame file-icon request/reply (deduplicates `data:` URLs and maps exact names to URL indices) | `/src/ipc/board-bridge/frame-protocol.ts`, `/src/renderer/editors/board/frame/board-host-router.ts`, `/src/board-shim/icons-api.ts` |
| Board settings frame messages and effective-value push | `/src/ipc/board-bridge/frame-protocol.ts`, `/src/renderer/editors/board/frame/settings-and-vars-bridge.ts`, `/src/board-shim/settings-api.ts` |
| Board intent/capability shim surface (`persephone.intent.*`, capability APIs, one-shot delivery and typed errors) | `/src/board-shim/capability-api.ts`, `/src/board-shim.ts` |
| Board shim pre-load queue (deferred frame messages until document load) | `/src/board-shim/board-host-frame-channel.ts`, `/src/board-shim.ts` |
| Board-pipe request/reply wire types | `/src/ipc/board-pipe-channels.ts` |
| Board-pipe page registration and renderer reply handlers | `/src/ipc/main/board-pipe-handlers.ts` |
| Remote board AiVision frame messages (shape publication and host-initiated request/reply) | `/src/ipc/board-bridge/frame-protocol.ts`, `/src/renderer/editors/board/frame/ai-vision-bridge.ts`, `/src/board-shim/ai-vision-api.ts` |
| Board AiVision registration lifecycle (`reason: "register" | "refresh"`; `token` for proxy-cache/shape generation; `incarnation` for in-flight request validation; mounted-view element aggregation) | `/src/renderer/editors/board/model/BoardAiVisionChannel.ts`, `/src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` |
| Board source grant inbox (queued source handoff, scoped grants and private-session rules) | `/src/renderer/editors/board/model/BoardSourceInbox.ts` |
| Board page-state and content-resource owners | `/src/renderer/editors/board/model/BoardPageStateStore.ts`, `/src/renderer/editors/board/model/BoardContentResources.ts` |
| Board protocol response encoding (shared MIME lookup and explicit UTF-8 charset for text responses, including injected HTML) | `/src/main/board-protocol-service.ts` |
| Board dialog request coordinator (renderer-owned queue and pending dialog settlement) | `/src/main/board-dialog-service.ts`, `/src/renderer/ui/dialogs/board-dialog-controller.ts` |
| Board automation adapter (narrow automation target interfaces for `pages[i].editor` call paths; **frames-as-tabs** — each board frame (main + each secondary view) is a tab enumerated by `tabs`, `switchTab` opens+activates the sidebar panel so the frame mounts; CDP targets the board **frame** of the host webContents via `cdp-service` `registerBoardFrame`/`unregisterBoardFrame` keyed `boardFrameKey(model.id, tab)` (`<ownerId>/<tab>`, from `src/shared/board/board-ids.ts`) — not a separate webContents; the frame is resolved by the iframe's `?v=<frameSessionId>` nonce, disambiguating multiple tabs of the same board and the lingering pre-reload frame after a remount; automation methods wait for a loading frame and expose readiness) | `/src/renderer/editors/board/BoardTargetModel.ts`, `/src/renderer/editors/board/model/BoardFrameRegistry.ts`, `/src/renderer/automation/AutomationSurface.ts`, `/src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` |
| Published-boards catalog service (main; mirrors `version-service` — `net.fetch` the raw `boards-manifest.json`, 24h `electronStore` gate + `force`, cached last-good catalog for offline, `ePublishedBoardsUpdated` broadcast; `getBoardVersions(id)` on-demand `versions-manifest.json` fetch; `isSafeBoardId` charset guard drops traversal/separator ids before they reach the install engine, and the same rule as `isSafeAssetName` gates a catalog-declared `screenshot` to a bare file name, since it is interpolated into a raw URL; `screenshotUrl` is derived by `withScreenshotUrls` as a catalog LEAVES the service — never stored — so the cache stays branch-agnostic, a `PERSEPHONE_BOARDS_BRANCH` switch applies without a refetch, and a changed base URL isn't read as changed content by `catalogsEqual`; `PERSEPHONE_BOARDS_BRANCH` dev source override) | `/src/main/published-boards-service.ts` |
| Test-only published-catalog base selection (ordinary app uses the published source; test instances accept only a validated loopback override) | `/src/main/test-mode/published-boards-catalog.ts` |
| Test-only update-check release source (a test instance asks only a validated loopback override; the loopback URL rule is shared with the published catalog) | `/src/main/test-mode/update-check.ts`, `/src/main/test-mode/loopback-url.ts` |
| Board download service (main; streamed `net.fetch` → temp file + incremental sha256, throttled `eBoardInstallProgress`, digest check) | `/src/main/board-download-service.ts` |
| Version utils (shared; strict SemVer parsing and precedence plus the compatible loose `parseVersion`/`compareVersions` fallback. `compareVersions(current, latest)` returns 1 when the **second** arg is newer) | `/src/shared/version-utils.ts` |
| Latest release metadata, update-check schedule (hourly look, one successful check a day; a failed check is not counted) and per-platform download-asset selection | `/src/main/version-service.ts`, `/src/shared/update-asset-policy.ts` |
| Published-boards renderer model (reactive multi-source catalog and `listEntries()` projection joining localized display, source labels, install/conflict/update state, compatibility, and card identity; file/folder matching, versions, refresh) | `/src/renderer/api/boards/published-boards.ts` |
| Published catalog board display names and descriptions (locale/base-locale lookup from catalog `localized` metadata, preserving English source fields) | `/src/renderer/api/boards/published-board-display-text.ts` |
| Pipeline URL validation (`pages.openUrl` accepted-input gate; registered Persephone schemes must be listed here before the scripting/MCP caller can enter the content pipeline) | `/src/renderer/api/pages/open-url-validation.ts` |
| ZIP install workers (`downloadZipBoard` — download→extract into a staging folder→validate→rename→registry, `assertContained` traversal guard; `installVersion` — temp-extract + folder swap with a `preSwap` re-check so a failed download never destroys a working board; `uninstallCatalogBoard`). Callers go through `board-version-install.ts` | `/src/renderer/api/boards/board-install.ts` |
| Board install registry (`installedBoards.json`; one installed entry per board id, ZIP and Git source/tag/branch/commit/tree metadata; `sameInstalledBoardEntry` identity check, `requireGitCheckout` Git-field guard, `recordWithFiles` to change a board's files and record as one step, the catalog `path` of a Git install, stale-entry reconciliation and Git index cleanup) | `/src/renderer/api/boards/board-install-registry.ts` |
| Installed-board source conflict rule (one install per id across catalog sources, with the owning source display name) | `/src/renderer/api/boards/installed-board-conflict.ts` |
| Renderer Git catalog mirror and install/adoption coordination (last refresh results; the owning-source queries `owningSourceKey`, `isSourceEnabled`, `isEnabledDefaultSource` and their `confirm*` variants that reload sources first; Git install, ZIP adoption and installed-entry reconciliation) | `/src/renderer/api/boards/board-git-catalog.ts`, `/src/renderer/api/boards/board-git-install.ts`, `/src/renderer/api/boards/board-git-adoption.ts`, `/src/renderer/api/boards/board-install-path.ts` |
| Board version installer (the one owner of listing versions, installing the latest, installing an explicit version, installing an update target and ZIP version switches; chooses Git release or ZIP archive and fresh install or switch; `app.boards`, Board Info and updates are thin callers) | `/src/renderer/api/boards/board-version-install.ts` |
| Git board error mapping (checkout and publish error codes to localized messages) | `/src/renderer/api/boards/board-git-errors.ts` |
| Post-change refresh of an installed board (display-text cache, install registry, board registry, custom editors) | `/src/renderer/api/boards/installed-board-refresh.ts` |
| Board lifecycle coordination for Git checkout and discard (busy/page release, service stop, final idle check, post-change refresh) | `/src/renderer/api/boards/board-lifecycle.ts` |
| Board update detection and update run (`getBoardUpdate`/`listBoardUpdates`; `runBoardUpdate` re-checks the update against the current registry and catalog, then installs through the board version installer) | `/src/renderer/api/boards/board-updates.ts` |
| Board Info editor (install + properties over one host-capable holder; separate install, ZIP-history, Git-source and Publish state models; Git status/ref lists, switch/discard, Publish/Push/Release and shared operation guard) | `/src/renderer/editors/board-info/BoardInfoEditorModel.ts`, `/src/renderer/editors/board-info/BoardInfoSourceController.ts`, `/src/renderer/editors/board-info/BoardPublishModel.ts`, `/src/renderer/editors/board-info/BoardInfoInstallModel.ts`, `/src/renderer/editors/board-info/BoardZipVersionsModel.ts`, `/src/renderer/editors/board-info/BoardSourceModel.ts` |
| Board Info source and publish/push/release views (shared catalog publish dialog is in renderer components) | `/src/renderer/editors/board-info/components/BoardInfoSourceAreaView.ts`, `/src/renderer/editors/board-info/components/BoardSourceSectionView.ts`, `/src/renderer/editors/board-info/BoardPublishDialog.ts`, `/src/renderer/components/catalog-publish/CatalogPublishDialogView.ts`, `/src/renderer/components/catalog-publish/CatalogPublishDialog.css`, `/src/renderer/editors/board-info/components/BoardZipVersionsSectionView.ts` |
| Board Info source-labeled install list | `/src/renderer/editors/board-info/components/BoardInfoInstallListView.ts` |
| Tools & Editors hub page (native singleton; Editors categories + merged tree, Tools, Site extensions, and Search with source-aware Boards/Tools/Site extensions results and repository management) | `/src/renderer/editors/tools-hub/ToolsHubEditor.ts`, `/src/renderer/editors/tools-hub/ToolsHubView.ts`, `/src/renderer/editors/tools-hub/SearchRepositoriesLayoutView.ts`, `/src/renderer/editors/tools-hub/SearchHubView.ts`, `/src/renderer/editors/tools-hub/CatalogSearchView.ts`, `/src/renderer/editors/tools-hub/SearchBoardsTab.ts` |
| Search repository list, details, dialog, actions and status | `/src/renderer/editors/tools-hub/RepositoriesModel.ts`, `/src/renderer/editors/tools-hub/RepositoriesView.ts`, `/src/renderer/editors/tools-hub/RepositoryRowView.ts`, `/src/renderer/editors/tools-hub/RepositoryDetailsView.ts`, `/src/renderer/editors/tools-hub/AddRepositoryDialog.ts`, `/src/renderer/editors/tools-hub/AddRepositoryDialogView.ts`, `/src/renderer/editors/tools-hub/tools-hub-status.ts`, `/src/renderer/editors/tools-hub/ToolsHubStatusFooterView.ts` |
| On-demand toolset and site-extension catalog mirrors (session cache, source failures and explicit refresh) | `/src/renderer/api/catalog/on-demand-catalog.ts`, `/src/renderer/api/catalog/catalog-sources.ts` |
| `CatalogItemLifecycle` (load, install, update, removal, publish, release and detach, one instance per kind) and its `CatalogItemKind` policy | `/src/renderer/api/catalog/catalog-item-lifecycle.ts`, `/src/renderer/api/catalog/catalog-item-kind.ts`, `/src/renderer/api/catalog/catalog-lifecycles.ts`, `/src/renderer/api/catalog/catalog-release-selection.ts` |
| Toolset catalog policy (confirmation texts, checks, trust and registry refresh) | `/src/renderer/api/catalog/toolset-catalog-item.ts`, `/src/renderer/api/tools/toolset-catalog.ts` |
| Site-extension catalog policy (permission confirmation, trust and checks) | `/src/renderer/api/catalog/site-extension-catalog-item.ts`, `/src/renderer/api/site-extension-catalog.ts` |
| Renderer mirror of main's catalog install records (`catalog-installs.ts`), renderer texts and icon per kind (`catalog-kind-ui.ts`) | `/src/renderer/api/catalog/catalog-installs.ts`, `/src/renderer/api/catalog/catalog-kind-ui.ts` |
| Shared catalog publishing and release dialog coordinator (file review, user-selected version, push/PR result, per-kind state updates) | `/src/renderer/components/catalog-publish/CatalogPublishCoordinator.ts`, `/src/renderer/components/catalog-publish/CatalogPublishDialogView.ts` |
| Site Extensions hub tab (filterable extension cards, a trust switch with immediate revocation and confirmation on grant, remove controls, validation and conflict status, catalog install/update/publish/release actions) | `/src/renderer/editors/tools-hub/SiteExtensionsTab.ts`, `/src/renderer/editors/tools-hub/card-detail.ts` (the "Label: value" card line shared with board cards) |
| Tools & Editors sidebar panel (native composition — Editors merged tree and Tools tabs; "Open in new tab" header button → `showToolsHubPage`) | `/src/renderer/ui/sidebar/ToolsEditorsPanelView.ts` |
| Merged Editors tree (Built-in root plus trusted-board tree, open/update/trust/category actions) | `/src/renderer/editors/tools-hub/EditorsTreeView.ts` |
| Editor category manager and shared 236px column-flow list | `/src/renderer/editors/tools-hub/EditorCategoriesView.ts`, `/src/renderer/editors/tools-hub/EditorCategoryColumnListView.ts` |
| New-tab categorized editor popover | `/src/renderer/ui/tabs/EditorCategoriesPopoverView.ts` |
| Published-board search tab (native hub Search sub-tab; discoverable catalog filter/grouping and Board Info actions) | `/src/renderer/editors/tools-hub/SearchBoardsTab.ts` |
| Board Info folder-source flow (folder-keyed catalog matches; preserves the claimed `folderPath` through Download → Register; validates the refreshed trusted claim before switching; exposes folder metadata separately from file masks) | `/src/renderer/editors/board-info/BoardInfoEditorModel.ts`, `/src/renderer/editors/board-info/BoardInfoEditorView.ts` |
| Catalog board screenshot (shared by the Search boards cards and both Board Info modes; a plain remote `<img>` at a fixed 200×125 16:10 footprint — no URL, a 404 or no network all fall back to a same-size placeholder so card heights never jump. Loaded straight from the catalog repo over `https` (the app renderer sets no `img-src`/`default-src` CSP) and deliberately NOT fetched through main or disk-cached, so screenshots are the one part of the catalog that does not work offline. A raw `<img>` rather than a UIKit primitive — Rule 7 governs Emotion in app code and `style`/`className` on UIKit *components*, not raw elements) | `/src/renderer/editors/board-info/BoardScreenshotView.ts` |
| Creatable-items registry (`CreatableItem` list shared by the Editors tree and `+` new-page popover) | `/src/renderer/api/creatable-items.ts` |
| Editor categories (setting owner, exclusive membership, board-pin pruning, and editor/board ref encoding) | `/src/renderer/api/editor-categories.ts` |
| Legacy byte-size formatter entry point (`formatBytes`, re-exported from the locale-aware formatter) | `/src/renderer/core/utils/format-bytes.ts` |
| Canonical board authoring guide (also filtered into new blank boards at scaffold time) | `/assets/guides/agents/boards/` (hub `index.md`) |
| Bundled Excalidraw board (manifest, board bootstrap, library downloader, and committed prebuilt vendor `lib/`) | `/assets/boards/excalidraw/` |
| Bundled REST Client board (manifest, request/response model, views, and board guide) | `/assets/boards/rest-client/` |
| Bundled Terminal board (manifest, runtime, and shipped language packs) | `/assets/boards/terminal/` |
| Manual xterm browser-library build for the bundled Terminal board | `/scripts/terminal-xterm-entry.js`, `/scripts/build-terminal-lib.mjs` |
| Agent-facing boards resource | `/assets/guides/agents/boards/` (hub `index.md`) |
| Describe-table drift check (facade/registry, namespace `.d.ts` pairs and call-policy table vs descriptor rows; runs in `npm run lint`, `npm run describe-tables:check`) | `/scripts/describe-tables-check.mjs` |
| Guide corpus check (front matter, 20,000-character page limit, 10,000 hub limit, links, exclude markers; `npm run guides:check`) | `/scripts/guides-check.mjs`, `/scripts/guides-check-entry.ts` |
| Agent-facing AI Vision authoring resource | `/assets/guides/agents/ai-vision.md` |
| Shared board stylesheet, copied into every board at creation (theme defaults + the opt-in `.p-*` chrome layer) | `/assets/board-base.css` |
| Recommended-components catalog (manifest + 11 components, 10 skins) | `/boards-assets/` |
| Toolset manifest module (`tools-manifest.json` read/validate/write; `isToolsetFolder`; `defaultToolsManifest`) | `/src/renderer/api/tools/tools-manifest.ts` |
| Toolset trust/registry (`toolsTrust`; `trustedTools.txt`; exact-path match; registration ≡ trust; NOT on `app`/scripts) | `/src/renderer/api/tools/tools-trust.ts` |
| Registered-toolsets model (enumerate roots → manifests → flat tool list `<toolset>/<tool>`; reactive; `refresh()`) | `/src/renderer/api/tools/registered-tools.ts` |
| Tool execution engine (`executeToolById` — cwd = toolset root, stdin-JSON args, `.env` env, `##PERSEPHONE_RESULT##` output contract, failure payload for self-repair) | `/src/renderer/api/tools/tool-executor.ts` |
| Toolset `.env` loader (`loadDotEnv` via Node `util.parseEnv`) | `/src/renderer/api/tools/dotenv.ts` |
| Per-toolset execution log (self-rotating; `TOOLS_EXECUTION_LOG_FILE`) | `/src/renderer/api/tools/tool-log.ts` |
| Toolset scaffold (`createToolset` call path — copy `tool-template`; trust-gated) | `/src/renderer/api/tools/tool-scaffold.ts` |
| Agent Tools call-tree node (discovery, execution, toolsets, scaffold, unregistration, and toolset catalog) | `/src/renderer/scripting/ai-vision/namespaces/tools.ts` |
| Toolset and site-extension catalog call-tree descriptors | `/src/renderer/scripting/ai-vision/namespaces/catalog.ts`, `/src/renderer/scripting/ai-vision/namespaces/site-extensions.ts` |
| `persephone-toolset://` link scheme (encode/decode + `openToolset`; dispatched by the registered-scheme adapter to `target: "toolset-view"`) | `/src/renderer/content/persephone-toolset-link.ts` |
| Per-toolset editor model (`toolset-view`; manifest info + tool list + open-log) | `/src/renderer/editors/toolset/ToolsetEditorModel.ts` |
| Shared registered-toolsets tree (native `ToolsTreeView` + `buildToolsTree`) | `/src/renderer/editors/tools/ToolsTreeView.ts` |
| Toolset registration dialog model (`showRegisterToolsetDialog`; RCE gate, MCP-initiated only) | `/src/renderer/api/dialogs/RegisterToolsetDialog.ts` |
| Trusted-toolsets sidebar tab (native list with open/remove actions) | `/src/renderer/editors/tools-hub/TrustedToolsListView.ts` |
| Toolset authoring guide (manifest, stdin/stdout contract, `.env`, requirements) | `/assets/tool-template/CLAUDE.md` |
| Agent-facing tools resource | `/assets/guides/agents/tools.md` |
| Main-owned board manifest reader (shared-schema normalization, exact-root input, mtime-keyed cache) | `/src/main/board-manifest-reader.ts` |
| Main-owned persisted board trust store (`trustedBoards.json` schema and migration) | `/src/main/board-trust-store.ts` |
| Board trust snapshot derivation (trusted and bundled manifests, grants, disabled bundled boards, bundled-wins identity replacement, service and URL-mask claims) | `/src/main/board-trust-snapshot-builder.ts` |
| Board trust subscriber wiring and consumer order | `/src/main/board-trust-subscribers.ts` |
| Main-owned board trust mutations, refresh, current snapshot and subscriptions | `/src/main/board-trust-service.ts` |
| Board file-access grants and authorization (persisted and session grants; shared path-containment policy) | `/src/main/board-file-access.ts` |
| Module-service supervisor facade (coordinates trusted service lifecycle, requests, channels, status publication, and teardown) | `/src/main/module-service-supervisor.ts`, `/src/main/module-service/` |
| Typed main-process consumer port delivery and delivery owner selection | `/src/main/channel-delivery.ts` |
| Private MCP session endpoint manager (lazy loopback listener, per-service bearer grants, bounded transport lifecycle, revocation, and private client count) | `/src/main/mcp/private-session-endpoints.ts` |
| Module-service process (one utility-process generation, including spawn, handshake, dispatch, logging, and exit; a new per-process resource registers its end on `ModuleServiceProcess.scope`, and the supervisor's `endProcess` is the one end) | `/src/main/module-service/process.ts` |
| Killing a utility process that may not have spawned yet | `/src/main/utility-process-kill.ts` |
| Board process environment funnel (profile-scoped `PERSEPHONE_BOARD_DATA` path for services and board-launched processes) | `/src/main/board-process-environment.ts` |
| Module-service process environment allowlists by platform | `/src/main/module-service/process-environment.ts`, `/src/main/module-service/process-environment-linux.ts`, `/src/main/module-service/process-environment-windows.ts` |
| Test-mode board process sandbox (isolated home/config paths and sanitized process variables by platform) | `/src/main/test-mode/board-process-sandbox.ts`, `/src/main/test-mode/board-process-sandbox-linux.ts`, `/src/main/test-mode/board-process-sandbox-windows.ts` |
| Linux direct command-line parser for `app.proc` | `/src/main/command-line-linux.ts` |
| Shared board data identity (exact board-root folder name and safe path-segment validation, with bundled-id support) | `/src/shared/board/board-data-id.ts` |
| Module-service trust directory (trusted snapshot and indexed provider eligibility/discovery) | `/src/main/module-service/trust-directory.ts` |
| Module-service channel broker (direct and capability channel delivery and cleanup) | `/src/main/module-service/channel-broker.ts` |
| Module-service adapters (board settings, MCP endpoints, and capability clients) | `/src/main/module-service/board-settings-adapter.ts`, `/src/main/module-service/mcp-endpoint-adapter.ts`, `/src/main/module-service/capability-client-adapter.ts` |
| Module-service record, renderer leases, and restart budget | `/src/main/module-service/record.ts`, `/src/main/module-service/leases.ts`, `/src/main/module-service/restart-budget.ts` |
| Browser-download interception (main; consumes derived URL-mask claims at Electron's `will-download` boundary, stages bytes while an async Save As dialog is open, and writes Windows Mark-of-the-Web from the final redirected URL) | `/src/main/download-service.ts` |
| Module-service protocol and lifecycle types (main/utility-process parent messages, per-renderer lease and per-board-channel messages, trust snapshots, status records, storage frames, and provider operation deadline/cap policy) | `/src/ipc/module-service-channels.ts` |
| Node-script host parent-port protocol (shared marker, stdin message kinds, and message type) | `/src/ipc/node-script-host-protocol.ts` |
| Board-service settings IPC channel and request/reply types | `/src/ipc/board-service-settings-channels.ts` |
| Per-board JSON storage owner (root-hash folder, `store.json`, `board.json` sidecar, JSON validation/limits, lazy cache and per-board mutation queue shared by frames and services) | `/src/main/board-storage.ts` |
| Board root digest derivation for storage keys | `/src/main/board-root-hashes.ts` |
| Utility-process storage adapter (routes service storage requests through the main-owned board store and its mutation queue) | `/src/main/module-service/storage.ts` |
| Renderer module-service client (main-routed ordinary requests plus the optional host-renderer `MessagePort` lease; applies provider operation deadlines/caps and reacquires after lease loss) | `/src/renderer/api/module-service.ts` |
| Host-managed board-service settings bridge (validates trust and service permission, reads effective settings, and relays changes to service processes) | `/src/renderer/api/board-service-settings.ts` |
| Renderer-lifetime module-service status cache (snapshot hydration and status-event replacement for `boards.list()` and Board Info) | `/src/renderer/api/module-service-status.ts` |
| Main-owned snapshot mirror base (broadcast-before-pull initialization and revision/stamp stale-snapshot guard) | `/src/renderer/core/state/MainSnapshotMirror.ts` |
| Renderer capability index mirror | `/src/renderer/api/capabilities/capability-index.ts` |
| Renderer module-service status mirror | `/src/renderer/api/module-service-status.ts` |
| Renderer published-board catalog mirror | `/src/renderer/api/boards/published-boards.ts` |
| Renderer site-extension trust mirror | `/src/renderer/api/site-extension-trust.ts` |
| Session call-timeout setting owner | `/src/renderer/api/ai-vision-call-timeout.ts` |
| Shared board identity and manifest-compatibility helpers | `/src/shared/board/board-stable-identity.ts`, `/src/shared/board/board-manifest-queries.ts` |
| Shared board bridge-version source of truth (`1.76.0` makes `persephone.call()` script runs agent-origin for private browser pages and `window.screen`; `1.75.0` makes locator target selection one rule (actions visible, reads all matches); `1.74.0` raises the tier of browser init scripts and the clock to test power, reached through `persephone.call()`; `1.73.0` adds `persephone.openTerminal` for execute- or service-granted boards; earlier entries cover manifest link handlers, browser sessions, tree watches, host-managed vars, transactional writes, tree providers and service-channel rules) | `/src/shared/board-bridge-version.ts` |
| Board TypeScript project file selection (tsconfig include/exclude/files matching, recursive enumeration and bounded source/JSON reads) | `/src/renderer/api/ts-project-files.ts` |
| Renderer TypeScript project registry (board-owned roots, authorization results, lazy project file metadata and file-to-project lookup) | `/src/renderer/api/ts-project-registry.ts`, `/src/renderer/api/mcp/board-ts-project.ts` |
| Monaco project IntelliSense (file-backed model URIs, shared extra-library loading, change watching and page bindings) | `/src/renderer/editors/shared/monaco-project-intellisense.ts` |
| Monaco project diagnostics (page-scoped syntactic and semantic marker lifecycle) | `/src/renderer/editors/shared/monaco-project-diagnostics.ts` |
| Board page service-channel APIs (`persephone.service.openChannel()` and `persephone.services.list/connect()`, endpoint flow control, close handling, and pagehide cleanup) | `/src/board-shim/service-api.ts`, `/src/board-shim/service-port-inbox.ts`, `/src/board-shim/main-port-channel.ts` |
| Typed utility-process module-service host (composition root for lifecycle, main requests, provider dispatch, capabilities, and the board-service API) | `/src/module-service-host/index.ts`, `/src/module-service-host/` |

## Settings storage

User-meaningful configuration belongs in `appSettings.json`; window and UI geometry belongs in
`uiPreferences`. The editor-categories popover width and height are the only values moved from
settings to UI preferences. MRU lists such as `tab-recent-languages` and default choices such as
`browser-search-engine` remain settings because users and agents can inspect and edit them as
configuration. The schema and migration live in `settings-schema.ts`; scalar preference access is
owned by `ui-preferences.ts`.
