/**
 * A page that an operation works on must be drawn: Chromium produces no frame for a hidden webview or iframe, and then
 * input waits seconds for each step, or a command is never answered. This module owns that rule for automation: the
 * lease of the operation (`IAutomationTarget.acquireRender`), the wait for the first frames, the guard of the user's
 * focus around it, and the limit of a command that only a drawn page answers.
 */
import { codedError, isCoded } from "../../shared/coded-error";
import { errMessage } from "../../shared/utils";
import { isDrawnBehind } from "../core/utils/offstage";
import { holdUserFocus, noteUserFocus } from "./user-focus";
import type { CdpSession } from "./CdpSession";
import type { IAutomationTarget, IRenderLease } from "./types";

/**
 * How long an operation waits for the first frames of a page that it has just had drawn; also the shortest limit of a
 * command that only a drawn page answers, so a short `timeout` does not fail a page that draws.
 */
const FIRST_FRAMES_LIMIT_MS = 2_000;
/** Resolves true when the document has a size and has drawn two frames; the timer answers for a document without. */
const FRAMES_DRAWN = `new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(innerWidth > 0)));
    setTimeout(() => resolve(false), 200);
})`;

interface ITabLease { tabId: string | undefined; lease: IRenderLease }

export interface IDrawnOperation {
    /** The documents of the operation; `undefined` is the active one. */
    tabs: Array<string | undefined>;
    /** False for an operation that reads nothing of the page: a timed wait, a response wait. */
    render: boolean;
    /** False for a navigation and for a wait that only listens to the page: a pending load would hold the frame check. */
    frames: boolean;
    /** The operation sends trusted keys, which go to the guest that has the focus. */
    sendsKeys: boolean;
}

/**
 * Run one operation with its pages drawn. `run` gets the wait for their first frames, to call when the operation can
 * talk to the page. A page that is visible is not touched and costs nothing.
 */
export async function runOnDrawnPage<T>(
    target: IAutomationTarget,
    operation: IDrawnOperation,
    ready: () => Promise<void>,
    run: (drawn: () => Promise<void>) => Promise<T>,
): Promise<T> {
    const leases: ITabLease[] = [];
    // Before the leases: a view that they mount must not count as the place where the user was.
    noteUserFocus();
    try {
        // Before `ready`: a page that was never shown gets its webview only when it is drawn.
        if (operation.render && target.acquireRender) {
            for (const tabId of new Set(operation.tabs)) leases.push({ tabId, lease: target.acquireRender(tabId) });
        }
        await ready();
        const hosts = (): Element[] => leases.map(({ lease }) => lease.element()).filter((element): element is Element => !!element);
        const giveFocusBack = holdUserFocus(hosts, operation.sendsKeys);
        try {
            return await run(async () => {
                if (!operation.frames) return;
                for (const { tabId, lease } of leases) {
                    const element = lease.element();
                    if (element && isDrawnBehind(element)) await waitForFrames(target.cdp(tabId));
                }
            });
        } finally {
            giveFocusBack();
        }
    } catch (error: unknown) {
        throw withShowPage(error, target.pageId);
    } finally {
        for (const { lease } of leases) lease.release();
    }
}

/** Never fails: a page that does not draw is the answer of the operation itself. */
async function waitForFrames(cdp: CdpSession): Promise<void> {
    const deadline = Date.now() + FIRST_FRAMES_LIMIT_MS;
    while (Date.now() < deadline) {
        const drawn = cdp.send("Runtime.evaluate", { expression: FRAMES_DRAWN, returnByValue: true, awaitPromise: true })
            .then((result): boolean => result.result?.value === true, (): boolean => true);
        // A page that cannot answer (an open dialog, a crash) ends the wait like a drawn one.
        if (await withLimit(drawn, deadline - Date.now(), () => true)) return;
    }
}

/**
 * A command that only a drawn page answers (a wheel, a screenshot, an accessibility query) fails after `limitMs`
 * instead of staying pending: Chromium does not answer it for a window that is minimized or covered.
 */
export function answerFromDrawnPage<T>(command: Promise<T>, limitMs: number, commandName: string): Promise<T> {
    const limit = Math.max(limitMs, FIRST_FRAMES_LIMIT_MS);
    return withLimit(command, limit, () => {
        throw codedError("page-not-rendered", `The page did not draw within ${limit} ms, so ${commandName} got no answer `
            + "(a minimized or covered window, or a page that is busy).");
    });
}

/** The answer of `work`, or of `late` when `work` has none within `limitMs`. */
async function withLimit<T>(work: Promise<T>, limitMs: number, late: () => T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, limitMs); }).then(late)]);
    } finally {
        clearTimeout(timer);
    }
}

function withShowPage(error: unknown, pageId: string | undefined): unknown {
    if (!pageId || !isCoded(error) || error.code !== "page-not-rendered") return error;
    return codedError("page-not-rendered", `${errMessage(error)} Restore the window, show the page with pages.showPage("${pageId}"), then retry.`);
}
