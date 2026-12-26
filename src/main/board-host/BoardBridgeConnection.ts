import type { MessagePortMain, WebContents } from "electron";
import type { BoardToMain, BoardFolderEntry } from "../../ipc/board-bridge/port-protocol";
import { BoardRoot } from "../../shared/board/board-root";
import { boardRootDigest } from "../board/board-root-hashes";
import { CapabilityClient } from "../capability/capability-client";
import type { BoundCapability } from "../capability/capability-router";
import type { ResumeOwner } from "../capability-resume/ResumeOwner";
import { detachedError } from "../../shared/channel-resume";
import { BoardConnectionScope } from "./BoardConnectionScope";
import type { BoardFrameSessionId, BoardOwnerId } from "../../shared/board/board-ids";

export interface BoardFolderCursor {
    root: string;
    boardRoot: string;
    frameSessionId: BoardFrameSessionId;
    entries: BoardFolderEntry[];
    offset: number;
    expires: number;
    truncated: boolean;
}

export interface BoardWatchRecord {
    frameSessionId: BoardFrameSessionId;
    watchId: number;
    entry: BoardBridgeConnection;
    boardRoot: string;
    requestedPath: string;
    authorizedPath: string;
    filterScope: { path: string };
    scopeKind: "file" | "folder";
    intent: "read" | "list";
    hostedDocument: boolean;
    recursive: boolean;
    serviceId: string;
    dispose: () => void;
    /** Set by `addWatch`: unregisters the watch from the connection scope when it is removed individually. */
    leaveScope?: () => void;
}

export interface BoardBridgeConnectionOptions {
    frameSessionId: BoardFrameSessionId;
    port: MessagePortMain;
    root: string;
    host: string;
    ownerId: BoardOwnerId;
    hostWebContents: WebContents;
    hostedFilePath: string | null;
    token: string;
    dispatchMessage: (connection: BoardBridgeConnection, data: BoardToMain) => void;
    isCurrent: (connection: BoardBridgeConnection) => boolean;
    reportLoadFailure: (host: WebContents, root: string, detail: string) => void;
    liveWatchCount: (rootKey: string) => number;
    pendingWatchCount: (rootKey: string) => number;
    reserveWatch: (rootKey: string) => void;
    releaseWatch: (rootKey: string) => void;
    resumeOwner: (connection: BoardBridgeConnection, bound: BoundCapability) => ResumeOwner | undefined;
}

/** Identity and lifecycle owner for one main-side board port. */
export class BoardBridgeConnection {
    public readonly frameSessionId: BoardFrameSessionId;
    public readonly port: MessagePortMain;
    public readonly root: string;
    public readonly host: string;
    public readonly ownerId: BoardOwnerId;
    public readonly hostWebContents: WebContents;
    public hostedFilePath: string | null;
    public token: string;
    public connected = false;
    public watchdog: ReturnType<typeof setTimeout> | undefined;
    public readonly watches = new Map<number, BoardWatchRecord>();
    public readonly scope: BoardConnectionScope;
    public readonly capabilities: CapabilityClient;
    public readonly tsProjectRoots = new Set<string>();
    public readonly folderCursors = new Map<string, BoardFolderCursor>();
    private disposed = false;

    public constructor(private readonly options: BoardBridgeConnectionOptions) {
        this.frameSessionId = options.frameSessionId;
        this.port = options.port;
        this.root = options.root;
        this.host = options.host;
        this.ownerId = options.ownerId;
        this.hostWebContents = options.hostWebContents;
        this.hostedFilePath = options.hostedFilePath;
        this.token = options.token;
        this.scope = new BoardConnectionScope(this.frameSessionId);
        this.capabilities = new CapabilityClient({
            owner: this.hostWebContents,
            retainChannelRequests: true,
            caller: () => ({ kind: "board-page", provider: boardRootDigest(BoardRoot.from(this.root)) }),
            resumeOwner: (bound) => this.options.resumeOwner(this, bound),
        });
        // First: every disposal reason (move, reload, close, host loss, quit) is a detach for resumable channels;
        // the release signal comes separately from BoardOwnerLifetime. Keep this registration first.
        this.scope.add(() => this.capabilities.dispose(detachedError()), "capabilities");
        this.scope.add(() => this.folderCursors.clear(), "folder cursors");
    }

    public start(): void {
        this.port.on("message", (event) => {
            this.options.dispatchMessage(this, event.data as BoardToMain);
        });
        this.port.start();
    }

    public startWatchdog(timeoutMs: number): void {
        if (!this.root) return;
        this.watchdog = setTimeout(() => {
            if (!this.connected) {
                this.options.reportLoadFailure(
                    this.hostWebContents,
                    this.root,
                    "board bridge did not connect (the board loaded but its script bridge never initialized)",
                );
            }
        }, timeoutMs);
        this.scope.add(() => {
            if (this.watchdog) {
                clearTimeout(this.watchdog);
                this.watchdog = undefined;
            }
        }, "handshake watchdog");
    }

    public updateHostedPath(host: WebContents, token: string, hostedPath: string | null): boolean {
        if (this.disposed || this.hostWebContents !== host || this.token !== token || host.isDestroyed()) return false;
        this.hostedFilePath = hostedPath;
        return true;
    }

    /** Run the teardown once: the scope runs each resource's own cleanup, then the port closes last. The collection removes the identity afterwards. */
    public dispose(_reason: string): void {
        if (this.disposed) return;
        this.disposed = true;
        this.hostedFilePath = null;
        this.token = "";
        this.scope.dispose();   // see the scope table on BoardScope
        try { this.port.close(); } catch { /* already closed */ }
    }

    public isCurrent(): boolean {
        return !this.disposed && this.options.isCurrent(this);
    }

    public addWatch(record: BoardWatchRecord): void {
        this.watches.set(record.watchId, record);
        record.leaveScope = this.scope.add(() => this.removeWatchInternal(record, true), `watch ${record.watchId}`);
    }

    public getWatch(watchId: number): BoardWatchRecord | undefined {
        return this.watches.get(watchId);
    }

    public liveWatchCount(rootKey: string): number {
        return this.options.liveWatchCount(rootKey);
    }

    public pendingWatchCount(rootKey: string): number {
        return this.options.pendingWatchCount(rootKey);
    }

    public reserveWatch(rootKey: string): void {
        this.options.reserveWatch(rootKey);
    }

    public releaseWatch(rootKey: string): void {
        this.options.releaseWatch(rootKey);
    }

    public removeWatch(record: BoardWatchRecord, disposeService: boolean): void {
        this.removeWatchInternal(record, disposeService);
    }

    private removeWatchInternal(record: BoardWatchRecord, disposeService: boolean): void {
        if (this.watches.get(record.watchId) !== record) return;
        this.watches.delete(record.watchId);
        record.leaveScope?.();   // an individually removed watch must not stay registered
        if (disposeService) record.dispose();
    }
}
