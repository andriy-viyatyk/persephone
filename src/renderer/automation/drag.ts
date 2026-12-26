const { ipcRenderer } = require("electron"); // eslint-disable-line @typescript-eslint/no-var-requires
import { BrowserChannel } from "../../ipc/browser-ipc";
import { clearForcedHover } from "./hover-pseudo-state";
import { inputRouteState } from "./input-route-state";
import { isStillAt, resolveActionablePoint } from "./locator";
import { clearForcedHovers, dispatchMouseEvent, getModifierFlags, validatePoint } from "./pointer-actions";
import { placeInFrames } from "./frame-geometry";
import type { ActionablePoint, DragOptions, ElementLocator, MousePosition } from "./locator";
import type { IAutomationTarget, ISyntheticInputHost } from "./types";

type DragPoint = Pick<ActionablePoint, "x" | "y" | "cdp" | "sessionId">;

/** How far the pointer goes (twice) to start a drag on the source before the target is resolved. */
const DRAG_START_NUDGE_PX = 10;

/** Drag between two actionable elements, restoring intercepted Chromium HTML5 drag behavior. */
export async function dragElements(
    target: IAutomationTarget, source: ElementLocator, destination: ElementLocator | { by: MousePosition }, options: DragOptions = {},
): Promise<void> {
    validateDragOptions(options);
    await clearForcedHovers(target, options.tabId);
    const resolveFrom = () => resolveActionablePoint(target, source, options);
    let from = await resolveFrom();
    if (isDragOffset(destination)) {
        if (!destination.by || typeof destination.by !== "object" || Array.isArray(destination.by)
            || Object.keys(destination.by).length !== 2
            || !Object.prototype.hasOwnProperty.call(destination.by, "x")
            || !Object.prototype.hasOwnProperty.call(destination.by, "y")) {
            throw new Error("A drag offset must contain exactly finite x and y coordinates.");
        }
        const { x, y } = validatePoint(destination.by, "drag offset", false);
        await dispatchDragPoints(target, from, { ...from, x: from.x + x, y: from.y + y }, options);
        return;
    }
    if (options.targetPosition) validatePoint(options.targetPosition, "targetPosition", false);
    const resolveTo = async (): Promise<DragPoint> => {
        const anchor = await resolveActionablePoint(target, destination, { ...options, position: undefined });
        const offset = {
            x: (options.targetPosition?.x ?? anchor.width / 2) - anchor.width / 2,
            y: (options.targetPosition?.y ?? anchor.height / 2) - anchor.height / 2,
        };
        // In a frame the offset is in the pixels of the element's document, which a scaled frame shows at another size.
        const documentPoint = anchor.documentPoint ?? anchor;
        const point = await placeInFrames(anchor.cdp, anchor.sessionId, anchor.frames,
            { x: documentPoint.x + offset.x, y: documentPoint.y + offset.y }, false);
        return { ...anchor, ...point };
    };
    let to = await resolveTo();
    // Scrolling to the destination can move the source. Two rounds; after that the two cannot be
    // visible together, so the destination is resolved with the button held.
    if (!await isStillAt(from, options)) {
        from = await resolveFrom();
        to = await resolveTo();
        if (!await isStillAt(from, options)) {
            assertSameFrame(from, to); // before any input, although the destination is resolved again
            await dispatchDragPoints(target, await resolveFrom(), resolveTo, options);
            return;
        }
    }
    await dispatchDragPoints(target, from, to, options);
}

function isDragOffset(destination: ElementLocator | { by: MousePosition }): destination is { by: MousePosition } {
    if (!destination || typeof destination !== "object" || !("by" in destination)) return false;
    const keys = Object.keys(destination);
    if (keys.length !== 1 || keys[0] !== "by") throw new Error("A drag offset destination must have exactly the form { by: { x, y } }.");
    return true;
}

function validateDragOptions(options: DragOptions): void {
    if (options.position !== undefined) validatePoint(options.position, "position");
    if (options.targetPosition !== undefined) validatePoint(options.targetPosition, "targetPosition", false);
    if (options.steps !== undefined && (!Number.isInteger(options.steps) || options.steps < 1 || options.steps > 1000)) {
        throw new Error("steps must be a positive integer no greater than 1000.");
    }
    if (options.holdMs !== undefined && (!Number.isFinite(options.holdMs) || options.holdMs < 0 || options.holdMs > 10000)) {
        throw new Error("holdMs must be a finite number from 0 to 10000.");
    }
}

export async function dragCoordinates(
    target: IAutomationTarget & ISyntheticInputHost,
    fromPosition: MousePosition,
    toPosition: MousePosition,
    options: DragOptions = {},
    behavior: { validateCoordinates?: boolean; focusHost?: boolean } = {},
): Promise<void> {
    if (behavior.validateCoordinates !== false) {
        validatePoint(fromPosition, "drag start coordinates");
        validatePoint(toPosition, "drag end coordinates");
    }
    validateDragOptions(options);
    if (behavior.focusHost !== false) await target.focusWebview(options.tabId);
    const input = target.inputCdp(options.tabId);
    await clearForcedHover(input.cdp, input.sessionId);
    const from = { x: fromPosition.x, y: fromPosition.y, cdp: input.cdp, sessionId: input.sessionId };
    const to = { x: toPosition.x, y: toPosition.y, cdp: input.cdp, sessionId: input.sessionId };
    await dispatchDragPoints(target, from, to, options);
}

/**
 * Chromium does not intercept an HTML5 drag that starts in the app window itself, the way it does
 * for a browser page. The drag becomes a native OS drag, whose modal loop blocks the main process
 * (and with it MCP) until a real mouse button is released, which synthetic input never sends. In
 * the app window, cancel any `dragstart` the synthetic drag causes and report it, rather than
 * freezing the app. A pointer-driven drag (a splitter, a slider) fires no `dragstart` and is not
 * affected. The guard runs in this renderer because `window.screen` always targets the window
 * that runs it.
 */
function guardNativeDragStart(target: IAutomationTarget): { readonly blocked: boolean; dispose(): void } | undefined {
    if (!target.automationCapabilities.guardsNativeDrag) return undefined;
    const guard = {
        blocked: false,
        dispose: () => window.removeEventListener("dragstart", onDragStart, true),
    };
    const onDragStart = (event: DragEvent) => {
        if (!event.isTrusted) return;
        event.preventDefault();
        guard.blocked = true;
    };
    window.addEventListener("dragstart", onDragStart, true);
    return guard;
}

function assertSameFrame(from: DragPoint, to: DragPoint): void {
    if (from.sessionId !== to.sessionId) {
        throw new Error("drag source and target must be in frames of one process: not into or out of a cross-site frame.");
    }
}

/** `destination` as a function is resolved after the press, with the button held. */
async function dispatchDragPoints(
    target: IAutomationTarget,
    from: DragPoint,
    destination: DragPoint | (() => Promise<DragPoint>),
    options: DragOptions,
): Promise<void> {
    const pressFirst = typeof destination === "function";
    if (!pressFirst) assertSameFrame(from, destination);
    const cdp = from.cdp;
    const sessionId = from.sessionId;
    const key = cdp.registrationKey;
    let token: string | undefined;
    let data: unknown;
    let dropped = false;
    let pressed = false;
    let intercepted = false;
    let last = { x: from.x, y: from.y };
    const modifierFlags = getModifierFlags(options.modifiers);
    const steps = options.steps ?? 4;
    const holdMs = options.holdMs ?? 0;
    const move = async (x: number, y: number): Promise<void> => {
        await dispatchMouseEvent(cdp, sessionId, { type: "mouseMoved", x, y, button: "left", buttons: 1, modifiers: modifierFlags });
        last = { x, y };
    };
    const nativeDragGuard = guardNativeDragStart(target);
    try {
        await cdp.send("Input.setInterceptDrags", { enabled: true }, sessionId);
        intercepted = true;
        token = await ipcRenderer.invoke(BrowserChannel.armDragIntercept, key, sessionId);
        await dispatchMouseEvent(cdp, sessionId, { type: "mousePressed", x: from.x, y: from.y, button: "left", buttons: 1, clickCount: 1, modifiers: modifierFlags });
        pressed = true;
        if (holdMs > 0) await new Promise(resolve => setTimeout(resolve, holdMs));
        let to: DragPoint;
        if (typeof destination === "function") {
            const nudge = from.y >= 2 * DRAG_START_NUDGE_PX ? -DRAG_START_NUDGE_PX : DRAG_START_NUDGE_PX;
            await move(from.x, from.y + nudge);
            await move(from.x, from.y + 2 * nudge);
            to = await destination();
            assertSameFrame(from, to);
        } else {
            to = destination;
        }
        const start = last;
        for (let step = 1; step <= steps; step++) {
            const progress = step / steps;
            await move(start.x + (to.x - start.x) * progress, start.y + (to.y - start.y) * progress);
        }
        data = await ipcRenderer.invoke(BrowserChannel.takeDragIntercept, token, 150);
        token = undefined;
        if (data) {
            for (const type of ["dragEnter", "dragOver", "drop"] as const) {
                // Chromium takes the drop's modifiers from the drag event, not from the mouse events around it.
                const modifiers = modifierFlags | inputRouteState.heldModifierMask(cdp);
                await cdp.send("Input.dispatchDragEvent", { type, x: to.x, y: to.y, data, modifiers }, sessionId);
            }
            dropped = true;
        }
        await dispatchMouseEvent(cdp, sessionId, { type: "mouseReleased", x: to.x, y: to.y, button: "left", buttons: 0, clickCount: 1, modifiers: modifierFlags });
        pressed = false;
        if (nativeDragGuard?.blocked) {
            throw new Error("drag cannot perform HTML5 drag-and-drop in the app window: the source element is draggable. Use the panel's own commands (context menu, object-model methods) instead.");
        }
    } finally {
        nativeDragGuard?.dispose();
        if (token) data = await ipcRenderer.invoke(BrowserChannel.takeDragIntercept, token, 0).catch((): null => null);
        // A started HTML5 drag that was not dropped is cancelled, or the page stays in a drag.
        if (data && !dropped) await cdp.send("Input.dispatchDragEvent", { type: "dragCancel", ...last, data }, sessionId).catch((): undefined => undefined);
        if (intercepted) await cdp.send("Input.setInterceptDrags", { enabled: false }, sessionId).catch((): undefined => undefined);
        if (pressed) await dispatchMouseEvent(cdp, sessionId, {
            type: "mouseReleased", ...last, button: "left", buttons: 0, clickCount: 1, modifiers: modifierFlags,
        }).catch((): undefined => undefined);
    }
}
