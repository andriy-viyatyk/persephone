# Key files: board and tool APIs

Renderer APIs of boards and user tools, and the shared board rules. Design: [boards](../boards.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Board navigation-return service: nonce `.invalid` return URLs, claims delivered to the owning page or frame | `/src/renderer/api/board-navigation-return.ts` |
| Host-managed board-service settings bridge (validates trust and service permission, reads effective settings, and relays changes to service processes) | `/src/renderer/api/module-service/board-service-settings.ts` |
| Board service settings and environment-variable RPC registration and renderer client | `/src/renderer/api/module-service/board-service-vars.ts` |
| Board settings bridge (manifest declaration normalization, effective defaults, validation, reset, legacy Excalidraw migration, and frame subscriptions) | `/src/renderer/api/board-settings/board-settings-bridge.ts` |
| Board settings store (renderer-owned scalar values in `board-settings.json`, a `WatchedDataFile` from `/src/renderer/api/watched-data-file.ts`, and change notifications) | `/src/renderer/api/board-settings/BoardSettingsStore.ts` |
| Board settings types (declarations, scalar values, persisted file/change payloads, and multiselect codec) | `/src/renderer/api/board-settings/types.ts` |
| Admin API `app.boardVars`: get, set, list and show in any namespace, unlike the board bridge | `/src/renderer/api/board-vars/admin-api.ts` |
| Board vars bridge: `persephone.var.*` requests of pages and services against the caller's namespace | `/src/renderer/api/board-vars/board-vars-bridge.ts` |
| Board environment variables store: the configured `.env.json`, optional password encryption | `/src/renderer/api/board-vars/BoardEnvStore.ts` |
| Board environment-variable file format, shared parser, and strict editor-shape validator | `/src/renderer/api/board-vars/types.ts` |
| Board lifecycle and catalog API (`app.boards`): create, open, register, rename, shortcuts, published boards; register is consent | `/src/renderer/api/boards.ts` |
| Local board manifest display-text cache (`manifest.*` translations loaded from board packs, with refresh/invalidation events and English fallback) | `/src/renderer/api/boards/board-display-text.ts` |
| Queue that reads the names and icons of boards a few per frame (`boardReadQueue`) | `/src/renderer/api/boards/board-read-queue.ts` |
| Runtime board editor source adapter (keeps trust/manifest matching in board registries and contributes resolution and switch candidates to the catalog) | `/src/renderer/api/boards/board-editor-source.ts` |
| Board-host RPC handlers (board calls/themes, per-frame `events.wait` cursors, validated link opening including host-page navigation, board opening, TypeScript project registration) | `/src/renderer/api/boards/board-host-rpc.ts` |
| Board language packs: fallback chain, placeholder checks, `en-XA` pseudo text, registration context | `/src/renderer/api/boards/board-i18n.ts` |
| Board removal and rename, and Git checkout and discard coordination: release pages, stop the service, then update | `/src/renderer/api/boards/board-lifecycle.ts` |
| Board link-handler claims (normalization against each board's own open capabilities and registry refresh after content-provider claims) | `/src/renderer/api/boards/board-link-handler-registry.ts`, `/src/shared/board/board-link-handlers.ts` |
| Board manifest file I/O (board identity detection, parse through shared schema, creation and update; keep a template's author when no default author is configured) | `/src/renderer/api/boards/board-manifest-io.ts` |
| Board namespace and stable identity (`boardIdentity`, `findNamespaceCollision`, `confirmNamespaceNotColliding`) | `/src/renderer/api/boards/board-namespace.ts` |
| Board-owned transient open-context trait and payload | `/src/renderer/api/boards/board-open-context.ts` |
| Board page routing (single-instance interception, source-context handoff, bundled board pages, capability-handler pages, Run pages and board queries) | `/src/renderer/api/boards/board-page-router.ts` |
| Renderer board registry: mirror of trusted and enabled bundled boards, keyed by root; permission and file-access lookups | `/src/renderer/api/boards/board-registry.ts` |
| Busy-boards reactive registry (busy board roots → Boards panel "running" dot) | `/src/renderer/api/boards/busy-boards.ts` |
| Custom-editor registry: file and folder map over trusted or bundled boards, claim issues, dynamic board editor ids | `/src/renderer/api/boards/custom-editor-registry.ts` |
| Module-service status cache in the renderer: hydration and status events for the board list and Board Info | `/src/renderer/api/module-service/module-service-status.ts` |
| Renderer notification when a board tree provider becomes available again for a service lease | `/src/renderer/api/module-service/module-service-tree-availability.ts` |
| Renderer module-service client: main-routed requests and the optional `MessagePort` lease | `/src/renderer/api/module-service/module-service.ts` |
| Toolset `.env` loader (`loadDotEnv` via Node `util.parseEnv`) | `/src/renderer/api/tools/dotenv.ts` |
| Registered-toolsets model (enumerate roots → manifests → flat tool list `<toolset>/<tool>`; reactive; `refresh()`) | `/src/renderer/api/tools/registered-tools.ts` |
| Tool execution engine (`executeToolById` — cwd = toolset root, stdin-JSON args, `.env` env, `##PERSEPHONE_RESULT##` output contract, failure payload for self-repair) | `/src/renderer/api/tools/tool-executor.ts` |
| Per-toolset execution log (self-rotating; `TOOLS_EXECUTION_LOG_FILE`) | `/src/renderer/api/tools/tool-log.ts` |
| Toolset scaffold (`createToolset` call path — copy `tool-template`; trust-gated) | `/src/renderer/api/tools/tool-scaffold.ts` |
| Agent Tools call-tree node and typed search/toolset operations | `/src/renderer/api/tools/tool-search.ts`, `/src/renderer/api/tools/toolset-operations.ts` |
| Toolset manifest module (`tools-manifest.json` read/validate/write; `isToolsetFolder`; `defaultToolsManifest`) | `/src/renderer/api/tools/tools-manifest.ts` |
| Toolset trust/registry (`toolsTrust`, each window's mirror of the list main owns in `trustedTools.txt`; exact-path match; registration ≡ trust; NOT on `app`/scripts) | `/src/renderer/api/tools/tools-trust.ts`, `/src/main/toolsets/toolset-trust-service.ts` |
| Start and stop of tool processes: only for a registered toolset that is not being removed | `/src/main/toolsets/toolset-runs.ts`, `/src/ipc/main/toolset-handlers.ts`, `/src/ipc/contracts/toolsets.ts` |
| Shared board network address policy and DNS-pinned lookup callback | `/src/shared/board-network-guard.ts` |
| Whether routed content (Tor or proxied page) may go to a board without asking: bundled boards only | `/src/renderer/api/boards/routed-content.ts` |
| Which `data:` images a board's `openRawLink` may open (`isBoardDataImageLink`) | `/src/shared/board/board-link-target.ts` |
| JSON-only copy of `persephone.themes` arguments and results (`cloneBoardJson`) | `/src/shared/board/board-theme-json.ts` |
| Board-pipe IPC limits (1 MiB reply chunks and 256 MiB fallback buffer) | `/src/shared/board-pipe-constants.ts` |
| Shared board source-context contract and snapshot builder (bounded Explorer/Link Editor context used by board and media editors) | `/src/shared/board-source-context.ts`, `/src/renderer/editors/shared/source-context.ts` |
| Board browser-session manifest declarations, host validation, and board API contract | `/src/shared/board/board-browser-sessions.ts`, `/src/shared/board/board-browser-session-api.ts` |
| Shared board data identity (exact board-root folder name and safe path-segment validation, with bundled-id support) | `/src/shared/board/board-data-id.ts` |
| Shared virtual board editor ID construction and parsing | `/src/shared/board/board-editor-id.ts` |
| Board-page Explorer root fallback policy (working folder, claim, edited-file folder, then board root) | `/src/shared/board/board-explorer-root.ts` |
| Board permission grant value object (legacy and explicit grants, policy projection, comparison, widening and reduction) | `/src/shared/board/board-grant.ts` |
| Board id vocabulary (`BoardOwnerId`, `PageId`, `BoardFrameKey`); `boardFrameKey` and `boardTabOfView` are the only key constructors | `/src/shared/board/board-ids.ts` |
| Board manifest schema, normalization and queries: services, settings, associations, permissions, source context, identity | `/src/shared/board/board-manifest-schema.ts`, `/src/shared/board/board-manifest-queries.ts`, `/src/shared/board/board-service-declarations.ts`, `/src/shared/board/board-settings-declarations.ts`, `/src/shared/board/board-masks.ts`, `/src/shared/board/normalize-string-list.ts` |
| Board root value object (absolute-path validation, platform-aware canonical comparison key and stable digest inputs) | `/src/shared/board/board-root.ts` |
| Board tree request and path rules (`joinBoardTreePath`, `boardTreePathContains`, entry names, credential-free href checks) | `/src/shared/board/board-tree-request.ts`, `/src/shared/board/board-tree-path.ts` |
| Board var request parsing (`parseBoardVarRequest`) for service settings requests and the per-method request policy | `/src/shared/board/board-var-request.ts` |
| Multi-source published-catalog projection (enabled-source entries, source-qualified board identity, and release-manifest metadata) | `/src/shared/board/published-catalog-projection.ts` |
