import { actOn } from "./action-pipeline";
import { runOnLocator } from "./locator";
import { AUTOMATION_POLL_INTERVAL_MS, AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";
import { isAutomationContextLoss, isTransientLocatorError } from "./context-loss";
import { clearForcedHover, forceHover } from "./hover-pseudo-state";
import { armLostClickRecorder, assertClickWasDispatched } from "./lost-click";
import type { IAutomationTarget, IInputSession, ISyntheticInputHost } from "./types";
import type { ActionablePoint, ElementLocator, MousePosition, MouseActionOptions, ClickActionOptions } from "./locator";
import { clearForcedHovers, dispatchMouseEvent, getModifierFlags, validatePoint } from "./pointer-actions";
import { buttonFlag, inputRouteState } from "./input-route-state";

const SYNTHETIC_HOVER_BODY = "this.dispatchEvent(new MouseEvent('mouseenter', {bubbles:false, composed:true})); this.dispatchEvent(new MouseEvent('mouseover', {bubbles:true, composed:true}));";

interface IPressOptions {
    button: "left" | "right" | "middle";
    clickCount: number;
    modifiers: number;
    nativeMenu?: boolean;
    tabId?: string;
}

/** Press and release at a point. False: the press was delivered and the page is gone before the release, so there is nothing left to press. */
async function pressAndRelease(
    target: IAutomationTarget,
    input: Pick<IInputSession, "cdp" | "sessionId">,
    point: MousePosition,
    options: IPressOptions,
): Promise<boolean> {
    const { button, clickCount, modifiers } = options;
    const at = { x: point.x, y: point.y };
    for (let count = 1; count <= clickCount; count++) {
        const menuTabId = button === "right" && options.nativeMenu !== true
            ? target.automationContextMenu?.(options.tabId, "arm")
            : undefined;
        try {
            await dispatchMouseEvent(input.cdp, input.sessionId, {
                type: "mousePressed", ...at, button, buttons: buttonFlag(button), modifiers, clickCount: count,
            });
            try {
                await dispatchMouseEvent(input.cdp, input.sessionId, {
                    type: "mouseReleased", ...at, button, buttons: 0, modifiers, clickCount: count,
                });
            } catch (error: unknown) {
                // The press reached the page and its handler closed the target (a popup that closes itself).
                if (!isAutomationContextLoss(error)) throw error;
                return false;
            }
        } finally {
            if (menuTabId) target.automationContextMenu?.(menuTabId, "release");
        }
    }
    return true;
}

function pressOptions(options: ClickActionOptions): Pick<IPressOptions, "button" | "clickCount" | "modifiers"> {
    const button = options.button ?? "left";
    const clickCount = options.clickCount ?? 1;
    if (!Number.isInteger(clickCount) || clickCount < 1) throw new Error("clickCount must be a positive integer.");
    return { button, clickCount, modifiers: getModifierFlags(options.modifiers) };
}

/** The press of a click on a resolved element. */
async function pressElement(
    target: IAutomationTarget, action: ActionablePoint, locator: ElementLocator, options: ClickActionOptions,
): Promise<void> {
    if (options.synthetic) {
        await runOnLocator<void>(action.cdp, locator, "action", options.nth, "this.click();");
        return;
    }
    const { button, clickCount, modifiers } = pressOptions(options);
    const shouldCheckClick = options.checkClick !== false && button === "left" && target.automationCapabilities.verifiesClicks;
    // In a frame of the session's process the events stay in the window of that frame.
    const inner = action.frames?.chain[0];
    const documentNodeId = inner && inner.sessionId === action.sessionId ? inner.documentNodeId : undefined;
    const recorder = shouldCheckClick ? await armLostClickRecorder(action.cdp, action.sessionId, documentNodeId) : undefined;
    try {
        const released = await pressAndRelease(target, action, action, {
            button, clickCount, modifiers, nativeMenu: options.nativeMenu, tabId: options.tabId,
        });
        if (released && recorder) {
            await assertClickWasDispatched(await recorder.readAfterSettle(), {
                cdp: action.cdp, sessionId: action.sessionId, x: action.x, y: action.y,
            });
        }
    } finally {
        await recorder?.cleanup();
    }
}

export async function clickElement(
    target: IAutomationTarget & ISyntheticInputHost,
    locator: ElementLocator,
    options: ClickActionOptions = {},
): Promise<void> {
    await clearForcedHovers(target, options.tabId);
    const { modifiers } = pressOptions(options);
    // A real click into the page also moves the embedder's focus to the webview. Without it the
    // host keeps focus elsewhere (a new tab's URL bar), and text typed after this click went there.
    await actOn(target, locator, { ...options, reveal: true }, {
        focus: true,
        pointer: { modifiers },
        act: action => pressElement(target, action, locator, options),
    });
}

/** The click that gives an element the focus before keys or text: no held modifiers, no lost-click check. */
export async function clickToFocus(
    target: IAutomationTarget & ISyntheticInputHost,
    locator: ElementLocator,
    options: ClickActionOptions & { editable?: boolean },
    then: (action: ActionablePoint) => Promise<void>,
): Promise<void> {
    await clearForcedHovers(target, options.tabId);
    const { modifiers } = pressOptions(options);
    await inputRouteState.withoutHeldModifiers(target.cdp(options.tabId), () =>
        actOn(target, locator, { ...options, reveal: true }, {
            focus: true,
            pointer: { modifiers },
            act: async (action) => {
                await pressElement(target, action, locator, { ...options, checkClick: false });
                await then(action);
            },
        }));
}

/** Dispatch the existing synthetic hover events on a selector or accessibility ref. */
export async function hoverElement(
    target: IAutomationTarget & ISyntheticInputHost,
    locator: ElementLocator,
    options: MouseActionOptions = {},
): Promise<void> {
    await clearForcedHovers(target, options.tabId);
    // No recheck: a hover often removes or replaces its own element.
    await actOn(target, locator, options, {
        focus: options.synthetic,
        act: async (action) => {
            if (options.synthetic) {
                await runOnLocator<void>(action.cdp, locator, "action", options.nth, SYNTHETIC_HOVER_BODY);
                return;
            }
            await dispatchMouseEvent(action.cdp, action.sessionId, {
                type: "mouseMoved", x: action.x, y: action.y, modifiers: getModifierFlags(options.modifiers),
            });
            // The native move already applied :hover; forcing only keeps it against a later real-pointer
            // move, so a failure here must not fail a hover that happened.
            if (target.automationCapabilities.forcedHover) await forceHover(action.cdp, locator, options.nth).catch((): undefined => undefined);
        },
    });
}

async function checkState(target: IAutomationTarget & ISyntheticInputHost, locator: ElementLocator, options: MouseActionOptions, desired: boolean): Promise<void> {
    await clearForcedHovers(target, options.tabId);
    const modifiers = getModifierFlags(options.modifiers);
    let acted = false;
    await actOn(target, locator, { ...options, reveal: true, checkable: { checked: desired } }, {
        focus: true,
        pointer: { modifiers },
        act: async (action) => {
            acted = true;
            if (options.synthetic) {
                await runOnLocator<void>(action.cdp, locator, "action", options.nth, "this.click();", { allowHidden: true });
                return;
            }
            await pressAndRelease(target, action, action, { button: "left", clickCount: 1, modifiers, tabId: options.tabId });
        },
    });
    if (acted) await confirmCheckedState(target, locator, options, desired);
}

/** The click can navigate or re-render, so the read is repeated while the page cannot answer. */
async function confirmCheckedState(target: IAutomationTarget, locator: ElementLocator, options: MouseActionOptions, desired: boolean): Promise<void> {
    const deadline = Date.now() + clampAutomationTimeout("action", options.timeout ?? AUTOMATION_TIMEOUTS.action.defaultMs);
    for (;;) {
        try {
            const matches = await runOnLocator<boolean>(target.cdp(options.tabId), locator, "action", options.nth, `return this.checked === ${desired};`, { allowHidden: true });
            if (!matches) throw new Error("click did not change the checked state");
            return;
        } catch (error: unknown) {
            if (!isTransientLocatorError(error) || Date.now() >= deadline) throw error;
            await new Promise(resolve => setTimeout(resolve, AUTOMATION_POLL_INTERVAL_MS));
        }
    }
}

export async function checkElement(target: IAutomationTarget & ISyntheticInputHost, locator: ElementLocator, options: MouseActionOptions = {}): Promise<void> {
    await checkState(target, locator, options, true);
}

export async function uncheckElement(target: IAutomationTarget & ISyntheticInputHost, locator: ElementLocator, options: MouseActionOptions = {}): Promise<void> {
    await checkState(target, locator, options, false);
}

/** Dispatch a trusted click at viewport CSS pixels without locator actionability. */
export async function clickAtCoordinates(
    target: IAutomationTarget & ISyntheticInputHost,
    position: MousePosition,
    options: { tabId?: string; button?: "left" | "right" | "middle"; clickCount?: number; nativeMenu?: boolean } = {},
    behavior: { focusHost?: boolean } = {},
): Promise<void> {
    validatePoint(position, "clickAt coordinates");
    if (behavior.focusHost !== false) await target.focusWebview(options.tabId);
    const input = target.inputCdp(options.tabId);
    await clearForcedHover(input.cdp, input.sessionId);
    const point = { x: position.x, y: position.y };
    const button = options.button ?? "left";
    const clickCount = options.clickCount ?? 1;
    if (!Number.isInteger(clickCount) || clickCount < 1) throw new Error("clickCount must be a positive integer.");
    await dispatchMouseEvent(input.cdp, input.sessionId, { type: "mouseMoved", ...point });
    await pressAndRelease(target, input, point, { button, clickCount, modifiers: 0, nativeMenu: options.nativeMenu, tabId: options.tabId });
}
