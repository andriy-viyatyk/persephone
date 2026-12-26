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
| Start, quit and disposal state (launch hold, quit cancel, the one disposal run) | `/src/main/app/app-lifecycle.ts` |
| Application profile parsing and renderer metadata/default-port helpers | `/src/main/app/application-profile.ts`, `/src/shared/application-profile.ts` |
| Isolated HTML preview origin (per-preview content and storage lifecycle; live root HTML plus folder-confined sibling resources under a preview CSP) | `/src/main/app/html-preview-protocol.ts` |
| Main audio capability channel owner (authorization rechecks, hidden window lifecycle, per-caller channels and capture indicator count) | `/src/main/media/audio-service.ts`, `/src/main/media/audio-capture-state.ts` |
| File-clipboard service (main; Windows CF_HDROP via snip and Linux `text/uri-list` plus GNOME cut convention) | `/src/main/clipboard/clip-service.ts`, `/src/main/clipboard/clip-service-linux.ts`, `/src/main/clipboard/clip-service-windows.ts` |
| Clipboard history service (main; platform capture backend and serialized operations; unavailable on Linux) | `/src/main/clipboard/clipboard-service.ts`, `/src/main/clipboard/clipboard-watch-ping.ts`, `/src/main/clipboard/clipboard-history-store.ts` |
| Which copy is private and stays out of clipboard histories (browser page, or the page in front of an app window) | `/src/main/clipboard/private-copy.ts` |
| Linux direct command-line parser for process execution | `/src/main/processes/command-line-linux.ts` |
| Command runner in main: spawn, tree kill, jobId registry, `JobProcess`, `startJobTo`, `startNodeJobTo`, `getJobsBySinkIds` | `/src/main/processes/command-runner.ts` |
| Killing the whole process tree of a child this app started (`processTree`, Windows and Linux backends) | `/src/main/os/process-tree.ts`, `/src/main/os/process-tree-windows.ts`, `/src/main/os/process-tree-linux.ts` |
| Removing a file only when no process has it open (`openFiles`, Windows and Linux backends) | `/src/main/os/open-file-holder.ts`, `/src/main/os/open-file-holder-windows.ts`, `/src/main/os/open-file-holder-linux.ts` |
| Electron's unpatched `fs` (`originalFs`), for which an `.asar` file is a file | `/src/main/os/original-fs.ts` |
| Main constants (session partitions), file icon cache and per-window state files | `/src/main/core/constants.ts`, `/src/main/os/fileIconCache.ts`, `/src/main/windows/window-states.ts` |
| Messages about unreadable data files, and cleanup of temporary files at start | `/src/main/storage/data-file-notices.ts`, `/src/main/storage/data-temporaries.ts` |
| Platform session-lock state and live per-window desktop visibility | `/src/main/windows/desktop-awareness.ts`, `/src/main/windows/desktop-awareness-linux.ts` |
| Native dialog folder memory per dialog kind (`resolveDefaultPath` owns the precedence of caller path, remembered folder and `location`) | `/src/main/windows/dialog-folder-memory.ts` |
| Main's small machine state (window sizes, dialog folders, check times, catalog cache) in `appState.json`, and the one-time import of `config.json` | `/src/main/storage/app-state-store.ts` |
| Default-browser registration owner and backends (Windows registry; Linux XDG registration/check/removal; the Windows shell is told through `koffi`) | `/src/main/os/browser-registration.ts`, `/src/main/os/browser-registration-windows.ts`, `/src/main/os/browser-registration-linux.ts` |
| External executable lookup (Tor, VLC, terminal: configured path validation, default install locations and PATH search, `desktop.executableLookup` backend; detached launch) | `/src/main/os/external-executable.ts`, `/src/main/os/external-executable-windows.ts`, `/src/main/os/external-executable-linux.ts`, `/src/main/network/tor-executable.ts`, `/src/shared/windows-executable-lookup.ts` |
| Windows pre-checks before the OS trash (no bin, bin off, file over capacity, name ending in a dot or space), also for where an item behind a linked folder really is | `/src/main/os/file-trash-windows.ts` |
| Recycle Bin / Trash (`trashPath`): releases the app's watches first and bounds the wait; serves `moveToTrash` and board `trashFile` | `/src/main/os/file-trash.ts` |
| Global audio mute lease owner (composes board leases with local webContents mute state and applies effective mute across managed application contents) | `/src/main/media/global-mute-service.ts` |
| Main-process locale and pack loading (tray and native dialogs) | `/src/main/app/i18n-locale.ts` |
| Main channel delivery: typed consumer port delivery and delivery owner selection | `/src/main/ipc/channel-delivery.ts` |
| Shared main IPC sender authorization (`guardedIpcOn`, `guardedIpcHandle`, `guardedGuestIpcOn`) | `/src/main/ipc/ipc-sender-guard.ts` |
| Main-process JSON persistence (validated load, `notice` message for a kept file, `locked` result, serialized atomic writes, synchronous save path) | `/src/main/storage/json-file-store.ts` |
| App-wide display-sleep blocker lifecycle and state broadcast | `/src/main/windows/keep-screen-awake.ts` |
| One launch dispatcher (pipe messages, second-instance, startup row, `openBoardWindowRequest` and `openNewWindow` IPC entries; `parseLaunchArguments`, `resolveBoardRoot`) | `/src/main/app/launch-dispatch.ts`, `/src/main/app/launch-inputs.ts` |
| Launcher executable path (`getLauncherPath`, shared by shortcuts and registration) | `/src/main/app/launcher-path.ts` |
| Linux desktop entry serialization (shared by the browser handler and board shortcuts) | `/src/main/os/linux-desktop-entry.ts` |
| Linux desktop executable lookup and optional external-tool discovery | `/src/main/os/linux-executable-lookup.ts` |
| "Not read yet" state of a main list that must not be replaced by an empty one | `/src/main/storage/locked-list.ts` |
| Main-owned channel table (quota reservations, finish-once, owner-gone watch, re-authorization) shared by audio and terminal | `/src/main/ipc/main-channel-table.ts` |
| Main-to-renderer RPC request lifecycle (readiness, pending requests, cancellation, timeout selection, renderer lifetime) | `/src/main/ipc/renderer-rpc.ts` |
| Ordered main-process service startup table, required rows and the disposer list | `/src/main/app/main-services.ts` |
| Main-process lifecycle composition root (setup/ready boundaries, Electron listeners, failed start) | `/src/main/app/main-setup.ts` |
| WebAssembly memory errors on Linux: V8 checks the bounds itself, because Electron passes the memory fault on only while `crashReporter` runs | `/src/main/os/linux-wasm-bounds.ts` |
| One-shot app media grants and frame-bound hidden audio-window grants | `/src/main/media/media-grants.ts` |
| Mneme knowledge-base sidecar in main (`mneme.exe` on the shared `SidecarProcess` lifecycle) | `/src/main/processes/mneme-service.ts` |
| Per-window native dialog tracking, attention snapshots, and cancellation through the native dialog helper | `/src/main/windows/native-dialog-tracker.ts` |
| Native open, save and folder dialogs shared by IPC and board RPC handlers | `/src/main/windows/native-dialogs.ts` |
| Window creation and persisted bounds (main; BrowserWindow setup and per-window controllers; `window-geometry.ts` owns geometry; `show` / `focus` reload a gone renderer) | `/src/main/windows/open-window.ts`, `/src/main/windows/window-geometry.ts` |
| Window close, hide, quit and test-window lifecycle (`eBeforeQuit`, close-to-tray, persistent window names) | `/src/main/windows/open-windows.ts`, `/src/main/windows/window-names.ts`, `/src/main/mcp/ai-vision/test-window-operations.ts` |
| Native file drag-out in main: Linux `startDrag` and Windows CF_HDROP with shell icons | `/src/main/os/os-drag-service.ts`, `/src/main/os/os-drag-service-linux.ts` |
| Cross-window page move in main (order of the steps, outcome when a window is lost; calls `BoardOwnerLifetime.beginTransfer` for board owners) | `/src/main/windows/page-move.ts`, `/src/main/windows/drag-model.ts`, `/src/renderer/api/pages/page-tab-transfer.ts` |
| Shared path-watch service (main-process `fs.watch` ownership, classified move events, file-identity matching, and bounded diagnostics) | `/src/main/os/path-watch-service.ts` |
| Path-watch disk facts: path identity, canonical path, `probePath` (deleted or unreachable) | `/src/main/os/path-watch-paths.ts` |
| Path-watch recovery schedule for waiting subscriptions (`PathWatchRecovery`) | `/src/main/os/path-watch-recovery.ts` |
| Path-watch batch facts: change classification, identity and announced moves | `/src/main/os/path-watch-changes.ts` |
| Path-watch diagnostics: bounded event history, totals, recent moves | `/src/main/os/path-watch-diagnostics.ts` |
| Window recording files (main): owner-checked sessions, serial chunk writes, media grant; failed recordings are kept (only Cancel or empty deletes); 7-day cleanup | `/src/main/media/recording-service.ts` |
| Resource scopes in main (`ResourceScope`, `BoardScope`, `BoardConnectionScope`, `BoardOwnerScope`; `add`, `addOnce`) | `/src/main/core/resource-scope.ts`, `/src/main/board-host/BoardScope.ts`, `/src/main/board-host/BoardConnectionScope.ts`, `/src/main/board-host/BoardOwnerScope.ts` |
| File-search host: one worker per window, relays progress to the renderer; cancel terminates the worker | `/src/main/processes/search-service.ts` |
| File-search walk in a worker thread: directory walk, include and exclude matchers, line matching, batches, matched-line cap | `/src/main/processes/search-worker.ts` |
| Sidecar process lifecycle for Tor, Mneme and the clipboard watcher: deduped start, readiness timeout, stale-child guard, stop before respawn; `stdin` errors are logged | `/src/main/processes/sidecar-process.ts` |
| Passes the Windows foreground right to the next program that asks (before the snip overlay) | `/src/main/os/windows-foreground.ts` |
| Screen snip service (main; one snip at a time, returns PNG data URL, throws when the helper fails; optionally hides windows for the capture) | `/src/main/processes/snip-service.ts` |
| One-shot runner of the native helper (helper path, spawn, time limit, output limit, quiet calls, stop at quit) | `/src/main/processes/native-helper.ts` |
| Main-process stdout/stderr broken-pipe guard for closed parent consoles | `/src/main/app/stdio-guard.ts` |
| Platform terminal capability backend adapter and channel/session owner | `/src/main/terminal/terminal-backend.ts`, `/src/main/terminal/terminal-service.ts` |
| Terminal launcher (main; owner with request validation, plus Windows console and Linux terminal backends) | `/src/main/terminal/terminal-launcher.ts`, `/src/main/terminal/terminal-launcher-windows.ts`, `/src/main/terminal/terminal-launcher-linux.ts`, `/src/main/terminal/terminal-startup-command.ts` |
| System tray: Show App and Quit menu, click visibility, the one answer to whether the last window may hide to the tray | `/src/main/windows/tray-service.ts`, `/src/main/windows/tray-service-windows.ts`, `/src/main/windows/tray-service-linux.ts` |
| Main-owned scalar UI preferences and renderer cache (snapshot load, synchronous reads, best-effort writes) | `/src/main/storage/ui-preferences.ts`, `/src/renderer/api/ui-preferences.ts` |
| Process-wide unseen-mode throttling and attached browser guest lifecycle | `/src/main/windows/unseen-mode.ts` |
| Killing a utility process that may not have spawned yet | `/src/main/processes/utility-process-kill.ts` |
| Launch argument parsing and open-path validation (including local `file://` operand conversion) | `/src/main/core/utils.ts`, `/src/main/app/launch-operand.ts` |
| Latest release metadata, update-check schedule (hourly look, one successful check a day; a failed check is not counted) and per-platform download-asset selection | `/src/main/app/version-service.ts`, `/src/shared/update-asset-policy.ts` |
| Windows virtual desktop enumeration, COM placement/current-desktop probe, and koffi adapter | `/src/main/windows/virtual-desktop-manager.ts` |
| Key chords that main takes before a page (window zoom, browser page shortcuts); automation asks the same rule to route a key | `/src/main/app-shortcuts.ts` |
| Voice Typing shortcut and session routing per window, right Ctrl tap, text insertion with clipboard fallback | `/src/main/windows/voice-typing-controller.ts` |
| Per-WebContents lifecycle subscriptions sharing one native listener per WebContents and event | `/src/main/ipc/webcontents-lifetime.ts` |
| Reads of a web page that may have crashed: fail at once or when the process goes (`whileAlive`) | `/src/main/ipc/page-crash.ts` |
| Close handshake of one window (`eBeforeQuit`, its answers, the limits after which a window is destroyed) | `/src/main/windows/window-close.ts` |
| Window focus order and reveal (focus history) | `/src/main/windows/window-focus-history.ts` |
| Platform-specific window readiness, position restore and position persistence policy | `/src/main/windows/window-platform-policy.ts` |
| Window readiness (loading, ready, gone): the one wait for a window | `/src/main/windows/window-readiness.ts` |
| Windows environment backfill (`reconstructWindowsEnv`): restores missing system variables at startup | `/src/main/app/windows-env.ts` |
| Async worker (main) | `/src/main/processes/worker-host.ts` |
| Window displays and full screen: list displays, get and set full screen, move a window to a display | `/src/main/windows/window-display-service.ts` |
