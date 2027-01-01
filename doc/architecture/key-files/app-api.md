# Key files: app APIs

The `app.*` services of the renderer, core utilities and audio. Design: [object model](../object-model.md), [voice typing](../voice-typing.md), [clipboard history](../clipboard-history.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Session call-timeout setting owner | `/src/renderer/api/ai-vision-call-timeout.ts` |
| App service descriptor table | `/src/renderer/api/app-service-registry.ts` |
| Ordered renderer startup phase table and sequencing constraints (published board catalog, install registry and Git catalog mirror load as background work) | `/src/renderer/api/app-startup.ts` |
| App object model and renderer startup orchestration (services, pages, events, and launch-input dispatch) | `/src/renderer/api/app.ts` |
| Per-window audio-capture count and revision-guarded IPC subscription | `/src/renderer/api/audio-capture-state.ts` |
| Renderer singletons of autoload, downloads, editors, recent files and browser sessions | `/src/renderer/api/autoload-service.ts`, `/src/renderer/api/downloads.ts`, `/src/renderer/api/editors.ts`, `/src/renderer/api/recent.ts`, `/src/renderer/api/browser-sessions.ts` |
| Certificate capability payload validation and DER-to-PEM conversion | `/src/renderer/api/certificate-view.ts` |
| Clipboard history state, monitoring lifecycle, typed IPC operations, and request-generation guards | `/src/renderer/api/clipboard-history.ts` |
| Tells main whether the page a copy would come from is private or session only | `/src/renderer/api/internal/CopySourcePrivacyService.ts` |
| Renderer clipboard helpers (text, HTML + plain text, and PNG via main-process IPC; native writes in `system-clipboard.ts`) | `/src/renderer/api/clipboard.ts`, `/src/ipc/main/clipboard-handlers.ts`, `/src/ipc/main/media-handlers.ts`, `/src/main/clipboard/system-clipboard.ts` |
| Renderer core bootstrap (guard reporter and app-backed `OsFile` / `ILink` trait registrations) | `/src/renderer/api/core-bootstrap.ts` |
| Creatable-items registry (`CreatableItem` list shared by the Editors tree and `+` new-page popover) | `/src/renderer/api/creatable-items.ts` |
| Saved custom theme persistence and change watching (validated theme files, serialized writes, and cross-window reload) | `/src/renderer/api/theme/custom-theme-storage.ts` |
| Quick-switch theme slot settings, assignment, and read-only fallback resolution | `/src/renderer/api/theme/default-themes.ts` |
| Commit dialog model (message + author Name/Email + branch; "Commit" / "Commit & Push" actions; `showCommitDialog`) | `/src/renderer/api/dialogs/CommitDialog.ts` |
| Confirmation and input dialog models (`initialConfirmationButton` focuses the harmless button; `submit` keeps the dialog open on error) | `/src/renderer/api/dialogs/ConfirmationDialog.ts`, `/src/renderer/api/dialogs/InputDialog.ts` |
| Create-board dialog model (folder picker + name + live target-location label; defaults folder to the Explorer root; both inputs required) | `/src/renderer/api/dialogs/CreateBoardDialog.ts` |
| "Create environment variables storage" dialog model (first-use prompt; default path = data folder, editable) | `/src/renderer/api/dialogs/CreateBoardVarsStorageDialog.ts` |
| Dialog/popper data and model contracts | `/src/renderer/api/dialogs/dialog-types.ts` |
| Dialog/popper view registry | `/src/renderer/api/dialogs/dialog-view-registry.ts` |
| Dialog/popper state and the one end of a dialog or popper (first close wins, `model.dispose()`, then the promise settles); `isModalOpen` / `isPageAutoFocusBlocked` | `/src/renderer/api/dialogs/dialogs-state.ts` |
| Which dialogs, popup menus and toasts an agent may not read (those of a user's private page) | `/src/renderer/api/dialogs/agent-visibility.ts` |
| The context menu of a grid, shown as the app popup menu (`showGridContextMenu`) | `/src/renderer/api/dialogs/grid-context-menu.ts` |
| Namespace collision dialog model (non-blocking advisory at board registration; Register-anyway / Cancel) | `/src/renderer/api/dialogs/NamespaceCollisionDialog.ts` |
| Open URL dialog model | `/src/renderer/api/dialogs/OpenUrlDialog.ts` |
| Toolset registration dialog model (`showRegisterToolsetDialog`; RCE gate, MCP-initiated only) | `/src/renderer/api/dialogs/RegisterToolsetDialog.ts` |
| Application popup-menu model/state and callback activation | `/src/renderer/api/dialogs/showPopupMenu.ts` |
| Routed-page connection info dialog: Tor exit IP, location, verdict and Reconnect; proxy mode egress IP and location | `/src/renderer/api/dialogs/TorInfoDialog.ts` |
| Trust board dialog model (`showTrustBoardDialog`; RCE wording) | `/src/renderer/api/dialogs/TrustBoardDialog.ts` |
| Editor categories (setting owner, exclusive membership, board-pin pruning, and editor/board ref encoding) | `/src/renderer/api/editor-categories.ts` |
| App events namespace | `/src/renderer/api/events/AppEvents.ts` |
| Event channel system (FIFO `send`, LIFO async pipeline, disposable subscriptions/channels) | `/src/renderer/api/events/EventChannel.ts` |
| External executable settings (renderer; setting keys and descriptors for `tor.exe-path`, `vlc-path`, `terminal.command`, `terminal.open-in`) | `/src/renderer/api/settings/external-executable-settings.ts` |
| Shared Keep Screen Awake state mirror (subscription-before-snapshot initialization and stale-snapshot guard) | `/src/renderer/api/window/keep-screen-awake.ts` |
| Agent language-pack API (app.languages): inspect, audit, validate, save and delete packs, and apply a locale | `/src/renderer/api/languages.ts`, `/src/renderer/api/types/languages.d.ts` |
| Script library service and folder selection/unlink actions | `/src/renderer/api/library-service.ts` |
| Menu Bar model (reactive openness, folder discovery/selection, strict model opener, and legacy opener bridge) | `/src/renderer/api/window/menu-bar.ts` |
| Sidebar folder collection and folder-add action | `/src/renderer/api/window/menu-folders.ts` |
| Typed Mneme MCP client and shared tool result types (tool names, timeouts, parsing, progress parsing, index inventory, root states) | `/src/renderer/api/mneme/mneme-client.ts`, `/src/renderer/api/mneme/mneme-types.ts` |
| Mneme shared MCP connection (single auto-reconnecting client; refcounted subscriptions → per-document watchers) | `/src/renderer/api/mneme/mneme-connection.ts` |
| Mneme status prober + reactive status (drives sidecar launch + indicators; auto-opens the config editor once per session when active but unprovisioned) | `/src/renderer/api/mneme/mneme-status.ts` |
| Node.js HTTP client: board requests enforce network permissions; direct requests pin DNS on each hop to checked addresses | `/src/renderer/api/node-fetch.ts` |
| Process execution (app.proc.execute): renderer client, IPC transport and the drift guard against script types | `/src/renderer/api/proc.ts` |
| Service channel port routing in the renderer: claim by channel ID, unclaimed ports close after 10 seconds | `/src/renderer/api/module-service/service-channel-ports.ts` |
| Settings side effects (MCP, Mneme, clipboard, scripting, capabilities, SSO, and microphone) | `/src/renderer/api/settings/settings-effects.ts` |
| App settings schema (ordered defaults, normalization, migrations, options and ranges) | `/src/renderer/api/settings/settings-schema.ts` |
| App settings runtime store and typed per-key subscriptions | `/src/renderer/api/settings/settings.ts` |
| Monaco setup: languages, custom tokenizers, theme, keybindings, compiler and IntelliSense configuration | `/src/renderer/api/setup/configure-monaco.ts`, `/src/renderer/api/setup/monaco-languages/*.ts` |
| Script library IntelliSense in Monaco (`loadLibraryIntelliSense`) | `/src/renderer/api/setup/library-intellisense.ts` |
| Shell service: external open, screen snip, version and password encryption | `/src/renderer/api/shell/index.ts`, `/src/renderer/api/shell/shell-calls.ts`, `/src/renderer/api/shell/version.ts`, `/src/renderer/api/shell/encryption.ts` |
| Screen snip-to-new-page workflow | `/src/renderer/api/shell/snip-to-new-page.ts` |
| Shared microphone capture and live speech service channel/session client; reopens the current default input on device loss or change | `/src/renderer/api/speech/MicrophoneCapture.ts`, `/src/renderer/api/speech/SpeechSessionClient.ts`, `/src/renderer/api/speech/LiveSpeechSessionCoordinator.ts` |
| Shared live speech provider discovery/describe cache, microphone settings, private loopback and per-window session lease | `/src/renderer/api/speech/SpeechTranscriptionProvider.ts`, `/src/renderer/api/speech/microphone-settings.ts`, `/src/renderer/api/speech/private-loopback.ts` |
| App-level Voice Typing service and per-session capture, insertion, auto-stop, and overlay | `/src/renderer/api/speech/voice-typing/VoiceTypingService.ts`, `/src/renderer/api/speech/voice-typing/VoiceTypingSession.ts`, `/src/renderer/api/speech/voice-typing/LiveTextInserter.ts`, `/src/renderer/api/speech/voice-typing/SpeechAutoStop.ts`, `/src/renderer/ui/voice-typing/VoiceTypingOverlayView.ts` |
| Terminal open helper: bundled Terminal board or external launcher for "Open Terminal here", and the board bridge's terminal | `/src/renderer/api/terminal.ts`, `/src/renderer/api/terminal-rpc.ts` |
| Board theme-edit capability and permission-gated bridge (`theme.edit`, `themes` grant, and per-frame preview cleanup) | `/src/renderer/api/theme/theme-edit.ts`, `/src/renderer/editors/board/frame/board-host-events.ts` |
| Theme setting watcher and application service | `/src/renderer/api/theme/theme-service.ts` |
| Script and MCP theme service (app.themes): discover, derive, preview, persist and apply themes | `/src/renderer/api/theme/themes.ts`, `/src/renderer/api/types/themes.d.ts` |
| Board TypeScript project file selection (tsconfig include/exclude/files matching, recursive enumeration and bounded source/JSON reads) | `/src/renderer/api/ts-project-files.ts` |
| Renderer TypeScript project registry (board-owned roots, authorization results, lazy project file metadata and file-to-project lookup) | `/src/renderer/api/ts-project-registry.ts` |
| Renderer UI service: dialogs, notifications, progress, alerts and highlights (`highlightElement`, `clearHighlights`) | `/src/renderer/api/ui.ts` |
| What kind of window this is, from its launch arguments (`windowIdentity`: board, browser session, `isEphemeral`) | `/src/renderer/api/window/window-identity.ts` |
| App-window screen adapter and window recording (`WindowScreen`, `windowScreenRefusal`: the one private-page rule; `privateOverlayRefusal`: what lies over the page) | `/src/renderer/api/window/window-screen.ts`, `/src/renderer/api/window/window-recording.ts`, `/src/renderer/scripting/ai-vision/namespaces/window-screen.ts` |
| App window model (app.window): display listing, movement and fullscreen, menu bar, screen automation, global mute, Keep Screen Awake | `/src/renderer/api/window/window.ts` |
| Hidden audio renderer host and capture-source pool, playback, source subscriptions, track-end watch and open-failure codes, speech gate, and capture worklet loading | `/src/renderer/audio/audio-window.ts`, `/src/renderer/audio/CaptureSourcePool.ts`, `/src/renderer/audio/PlaybackChannel.ts`, `/src/renderer/audio/dsp/ComputerAudioGate.ts`, `/src/renderer/audio/dsp/PcmAudioCapture.ts`, `/src/renderer/audio/dsp/StereoPcmCapture.ts`, `/src/renderer/audio/dsp/audio-worklet-loader.ts` |
| DTLN microphone cleaning pipeline, timestamped loopback alignment, and worker | `/src/renderer/audio/dsp/DtlnAudioPipeline.ts`, `/src/renderer/audio/dsp/DtlnEngine.ts`, `/src/renderer/audio/dsp/LoopbackReference.ts`, `/src/renderer/audio/dsp/dtln-cleaning-worker.ts`, `/src/renderer/audio/dsp/echo-tuning.ts` |
| Base event, context menu event and the application event types | `/src/renderer/core/events/BaseEvent.ts`, `/src/renderer/core/events/context-menu.ts`, `/src/renderer/api/events/events.ts`, `/src/renderer/api/events/index.ts` |
| Types of native CSS properties, for core and controls/ | `/src/renderer/core/native-css-properties.ts` |
| Synchronous startup environment (profile data folder and parsed `appSettings.json`) | `/src/renderer/core/startup-environment.ts` |
| State primitives | `/src/renderer/core/state/` |
| Component command mailbox | `/src/renderer/core/state/ComponentQueue.ts` |
| State dispatch boundary (module-global depth, FIFO `afterDispatch()` queue, and error-isolated drain) | `/src/renderer/core/state/dispatch.ts` |
| Renderer event primitive (`Emitter<T>`, `Event<T>`, and disposable compatibility `Subscription<T>` broadcasts) | `/src/renderer/core/state/events.ts` |
| Shared listener registration core (active unsubscribe, snapshot traversal, sync/async dispatch, and disposal) | `/src/renderer/core/state/listener-list.ts` |
| Main-owned snapshot mirror base (broadcast-before-pull initialization and revision/stamp stale-snapshot guard) | `/src/renderer/core/state/MainSnapshotMirror.ts` |
| Component and dialog model lifecycle (initial prop pump, explicit `mount`/`update`/`dispose`, model-owned cleanup, derive-on-write fields, `TDialogModel.runBusy`) | `/src/renderer/core/state/model.ts` |
| Drag-and-drop utilities (trait payloads honoured only for drags this document started — per-drag nonce) | `/src/renderer/core/traits/dnd.ts` |
| ILink trait definition | `/src/renderer/core/traits/linkTraits.ts` |
| `underWindowLock`: one task at a time across windows (Web Lock) | `/src/renderer/core/utils/window-lock.ts` |
| Trait registry + TraitTypeId | `/src/renderer/core/traits/TraitRegistry.ts` |
| Trait system core (`TraitKey`, `TraitSet`) | `/src/renderer/core/traits/traits.ts` |
| cURL and fetch text, one reader and writer (also bundled into REST Client): `looksLikeHttpCommand`, `writeHttpCommand`, `headerRecord`; app adapter `http-request.ts` | `/src/shared/http-command/`, `/src/renderer/core/utils/http-request.ts` |
| Exact self-write echo guard (`createEchoGuard`, bounded token matching with clear-on-nonmatch) | `/src/renderer/core/utils/echo-guard.ts` |
| Platform-native path utilities (archive-aware; POSIX backslashes remain filename characters) | `/src/renderer/core/utils/file-path.ts` |
| Focus guards: `isFocusInSidebar` (navigation from a panel), `isFocusInKeyboardPopover` (popovers, Menu Bar); `releaseFocusInInactiveWindow` | `/src/renderer/core/utils/focus-utils.ts` |
| Legacy byte-size formatter entry point (`formatBytes`, re-exported from the locale-aware formatter) | `/src/renderer/core/utils/format-bytes.ts` |
| Locale-aware date, relative-time, number, unit, and byte-size formatting | `/src/renderer/core/utils/format.ts` |
| Toast-on-failure wrapper (`guard(label, fn, level?)` — the "try, notify, carry on" handler shape) | `/src/renderer/core/utils/guard.ts` |
| Pure image raster and Blob conversions (canvas→PNG, bounded dimension metadata, buffer/data URL conversion) | `/src/renderer/core/utils/image-raster.ts` |
| "Latest request wins" helper for async loads (`LatestRequest`) | `/src/renderer/core/utils/latest-request.ts` |
| One load at a time with one follow-up, for polls (`CoalescedRequest`) | `/src/renderer/core/utils/coalesced-request.ts` |
| JSON parsing helpers (`tryParseJson<T>` parse-or-fall-back; `parseObject` / `parseJSON5`) | `/src/renderer/core/utils/parse-utils.ts` |
| Markdown link resolution (relative → `file://`; Azure DevOps wiki root-relative pages + `.attachments`) | `/src/renderer/core/utils/path-utils.ts` |
| Owner-bound scheduling helpers (`OwnerScheduler`, first/settled layout waits, paint-boundary callbacks, focus after paint, and the `PacedQueue` for many small tasks) | `/src/renderer/core/utils/scheduling.ts` |
| Shared text codec (`decodeBuffer` / `encodeString`; platform and locale fallback) | `/src/renderer/core/utils/text-encoding.ts` |
| Element-wise identity comparison for freshly allocated model arrays (`sameItems`) | `/src/renderer/core/utils/utils.ts` |
| `contextMenuEvent` and `contextMenuPromise` on the native `MouseEvent` (type augmentation) | `/src/renderer/types/events.d.ts` |
| Public exports of the trait system | `/src/renderer/core/traits/index.ts` |
| Node's `fs` without Electron's asar patch (`originalFs`): an `.asar` is a file, not a folder | `/src/renderer/core/utils/original-fs.ts` |
| Language table (`monacoLanguages`): ids, extensions and aliases; tab language menu, extension mapping, code blocks | `/src/renderer/core/utils/monaco-languages.ts` |
| `wrapSubscription`: adapts a `Subscription` to the script-facing `IEvent` | `/src/renderer/api/internal.ts` |
| Renderer IPC and window event services: dropped paths, pasted images, zoom and maximize state | `/src/renderer/api/internal/GlobalEventService.ts`, `/src/renderer/api/internal/RendererEventsService.ts`, `/src/renderer/api/internal/WindowStateService.ts`, `/src/renderer/api/internal/clipboard-image.ts` |
| Application keyboard shortcuts: the window key handler for `keymap` commands and `F1` help | `/src/renderer/api/internal/KeyboardService.ts` |
| User-initiated page history controls (active-page eligibility, Browser exclusion and handled toolbar/gesture actions) | `/src/renderer/api/internal/PageHistoryControls.ts` |
