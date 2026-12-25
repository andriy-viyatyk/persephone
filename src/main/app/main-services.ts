import { protocol } from "electron";
import { PROFILE_SRC_SCHEME } from "../../ipc/browser-network-ipc";
import { AudioBackend } from "../media/audio-backend";
import { TerminalBackend } from "../terminal/terminal-backend";
import { APP_ASSET_SCHEME_PRIVILEGES, registerAppAssetProtocol } from "./app-asset-protocol";
import { audioService } from "../media/audio-service";
import { terminalService } from "../terminal/terminal-service";
import { browserSessions } from "../browser-session/BrowserSessionService";
import { boardDownloadService } from "../board/board-download-service";
import { boardPipeService } from "../board/board-pipe-service";
import { boardTrustService } from "../board/board-trust-service";
import { subscribeBoardTrustConsumers } from "../board/board-trust-subscribers";
import {
    initializeBrowserService,
    initBrowserUserAgent,
} from "../browser/browser-service";
import {
    createBrowserPermissionPromptHandler,
    sendBrowserAiVisionSignal,
} from "../browser/browser-service-composition";
import { logPageOfId, webContentsForRegistrationKey } from "../browser/page-owner";
import { initializeBrowserNetworkService, registerProfileSrcProtocol } from "../network/browser-network-service";
import { BoardServiceBackend } from "../board/board-service-backend";
import { capabilityRouter } from "../capability/capability-router";
import { resolveNetworkResponseBodies, startCdpService } from "../cdp/cdp-service";
import { killAllCommands } from "../processes/command-runner";
import { stopNativeHelpers } from "../processes/native-helper";
import { disposeAllBoardPorts } from "../board/board-bridge";
import { downloadService } from "../downloads/download-service";
import { initHtmlPreviewProtocol } from "./html-preview-protocol";
import { getBoardRootForHost, initBoardProtocol } from "../board/board-protocol-service";
import { initializeRecordingService } from "../media/recording-service";
import { initNetworkLogger } from "../network/network-logger";
import { initSessionRequestHooks } from "../network/session-request-hooks";
import { startTestModeLog, disposeTestModeLog } from "../test-mode/TestModeLog";
import { moduleServiceSupervisor } from "../module-service/module-service-supervisor";
import { flushClipboardHistory, shutdownClipboard } from "../clipboard/clipboard-service";
import { appLifecycle, type Disposer } from "./app-lifecycle";
import { flushBoardStorage } from "../board/board-storage";
import { JsonFileStore } from "../storage/json-file-store";
import { shutdownMneme } from "../processes/mneme-service";
import { shutdownPathWatchService } from "../os/path-watch-service";
import { getPrivateMcpClientCount, shutdownPrivateMcpEndpoint } from "../mcp/private-session-endpoints";
import {
    getMcpClientCount,
    getMcpUrl,
    isMcpHttpServerRunning,
    startMcpHttpServerService,
    stopMcpHttpServer,
} from "../mcp/mcp-http-server";
import { openWindows } from "../windows/open-windows";
import { initPermissionPolicy } from "../permissions/permission-policy-service";
import { reconstructWindowsEnv } from "./windows-env";
import { registerSessionSrcProtocol } from "../network/session-src-protocol";
import { registerTorSrcProtocol } from "../network/tor-src-protocol";
import { trayService } from "../windows/tray-service";
import { getAudioCaptureCount, subscribeAudioCaptureCount } from "../media/audio-capture-state";
import { startPipeServer, stopPipeServer } from "./pipe-server";
import { stopVideoStreamServer } from "../media/video-stream-server";
import { torService } from "../network/tor-service";
import * as versionService from "./version-service";
import { publishedBoardsService } from "../board/published-boards-service";
import { errMessage } from "../../shared/utils";
import { removeStaleDataTemporaries } from "../storage/data-temporaries";
import { appPartition, fileAccessPersistPartition } from "../core/constants";
import { dispatchStartupLaunch } from "./launch-dispatch";
import { siteExtensionTrustService } from "../site-extensions/site-extension-trust-service";
import { toolsetTrustService } from "../toolsets/toolset-trust-service";
import { capabilityBackendRegistry, type CapabilityBackendRegistryStartDependencies } from "../capability/capability-backend-registry";
import type { PermissionPolicyStartDependencies } from "../permissions/permission-policy-service";
import { unseenMode } from "../windows/unseen-mode";
import { desktopAwareness } from "../windows/desktop-awareness";
import { desktopPlacement } from "../test-mode/desktop-placement";
import { catalogScheduler } from "../board-catalog/catalog-scheduler";
import { keepScreenAwake } from "../windows/keep-screen-awake";

export interface MainService {
    start?(): void | Promise<void>;
    dispose?(): void | Promise<void>;
}

export type MainServicePhase =
    | "setup-before-certificate"
    | "setup-after-certificate-before-ipc"
    | "setup-after-ipc"
    | "ready";
export type MainServiceDisposalPhase = "before-gate" | "quit";

interface MainServiceRow {
    readonly name: string;
    readonly service: MainService;
    readonly startPhase?: MainServicePhase;
    readonly disposalPhase?: MainServiceDisposalPhase;
    /** The app cannot run without it: a failed start ends the app. */
    readonly required?: true;
}

function withStartDependencies<TDependencies>(
    start: (dependencies: TDependencies) => void | Promise<void>,
    dependencies: TDependencies,
): MainService {
    return { start: () => start(dependencies) };
}

const browserCompositionDependencies = {
    cdp: {
        getWebContents: webContentsForRegistrationKey,
        onAiVisionSignal: sendBrowserAiVisionSignal,
    },
    networkLogger: {
        resolvePage: logPageOfId,
        resolveResponseBodies: resolveNetworkResponseBodies,
    },
};

function broadcastMcpStatus(): void {
    openWindows.send("eMcpStatusChanged", {
        running: isMcpHttpServerRunning(),
        url: getMcpUrl(),
        clientCount: getMcpClientCount(),
        inAppAgentCount: getPrivateMcpClientCount(),
    });
}

function startBrowserComposition(dependencies: typeof browserCompositionDependencies): void {
    initializeBrowserService();
    startCdpService(dependencies.cdp);
    initNetworkLogger(dependencies.networkLogger);
    initSessionRequestHooks();
}

const mainServiceTable: readonly MainServiceRow[] = [
    {
        name: "virtual desktop placement",
        service: { start: () => desktopPlacement.start(), dispose: () => desktopPlacement.dispose() },
        startPhase: "setup-before-certificate",
        disposalPhase: "quit",
    },
    {
        name: "unseen mode",
        service: { start: () => unseenMode.start(), dispose: () => unseenMode.dispose() },
        startPhase: "setup-before-certificate",
        disposalPhase: "quit",
    },
    {
        name: "desktop awareness",
        service: { start: () => desktopAwareness.start(), dispose: () => desktopAwareness.dispose() },
        startPhase: "setup-before-certificate",
        disposalPhase: "quit",
    },
    {
        name: "board origin lookup",
        service: { start: () => openWindows.setBoardOriginLookup(getBoardRootForHost) },
        startPhase: "setup-before-certificate",
    },
    {
        name: "browser sessions",
        service: { dispose: () => browserSessions.dispose() },
        disposalPhase: "quit",
    },
    {
        name: "native helpers",
        service: { dispose: () => stopNativeHelpers() },
        disposalPhase: "before-gate",
    },
    {
        name: "audio",
        service: { start: () => audioService.initialize(), dispose: () => audioService.dispose() },
        startPhase: "setup-before-certificate",
        disposalPhase: "quit",
    },
    {
        name: "terminal",
        service: { start: () => terminalService.initialize(), dispose: () => terminalService.dispose() },
        startPhase: "setup-before-certificate",
        disposalPhase: "quit",
    },
    {
        name: "capability routing",
        service: {
            start: () => {
                const dependencies: CapabilityBackendRegistryStartDependencies = {
                    audioBackend: new AudioBackend(audioService),
                    terminalBackend: new TerminalBackend(terminalService),
                    boardServiceBackend: new BoardServiceBackend(moduleServiceSupervisor, capabilityRouter),
                    serviceOwnerTracker: (boardRoot, onClosed) => moduleServiceSupervisor.trackServiceOwner(boardRoot, onClosed),
                };
                capabilityBackendRegistry.start(dependencies);
            },
        },
        startPhase: "setup-before-certificate",
    },
    {
        name: "module-service settings listener",
        service: { start: () => moduleServiceSupervisor.boardSettings.start() },
        startPhase: "setup-before-certificate",
    },
    {
        name: "permission policy",
        required: true,
        service: withStartDependencies((dependencies: PermissionPolicyStartDependencies) => initPermissionPolicy(dependencies), {
            promptHandler: createBrowserPermissionPromptHandler(),
            audioWindowTargetResolver: () => audioService.windowContents,
        }),
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "browser user agent",
        service: { start: initBrowserUserAgent },
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "board trust consumers",
        required: true,
        service: { start: subscribeBoardTrustConsumers },
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "board trust initialization",
        service: {
            start: () => {
                void boardTrustService.init().catch((error: unknown) => {
                    console.error(`Board trust initialization failed: ${errMessage(error)}`);
                });
            },
        },
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "site-extension trust initialization",
        service: {
            start: () => {
                void siteExtensionTrustService.init().catch((error: unknown) => {
                    console.error(`Site extension trust initialization failed: ${errMessage(error)}`);
                });
            },
        },
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "toolset trust initialization",
        service: {
            start: () => {
                void toolsetTrustService.init().catch((error: unknown) => {
                    console.error(`Toolset trust initialization failed: ${errMessage(error)}`);
                });
            },
        },
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "Windows environment",
        service: { start: reconstructWindowsEnv },
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "privileged protocol schemes",
        required: true,
        service: {
            start: () => {
                protocol.registerSchemesAsPrivileged([
                    APP_ASSET_SCHEME_PRIVILEGES,
                    {
                        // Tor-routed remote resources for renderer-drawn content.
                        scheme: "tor-src",
                        privileges: { standard: true, secure: true, supportFetchAPI: true },
                    },
                    {
                        // Proxied-profile routed remote resources for renderer-drawn content.
                        scheme: PROFILE_SRC_SCHEME,
                        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
                    },
                    {
                        // Short-lived private-session capabilities for claimed browser downloads.
                        scheme: "session-src",
                        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
                    },
                    {
                        // Board delivery is governed by the CSP set by the board handler.
                        scheme: "board",
                        privileges: { standard: true, secure: true, supportFetchAPI: true },
                    },
                    {
                        // Preview documents have their own CSP instead of inheriting the app window's.
                        scheme: "html-preview",
                        privileges: { standard: true, secure: true, supportFetchAPI: true },
                    },
                ]);
            },
        },
        startPhase: "setup-after-certificate-before-ipc",
    },
    {
        name: "browser service",
        required: true,
        service: withStartDependencies(startBrowserComposition, browserCompositionDependencies),
        startPhase: "setup-after-ipc",
    },
    {
        name: "browser network service",
        required: true,
        service: { start: initializeBrowserNetworkService },
        startPhase: "setup-after-ipc",
    },
    {
        name: "download service",
        service: { start: () => downloadService.init(), dispose: () => downloadService.dispose() },
        startPhase: "setup-after-ipc",
        disposalPhase: "quit",
    },
    {
        name: "Tor",
        service: { dispose: () => torService.shutdown() },
        disposalPhase: "quit",
    },
    {
        name: "command runner",
        service: { dispose: killAllCommands },
        disposalPhase: "quit",
    },
    {
        name: "board ports",
        service: { dispose: disposeAllBoardPorts },
        disposalPhase: "quit",
    },
    {
        name: "ready protocol handlers",
        required: true,
        service: {
            start: () => {
                registerAppAssetProtocol(appPartition);
                registerAppAssetProtocol(fileAccessPersistPartition);
                registerTorSrcProtocol(appPartition);
                registerSessionSrcProtocol(appPartition);
                registerProfileSrcProtocol(appPartition);
                initBoardProtocol(appPartition);
                initHtmlPreviewProtocol(appPartition);
            },
        },
        startPhase: "ready",
    },
    {
        name: "recording service",
        service: {
            start: async () => {
                try {
                    await initializeRecordingService();
                } catch (error: unknown) {
                    console.error(`Recording cleanup initialization failed: ${errMessage(error)}`);
                }
            },
        },
        startPhase: "ready",
    },
    {
        name: "stale data temporaries",
        service: {
            start: () => {
                void removeStaleDataTemporaries().catch((error: unknown) => {
                    console.warn(`Stale temporary files were not removed: ${errMessage(error)}`);
                });
            },
        },
        startPhase: "ready",
    },
    {
        name: "test-mode logs",
        service: { start: startTestModeLog, dispose: disposeTestModeLog },
        startPhase: "ready",
        disposalPhase: "quit",
    },
    {
        name: "window restoration",
        required: true,
        service: {
            start: dispatchStartupLaunch,
        },
        startPhase: "ready",
    },
    {
        name: "tray setup",
        service: {
            start: () => trayService.start({
                anyVisible: openWindows.anyVisible,
                hideWindows: openWindows.hideWindows,
                showWindows: openWindows.showWindows,
                requestQuit: openWindows.requestQuit,
                audioCaptureCount: () => getAudioCaptureCount().count,
                subscribeAudioCaptureCount,
            }),
        },
        startPhase: "ready",
    },
    {
        name: "pipe server",
        service: { start: startPipeServer, dispose: stopPipeServer },
        startPhase: "ready",
        disposalPhase: "quit",
    },
    {
        name: "startup maintenance",
        service: {
            start: () => {
                setTimeout(() => {
                    void publishedBoardsService.getPublishedBoards();
                    void boardDownloadService.cleanDownloadsFolder();
                }, 5000);
            },
        },
        startPhase: "ready",
    },
    {
        name: "update checks",
        service: { start: () => versionService.startUpdateChecks(), dispose: () => versionService.stopUpdateChecks() },
        startPhase: "ready",
        disposalPhase: "quit",
    },
    {
        name: "board catalog refresh scheduler",
        service: { start: () => catalogScheduler.start(), dispose: () => catalogScheduler.dispose() },
        startPhase: "ready",
        disposalPhase: "quit",
    },
    {
        name: "MCP HTTP server",
        service: { dispose: stopMcpHttpServer },
        disposalPhase: "quit",
    },
    {
        name: "board pipe",
        service: { dispose: () => boardPipeService.dispose() },
        disposalPhase: "quit",
    },
    {
        name: "video stream",
        service: { dispose: stopVideoStreamServer },
        disposalPhase: "quit",
    },
    {
        name: "Mneme",
        service: { dispose: shutdownMneme },
        disposalPhase: "quit",
    },
    {
        name: "keep screen awake",
        service: { dispose: () => keepScreenAwake.dispose() },
        disposalPhase: "quit",
    },
    {
        name: "clipboard",
        service: { dispose: shutdownClipboard },
        disposalPhase: "quit",
    },
    {
        name: "path watch",
        service: { dispose: shutdownPathWatchService },
        disposalPhase: "before-gate",
    },
    {
        name: "private MCP endpoint",
        service: {
            ...withStartDependencies(startMcpHttpServerService, { statusChanged: broadcastMcpStatus }),
            dispose: shutdownPrivateMcpEndpoint,
        },
        startPhase: "setup-after-certificate-before-ipc",
        disposalPhase: "before-gate",
    },
];

for (const row of mainServiceTable) {
    if (!row.service.start && !row.service.dispose) {
        throw new Error(`Main service "${row.name}" must start, dispose, or both.`);
    }
}

/** Starts one row. A required row's failure is thrown; any other is logged and the start goes on. */
function startRow(row: MainServiceRow): Promise<void> | undefined {
    if (appLifecycle.isDisposing) return undefined;
    const failed = (error: unknown): void => {
        console.error(`Main service "${row.name}" failed to start: ${errMessage(error)}`);
        if (row.required) throw new Error(`${row.name}: ${errMessage(error)}`, { cause: error });
    };
    try {
        const result = row.service.start?.();
        return result ? Promise.resolve(result).catch(failed) : undefined;
    } catch (error) {
        failed(error);
        return undefined;
    }
}

export function startMainServices(phase: MainServicePhase): Promise<void> {
    let pending: Promise<void> | undefined;
    for (const row of mainServiceTable) {
        if (row.startPhase !== phase || !row.service.start) continue;
        pending = pending ? pending.then(() => startRow(row)) : startRow(row);
    }
    return pending ?? Promise.resolve();
}

/** Everything to release on exit, in the order it is started. */
export function mainDisposers(): Disposer[] {
    const rows = (phase: MainServiceDisposalPhase): Disposer[] => mainServiceTable
        .filter((row) => row.disposalPhase === phase && row.service.dispose)
        .map((row) => ({ name: row.name, dispose: () => row.service.dispose?.() }));
    return [
        ...rows("before-gate"),
        { name: "module services", dispose: () => moduleServiceSupervisor.disposeAll() },
        { name: "board storage", dispose: flushBoardStorage },
        ...rows("quit").reverse(),
    ];
}

/** Writes that are not finished when the call that started them returns, a disposer's included. */
export function drainMainWrites(): Promise<unknown> {
    return Promise.all([JsonFileStore.drainSaves(), flushClipboardHistory()]);
}
