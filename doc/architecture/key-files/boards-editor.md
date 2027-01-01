# Key files: board editor

The board editor and its frames, the tool editors and the bundled boards. Design: [boards](../boards.md), [board bridge](../board-bridge.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Bundled Excalidraw board: parse `scene-reader.js`, save and external changes `scene-sync.js` (sole writer); `main.js` wires, `library-store.js` owns the library file | `/assets/boards/excalidraw/` |
| Bundled REST Client: parse, save and external changes `collection-document.js`; run and view state `rest-client-model.js`; Requests panel `request-tree-*.js` | `/assets/boards/rest-client/` |
| REST Client views, built once then `bind` / `update` (an edit carries its request id), body and header rules, row and code editors, find panel, response and Save | `/assets/boards/rest-client/src/views/`, `/assets/boards/rest-client/src/body-rules.js`, `/assets/boards/rest-client/src/header-json.js`, `/assets/boards/rest-client/src/components/row-editor.js`, `/assets/boards/rest-client/src/components/code-editor.js`, `/assets/boards/rest-client/src/components/find-panel.js`, `/assets/boards/rest-client/src/response-body.js`, `/assets/boards/rest-client/src/response-file.js` |
| Bundled Terminal board: tabs `tab-list.js`, a terminal `terminal-tab.js`, `shells.js`, `find-bar.js`, saved page `page-state.js` and `session-resume.js`, `agent-model.js` | `/assets/boards/terminal/` |
| Canonical board authoring guide (also filtered into new blank boards at scaffold time) | `/assets/guides/agents/boards/`, `/assets/guides/agents/boards/index.md` |
| New board scaffold: copies the blank or Demo starter files, the UI kit into a blank board, and writes its `CLAUDE.md` | `/src/renderer/api/boards/board-scaffold.ts`, `/assets/board-template/`, `/assets/board-template-header.md` |
| The UI kit in a board: `getUiKit` reads the versions, `copyUiKit` adds packages or replaces a copy | `/src/renderer/api/boards/board-ui-kit.ts` |
| Toolset authoring guide (manifest, stdin/stdout contract, `.env`, requirements) | `/assets/tool-template/CLAUDE.md` |
| Recommended-components catalog (manifest + 11 components, 10 skins) | `/boards-assets/` |
| Board Info editor: install and properties models, Git source, Publish, Push, Release; folder sources keep `folderPath` | `/src/renderer/editors/board-info/BoardInfoEditorModel.ts`, `/src/renderer/editors/board-info/BoardInfoSourceController.ts`, `/src/renderer/editors/board-info/BoardPublishModel.ts`, `/src/renderer/editors/board-info/BoardInfoInstallModel.ts`, `/src/renderer/editors/board-info/BoardZipVersionsModel.ts`, `/src/renderer/editors/board-info/BoardSourceModel.ts` |
| Board Info editor view (native install/properties surface) | `/src/renderer/editors/board-info/BoardInfoEditorView.ts` |
| Catalog board screenshot: a remote image at a fixed 16:10 size with a placeholder | `/src/renderer/editors/board-info/BoardScreenshotView.ts` |
| Board Info source-labeled install list | `/src/renderer/editors/board-info/components/BoardInfoInstallListView.ts` |
| Board Info source and publish/push/release views (shared catalog publish dialog is in renderer components) | `/src/renderer/editors/board-info/components/BoardInfoSourceAreaView.ts`, `/src/renderer/editors/board-info/components/BoardSourceSectionView.ts`, `/src/renderer/editors/board-info/BoardPublishDialog.ts`, `/src/renderer/components/catalog-publish/CatalogPublishDialogView.ts`, `/src/renderer/components/catalog-publish/CatalogPublishDialog.css`, `/src/renderer/editors/board-info/components/BoardZipVersionsSectionView.ts` |
| Board file-icon bridge resolver (`persephone.icons.forFiles()`; uses Persephone's language, board, system, and default file-icon resolution and returns deduplicated `data:` URLs) | `/src/renderer/editors/board/board-file-icons.ts` |
| Shell board identity service (shared display-name warming, English manifest-name snapshots, glyph creation, and text/icon changes batched per frame) | `/src/renderer/editors/board/board-identity.ts` |
| Plain board page predicate (`isPlainBoardPage`) and browser-session tab options (`sessionBrowserOptions`) | `/src/renderer/editors/board/board-page-source.ts`, `/src/renderer/api/browser-sessions/session-browser-options.ts` |
| Board secondary-view panel-id family helpers (`BOARD_SECONDARY_PREFIX`, `boardSecondaryPanelId`/`isBoardSecondaryPanelId`/`parseBoardSecondaryPanelId`) | `/src/renderer/editors/board/board-secondary.ts` |
| Shared board shortcut creation core and UI notification wrapper | `/src/renderer/editors/board/board-shortcut.ts` |
| Board theme contract (`computeBoardThemePalette`, `BOARD_TOKEN_VARS`, `--p-*`) | `/src/renderer/editors/board/board-theme.ts` |
| Board toolbar icon resolution (registry name, inline SVG rebuilt against an allowlist, or a file inside the board root) | `/src/renderer/editors/board/board-toolbar-icon.ts` |
| Board-window identity owner (document title and existing window identity IPC lifecycle) | `/src/renderer/editors/board/board-window-identity.ts` |
| Content-host board model: a `TextFileModel` host that switches with built-in editors without reload and owns save and dirty state | `/src/renderer/editors/board/BoardContentEditorModel.ts` |
| Board editor model: lifecycle, trust, page state, file and folder sources, keep-alive and dirty state | `/src/renderer/editors/board/BoardEditorModel.ts` |
| Board editor view: the board or a placeholder under the page toolbar, status bar below the iframe and `ScriptPanelView` for a content host | `/src/renderer/editors/board/BoardEditorView.ts` |
| Board-not-found placeholder (stale trusted/pinned path) | `/src/renderer/editors/board/BoardNotFoundView.ts` |
| Disabled bundled board placeholder (Enable button) | `/src/renderer/editors/board/DisabledBoardView.ts` |
| Failed board start: toast and board log line (`reportBoardStartFailure`) | `/src/renderer/editors/board/report-board-start-failure.ts` |
| Board secondary-view panel: native provider for `board-secondary:*` with a `BoardWebview` frame, trust-gated | `/src/renderer/editors/board/BoardSecondaryView.ts` |
| Explorer-sibling "Boards" panel (cached discovery of direct `.boards` children merged with trusted roots under the Explorer root; watches live changes and projects permitted state) | `/src/renderer/editors/board/BoardsPanelDiscovery.ts`, `/src/renderer/api/boards/board-panel-discovery.ts` |
| Boards panel editor, Explorer-root binding, and board/toolset operations | `/src/renderer/editors/board/BoardsPanelEditorModel.ts`, `/src/renderer/editors/board/BoardsSecondaryView.ts` |
| Board-declared footer status-bar view (native rendering, action delivery, and live element declarations) | `/src/renderer/editors/board/BoardStatusBarItems.ts`, `/src/renderer/editors/board/BoardStatusBarItems.css` |
| Board stream-host editor model (owns stream-pipe resolution and URL eligibility) | `/src/renderer/editors/board/BoardStreamEditorModel.ts` |
| Boards tree: folders with a board in them, icons, names and an untrusted mark | `/src/renderer/editors/board/BoardsTree.ts` |
| Board automation adapter: each board frame is a tab (`tabs`, `switchTab`) and CDP targets the frame | `/src/renderer/editors/board/BoardTargetModel.ts` |
| In-board toolbar (File Explorer root fallback from declared working folder through claim, file folder, and board root; existing sidebar toggle; page history and board controls) | `/src/renderer/editors/board/BoardToolbar.ts` |
| Board-declared toolbar control view: renders the model's items (the values), sends user changes, keeps focus, caret and scroll; element declarations | `/src/renderer/editors/board/BoardToolbarControls.ts` |
| Board host frame view (native locked-down cross-origin iframe; constructs its session and composition) | `/src/renderer/editors/board/BoardWebview.ts` |
| Remote board AiVision frame messages (shape publication and host-initiated request/reply) | `/src/renderer/editors/board/frame/ai-vision-bridge.ts` |
| Board frame composition and feature lifecycle (installs endpoint handlers and connects the session, router and model collaborators) | `/src/renderer/editors/board/frame/board-frame-composition.ts` |
| Board host-frame router and bridges: trust and permission gates, content, state, source, settings, vars, chrome, fetch, working folder | `/src/renderer/editors/board/frame/board-host-router.ts`, `/src/renderer/editors/board/frame/working-folder-bridge.ts`, `/src/renderer/editors/board/frame/` |
| Board frame request/reply endpoint (shared pending-request correlation, generation checks, typed handlers, event dispatch) | `/src/renderer/editors/board/frame/BoardFrameEndpoint.ts` |
| Board frame session (one iframe's generation, host registration, port handshake, current-frame checks, and reason-specific retirement) | `/src/renderer/editors/board/frame/BoardFrameSession.ts`, `/src/renderer/editors/board/frame/board-frame-retire-messages.ts` |
| Asking a board frame for its unhanded text (`content.flush`): registration, 2 s limit, no new request while one is overdue | `/src/renderer/editors/board/frame/board-edits-flush.ts` |
| Board page-title bridge (trusted main-frame title requests, host-frame routing and page-title state) | `/src/renderer/editors/board/frame/page-title-bridge.ts`, `/src/renderer/editors/board/model/BoardPageTitle.ts` |
| Board settings frame routing: per-board reads and change pushes of `persephone.settings` | `/src/renderer/editors/board/frame/settings-and-vars-bridge.ts` |
| Board editor factory `createBoardEditor` and `boardModule`, for plain, file, folder and restore construction | `/src/renderer/editors/board/index.ts` |
| Board AiVision registration lifecycle: register or refresh, shape token, incarnation check, view element aggregation | `/src/renderer/editors/board/model/BoardAiVisionChannel.ts` |
| Which file a board page shows: current path and address, readable local copy, own pipe, move notice | `/src/renderer/editors/board/model/BoardContentFile.ts` |
| Writes of several frames to one content-host document: merge by lines (`mergeLines`), sending changes to the other frames, cycle stop | `/src/renderer/editors/board/model/BoardContentFrames.ts`, `/src/renderer/core/utils/merge-lines.ts` |
| Board pipe page lifecycle and resource resolution (stream-host no-cache policy, `content.open()` resources, live/restored pipe selection, URL eligibility) | `/src/renderer/editors/board/model/BoardContentResources.ts` |
| Board toolbar and status chrome: control items and their values, text slots, mute, save handler, dirty state, generation cleanup | `/src/renderer/editors/board/model/BoardFrameChrome.ts`, `/src/renderer/editors/board/chrome/board-chrome-protocol.ts` |
| Board frame registry (per-tab frames, loaded tabs, active tab id, frame-load waiters, and declared-secondary-view lookup) | `/src/renderer/editors/board/model/BoardFrameRegistry.ts` |
| Board page-state and content-resource owners | `/src/renderer/editors/board/model/BoardPageStateStore.ts` |
| Board source grant inbox (queued source handoff, scoped grants and private-session rules) | `/src/renderer/editors/board/model/BoardSourceInbox.ts` |
| Board working-folder declaration (absolute-directory validation, trusted main-frame generation lifetime, and transient per-editor state) | `/src/renderer/editors/board/model/BoardWorkingFolder.ts` |
| Tree of registered toolsets (`ToolsTree`) | `/src/renderer/editors/tools/ToolsTree.ts` |
| Per-toolset editor model (`toolset-view`; manifest info + tool list + open-log) | `/src/renderer/editors/toolset/ToolsetEditorModel.ts` |
| Converted Toolset editor view (native standalone editor view) | `/src/renderer/editors/toolset/ToolsetEditorView.ts` |
