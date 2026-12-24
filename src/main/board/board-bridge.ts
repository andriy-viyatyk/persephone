/** Main-side composition root for board ports, RPC handlers and lifecycle services. */
import { MessageChannelMain, type WebContents } from "electron";
import { frameEvent } from "../../ipc/board-bridge/frame-protocol";
import type { BoardThemePalette } from "../../ipc/board-bridge/boot";
import type { BoardToMain } from "../../ipc/board-bridge/port-protocol";
import { getBoardRootForHost, releaseBoardRegistrations } from "./board-protocol-service";
import { boardFrameRegistry } from "../board-host/BoardFrameRegistry";
import { cancelBoardDialogs } from "./board-dialog-service";
import { clearCdpTargetState } from "../cdp/cdp-service";
import { BoardBridgeConnection } from "../board-host/BoardBridgeConnection";
import { BoardBridgeConnections } from "../board-host/BoardBridgeConnections";
import { BoardJobRetention } from "../board-host/BoardJobRetention";
import { boardOwnerLifetime } from "../board-host/BoardOwnerLifetime";
import { pageChannelOwners } from "../capability-resume/PageChannelOwners";
import { createBoardEventDispatcher } from "../board-host/rpc/events";
import { createBoardRpcHandlers } from "../board-host/rpc/table";
import { endStaleHostedWatches } from "../board-host/rpc/watch";
import { handleBoardMessage } from "../board-host/rpc/dispatch";
import type { BoardFrameSessionId, BoardOwnerId } from "../../shared/board/board-ids";

const eventDispatcher = createBoardEventDispatcher();
const BOARD_HANDSHAKE_TIMEOUT_MS = 5000;

function dispatchBoardMessage(connection: BoardBridgeConnection, data: BoardToMain): void {
    handleBoardMessage(connection, data, rpcHandlers, eventDispatcher);
}

const jobRetention = new BoardJobRetention({
    hasLivePort: (ownerId) => [...boardConnections.values()].some((entry) => entry.ownerId === ownerId),
}, boardOwnerLifetime);

const boardConnections = new BoardBridgeConnections({
    getBoardRootForHost,
    dispatchMessage: dispatchBoardMessage,
    disposeSink: (ownerId, frameSessionId) => jobRetention.disposeSink(ownerId, frameSessionId),
    clearBusy: () => jobRetention.clearBusy(),
    releaseHostDocument: (hostId) => {
        releaseBoardRegistrations(hostId);
        for (const key of boardFrameRegistry.unregisterHost(hostId)) {
            cancelBoardDialogs(key);
            clearCdpTargetState(key);
        }
    },
    releaseHostOwners: (hostId) => boardOwnerLifetime.releaseHost(hostId),
    releaseAllOwners: () => boardOwnerLifetime.releaseAll(),
});

// The retention callback references the connection collection during teardown.
// The collection is fully constructed before any port can be created or disposed.
const rpcHandlers = createBoardRpcHandlers({
    connections: boardConnections,
    retention: jobRetention,
    currentTimeout: () => boardConnections.currentTimeout(),
});

/** Whole-owner teardown, honored only from the owner's bound host window. */
export function reapBoardOwner(senderId: number, ownerId: BoardOwnerId): void {
    boardOwnerLifetime.reapFrom(senderId, ownerId);
}

/** Setting busy is always allowed; clearing it (which may release the owner) only from the bound host window. */
export function setBoardBusy(senderId: number, ownerId: BoardOwnerId, busy: boolean): void {
    jobRetention.setBoardBusy(senderId, ownerId, busy);
}

export function isBoardOwnerBusy(ownerId: BoardOwnerId): boolean {
    return jobRetention.isBusy(ownerId);
}

export function setBoardCallTimeout(timeoutMs: number): void {
    boardConnections.setTimeout(timeoutMs);
}

export function ensureHostWired(hostWebContents: WebContents): void {
    boardConnections.ensureHostWired(hostWebContents);
}

/** Mint a per-board port pair and deliver its host end to the requesting renderer. */
export function createBoardPort(
    hostWebContents: WebContents,
    frameSessionId: BoardFrameSessionId,
    host: string,
    ownerId: BoardOwnerId,
    hostedPath: string | null,
    token: string,
): void {
    if (boardConnections.get(frameSessionId)) disposeBoardPort(frameSessionId);
    const root = getBoardRootForHost(host) ?? "";
    const { port1, port2 } = new MessageChannelMain();
    const entry = new BoardBridgeConnection({
        frameSessionId,
        port: port2,
        root,
        host,
        ownerId,
        hostWebContents,
        hostedFilePath: hostedPath,
        token,
        dispatchMessage: dispatchBoardMessage,
        isCurrent: (connection) => boardConnections.isCurrent(connection),
        reportLoadFailure: (target, boardRoot, detail) => boardConnections.reportBoardLoadFailure(target, boardRoot, detail),
        liveWatchCount: (rootKey) => boardConnections.liveWatchCount(rootKey),
        pendingWatchCount: (rootKey) => boardConnections.pendingWatchCount(rootKey),
        reserveWatch: (rootKey) => boardConnections.reserveWatch(rootKey),
        releaseWatch: (rootKey) => boardConnections.releaseWatch(rootKey),
        resumeOwner: (connection, bound) => "provider" in bound.caller
            ? pageChannelOwners.ownerFor({ ownerId: connection.ownerId, consumer: bound.caller.provider, registration: bound.registration })
            : undefined,
    });
    boardConnections.add(entry);
    boardOwnerLifetime.bind(ownerId, hostWebContents.id);
    jobRetention.indexOwnerSink(ownerId, frameSessionId);
    entry.start();
    ensureHostWired(hostWebContents);
    entry.startWatchdog(BOARD_HANDSHAKE_TIMEOUT_MS);
    hostWebContents.postMessage("eBoardPort", { frameSessionId }, [port1]);
}

/** Update only the live port created by this host renderer for this exact load. */
export function updateBoardHostedPath(
    hostWebContents: WebContents,
    frameSessionId: BoardFrameSessionId,
    token: string,
    hostedPath: string | null,
): boolean {
    const entry = boardConnections.get(frameSessionId);
    if (!entry) return false;
    const previous = entry.hostedFilePath;
    if (!entry.updateHostedPath(hostWebContents, token, hostedPath)) return false;
    if (previous !== hostedPath) endStaleHostedWatches(entry);
    return true;
}

/** Dispose one port; busy owners retain their jobs until whole-owner teardown. */
export function disposeBoardPort(frameSessionId: BoardFrameSessionId): void {
    boardConnections.disposeBoardPort(frameSessionId);
}

/** Push the current theme to every live board port. */
export function pushThemeToBoards(palette: BoardThemePalette): void {
    for (const entry of boardConnections.values()) {
        try {
            entry.port.postMessage(frameEvent("theme", { palette }));
        } catch {
            // port closed — ignore
        }
    }
}

/** Dispose all board ports and retained jobs during app quit. */
export function disposeAllBoardPorts(): void {
    boardConnections.disposeAllBoardPorts();
}
