# Key files: shared and build

Shared code with no other area, preload, scripts, configuration, sidecar crates and assets. Design: [platform](../platform.md), [data files](../data-files.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Packaged guide corpus and MCP resource aliases | `/assets/guides/`, `/src/main/mcp/manifest.ts` |
| Agent-facing AI Vision authoring resource | `/assets/guides/agents/ai-vision.md` |
| Board security-review guide (trust capabilities, code-review checklist, and safe update cautions) | `/assets/guides/agents/board-review.md` |
| Agent-facing tools resource | `/assets/guides/agents/tools.md` |
| Agent guide for authoring and diagnosing web-app test files | `/assets/guides/agents/web-app-tests/index.md` |
| Windows installer languages and localized NSIS custom pages/fallback strings | `/build/installer.nsh` |
| Packaged Electron fuses (disable RunAsNode, Node environment/inspector overrides; enable cookie encryption and asar integrity) | `/electron-builder.yml` |
| ESLint platform-check rule (`process.platform`, `os.platform()`, `isLinux` / `isWindows` / `isMac`; `platformChecks` allowlist of `{ max, reason }`; backend exemptions) | `/eslint.config.mjs` |
| Rust launcher: finds the running app and sends it the arguments as typed, or starts it | `/launcher/src/main.rs` |
| Mneme service (Rust) | `/mneme/`, `/mneme/README.md` |
| AiVision core package: help search, result shaping, path resolution, computed members and the highlight overlay (ai-vision) | `/package.json` |
| Excalidraw board library snapshot generator (manual, pinned-vendor copy plus dependency import-map scan and validation; not part of the Persephone build) | `/scripts/build-board-lib.mjs` |
| REST Client board libraries, generated and committed by `npm run build-rest-client-lib`: CodeMirror and `lib/http-command.js` | `/scripts/build-rest-client-lib.mjs`, `/scripts/lib/http-command-build.mjs`, `/assets/boards/rest-client/lib/http-command.js` |
| Bundled-board check in `npm run lint`: the generated `lib/http-command.js` and the copied board styles equal their source | `/scripts/bundled-boards-check.mjs` |
| Describe-table check (facade, namespace `.d.ts` and call-policy drift; explained type and option names; runs in `npm run lint`, `npm run describe-tables:check`) | `/scripts/describe-tables-check.mjs`, text rules `/scripts/lib/describe-row-text.mjs` |
| Guide corpus check (front matter, 20,000-character page limit, 10,000 hub limit, links, exclude markers; `npm run guides:check`) | `/scripts/guides-check.mjs`, `/scripts/guides-check-entry.ts` |
| Language pack validation command (`npm run i18n:check`) | `/scripts/i18n-check.mjs`, `/scripts/i18n-check-entry.ts` |
| "Does a dev server use this build folder now?", asked by `dev.mjs`, `build-prod.mjs` and the UI test wrapper | `/scripts/lib/dev-build-guard.mjs` |
| Manual xterm browser-library build for the bundled Terminal board | `/scripts/terminal-xterm-entry.js`, `/scripts/build-terminal-lib.mjs` |
| VMP signing (build hook) | `/scripts/vmp-sign.mjs` |
| Rust helper: screen snip, clipboard read, write and watch, Windows SSO cookies, Linux screenshot portal | `/snip-tool/src/main.rs`, `/snip-tool/src/screenshot_linux.rs`, `/snip-tool/src/clipboard.rs`, `/snip-tool/src/clipboard_watch.rs`, `/snip-tool/src/sso_cookies.rs`, `/snip-tool/src/overlay.rs`, `/snip-tool/src/selection.rs`, `/snip-tool/src/json.rs`, `/snip-tool/src/dialogs.rs` |
| Abort-aware promise race (`abortable`) | `/src/shared/abortable.ts` |
| Shared error code and wire-error conversion helpers | `/src/shared/coded-error.ts`, `/src/shared/wire-error.ts` |
| Constants shared across processes (window state file name, default request headers) | `/src/shared/constants.ts` |
| Shared cleanup store (function/object disposables, child stores, early release, ordered error-isolated drain) | `/src/shared/disposable-store.ts` |
| `execute()` handle state machine (`createExecuteHandle`, `RunnerError`) shared by the renderer IPC and board port clients | `/src/shared/execute-handle.ts` |
| Shared application shortcut identities, matching and labels | `/src/shared/keymap.ts` |
| Letter shortcuts and layout-independent key matching (`letterShortcuts`, `isShortcutKey`, `isCtrlShortcut`); no imports | `/src/shared/shortcut-keys.ts` |
| Cross-process file, URL, and diff launch-input contract | `/src/shared/launch-input.ts` |
| Shared microphone-cleaning types, tuning defaults, range, and settings normalization | `/src/shared/microphone-cleaning-types.ts` |
| Shared notification-click observation and browser/board focus restoration | `/src/shared/notification-click-observer.ts`, `/src/preload-webview/notification-click.ts`, `/src/renderer/editors/browser/browser-notification-focus.ts`, `/src/renderer/editors/board/frame/board-notification-focus.ts` |
| Record of what is taken out of a private or routed page: parse and merge, never loosening | `/src/shared/source-session.ts` |
| Origin label for host-drawn browser surfaces (popup titles, page dialogs, prompts, notices) | `/src/shared/origin-label.ts` |
| First-owner claim registry shared by main and renderer; callers normalize keys and clear claims by origin | `/src/shared/ownership-registry.ts` |
| Shared request/reply correlation with timeout, abort and metadata-filtered settlement | `/src/shared/pending-requests.ts` |
| Per-concern backend selection by feature id (`selectPlatformBackend`; unsupported backend throws `unsupported-platform`; missing slot throws) | `/src/shared/platform-backend.ts` |
| Platform feature availability table and reasons (`getPlatformFeature`, `platformFeatureSupport`, `featureUnavailableReason`, `isFeatureRequirementMet`) | `/src/shared/platform-features.ts` |
| Shared platform identity, OS predicates, helper executable filenames, and `toForwardSlashPath` | `/src/shared/platform.ts` |
| What a script returns, renderer and main | `/src/shared/script-compiler.ts` |
| Shared serialized asynchronous mutation queue | `/src/shared/serial-queue.ts` |
| Service-channel delivery target wire type and decoder guard | `/src/shared/service-channel-target.ts` |
| Service channel protocol (data/ack/close, window, size rule, codes) | `/src/shared/service-channel.ts`, `/src/shared/service-channel-node.ts` |
| Automatic integration-test platform requirements | `/src/shared/test-requirements.ts` |
| Tool definition of local toolsets and catalog summaries | `/src/shared/tools/tools-manifest.ts` |
| Shared types (IEditorState) | `/src/shared/types.ts` |
| Cross-process helpers: `debounce`, `concatChunks`, `errMessage` (caught value to message), `ipcErrorMessage` (rejected IPC invoke), `stripIpcFraming` (framing inside a text) | `/src/shared/utils.ts` |
| Type check of a writable member or text argument of the script API (`assertValueType`: member, expected type, type that arrived) | `/src/shared/value-type.ts` |
| SemVer parsing and comparison (`parseVersion`, `compareVersions` returns 1 when the second argument is newer) | `/src/shared/version-utils.ts` |
| Voice Typing shortcut normalization shared by settings and main-process key routing, including right Ctrl and Shift+right Ctrl tap bindings | `/src/shared/voice-typing-shortcut.ts` |
| Departed-page rule for reading window-state files (`movingTo`) | `/src/shared/window-state.ts` |
| Renderer Vite configuration (preserves Node `process.env` in renderer builds and sets the dev-server port/watch exclusions) | `/vite.renderer.config.ts` |
| Lint check: no runtime import cycle in `src/` | `/scripts/import-cycles-check.mjs` |
| Lint check: no UI test helper is written twice with the same body | `/scripts/test-helpers-check.mjs` |
| Document check: key-files rows, page sizes, links, anchors, and paths and names in the architecture and standards pages | `/scripts/docs-check.mjs` |
