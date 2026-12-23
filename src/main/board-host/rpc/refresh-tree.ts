import type { BoardBridgeConnection } from "../BoardBridgeConnection";
import type { BoardRefreshTreeRequest } from "../../../shared/board/board-tree-request";
import { openWindows } from "../../windows/open-windows";
import { requestRenderer } from "../../ipc/renderer-rpc";

/** Ask the caller renderer first for authorization, then refresh every other live, renderer-ready window. */
export async function refreshBoardTrees(
    entry: BoardBridgeConnection,
    request: BoardRefreshTreeRequest,
): Promise<number> {
    const params = { ...request, boardRoot: entry.root };
    const caller = { webContents: entry.hostWebContents };
    const callerCount = await requestRenderer("refreshTree", params, caller);
    const otherRenderers = openWindows.liveRenderers({ includeBoardMode: false, readyOnly: true })
        .filter((webContents) => webContents !== entry.hostWebContents);
    const counts = await Promise.all(otherRenderers.map((webContents) =>
        // Another window that closes or reloads meanwhile must not fail the caller's refresh.
        requestRenderer("refreshTree", params, { webContents }).catch((): number => 0),
    ));
    return callerCount + counts.reduce((total, count) => total + count, 0);
}
