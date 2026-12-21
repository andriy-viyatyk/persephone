import type { PageDescriptor } from "../shared/persistence";
import { errMessage } from "../shared/utils";
import { ensureHostWired } from "./board-bridge";
import { boardOwnerIds, boardOwnerLifetime } from "./board-host/BoardOwnerLifetime";
import { openWindows } from "./open-windows";
import { RENDERER_REQUEST_NO_TIMEOUT, requestRenderer } from "./renderer-rpc";

/** Moves a page between windows; its board owners are handed from the source to the target. */
export async function movePageToWindow(
    sourceWindowIndex: number,
    targetWindowIndex: number | undefined,
    page: PageDescriptor,
    targetPageId?: string,
    dropPosition?: { x: number; y: number },
): Promise<void> {
    const sourceWindow = openWindows.findWindowDataByIndex(sourceWindowIndex);
    if (!sourceWindow) return;

    // Owners are marked before the source gives the page up, so its disposal cannot release them.
    const transfer = boardOwnerLifetime.beginTransfer(boardOwnerIds(page), sourceWindow.window?.window.webContents.id);
    if (!transfer) return;

    try {
        // The source saves the page before giving it up, so the target restores from what was saved.
        const savedPage = await requestRenderer(
            "movePageOut",
            { pageId: page.id },
            { windowIndex: sourceWindowIndex },
            RENDERER_REQUEST_NO_TIMEOUT,
            transfer.signal,
        );
        if (!savedPage) {
            transfer.fail();
            return;
        }

        let targetWindow = targetWindowIndex === undefined ? undefined : openWindows.findWindowDataByIndex(targetWindowIndex);
        if (!targetWindow) {
            targetWindow = openWindows.createWindow(targetWindowIndex, dropPosition);
        } else {
            targetWindow.window.focus();
        }

        // The lifetime deadline covers target readiness; the request itself has no timeout of its own.
        const restoredOwnerIds = await requestRenderer(
            "movePageIn",
            { page: savedPage, targetPageId },
            { windowIndex: targetWindow.index },
            RENDERER_REQUEST_NO_TIMEOUT,
            transfer.signal,
        );
        const targetContents = targetWindow.window?.window.webContents;
        if (!restoredOwnerIds || !targetContents || targetContents.isDestroyed()) {
            transfer.fail();
            return;
        }
        // A hidden handle may never mount a board there, so wire the host for its window loss.
        ensureHostWired(targetContents);
        transfer.confirm(targetContents.id, restoredOwnerIds);
    } catch (error: unknown) {
        console.warn("Page move failed:", errMessage(error));
        transfer.fail();
    }
}
