import { app, webContents } from "electron";
import { isPrivatePageSession } from "../../browser/private-session";

/** Longest owner URL reported per process; query strings are dropped before this cut. */
const OWNER_URL_MAX_LENGTH = 160;
/** Reported instead of the URL for a process that hosts an Incognito or Tor page. */
const PRIVATE_PAGE_URL = "[private page]";

export interface ProcessOwnerSnapshot {
    /** Electron WebContents type (window, webview, …), or "frame" for an out-of-process iframe. */
    kind: string;
    /** Origin and path of the loaded URL (query and fragment dropped), or `[private page]` for Incognito and Tor pages. */
    url: string;
}

export interface ProcessMetricSnapshot {
    pid: number;
    /** Chromium process type: Browser, Tab, GPU, Utility, … */
    type: string;
    /** Utility service name (network.mojom.NetworkService, node.mojom.NodeService, …). */
    service?: string;
    name?: string;
    /** Private bytes in MB. Windows only; undefined elsewhere. */
    privateMB?: number;
    workingSetMB: number;
    peakWorkingSetMB: number;
    cpuPercent: number;
    uptimeSeconds: number;
    /** WebContents hosted by this process (a window, a webview guest, a board frame host). */
    owners?: ProcessOwnerSnapshot[];
}

export interface ProcessMetricsSnapshot {
    takenAt: string;
    processCount: number;
    totalPrivateMB?: number;
    totalWorkingSetMB: number;
    processes: ProcessMetricSnapshot[];
}

function toMB(kilobytes: number): number {
    return Math.round(kilobytes / 1024);
}

function ownerUrl(rawUrl: string): string {
    const cut = rawUrl.search(/[?#]/);
    const withoutQuery = cut === -1 ? rawUrl : rawUrl.slice(0, cut);
    return withoutQuery.length > OWNER_URL_MAX_LENGTH
        ? `${withoutQuery.slice(0, OWNER_URL_MAX_LENGTH)}…`
        : withoutQuery;
}

/** OS process ids that host a frame of an Incognito or Tor page (or popup); their URLs are never reported. */
function collectPrivateProcessIds(): Set<number> {
    const ids = new Set<number>();
    for (const contents of webContents.getAllWebContents()) {
        if (contents.isDestroyed() || !isPrivatePageSession(contents.session)) continue;
        for (const frame of contents.mainFrame.framesInSubtree) {
            if (!frame.isDestroyed()) ids.add(frame.osProcessId);
        }
    }
    return ids;
}

function collectOwners(): Map<number, ProcessOwnerSnapshot[]> {
    const owners = new Map<number, ProcessOwnerSnapshot[]>();
    const privateProcessIds = collectPrivateProcessIds();
    for (const contents of webContents.getAllWebContents()) {
        if (contents.isDestroyed()) continue;
        // Walk the frames, not just the WebContents: a board runs in an out-of-process iframe of
        // the window, so its renderer is only reachable as a subframe.
        for (const frame of contents.mainFrame.framesInSubtree) {
            if (frame.isDestroyed()) continue;
            const isMainFrame = frame === contents.mainFrame;
            const list = owners.get(frame.osProcessId) ?? [];
            // Same-process subframes add nothing; one entry per document that owns a process.
            if (!isMainFrame && frame.parent?.osProcessId === frame.osProcessId) continue;
            const url = privateProcessIds.has(frame.osProcessId) ? PRIVATE_PAGE_URL : ownerUrl(frame.url);
            // A webview guest is listed both as its own WebContents and as a frame of its embedder.
            if (list.some((owner) => owner.url === url)) continue;
            list.push({ kind: isMainFrame ? contents.getType() : "frame", url });
            owners.set(frame.osProcessId, list);
        }
    }
    return owners;
}

/** Per-process memory of every Electron process, largest first. */
export function getProcessMetricsSnapshot(): ProcessMetricsSnapshot {
    const owners = collectOwners();
    const now = Date.now();
    const processes = app.getAppMetrics().map((metric): ProcessMetricSnapshot => ({
        pid: metric.pid,
        type: metric.type,
        service: metric.serviceName,
        name: metric.name,
        privateMB: metric.memory.privateBytes === undefined ? undefined : toMB(metric.memory.privateBytes),
        workingSetMB: toMB(metric.memory.workingSetSize),
        peakWorkingSetMB: toMB(metric.memory.peakWorkingSetSize),
        cpuPercent: Math.round(metric.cpu.percentCPUUsage * 10) / 10,
        uptimeSeconds: Math.round((now - metric.creationTime) / 1000),
        owners: owners.get(metric.pid),
    }));
    processes.sort((a, b) => (b.privateMB ?? b.workingSetMB) - (a.privateMB ?? a.workingSetMB));
    const hasPrivate = processes.some((entry) => entry.privateMB !== undefined);
    return {
        takenAt: new Date(now).toISOString(),
        processCount: processes.length,
        totalPrivateMB: hasPrivate ? processes.reduce((sum, entry) => sum + (entry.privateMB ?? 0), 0) : undefined,
        totalWorkingSetMB: processes.reduce((sum, entry) => sum + entry.workingSetMB, 0),
        processes,
    };
}
