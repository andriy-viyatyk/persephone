import type { WebContents } from "electron";
import type { BoardNotifyMsg, BoardToMain } from "../../ipc/board-bridge/port-protocol";
import { sendRendererEvent } from "../../ipc/main/renderer-event-sender";
import { appCallTimeoutRangeMessage, isValidAppCallTimeout } from "../../shared/ai-vision-timeout";
import { BoardRoot } from "../../shared/board/board-root";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import * as boardLog from "../board/board-log";
import { BoardBridgeConnection, type BoardWatchRecord } from "./BoardBridgeConnection";
import type { BoardFrameSessionId, BoardOwnerId } from "../../shared/board/board-ids";

export interface BoardBridgeConnectionsOptions {
    getBoardRootForHost: (host: string) => string | undefined;
    dispatchMessage: (connection: BoardBridgeConnection, data: BoardToMain) => void;
    disposeSink: (ownerId: BoardOwnerId, frameSessionId: BoardFrameSessionId) => void;
    clearBusy: () => void;
    /** What main holds for the host's document itself, beside its connections. */
    releaseHostDocument: (hostWebContentsId: number) => void;
    releaseHostOwners: (hostWebContentsId: number) => void;
    releaseAllOwners: () => void;
}

/** Owns the live connection index and state shared across all board ports. */
export class BoardBridgeConnections {
    private readonly connections = new Map<BoardFrameSessionId, BoardBridgeConnection>(); // keyed by frame session id
    private readonly pendingWatchReservations = new Map<string, number>();
    private readonly wiredHosts = new Set<number>();
    private boardCallTimeoutMs: number | undefined;

    public constructor(private readonly options: BoardBridgeConnectionsOptions) {}

    public get(frameSessionId: BoardFrameSessionId): BoardBridgeConnection | undefined {
        return this.connections.get(frameSessionId);
    }

    public values(): IterableIterator<BoardBridgeConnection> {
        return this.connections.values();
    }

    public entries(): IterableIterator<[BoardFrameSessionId, BoardBridgeConnection]> {
        return this.connections.entries();
    }

    public add(connection: BoardBridgeConnection): void {
        this.connections.set(connection.frameSessionId, connection);
    }

    public isCurrent(connection: BoardBridgeConnection): boolean {
        return this.connections.get(connection.frameSessionId) === connection;
    }

    public currentTimeout(): number | undefined {
        return this.boardCallTimeoutMs;
    }

    public setTimeout(timeoutMs: number): void {
        if (!isValidAppCallTimeout(timeoutMs)) throw new TypeError(appCallTimeoutRangeMessage);
        this.boardCallTimeoutMs = timeoutMs;
    }

    public liveWatches(): BoardWatchRecord[] {
        return [...this.connections.values()].flatMap((connection) => [...connection.watches.values()]);
    }

    public liveWatchCount(rootKey: string): number {
        let count = 0;
        for (const connection of this.connections.values()) {
            for (const record of connection.watches.values()) {
                if (BoardRoot.from(record.boardRoot).key === rootKey) count++;
            }
        }
        return count;
    }

    public reserveWatch(rootKey: string): void {
        this.pendingWatchReservations.set(rootKey, (this.pendingWatchReservations.get(rootKey) ?? 0) + 1);
    }

    public releaseWatch(rootKey: string): void {
        const pending = this.pendingWatchReservations.get(rootKey) ?? 0;
        if (pending <= 1) this.pendingWatchReservations.delete(rootKey);
        else this.pendingWatchReservations.set(rootKey, pending - 1);
    }

    public pendingWatchCount(rootKey: string): number {
        return this.pendingWatchReservations.get(rootKey) ?? 0;
    }

    public removeWatch(connection: BoardBridgeConnection, record: Parameters<BoardBridgeConnection["removeWatch"]>[0], disposeService: boolean): void {
        connection.removeWatch(record, disposeService);
    }

    public disposeBoardPort(frameSessionId: BoardFrameSessionId, reason = "port-disposed"): void {
        const connection = this.connections.get(frameSessionId);
        if (!connection) return;
        connection.dispose(reason);
        if (this.connections.get(frameSessionId) === connection) this.connections.delete(frameSessionId);
        this.options.disposeSink(connection.ownerId, frameSessionId);
    }

    public disposeAllBoardPorts(): void {
        this.options.clearBusy();
        for (const frameSessionId of [...this.connections.keys()]) this.disposeBoardPort(frameSessionId, "app-quit");
        this.options.releaseAllOwners();
        this.wiredHosts.clear();
    }

    /** The host's document is gone (reload): its frames end, the page's owners stay. */
    public reapHostFrames(hostWebContentsId: number): void {
        for (const [frameSessionId, connection] of [...this.connections]) {
            if (connection.hostWebContents.id === hostWebContentsId) this.disposeBoardPort(frameSessionId, "host-gone");
        }
        this.options.releaseHostDocument(hostWebContentsId);
    }

    public reapHost(hostWebContentsId: number): void {
        this.reapHostFrames(hostWebContentsId);
        this.options.releaseHostOwners(hostWebContentsId);
    }

    public reportBoardLoadFailure(hostWebContents: WebContents, root: string, detail: string): void {
        if (root) void boardLog.append(root, "error", detail).catch(() => {});
        try {
            sendRendererEvent(hostWebContents, "eBoardNotify", {
                message: `Board failed to load: ${detail}`,
                type: "error",
            } satisfies BoardNotifyMsg);
        } catch {
            // Window gone — nothing to toast.
        }
    }

    public ensureHostWired(hostWebContents: WebContents): void {
        if (this.wiredHosts.has(hostWebContents.id)) return;
        this.wiredHosts.add(hostWebContents.id);
        hostWebContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
            if (isMainFrame || errorCode === -3 || !validatedURL || !validatedURL.startsWith("board://")) return;
            let host: string;
            try { host = new URL(validatedURL).host; }
            catch { return; }
            const root = this.options.getBoardRootForHost(host);
            if (!root) return;
            this.reportBoardLoadFailure(hostWebContents, root, `${errorCode} ${errorDescription} ${validatedURL}`);
        });
        const hostId = hostWebContents.id;
        onWebContentsGone(hostWebContents, (event) => {
            if (event === "did-navigate") {
                this.reapHostFrames(hostId);
                return;
            }
            this.reapHost(hostId);
            // The subscription survives a crash, so only a destroyed host is wired again.
            if (event === "destroyed") this.wiredHosts.delete(hostId);
        }, { repeat: true });
    }
}
