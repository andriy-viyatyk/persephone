import { app } from "electron";
import type { McpSessionSnapshot } from "../session-snapshots";
import { getBoardDownloadSnapshot, cancelBoardDownload } from "../../board/board-download-service";
import { getBoardRegistrationSnapshot } from "../../board/board-protocol-service";
import { downloadService } from "../../downloads/download-service";
import { networkLogs } from "../../network/network-logger";
import { getRuntimeVersions, getAppVersion } from "../../app/version-service";
import { torService } from "../../network/tor-service";
import { getAppRootPath, getAssetPath } from "../../core/utils";
import { IAiChild, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { MAIN_SCRIPT_DISABLED_MESSAGE, isMainScriptsEnabled } from "./main-script-gate";
import { executeMainScript, MAIN_SCRIPT_TIMEOUT_MS } from "./main-script";
import type { WindowsNode } from "./main-root";
import { pathWatchService } from "../../os/path-watch-service";
import { MainUnseenModeNode } from "./main-unseen-mode";
import { MainSessionNode } from "./main-session";
import { desktopAwareness } from "../../windows/desktop-awareness";
import { getProcessMetricsSnapshot } from "./main-process-metrics";

const CAUTION_TOR_RESTART = "disrupts every Tor browser page in every window; bootstrap takes up to 90 s";
const CAUTION_BOARD_CANCEL = "deletes the partial download";
const CAUTION_NETWORK_CLEAR = "clears the log irreversibly";
const CAUTION_SCRIPT = "runs code in the main process; can freeze or kill the whole app";

const MAIN_MEMBERS: readonly IAiMember[] = [
    { name: "windows", kind: "property", node: true, summary: "Same collection as the root windows." },
    { name: "mcp", kind: "property", node: true, summary: "MCP server state and sessions." },
    { name: "tor", kind: "property", node: true, summary: "Tor daemon status and restart." },
    { name: "boards", kind: "property", node: true, summary: "Board protocol registrations and archive downloads." },
    { name: "downloads", kind: "property", node: true, summary: "Download snapshots (read-only)." },
    { name: "networkLog", kind: "property", node: true, summary: "Browser network metadata by key; no Incognito or Tor pages." },
    { name: "runtime", kind: "property", node: true, summary: "Versions, paths, uptime, per-process memory." },
    { name: "script", kind: "property", node: true, summary: "Settings-gated main-process script execution." },
    { name: "watchers", kind: "property", node: true, summary: "Path-watch diagnostics." },
    { name: "unseenMode", kind: "property", node: true, summary: "Temporary background-throttling control." },
    { name: "session", kind: "property", node: true, summary: "Desktop session lock state." },
];

const WATCHERS_MEMBERS: readonly IAiMember[] = [
    { name: "summary", kind: "property", summary: "Watcher, subscription and waiting counts; aggregate events, batches, rescans." },
    { name: "watchers", kind: "property", summary: "OS watchers (at most 100)." },
    { name: "subscriptions", kind: "property", summary: "Subscriptions with owner and served root (at most 100); waiting while the target is gone or unreachable." },
    { name: "recentMoves", kind: "property", summary: "Latest confirmed intent moves (at most 100)." },
    { name: "pendingMoves", kind: "property", summary: "Live move intents with phase and expiry (at most 256)." },
    { name: "recent", kind: "method", signature: "recent(limit = 50)", summary: "Recent raw events and batches (500-entry ring buffer)." },
];

const MCP_MEMBERS: readonly IAiMember[] = [
    { name: "running", kind: "property", summary: "Whether the MCP HTTP server is running." },
    { name: "url", kind: "property", summary: "The loopback MCP endpoint URL." },
    { name: "clientCount", kind: "property", summary: "Number of active MCP sessions." },
    { name: "sessions", kind: "property", summary: "Per session: ordinal, idPrefix (8 chars), lastActivity, idleMs." },
];

const TOR_MEMBERS: readonly IAiMember[] = [
    { name: "status", kind: "property", summary: "Running, pending, activePartitions, port, executable configuration." },
    { name: "restart", kind: "method", signature: "restart(partition)", summary: "Restart the shared Tor daemon; partition must be one of status.activePartitions.", caution: CAUTION_TOR_RESTART },
];

const BOARD_MEMBERS: readonly IAiMember[] = [
    { name: "protocol", kind: "property", summary: "Live board protocol registrations." },
    { name: "downloads", kind: "property", node: true, summary: "In-flight board archive downloads." },
];

const BOARD_DOWNLOAD_MEMBERS: readonly IAiMember[] = [
    { name: "activeCount", kind: "property", summary: "Number of in-flight board archive downloads." },
    { name: "installIds", kind: "property", summary: "Opaque install ids for in-flight board archive downloads." },
    { name: "cancel", kind: "method", signature: "cancel(installId)", summary: "Abort one in-flight board archive download.", caution: CAUTION_BOARD_CANCEL },
];

const DOWNLOAD_MEMBERS: readonly IAiMember[] = [
    { name: "getDownloads", kind: "method", signature: "getDownloads()", summary: "Download entries; status awaitingPath means transferred but waiting for a save location; a failed entry with canSaveAgain still holds the finished file." },
];

const NETWORK_MEMBERS: readonly IAiMember[] = [
    { name: "keys", kind: "property", summary: "Log keys with entry counts; Incognito and Tor pages are not listed." },
    { name: "get", kind: "method", signature: "get(key, limit = 20)", summary: "Recent request metadata, no headers or bodies; URLs may carry query data. Private key: [], like unknown." },
    { name: "clear", kind: "method", signature: "clear(key)", summary: "Clear one page's log; does nothing for a private or unknown key.", caution: CAUTION_NETWORK_CLEAR },
];

const RUNTIME_MEMBERS: readonly IAiMember[] = [
    { name: "appVersion", kind: "property", summary: "Persephone version." },
    { name: "electron", kind: "property", summary: "Electron version." },
    { name: "chrome", kind: "property", summary: "Chrome version." },
    { name: "node", kind: "property", summary: "Node.js version." },
    { name: "isPackaged", kind: "property", summary: "Whether this is a packaged build." },
    { name: "appPath", kind: "property", summary: "Electron app root path." },
    { name: "resourcesDir", kind: "property", summary: "Application resources root." },
    { name: "demoBoardDir", kind: "property", summary: "Bundled Demo board template directory." },
    { name: "paths", kind: "property", summary: "userData, appData, exe, temp, documents, downloads." },
    { name: "uptimeSeconds", kind: "property", summary: "Main-process uptime." },
    { name: "memoryUsage", kind: "property", summary: "Main-process memory usage." },
    { name: "processes", kind: "property", summary: "Memory and CPU of every Electron process, largest first, with the URLs each hosts; Incognito and Tor pages show as [private page]." },
];

const SCRIPT_MEMBERS: readonly IAiMember[] = [
    { name: "execute", kind: "method", signature: "execute(code)", summary: "Evaluate code in the main process; returns the shaped result, isError and consoleLogs.", caution: CAUTION_SCRIPT },
];

const SCRIPT_HELP = `Scope: electron, openWindows, torService, downloadService, boardDownloadService, publishedBoardsService, catalogSourceService, boardCatalogResults, boardCheckoutService, boardPublishService, boardReleaseService, boardProtocol, networkLogger; networkLogger never lists, reads or clears Incognito or Tor pages. boardReleaseService.listBoardPushFiles({ sourceKey, root, boardId, commit, treeHash }), reviewBoardPush(the same; also the tracked changes), push({ sourceKey, root, boardId, commit, treeHash, branch?, include, pullRequest?, message? }), and release({ sourceKey, root, boardId, commit, treeHash, branch?, include, pullRequest?, version, notes? }). Expressions and await work. The ${MAIN_SCRIPT_TIMEOUT_MS / 1000} s timeout cannot cancel a promise (async work keeps running, side effects stay) or interrupt a synchronous loop, which freezes every window until it returns. For versions and memory read main.runtime instead.`;

/** The public MCP server's state; `mcp-http-server.ts` supplies it. */
export interface McpServerStatus {
    isRunning(): boolean;
    url(): string;
    clientCount(): number;
    sessions(): McpSessionSnapshot[];
}

export class MainMcpNode implements IAiVisible {
    constructor(private readonly server: McpServerStatus) {}
    get running() { return this.server.isRunning(); }
    get url() { return this.server.url(); }
    get clientCount() { return this.server.clientCount(); }
    get sessions() { return this.server.sessions(); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainMcp",
            summary: "MCP HTTP server state and sessions.",
            members: MCP_MEMBERS,
            summarize: () => ({ kind: "MainMcp", running: this.running, url: this.url, clientCount: this.clientCount }),
        };
    }
}

export class MainTorNode implements IAiVisible {
    get status() { return torService.getStatus(); }

    restart(partition: string) {
        if (!this.status.activePartitions.includes(partition)) {
            return Promise.resolve({ success: false, error: `No active Tor partition named "${partition}".` });
        }
        return torService.restart(partition);
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainTor",
            summary: "Shared Tor daemon status and restart.",
            members: TOR_MEMBERS,
            summarize: () => ({ kind: "MainTor", ...this.status }),
        };
    }
}

export class MainBoardDownloadsNode implements IAiVisible {
    get activeCount() { return getBoardDownloadSnapshot().activeCount; }
    get installIds() { return getBoardDownloadSnapshot().installIds; }

    cancel(installId: string): { success: boolean; error?: string } {
        if (!this.installIds.includes(installId)) return { success: false, error: `No active board download named "${installId}".` };
        cancelBoardDownload(installId);
        return { success: true };
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainBoardDownloads",
            summary: "In-flight board archive downloads.",
            members: BOARD_DOWNLOAD_MEMBERS,
            summarize: () => ({ kind: "MainBoardDownloads", ...getBoardDownloadSnapshot() }),
        };
    }
}

export class MainBoardsNode implements IAiVisible {
    readonly downloads = new MainBoardDownloadsNode();
    get protocol() { return getBoardRegistrationSnapshot(); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainBoards",
            summary: "Board protocol registrations and archive downloads.",
            members: BOARD_MEMBERS,
            summarize: () => ({ kind: "MainBoards", protocol: this.protocol, downloads: getBoardDownloadSnapshot() }),
        };
    }
}

export class MainDownloadsNode implements IAiVisible {
    getDownloads() { return downloadService.getDownloads(); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainDownloads",
            summary: "Read-only download snapshots; to change downloads use the renderer's downloads.",
            members: DOWNLOAD_MEMBERS,
            summarize: () => ({ kind: "MainDownloads", downloads: this.getDownloads() }),
        };
    }
}

export class MainNetworkLogNode implements IAiVisible {
    get keys() { return networkLogs.forAgent.getSnapshot().keys; }
    get(key: string, limit = 20) { return networkLogs.forAgent.get(key, limit); }
    clear(key: string) { networkLogs.forAgent.clear(key); return { ok: true }; }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainNetworkLog",
            summary: "Browser network metadata by registration key; Incognito and Tor pages are not listed.",
            members: NETWORK_MEMBERS,
            summarize: () => ({ kind: "MainNetworkLog", keys: this.keys }),
        };
    }
}

export class MainRuntimeNode implements IAiVisible {
    get snapshot() {
        const versions = getRuntimeVersions();
        return {
            appVersion: getAppVersion(),
            ...versions,
            isPackaged: app.isPackaged,
            appPath: app.getAppPath(),
            resourcesDir: getAppRootPath(),
            demoBoardDir: getAssetPath("demo-board"),
            paths: {
                userData: app.getPath("userData"),
                appData: app.getPath("appData"),
                exe: app.getPath("exe"),
                temp: app.getPath("temp"),
                documents: app.getPath("documents"),
                downloads: app.getPath("downloads"),
            },
            uptimeSeconds: process.uptime(),
            memoryUsage: process.memoryUsage(),
        };
    }

    get appVersion() { return this.snapshot.appVersion; }
    get electron() { return this.snapshot.electron; }
    get chrome() { return this.snapshot.chrome; }
    get node() { return this.snapshot.node; }
    get isPackaged() { return this.snapshot.isPackaged; }
    get appPath() { return this.snapshot.appPath; }
    get resourcesDir() { return this.snapshot.resourcesDir; }
    get demoBoardDir() { return this.snapshot.demoBoardDir; }
    get paths() { return this.snapshot.paths; }
    get uptimeSeconds() { return this.snapshot.uptimeSeconds; }
    get memoryUsage() { return this.snapshot.memoryUsage; }
    get processes() { return getProcessMetricsSnapshot(); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainRuntime",
            summary: "Versions, paths, uptime and memory diagnostics.",
            members: RUNTIME_MEMBERS,
            summarize: () => ({ kind: "MainRuntime", ...this.snapshot }),
        };
    }
}

export class MainScriptNode implements IAiVisible {
    execute(code: string) { return executeMainScript(String(code ?? "")); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainScript",
            summary: "Main-process script execution, off unless Settings → MCP Server → \"Allow main-process scripts\" is checked (on by default only in development builds).",
            members: SCRIPT_MEMBERS,
            help: SCRIPT_HELP,
            restricted: () => isMainScriptsEnabled() ? undefined : MAIN_SCRIPT_DISABLED_MESSAGE,
            summarize: () => isMainScriptsEnabled()
                ? { kind: "MainScript", enabled: true }
                : { kind: "MainScript", enabled: false, note: MAIN_SCRIPT_DISABLED_MESSAGE },
        };
    }
}

export class MainWatchersNode implements IAiVisible {
    get summary() { return pathWatchService.getSummary(); }
    get watchers() { return pathWatchService.getWatchers(); }
    get subscriptions() { return pathWatchService.getSubscriptions(); }
    get recentMoves() { return pathWatchService.getRecentMoves(); }
    get pendingMoves() { return pathWatchService.getPendingMoves(); }
    recent(limit = 50) { return pathWatchService.getRecent(limit); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainWatchers",
            summary: "Read-only path-watch service diagnostics.",
            members: WATCHERS_MEMBERS,
            summarize: () => ({ kind: "MainWatchers", summary: this.summary, recentMoves: this.recentMoves, pendingMoves: this.pendingMoves }),
        };
    }
}

export class MainNode implements IAiVisible {
    readonly mcp: MainMcpNode;
    readonly tor = new MainTorNode();
    readonly boards = new MainBoardsNode();
    readonly downloads = new MainDownloadsNode();
    readonly networkLog = new MainNetworkLogNode();
    readonly runtime = new MainRuntimeNode();
    readonly script = new MainScriptNode();
    readonly watchers = new MainWatchersNode();
    readonly unseenMode = new MainUnseenModeNode();
    readonly session = new MainSessionNode(desktopAwareness);

    constructor(readonly windows: WindowsNode, mcpStatus: McpServerStatus) {
        this.mcp = new MainMcpNode(mcpStatus);
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Main",
            summary: "Process-wide diagnostics and gated scripting; the path is main, never windows[i].main.",
            members: MAIN_MEMBERS,
            children: (): readonly IAiChild[] => MAIN_MEMBERS.map(member => ({ segment: `.${member.name}`, kind: member.name === "windows" ? "Windows" : `Main${member.name[0].toUpperCase()}${member.name.slice(1)}`, summary: member.summary })),
            summarize: () => ({ kind: "Main", services: MAIN_MEMBERS.map(member => member.name) }),
        };
    }
}
