import type { PageDescriptor } from "../../shared/persistence";
import type { MovePageInResult, RendererRpcMethods } from "../../ipc/renderer-rpc";
import { errMessage } from "../../shared/utils";
import { windowStateLists, windowStateOwns } from "../../shared/window-state";
import { appLifecycle } from "../app/app-lifecycle";
import { ensureHostWired } from "../board/board-bridge";
import { boardOwnerIds, boardOwnerLifetime, type BoardOwnerTransfer } from "../board-host/BoardOwnerLifetime";
import { openWindows, type OpenWindowData } from "./open-windows";
import { RENDERER_REQUEST_NO_TIMEOUT, requestRenderer } from "../ipc/renderer-rpc";
import { WINDOW_READY_TIMEOUT_MS } from "./window-readiness";
import { windowStates } from "./window-states";

/*
 * The one owner of a page's move between windows. A move ends with the page in the target or leaves it in
 * the source: the target is ready before the source is asked, the source remembers what it gave up, and it
 * is told the outcome. No step has a deadline after the source gave the page up: a late answer would leave
 * two owners, so each wait ends with an answer or with the loss of a window. The renderer half is
 * `PageTransfer`.
 */

const activeMoves = new Set<string>();

/** True until the source of this page's move has been told the outcome. */
export function isPageMoveActive(pageId: string): boolean {
    return activeMoves.has(pageId);
}

interface Move {
    sourceIndex: number;
    /** As the drag or the menu described the page; the source returns it as saved. */
    page: PageDescriptor;
    targetPageId?: string;
}

interface Target {
    index: number;
    window: NonNullable<OpenWindowData["window"]>;
    /** This move created the window. */
    created: boolean;
}

export async function movePageToWindow(
    sourceWindowIndex: number,
    targetWindowIndex: number | undefined,
    page: PageDescriptor,
    targetPageId?: string,
    dropPosition?: { x: number; y: number },
): Promise<void> {
    if (!openWindows.findWindowDataByIndex(sourceWindowIndex)?.window) return;
    if (activeMoves.has(page.id)) return;
    activeMoves.add(page.id);
    let target: Target | undefined;
    let moved = false;
    try {
        target = await prepareTarget(targetWindowIndex, dropPosition);
        if (!target) return;
        moved = await runMove({ sourceIndex: sourceWindowIndex, page, targetPageId }, target);
    } catch (error: unknown) {
        console.warn("Page move failed:", errMessage(error));
    } finally {
        if (target?.created && !moved) closeCreated(target);
        activeMoves.delete(page.id);
    }
}

/** The target window, ready to take a page; `undefined` when there is none, and a created one is closed. */
async function prepareTarget(
    windowIndex: number | undefined,
    dropPosition: { x: number; y: number } | undefined,
): Promise<Target | undefined> {
    if (appLifecycle.isQuitting) return undefined;
    let data = windowIndex === undefined ? undefined : openWindows.findWindowDataByIndex(windowIndex);
    const created = !data?.window;
    if (created) data = openWindows.createWindow(windowIndex, dropPosition);
    const window = data?.window;
    if (!data || !window) return undefined;
    const target: Target = { index: data.index, window, created };
    try {
        // Answered once the target's startup queue ran, so the page does not wait there for its restore.
        await requestRenderer("movePagePrepare", {}, { windowIndex: target.index }, WINDOW_READY_TIMEOUT_MS);
    } catch (error: unknown) {
        console.warn("Page move: the target window is not available:", errMessage(error));
        if (created) closeCreated(target);
        return undefined;
    }
    if (!created) window.window.focus();
    return target;
}

/** The normal close handshake; a window that is already gone is left alone. */
function closeCreated(target: Target): void {
    if (openWindows.findWindowDataByIndex(target.index)?.window !== target.window) return;
    if (!target.window.window.isDestroyed()) target.window.window.close();
}

/** True when the page ended up in the target. */
async function runMove(move: Move, target: Target): Promise<boolean> {
    const source = openWindows.findWindowDataByIndex(move.sourceIndex)?.window?.window.webContents;
    if (!source || source.isDestroyed() || appLifecycle.isQuitting) return false;
    const sourceId = source.id;

    // Owners are marked before the source gives the page up, so its disposal cannot release them.
    const transfer = boardOwnerLifetime.beginTransfer(boardOwnerIds(move.page), sourceId);
    if (!transfer) return false;
    const rollBack = (): void => {
        if (!source.isDestroyed() && !source.isCrashed()) transfer.rollBack(sourceId);
        else transfer.fail();
    };

    try {
        let saved: PageDescriptor | null;
        try {
            saved = await requestRenderer(
                "movePageOut",
                { pageId: move.page.id, targetWindowIndex: target.index },
                { windowIndex: move.sourceIndex },
                RENDERER_REQUEST_NO_TIMEOUT,
            );
        } catch (error: unknown) {
            console.warn("Page move: the source did not give the page up:", errMessage(error));
            rollBack();
            await settleSource(move, { pageId: move.page.id, outcome: "restore" });
            return false;
        }
        if (!saved) {
            rollBack();
            return false;
        }

        if (await deliver(saved, move, target, transfer)) {
            await settleSource(move, { pageId: saved.id, outcome: "moved" });
            return true;
        }
        rollBack();
        await settleSource(move, { pageId: saved.id, outcome: "restore", page: saved });
        return false;
    } finally {
        // The last guard: a transfer that was settled above ignores it.
        transfer.fail();
    }
}

/** Offer the page to the target. True when the target has it; the board owners are then its own. */
async function deliver(
    page: PageDescriptor,
    move: Move,
    target: Target,
    transfer: BoardOwnerTransfer,
): Promise<boolean> {
    const contents = target.window.window.isDestroyed() ? undefined : target.window.window.webContents;
    let reply: MovePageInResult | undefined;
    try {
        reply = await requestRenderer(
            "movePageIn",
            { page, targetPageId: move.targetPageId },
            { windowIndex: target.index },
            RENDERER_REQUEST_NO_TIMEOUT,
        );
    } catch (error: unknown) {
        console.warn("Page move: the target did not answer:", errMessage(error));
    }
    const lost = !contents || contents.isDestroyed() || contents.isCrashed();
    // A request error is not an answer, and a window that is already gone may have dropped what it took:
    // then the target's file says who has the page.
    if (!reply || (reply.accepted && lost)) {
        const state = windowStates.getState(target.index);
        if (state.status !== "ok" || !windowStateOwns(state.value, page.id)) return false;
    } else if (!reply.accepted) {
        return false;
    }
    if (lost || !contents) {
        transfer.fail();
    } else {
        // A hidden handle may never mount a board there, so wire the host for its window loss.
        ensureHostWired(contents);
        // A reloaded target gave no answer: it restores every owner the page lists.
        transfer.confirm(contents.id, reply?.accepted ? reply.ownerIds : boardOwnerIds(page));
    }
    return true;
}

/** Tell the source the outcome; when it cannot be told, do in main what is still needed. */
async function settleSource(move: Move, settle: RendererRpcMethods["movePageSettle"]["params"]): Promise<void> {
    // The second attempt follows a reload, which the request waits for.
    for (let attempt = 0; attempt < 2; attempt++) {
        if (!openWindows.findWindowDataByIndex(move.sourceIndex)?.window) break;
        try {
            await requestRenderer("movePageSettle", settle, { windowIndex: move.sourceIndex }, RENDERER_REQUEST_NO_TIMEOUT);
            return;
        } catch (error: unknown) {
            console.warn("Page move: the source was not told the outcome:", errMessage(error));
        }
    }
    if (settle.outcome === "moved") {
        // A window with a renderer is the only writer of its file; its entry counts as departed anyway.
        if (openWindows.findWindowDataByIndex(move.sourceIndex)?.window) return;
        windowStates.removeDeparted(move.sourceIndex, settle.pageId);
        openWindows.forgetClosedWindow(move.sourceIndex);
    } else if (settle.page) {
        await keepElsewhere(move.sourceIndex, settle.page);
    }
}

/** The source cannot take its page back and its file does not list it: another normal window takes it. */
async function keepElsewhere(sourceIndex: number, page: PageDescriptor): Promise<void> {
    // A marked entry counts here: the source restores it unless the target owns the page.
    const state = windowStates.getState(sourceIndex);
    if (state.status === "ok" && windowStateLists(state.value, page.id)) return;
    // Pages that are in no file (private ones) do not survive a quit.
    if (appLifecycle.isQuitting) return;
    try {
        const other = openWindows.allWindowData()
            .find((data) => !data.boardRoot && data.window && data.index !== sourceIndex);
        const index = other?.index ?? openWindows.ensureNormalWindow().index;
        await openWindows.waitUntilReady(index, { timeoutMs: WINDOW_READY_TIMEOUT_MS });
        await requestRenderer(
            "movePageIn",
            { page, targetPageId: undefined },
            { windowIndex: index },
            RENDERER_REQUEST_NO_TIMEOUT,
        );
    } catch (error: unknown) {
        console.warn("Page move: no window could take the page back:", errMessage(error));
    }
}
