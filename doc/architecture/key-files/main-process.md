# Key files: main process

Main-process lifecycle, windows, IPC endpoints and OS services. Design: [main-process security](../main-process-security.md), [platform](../platform.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| IPC parameter types, preload channel names and renderer event sending and subscription | `/src/ipc/api-param-types.ts`, `/src/ipc/preload-channels.ts`, `/src/ipc/main/renderer-event-sender.ts`, `/src/ipc/renderer/renderer-events.ts` |
| Clipboard IPC types and renderer event payloads (`ClipboardHistoryItem.dropEffect` for file lists) | `/src/ipc/clipboard-ipc.ts` |
| Domain IPC contracts (request signatures and event payload maps, composed as `Api` / `EventApi`) | `/src/ipc/contracts/`, `/src/ipc/api-types.ts`, `/src/ipc/event-types.ts` |
| Board trust URL-claim and Git catalog/checkout/publish IPC contracts and endpoints | `/src/ipc/contracts/boards.ts`, `/src/ipc/main/board-handlers.ts` |
| Board-pipe page registration and renderer reply handlers | `/src/ipc/main/board-pipe-handlers.ts` |
| Main IPC registrar composition (per-domain handlers and renderer event listeners) | `/src/ipc/main/controller.ts`, `/src/ipc/main/*-handlers.ts`, `/src/ipc/main/renderer-events.ts` |
| Main IPC endpoint binder (guarded endpoint reply/error path and domain contract binding) | `/src/ipc/main/endpoint-registry.ts` |
| Path-watch IPC handlers (window-owned subscriptions and cleanup on sender navigation/destruction) | `/src/ipc/main/path-watch-handlers.ts` |
| Typed main-to-renderer RPC method map and channels (including capability open, cancel channel and no-timeout mode) | `/src/ipc/renderer-rpc.ts` |
| Renderer IPC client (contract-keyed requests, shared pending-request handling, default timeout, and convenience port adapters) | `/src/ipc/renderer/api.ts` |
| Start, quit and disposal state (launch hold, quit cancel, the one disposal run) | `/src/main/app-lifecycle.ts` |
| Application profile parsing and renderer metadata/default-port helpers | `/src/main/application-profile.ts`, `/src/shared/application-profile.ts` |
| Main audio capability channel owner (authorization rechecks, hidden window lifecycle, per-caller channels and capture indicator count) | `/src/main/audio-service.ts`, `/src/main/audio-capture-state.ts` |
| Clipboard history service (main; platform capture backend and serialized operations; unavailable on Linux) | `/src/main/clipboard-service.ts`, `/src/main/clipboard-watch-ping.ts`, `/src/main/clipboard-history-store.ts` |
| Linux direct command-line parser for process execution | `/src/main/command-line-linux.ts` |
| Command runner in main: spawn, tree kill, jobId registry, `JobProcess`, `startJobTo`, `startNodeJobTo`, `getJobsBySinkIds` | `/src/main/command-runner.ts` |
| Main constants (session partitions), file icon cache and per-window state files | `/src/main/constants.ts`, `/src/main/fileIconCache.ts`, `/src/main/window-states.ts` |
| Messages about unreadable data files, and cleanup of temporary files at start | `/src/main/data-file-notices.ts`, `/src/main/data-temporaries.ts` |
| Platform session-lock state and live per-window desktop visibility | `/src/main/desktop-awareness.ts`, `/src/main/desktop-awareness-linux.ts` |
| Native dialog folder memory per dialog kind (`resolveDefaultPath` owns the precedence of caller path, remembered folder and `location`) | `/src/main/dialog-folder-memory.ts` |
| Main-process electron-store wrapper (lazily creates the per-profile `config.json` store after the active `userData` path is applied) | `/src/main/e-store.ts` |
| External executable lookup (Tor, VLC, terminal: configured path validation, default install locations and PATH search, `desktop.executableLookup` backend; detached launch) | `/src/main/external-executable.ts`, `/src/main/external-executable-windows.ts`, `/src/main/external-executable-linux.ts`, `/src/main/tor-executable.ts`, `/src/shared/windows-executable-lookup.ts` |
| Browser File System Access requests (one containment engine, same-origin requester, one-shot prompt data; per-OS sensitive-folder roots in the backends) | `/src/main/file-system-access-policy.ts`, `/src/main/file-system-access-policy-windows.ts`, `/src/main/file-system-access-policy-linux.ts` |
| Windows pre-checks before the OS trash (items Windows would destroy or confuse: no bin, bin off, file over capacity, name ending in a dot or space) | `/src/main/file-trash-windows.ts` |
| Recycle Bin / Trash (`trashPath`): releases the app's watches first and bounds the wait; serves `moveToTrash` and board `trashFile` | `/src/main/file-trash.ts` |
| Global audio mute lease owner (composes board leases with local webContents mute state and applies effective mute across managed application contents) | `/src/main/global-mute-service.ts` |
| Main-process locale and pack loading (tray and native dialogs) | `/src/main/i18n-locale.ts` |
| Shared main IPC sender authorization (`guardedIpcOn`, `guardedIpcHandle`, `guardedGuestIpcOn`) | `/src/main/ipc-sender-guard.ts` |
| Main-process JSON persistence (validated load, `notice` message for a kept file, `locked` result, serialized atomic writes, synchronous save path) | `/src/main/json-file-store.ts` |
| App-wide display-sleep blocker lifecycle and state broadcast | `/src/main/keep-screen-awake.ts` |
| One launch dispatcher (pipe messages, second-instance, startup row, `openBoardWindowRequest` and `openNewWindow` IPC entries; `parseLaunchArguments`, `resolveBoardRoot`) | `/src/main/launch-dispatch.ts`, `/src/main/launch-inputs.ts` |
| Launcher executable path (`getLauncherPath`, shared by shortcuts and registration) | `/src/main/launcher-path.ts` |
| Linux desktop entry serialization (shared by the browser handler and board shortcuts) | `/src/main/linux-desktop-entry.ts` |
| Linux desktop executable lookup and optional external-tool discovery | `/src/main/linux-executable-lookup.ts` |
| "Not read yet" state of a main list that must not be replaced by an empty one | `/src/main/locked-list.ts` |
| Main-owned channel table (quota reservations, finish-once, owner-gone watch, re-authorization) shared by audio and terminal | `/src/main/main-channel-table.ts` |
| Ordered main-process service startup table, required rows and the disposer list | `/src/main/main-services.ts` |
| Main-process lifecycle composition root (setup/ready boundaries, Electron listeners, failed start) | `/src/main/main-setup.ts` |
| One-shot app media grants and frame-bound hidden audio-window grants | `/src/main/media-grants.ts` |
| Mneme knowledge-base sidecar in main (`mneme.exe` on the shared `SidecarProcess` lifecycle) | `/src/main/mneme-service.ts` |
| Per-window native dialog tracking, attention snapshots, and cancellation through the native dialog helper | `/src/main/native-dialog-tracker.ts` |
| Native open, save and folder dialogs shared by IPC and board RPC handlers | `/src/main/native-dialogs.ts` |
| Window creation and persisted bounds (main; BrowserWindow setup and collaboration with per-window controllers; `window-geometry.ts` owns geometry) | `/src/main/open-window.ts`, `/src/main/window-geometry.ts` |
| Window close, hide, quit and test-window lifecycle (`eBeforeQuit`, close-to-tray, persistent window names) | `/src/main/open-windows.ts`, `/src/main/window-names.ts`, `/src/main/mcp/ai-vision/test-window-operations.ts` |
| Native file drag-out in main: Linux `startDrag` and Windows CF_HDROP with shell icons | `/src/main/os-drag-service.ts`, `/src/main/os-drag-service-linux.ts` |
| Cross-window page move in main (order of the steps, outcome when a window is lost; calls `BoardOwnerLifetime.beginTransfer` for board owners) | `/src/main/page-move.ts`, `/src/main/drag-model.ts`, `/src/renderer/api/pages/page-tab-transfer.ts` |
| Shared path-watch service (main-process `fs.watch` ownership, classified move events, file-identity matching, and bounded diagnostics) | `/src/main/path-watch-service.ts` |
| Window recording file service (main; owner-checked sessions, serialized chunk writes, one-shot media permission grant, finalization, and seven-day cleanup) | `/src/main/recording-service.ts` |
| Resource scopes in main (`ResourceScope`, `BoardScope`, `BoardConnectionScope`, `BoardOwnerScope`; `add`, `addOnce`) | `/src/main/resource-scope.ts`, `/src/main/board-host/BoardScope.ts`, `/src/main/board-host/BoardConnectionScope.ts`, `/src/main/board-host/BoardOwnerScope.ts` |
| File-search host: one worker per window, relays progress to the renderer; cancel terminates the worker | `/src/main/search-service.ts` |
| File-search walk in a worker thread: directory walk, include and exclude matchers, line matching, batches, matched-line cap | `/src/main/search-worker.ts` |
| Sidecar process lifecycle for Tor, Mneme and the clipboard watcher: deduped start, readiness timeout, stale-child guard, stop before respawn | `/src/main/sidecar-process.ts` |
| Screen snip service (main; spawns the platform-named helper, returns PNG data URL; optionally hides windows for the capture) | `/src/main/snip-service.ts` |
| Main-process stdout/stderr broken-pipe guard for closed parent consoles | `/src/main/stdio-guard.ts` |
| Platform terminal capability backend adapter and channel/session owner | `/src/main/terminal-backend.ts`, `/src/main/terminal-service.ts` |
| Terminal launcher (main; owner with request validation, plus Windows console and Linux terminal backends) | `/src/main/terminal-launcher.ts`, `/src/main/terminal-launcher-windows.ts`, `/src/main/terminal-launcher-linux.ts`, `/src/main/terminal-startup-command.ts` |
| System tray: Show App and Quit menu, click visibility, the one answer to whether the last window may hide to the tray | `/src/main/tray-service.ts`, `/src/main/tray-service-windows.ts`, `/src/main/tray-service-linux.ts` |
| Main-owned scalar UI preferences and renderer cache (snapshot load, synchronous reads, best-effort writes) | `/src/main/ui-preferences.ts`, `/src/renderer/api/ui-preferences.ts` |
| Process-wide unseen-mode throttling and attached browser guest lifecycle | `/src/main/unseen-mode.ts` |
| Killing a utility process that may not have spawned yet | `/src/main/utility-process-kill.ts` |
| Launch argument parsing and open-path validation (including local `file://` operand conversion) | `/src/main/utils.ts`, `/src/main/launch-operand.ts` |
| Latest release metadata, update-check schedule (hourly look, one successful check a day; a failed check is not counted) and per-platform download-asset selection | `/src/main/version-service.ts`, `/src/shared/update-asset-policy.ts` |
| Windows virtual desktop enumeration, COM placement/current-desktop probe, and koffi adapter | `/src/main/virtual-desktop-manager.ts` |
| Voice Typing shortcut and session routing per window, right Ctrl tap, text insertion with clipboard fallback | `/src/main/voice-typing-controller.ts` |
| Per-WebContents lifecycle subscriptions sharing one native listener per WebContents and event | `/src/main/webcontents-lifetime.ts` |
| Close handshake of one window (`eBeforeQuit`, its answers, the limits after which a window is destroyed) | `/src/main/window-close.ts` |
| Window focus order and reveal (focus history) | `/src/main/window-focus-history.ts` |
| Platform-specific window readiness, position restore and position persistence policy | `/src/main/window-platform-policy.ts` |
| Window readiness (loading, ready, gone): the one wait for a window | `/src/main/window-readiness.ts` |
| Windows environment backfill (`reconstructWindowsEnv`): restores missing system variables at startup | `/src/main/windows-env.ts` |
| Async worker (main) | `/src/main/worker-host.ts` |
