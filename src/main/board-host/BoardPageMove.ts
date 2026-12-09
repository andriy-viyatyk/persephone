import type { PageDescriptor } from "../../shared/persistence";
import { isBoardEditorId } from "../../shared/board/board-editor-id";
import { errMessage } from "../../shared/utils";
import { ensureHostWired } from "../board-bridge";
import { openWindows } from "../open-windows";
import { RENDERER_REQUEST_NO_TIMEOUT, requestRenderer } from "../renderer-rpc";
import { boardOwnerLifetime } from "./BoardOwnerLifetime";

/**
 * Every board owner of the page moves, so its lifetime (busy jobs, page-owned channel sessions) is not
 * released by the source's disposal. The descriptor lists them, busy hidden handles included.
 */
function boardOwnerIds(page: PageDescriptor): string[] {
    return page.editors.filter((editor) => isBoardEditorId(editor.editorId)).map((editor) => editor.id);
}

/** Moves a page between windows and hands its board owners from the source to the target. */
class BoardPageMove {
    public movePageToWindow = async (
        sourceWindowIndex: number,
        targetWindowIndex: number | undefined,
        page: PageDescriptor,
        targetPageId?: string,
        dropPosition?: { x: number; y: number },
    ): Promise<void> => {
        const sourceWindow = openWindows.findWindowDataByIndex(sourceWindowIndex);
        if (!sourceWindow) return;

        // Owners are marked before the source gives the page up, so its disposal cannot release them.
        const transfer = boardOwnerLifetime.beginTransfer(boardOwnerIds(page), sourceWindow.window?.window.webContents.id);
        if (!transfer) return;

        sourceWindow.window?.send("eMovePageOut", page.id);

        try {
            let targetWindow = targetWindowIndex === undefined ? undefined : openWindows.findWindowDataByIndex(targetWindowIndex);
            if (!targetWindow) {
                targetWindow = openWindows.createWindow(targetWindowIndex, dropPosition);
            } else {
                targetWindow.window.focus();
            }

            // The lifetime deadline covers target readiness; the request itself has no timeout of its own.
            const restoredOwnerIds = await requestRenderer(
                "movePageIn",
                { page, targetPageId },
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
    };
}

export const boardPageMove = new BoardPageMove();
