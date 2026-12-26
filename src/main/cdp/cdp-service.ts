/**
 * Chrome DevTools Protocol session management for browser webviews and board frames.
 *
 * The service owns target resolution, board-frame routing, and the stable IPC facade; the debugger
 * attach/detach lifecycle lives in `cdp/cdp-lifecycle.ts`.
 * CDP feature state and algorithms live in the feature modules under `cdp/`.
 */
import type { WebContents } from "electron";
import { boardFrameRegistry, type BoardFrameRegistration } from "../board-host/BoardFrameRegistry";
import {
    type PageDialogPolicy,
    type PageEventsSnapshot,
    type BrowserResponsePattern,
    type BrowserResponseWaitOptions,
    type CdpOwnedFrames,
    type CdpReadableFrames,
} from "../../ipc/browser-ipc";
import { APP_WINDOW_CDP_KEY } from "../../ipc/api-types";
import { whileAlive } from "../ipc/page-crash";
import { createNetworkResponseBodyResolver } from "./cdp-network-response-bodies";
import { isDocumentReplaced, isSessionGone, SessionLostError } from "./cdp-child-sessions";
import { CdpTarget, type CdpFeatureTarget } from "./CdpTarget";
import * as cdpDragIntercept from "./cdp-drag-intercept";
import { holdGuestRendering, releaseGuestRendering } from "./cdp-guest-rendering";
import { OFFSTAGE_SELECTOR } from "../../shared/offstage-slot";
import * as cdpNetworkCollector from "./cdp-network-collector";
import * as cdpPageEvents from "./cdp-page-events";
import * as cdpNavigationWait from "./cdp-navigation-wait";
import * as cdpWaits from "./cdp-waits";
import * as cdpPageTestFeatures from "./cdp-page-test-features";
import { attachTarget, createCdpLifecycleMethods } from "./cdp-lifecycle";

export { clearBoardFrameCdpState, clearCdpTargetState } from "./cdp-lifecycle";

const BOARD_FRAME_REPLACEMENT_TIMEOUT_MS = 5000;
const BOARD_FRAME_REPLACEMENT_POLL_MS = 100;

let getWebContents: ((key: string) => WebContents | undefined) | undefined;
let onAiVisionSignalCallback: ((webContents: WebContents, payload: string, executionContextId: number, mainContext: boolean) => void) | undefined;

/** Whether browser automation (its dialog policy or the agent) answers a JavaScript dialog the page opens now. */
export function automationAnswersPageDialog(wc: WebContents): boolean {
    return cdpPageEvents.automationAnswersDialog(wc);
}

/** Which frame target a registration drives. A target choice, not a session: `ChildSessions` owns the sessions. */
const boardTargets = new WeakMap<BoardFrameRegistration, string>();

/** The flattened CDP session of a board's `board://<host>` frame among the targets of its host window. */
async function resolveBoardSession(reg: BoardFrameRegistration): Promise<string | undefined> {
    const active = boardFrameRegistry.get(reg.key) ?? reg;
    if (active.host.isDestroyed()) return undefined;
    const cdp = attachTarget(active.host);
    const known = boardTargets.get(active);
    const live = known ? cdp.children.current(known) : undefined;
    if (live) return live;
    const origin = `board://${active.boardHost}`;
    const { targetInfos } = await cdp.send("Target.getTargets");
    const iframes = (targetInfos || []).filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (t: any) => t.type === "iframe" && typeof t.url === "string" && t.url.startsWith(origin),
    );
    // Prefer the frame whose URL carries THIS registration's ?v= nonce — origin alone
    // is ambiguous when the same board is open in several tabs, or when a remount's old
    // frame briefly lingers. Fall back to the first same-origin frame only when
    // no nonce is known or none matches (e.g. an older shim without the tag).
    const target =
        (active.frameSessionId &&
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            iframes.find((t: any) => t.url.includes(`v=${active.frameSessionId}`))) ||
        iframes[0];
    if (!target) return undefined;
    const sessionId = await attachTarget(active.host).children.session(target.targetId);
    // A fallback choice is not remembered: the frame of this nonce may still appear.
    if (!active.frameSessionId || target.url.includes(`v=${active.frameSessionId}`)) {
        boardTargets.set(active, target.targetId);
    }
    return sessionId;
}

/** Waits for the key's current frame; `goneSessionId` is a session that must not be answered again. */
async function resolveAgain(key: BoardFrameRegistration["key"], goneSessionId?: string): Promise<{ host: WebContents; sessionId: string } | undefined> {
    const deadline = Date.now() + BOARD_FRAME_REPLACEMENT_TIMEOUT_MS;
    for (;;) {
        const current = boardFrameRegistry.get(key);
        if (current && !current.host.isDestroyed()) {
            try {
                const sessionId = await resolveBoardSession(current);
                if (sessionId && sessionId !== goneSessionId) return { host: current.host, sessionId };
            } catch {
                // Chromium can expose the replacement after its renderer registration.
            }
        }
        if (Date.now() >= deadline) return undefined;
        await new Promise((resolve) => setTimeout(resolve, BOARD_FRAME_REPLACEMENT_POLL_MS));
    }
}

/**
 * Send a CDP command for a board key, routed to the board frame.
 *
 * A command WITHOUT an explicit session runs in the board frame's session (resolved on
 * demand). A command WITH a session passes through unchanged. A command lost because the
 * frame reloaded or was replaced runs once more, except `Input.*` that may have been
 * delivered: it is never pressed twice. Any other error goes to the caller at once.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function boardSend(reg: BoardFrameRegistration, method: string, params: object | undefined, sessionId?: string): Promise<any> {
    if (reg.host.isDestroyed()) throw new Error("Board host window is gone");

    // `Page.captureScreenshot` can only run on a TOP-LEVEL target, not the board's
    // OOPIF session. Capture the host page on the top-level session, clipped to the
    // board iframe's on-screen rect.
    if (method === "Page.captureScreenshot") {
        attachTarget(reg.host);
        // Select THIS tab's iframe by its ?v= nonce (multiple tabs of the same board
        // share the board:// src prefix; only one is visible. Fall back to
        // the origin-prefix selector when no nonce is known.
        const selector = reg.frameSessionId
            ? `iframe[src*="v=${reg.frameSessionId}"]`
            : `iframe[src^="board://${reg.boardHost}"]`;
        const rect = await reg.host.debugger.sendCommand("Runtime.evaluate", {
            expression:
                `(() => { const f = document.querySelector('${selector}');` +
                ` if (!f || f.closest("${OFFSTAGE_SELECTOR}")) return ""; const r = f.getBoundingClientRect();` +
                ` return r.width > 0 && r.height > 0 ? JSON.stringify({ x: r.x, y: r.y, width: r.width, height: r.height }) : ""; })()`,
            returnByValue: true,
        });
        // Without the board's own rectangle the capture would be the window, with the page that the user is on.
        const json = rect?.result?.value;
        if (!json) throw new Error("Board screenshot: the board is not on screen. Show its page with pages.showPage(), then retry.");
        const boardRect: { x: number; y: number; width: number; height: number; scale: number } = { ...JSON.parse(json), scale: 1 };
        const incoming = (params as { clip?: { x: number; y: number; width: number; height: number; scale?: number } } | undefined)?.clip;
        let clip = boardRect;
        if (incoming) {
            const x = Math.max(boardRect.x, boardRect.x + incoming.x);
            const y = Math.max(boardRect.y, boardRect.y + incoming.y);
            const right = Math.min(boardRect.x + boardRect.width, boardRect.x + incoming.x + incoming.width);
            const bottom = Math.min(boardRect.y + boardRect.height, boardRect.y + incoming.y + incoming.height);
            if (right <= x || bottom <= y) throw new Error("Board screenshot target is outside the board iframe.");
            clip = { x, y, width: right - x, height: bottom - y, scale: incoming.scale ?? 1 };
        }
        return reg.host.debugger.sendCommand("Page.captureScreenshot", { ...(params || {}), clip });
    }

    const cdp = attachTarget(reg.host);
    if (sessionId) return cdp.send(method, params, sessionId);

    const sid = await resolveBoardSession(boardFrameRegistry.get(reg.key) ?? reg);
    if (!sid) throw new Error("Board frame not ready for CDP (still loading?)");
    const host = (boardFrameRegistry.get(reg.key) ?? reg).host;
    try {
        return await attachTarget(host).send(method, params, sid);
    } catch (error: unknown) {
        const gone = isSessionGone(error);
        if (!gone && !isDocumentReplaced(error)) throw error;
        const delivered = !gone || error instanceof SessionLostError;
        if (delivered && method.startsWith("Input.")) throw error;
        const next = await resolveAgain(reg.key, gone ? sid : undefined);
        if (!next) throw new Error("Board frame was replaced but the replacement did not become ready within 5000 ms.", { cause: error });
        return attachTarget(next.host).send(method, params, next.sessionId);
    }
}

export interface CdpServiceStartDependencies {
    getWebContents: (key: string) => WebContents | undefined;
    onAiVisionSignal: (webContents: WebContents, payload: string, executionContextId: number, mainContext: boolean) => void;
}

export function resolveTarget(
    key: string,
    sender: WebContents | undefined,
    scope: "all" | "browser-only" = "all",
): CdpFeatureTarget {
    if (scope === "all" && key === APP_WINDOW_CDP_KEY) {
        return { kind: "app", webContents: sender, cdp: sender ? CdpTarget.for(sender) : undefined, attach: attachTarget };
    }
    if (scope === "all") {
        const registration = boardFrameRegistry.get(key);
        if (registration) return {
            kind: "board",
            registration,
            webContents: registration.host,
            cdp: CdpTarget.for(registration.host),
            attach: attachTarget,
        };
    }
    const webContents = getWebContents?.(key);
    return { kind: "browser", webContents, cdp: webContents ? CdpTarget.for(webContents) : undefined, attach: attachTarget };
}

export function startCdpService(dependencies: CdpServiceStartDependencies): void {
    getWebContents = dependencies.getWebContents;
    onAiVisionSignalCallback = dependencies.onAiVisionSignal;
}

export const resolveNetworkResponseBodies = createNetworkResponseBodyResolver(
    cdpNetworkCollector.getNetworkCollector,
    cdpNetworkCollector.boundedResponseBody,
);

export const cdpService = {
    async getPageEvents(event: Electron.IpcMainInvokeEvent, key: string): Promise<PageEventsSnapshot> {
        return cdpPageEvents.getPageEvents(key, resolveTarget(key, event.sender), resolveBoardSession);
    },
    async markDialogReported(event: Electron.IpcMainInvokeEvent, key: string): Promise<void> {
        return cdpPageEvents.markDialogReported(key, resolveTarget(key, event.sender), resolveBoardSession);
    },
    async setDialogPolicy(event: Electron.IpcMainInvokeEvent, key: string, policy: PageDialogPolicy): Promise<PageDialogPolicy> {
        if (policy !== "accept" && policy !== "dismiss" && policy !== "manual") throw new Error("Dialog policy must be accept, dismiss, or manual.");
        return cdpPageEvents.setDialogPolicy(key, policy, resolveTarget(key, event.sender), resolveBoardSession);
    },
    async handleDialog(event: Electron.IpcMainInvokeEvent, key: string, accept: boolean, promptText?: string): Promise<void> {
        return cdpPageEvents.handleDialog(key, accept, promptText, resolveTarget(key, event.sender), resolveBoardSession);
    },
    async automationBegin(event: Electron.IpcMainInvokeEvent, key: string, wake: boolean): Promise<void> {
        const route = resolveTarget(key, event.sender);
        await cdpPageEvents.automationBegin(key, route, resolveBoardSession, event.sender);
        if (route.kind === "browser" && route.webContents) holdGuestRendering(key, wake ? route.webContents : undefined, event.sender);
    },
    automationEnd(key: string): void {
        releaseGuestRendering(key);
        cdpPageEvents.automationEnd(key);
    },
    armNavigationWait(key: string, request: cdpNavigationWait.NavigationWaitRequest) {
        return cdpNavigationWait.armNavigationWait(key, request, () => resolveTarget(key, undefined, "browser-only"), resolveBoardSession);
    },
    awaitNavigationWait(token: string) { return cdpNavigationWait.awaitNavigationWait(token); },
    armResponseWait(event: Electron.IpcMainInvokeEvent, key: string, pattern: string | BrowserResponsePattern, options: BrowserResponseWaitOptions) {
        return cdpWaits.armResponseWait(key, pattern, options,
            () => resolveTarget(key, event.sender), resolveBoardSession);
    },
    awaitResponseWait(token: string) { return cdpWaits.awaitResponseWait(token); },
    ...cdpPageTestFeatures.createBrowserTestCdpMethods(resolveTarget, resolveBoardSession),
    async armDragIntercept(event: Electron.IpcMainInvokeEvent, key: string, sessionId?: string): Promise<string> {
        const route = resolveTarget(key, event.sender);
        await cdpPageEvents.getPageEvents(key, route, resolveBoardSession);
        const context = await cdpPageEvents.resolvePageEventsTarget(key, route, resolveBoardSession);
        return cdpDragIntercept.armDragIntercept({ ...context, isBoard: route.kind === "board" }, key, sessionId);
    },
    takeDragIntercept(token: string, waitMs: number) { return cdpDragIntercept.takeDragIntercept(token, waitMs); },
    ...createCdpLifecycleMethods(resolveTarget, resolveBoardSession, () => onAiVisionSignalCallback),
    async cdpSend(event: Electron.IpcMainInvokeEvent, key: string, method: string, params?: object, sessionId?: string) {
        const target = resolveTarget(key, event.sender);
        if (target.kind === "app") {
            const wc = target.webContents;
            if (!wc) throw new Error("App window is gone");
            if (wc.isDestroyed()) throw new Error("App window is gone");
            if (!target.cdp?.attached) { try { attachTarget(wc); } catch { throw new Error("Failed to attach CDP debugger"); } }
            return attachTarget(wc).send(method, params, sessionId);
        }
        if (target.kind === "board") return boardSend(target.registration, method, params, sessionId);
        const wc = target.webContents;
        if (!wc || wc.isDestroyed()) throw new Error("WebContents not found or destroyed");
        return whileAlive(wc, async () => {
            if (!target.cdp?.attached) { try { attachTarget(wc); } catch { throw new Error("Failed to attach CDP debugger"); } }
            const cdp = target.cdp ?? attachTarget(wc);
            await cdpPageTestFeatures.restoreBrowserTestTargetState(key, wc, target, resolveBoardSession);
            await cdpNetworkCollector.ensureNetworkCollector(key, wc, cdp);
            return attachTarget(wc).send(method, params, sessionId);
        });
    },
    async cdpOwnedFrames(event: Electron.IpcMainInvokeEvent, key: string): Promise<CdpReadableFrames> {
        const target = resolveTarget(key, event.sender);
        // A board's frames of another process are not walked.
        if (target.kind === "board") return { frames: [], access: "parent" };
        const wc = target.webContents;
        if (!wc || wc.isDestroyed()) throw new Error(target.kind === "app" ? "App window is gone" : "WebContents not found or destroyed");
        const ownedFrames = (): Promise<CdpOwnedFrames> => {
            let cdp: CdpTarget;
            try { cdp = attachTarget(wc); } catch { throw new Error("Failed to attach CDP debugger"); }
            return cdp.children.ownedFrames();
        };
        const owned = await (target.kind === "browser" ? whileAlive(wc, async () => ownedFrames()) : ownedFrames());
        // A browser page is open to all its frames; the app window reads its own like any document.
        return { ...owned, access: target.kind === "browser" ? "all" : "parent" };
    },
};
