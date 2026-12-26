# Key files: board host

Main-process side of boards: protocol, frames, ports, module service, node-script and terminal hosts. Design: [board services](../board-services.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Board-pipe request/reply wire types | `/src/ipc/board-pipe-channels.ts` |
| Board-service settings IPC channel and request/reply types | `/src/ipc/board-service-settings-channels.ts` |
| Module-service protocol types: parent messages, leases, board channels, trust snapshots, statuses, caps and `treeStatLinkKind` | `/src/ipc/module-service-channels.ts` |
| Node-script host parent-port protocol (shared marker, stdin message kinds, and message type) | `/src/ipc/node-script-host-protocol.ts` |
| Board main-side port composition root (creates the port pair and composes connection, retention and RPC domains) | `/src/main/board/board-bridge.ts` |
| Board dialog request coordinator (renderer-owned queue and pending dialog settlement) | `/src/main/board/board-dialog-service.ts`, `/src/renderer/ui/dialogs/board-dialog-controller.ts` |
| Board file access: permission-scoped reads and writes, persisted and session grants, containment rule, `mayContact` gate for other computers | `/src/main/board/board-file-access.ts` |
| Main board port connections: one per port, owns watches, capability client, cursors and watchdog; `BoardConnectionScope` cleanup | `/src/main/board-host/BoardBridgeConnection.ts`, `/src/main/board-host/BoardBridgeConnections.ts` |
| Board-owned browser-session authorization, lifecycle, window host, and hidden-navigation policy | `/src/main/board-host/BoardBrowserSessions.ts`, `/src/main/browser-session/BrowserSessionService.ts`, `/src/main/browser-session/BrowserSessionWindow.ts`, `/src/main/browser-session/BrowserSessionNavigationLock.ts` |
| Board-frame identity registry in main: sender, host, session, tab and page; lookups for dialogs, CDP and pipes (`findByFrameSession`) | `/src/main/board-host/BoardFrameRegistry.ts` |
| Board host lifecycle orchestration (mount/unregister board, theme propagation, port and frame lifecycle endpoints) | `/src/main/board-host/BoardHostService.ts` |
| Board process-job retention (busy-owner retention, per-port sink disposal, whole-owner and host reaping) | `/src/main/board-host/BoardJobRetention.ts` |
| Board page owner lifetime and cross-window hand-off (owner release runs the owner scope; a move has no deadline and ends with confirm, roll-back or fail) | `/src/main/board-host/BoardOwnerLifetime.ts` |
| Board TypeScript project bridge lifetime (authorizes registered project roots and releases each registration when its board port is disposed) | `/src/main/board-host/rpc/app.ts` |
| Board `call` routing: main answers `guides`, rejects `main` and `windows`, forwards the rest; renderer rechecks trust | `/src/main/board-host/rpc/main-owned-call.ts`, `/src/ipc/board-bridge/port-protocol.ts` |
| Board tree refresh RPC (authorizes in the caller renderer, then refreshes matching trees in normal app windows) | `/src/main/board-host/rpc/refresh-tree.ts`, `/src/renderer/editors/explorer/explorer-tree-refresh.ts` |
| Board RPC domains and dispatch (typed handler table assembled from app, file, watch, service, session, terminal, capability and storage parts; permission and live-frame checks) | `/src/main/board-host/rpc/table.ts`, `/src/main/board-host/rpc/` |
| Conditional board file write (the expected option): one queue per file, compare the text, replace atomically | `/src/main/board-host/rpc/conditional-write.ts` |
| Board terminal RPC (execute-or-service grant, live-frame and grant rechecks, renderer terminal-setting lookup and launch validation) | `/src/main/board-host/rpc/terminal.ts`, `/src/main/board-host/rpc/dispatch.ts` |
| Board link-handler target-window selection (reuse focused board pages across windows; reserve a caller window for concurrent cold opens) | `/src/main/board/board-link-window-router.ts` |
| Board log writer for `ui.log`: one path resolver and serialized writer, size-capped | `/src/main/board/board-log.ts` |
| Main-owned board manifest reader (shared-schema normalization, exact-root input, mtime-keyed cache) | `/src/main/board/board-manifest-reader.ts` |
| Board-pipe range reader (main; resolves ranges, validates replies, and reads bounded continuation chunks for protocol and video-stream responses) | `/src/main/board/board-pipe-range-reader.ts` |
| Board-pipe service (main; page and exclusive resource ownership, renderer request/reply correlation, destruction cleanup, and pending-read settlement) | `/src/main/board/board-pipe-service.ts` |
| Board process environment funnel (profile-scoped `PERSEPHONE_BOARD_DATA` path for services and board-launched processes) | `/src/main/board/board-process-environment.ts` |
| `board://` protocol: serves board files with CSP, injects theme variables, boot context and the bridge shim; UTF-8 text responses | `/src/main/board/board-protocol-service.ts` |
| Board root digest derivation for storage keys | `/src/main/board/board-root-hashes.ts` |
| Board shortcuts (`createBoardShortcut`): launch arguments as a Windows `.lnk` or a verified Linux `.desktop` launcher | `/src/main/board/board-shortcut.ts`, `/src/main/board/board-shortcut-windows.ts`, `/src/main/board/board-shortcut-linux.ts`, `/src/renderer/editors/board/linux-board-shortcut-options.ts` |
| Board snapshot broadcast and typed wire contract | `/src/main/board/board-snapshot-broadcaster.ts`, `/src/ipc/board-snapshot-channels.ts` |
| Per-board JSON storage owner (root-hash folder, `store.json`, `board.json` sidecar, JSON validation/limits, lazy cache and per-board mutation queue shared by frames and services) | `/src/main/board/board-storage.ts` |
| Board-window and shortcut identity (root hash, stable ICO path, launcher selection for packaged/dev builds, and quoted launch-root normalization) | `/src/main/board/board-window-identity.ts` |
| Module-service supervisor facade (coordinates trusted service lifecycle, requests, channels, status publication, and teardown) | `/src/main/module-service/module-service-supervisor.ts`, `/src/main/module-service/` |
| Module-service adapters (board settings, MCP endpoints, and capability clients) | `/src/main/module-service/board-settings-adapter.ts`, `/src/main/module-service/mcp-endpoint-adapter.ts`, `/src/main/module-service/capability-client-adapter.ts` |
| Module-service channel broker (direct and capability channel delivery and cleanup) | `/src/main/module-service/channel-broker.ts` |
| Module-service process environment allowlists by platform | `/src/main/module-service/process-environment.ts`, `/src/main/module-service/process-environment-linux.ts`, `/src/main/module-service/process-environment-windows.ts` |
| Module-service process: one utility process generation (spawn, handshake, dispatch, exit); per-process resources register on `scope` | `/src/main/module-service/process.ts` |
| Module-service record, renderer leases, and restart budget | `/src/main/module-service/record.ts`, `/src/main/module-service/leases.ts`, `/src/main/module-service/restart-budget.ts` |
| Utility-process storage adapter (routes service storage requests through the main-owned board store and its mutation queue) | `/src/main/module-service/storage.ts` |
| Module-service trust directory (trusted snapshot and indexed provider eligibility/discovery) | `/src/main/module-service/trust-directory.ts` |
| Typed utility-process module-service host (composition root for lifecycle, main requests, provider dispatch, capabilities, and the board-service API) | `/src/module-service-host/index.ts`, `/src/module-service-host/` |
| Board provider host dispatch (request validation and routing; the operation handler table keyed by provider operation) | `/src/module-service-host/provider-dispatch.ts`, `/src/module-service-host/provider-operations.ts` |
| Board provider write sessions (lease-scoped transactional chunk writes and cleanup; the shared session lifecycle and chunk/error helpers) | `/src/module-service-host/provider-write-sessions.ts`, `/src/shared/write-session-lifecycle.ts`, `/src/renderer/content/providers/file-write-session.ts`, `/src/renderer/content/providers/proxy-write-session.ts`, `/src/renderer/content/providers/provider-write-chunk.ts`, `/src/renderer/content/providers/provider-operation-error.ts` |
| Node-script host: runs `persephone.executeNode()` scripts in a utility process with argv and stdin | `/src/node-script-host/index.ts` |
| Local terminal utility-process host (PTY sessions, headless screen mirror, resumable session registry, shell discovery, message protocol and teardown) | `/src/terminal-host/index.ts`, `/src/terminal-host/session.ts`, `/src/terminal-host/session-launch.ts`, `/src/terminal-host/session-output.ts`, `/src/terminal-host/pty-flow.ts` (the one place that pauses and resumes a pty), `/src/terminal-host/session-registry.ts`, `/src/terminal-host/screen-mirror.ts` (also keeps the last OSC 133 marker for the replayed screen), `/src/terminal-host/session-kill.ts`, `/src/terminal-host/shells.ts`, `/src/terminal-host/terminal-messages.ts` |
