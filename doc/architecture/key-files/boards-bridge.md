# Key files: board bridge

The `window.persephone` shim in a board frame, the bridge contracts and the bridge version. Design: [board bridge](../board-bridge.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Base stylesheet of the Demo board and of boards made before the UI kit (theme defaults + the opt-in `.p-*` chrome layer) | `/assets/board-base.css` |
| Board bridge composition root (boot context, trust gate, feature creation order, synchronous `window.persephone` assignment, and bridge lifecycle) | `/src/board-shim.ts` |
| Board AiVision API (exposure, element registry, remote requests, and disposal) | `/src/board-shim/ai-vision-api.ts` |
| Board frame channel in the shim (`HostFrameChannel`): correlation, events, queue until the host's port init | `/src/board-shim/board-host-frame-channel.ts` |
| Board shim status-bar API (`persephone.statusBar.set` / `update` / `onAction`; frame-local declarations and action callback subscription) | `/src/board-shim/chrome-api.ts` |
| Board file and service APIs: access, watches, TypeScript projects (`registerTypeScriptProject`), `openBoard`, services | `/src/board-shim/files-api.ts` |
| Board frame behavior installers (keyboard forwarding, external-link routing, overlay dismissal, context menu, and diagnostics) | `/src/board-shim/frame-behaviours.ts`, `/src/board-shim/board-context-menu.ts`, `/src/board-shim/board-console-mirror.ts` |
| Board host-content and shared-state APIs | `/src/board-shim/host-content-api.ts`, `/src/board-shim/shared-state-api.ts` |
| Board main-port channel (queue, typed RPC, calls/events, runner/watch/theme routing, service-port delivery, and disposal) | `/src/board-shim/main-port-channel.ts`, `/src/board-shim/service-port-inbox.ts` |
| Board page and source APIs (page lifecycle, save/discard, busy, voice typing, source events, file paths, working-folder declaration, and content opening) | `/src/board-shim/page-api.ts`, `/src/board-shim/source-api.ts` |
| Board shim shared primitives (`SettledValue`, `Listeners`, and descriptor-preserving API composition) | `/src/board-shim/primitives.ts` |
| Board page service-channel APIs (`persephone.service.openChannel()` and `persephone.services.list/connect()`, endpoint flow control, close handling, and pagehide cleanup) | `/src/board-shim/service-api.ts` |
| Board chrome, settings, themes, and localization APIs | `/src/board-shim/settings-api.ts`, `/src/board-shim/themes-api.ts`, `/src/board-shim/i18n-api.ts` |
| Board storage, execution, icon, dialog, and bridge-action APIs (including tree refresh) | `/src/board-shim/storage-api.ts`, `/src/board-shim/execute-api.ts`, `/src/board-shim/icons-api.ts`, `/src/board-shim/dialogs.ts`, `/src/board-shim/bridge-actions-api.ts` |
| Board shim terminal API: persephone.openTerminal request routing | `/src/board-shim/terminal-api.ts` |
| Board bridge contracts: boot context, RPC and frame method maps, UI catalog, reserved routes | `/src/ipc/board-bridge/boot.ts`, `/src/ipc/board-bridge/ui-catalog.ts`, `/src/ipc/board-bridge/origin-routes.ts` |
| Board host-frame requests: file icons, and settings reads and value pushes | `/src/ipc/board-bridge/frame-protocol.ts` |
| Board bridge version and its history: what each version added | `/src/shared/board-bridge-version.ts` |
