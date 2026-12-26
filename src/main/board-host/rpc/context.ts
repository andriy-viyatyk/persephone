import { BrowserWindow, type WebContents } from "electron";
import type { RendererRpcMethod, RendererRpcMethods } from "../../../ipc/renderer-rpc";
import { BoardRoot } from "../../../shared/board/board-root";
import { errMessage } from "../../../shared/utils";
import { boardDisplayName, readBoardManifest } from "../../board/board-manifest-reader";
import { requestRenderer } from "../../ipc/renderer-rpc";
import type { BoardBridgeConnection } from "../BoardBridgeConnection";
import { BoardRpcError } from "./errors";

export async function boardName(entry: BoardBridgeConnection): Promise<string> {
    const root = BoardRoot.from(entry.root);
    return boardDisplayName(root, await readBoardManifest(root));
}

/** The app window that hosts the board; never another window. */
export function ownerWindow(hostWebContents: WebContents): BrowserWindow | undefined {
    return BrowserWindow.fromWebContents(hostWebContents) ?? undefined;
}

/** For a dialog: it must not open over another window when the board's window is gone. */
export function requireOwnerWindow(hostWebContents: WebContents): BrowserWindow {
    const win = ownerWindow(hostWebContents);
    if (!win) throw new BoardRpcError("cancelled", "The board window was closed.");
    return win;
}

export async function hostRequest<M extends RendererRpcMethod>(
    entry: BoardBridgeConnection,
    method: M,
    params: RendererRpcMethods[M]["params"],
    timeoutMs?: number,
): Promise<RendererRpcMethods[M]["result"]> {
    try {
        return await requestRenderer(method, params, { webContents: entry.hostWebContents }, timeoutMs);
    } catch (error: unknown) {
        throw new Error(errMessage(error), { cause: error });
    }
}
