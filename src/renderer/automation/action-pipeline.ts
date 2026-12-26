import { forceHover } from "./hover-pseudo-state";
import { isTransientLocatorError } from "./context-loss";
import { recheckHitTarget, resolveActionablePoint, runOnLocator } from "./locator";
import { NATIVE_INPUT_TYPES, TEXT_INPUT_TYPES } from "./page-scripts";
import { AUTOMATION_POLL_INTERVAL_MS } from "../../shared/automation-timeouts";
import { PRE_PRESS_RECHECK_ROUNDS, waitForTargetFrame } from "./lost-click";
import { dispatchMouseEvent } from "./pointer-actions";
import type { ActionablePoint, ElementLocator, HitTargetRecheck, MouseActionOptions } from "./locator";
import type { IAutomationTarget, ISyntheticInputHost } from "./types";

/** What one action does with the element once it can be used. */
export interface IActStep<T> {
    /** Focus the host before input. */
    focus?: boolean;
    /** Move the trusted pointer to the target first, and fail when the target keeps changing (click, check). */
    pointer?: { modifiers: number };
    act(action: ActionablePoint): Promise<T>;
}

export interface IActOptions extends MouseActionOptions {
    hitTest?: boolean;
    requireEnabled?: boolean;
    hoverFirst?: boolean;
    /** Force `:hover` once when the target is not visible (not for synthetic input). */
    reveal?: boolean;
    /** The wanted state of a checkbox or radio; the label is used when the control itself cannot be pressed. */
    checkable?: { checked: boolean };
    /** Give up on a box that is never stable after this long and take it as it is. */
    stableWaitMs?: number;
    /** The step types text: the point carries `field`. */
    editable?: boolean;
}

/** The inputs that `readonly` applies to. */
const READONLY_INPUT_TYPES = [...TEXT_INPUT_TYPES, ...NATIVE_INPUT_TYPES.filter(type => type !== "color" && type !== "range")];

/**
 * Wait while the field is read-only, until `deadline` of the whole action. A step calls it after the focus click,
 * which can unlock a field; only this read is repeated.
 */
export async function waitUntilEditable(
    action: ActionablePoint, locator: ElementLocator, options: MouseActionOptions, deadline: number, timeout: number,
): Promise<void> {
    const body = `return this.readOnly === true && (this.localName === 'textarea'
        || (this.localName === 'input' && ${JSON.stringify(READONLY_INPUT_TYPES)}.includes(this.type)));`;
    for (;;) {
        let failure: unknown;
        try {
            if (!await runOnLocator<boolean>(action.cdp, locator, "action", options.nth, body)) return;
            if (options.force) throw new Error("Element is read-only.");
        } catch (error: unknown) {
            if (!isTransientLocatorError(error)) throw error;
            failure = error;
        }
        if (Date.now() >= deadline) {
            if (failure !== undefined) throw failure;
            throw new Error(`Timed out after ${timeout} ms: Element is read-only.`);
        }
        await new Promise(resolve => setTimeout(resolve, AUTOMATION_POLL_INTERVAL_MS));
    }
}

/**
 * Wait until the target can be used, move and check that it is still the same element, then run the step.
 * An error of the step is never retried: input may already have reached the page.
 * Returns undefined without any input when the control already has the wanted state.
 */
export async function actOn<T>(
    target: IAutomationTarget & ISyntheticInputHost,
    locator: ElementLocator,
    options: IActOptions,
    step: IActStep<T>,
): Promise<T | undefined> {
    const reveal = options.reveal && options.hoverFirst !== false && !options.synthetic && target.automationCapabilities.forcedHover
        ? () => forceHover(target.cdp(options.tabId), locator, options.nth, true)
        : undefined;
    const resolve = () => resolveActionablePoint(target, locator, reveal ? { ...options, onNotVisible: reveal } : options);
    let action = await resolve();
    if (action.alreadyInState) return undefined;
    if (step.focus) await target.focusWebview(options.tabId);
    if (step.pointer && !options.synthetic) {
        const modifiers = step.pointer.modifiers;
        const move = () => dispatchMouseEvent(action.cdp, action.sessionId, { type: "mouseMoved", x: action.x, y: action.y, modifiers });
        if (options.force) {
            await move();
        } else {
            let settled = false;
            const initialDescription = action.description;
            let lastDescription = action.description;
            for (let round = 0; round < PRE_PRESS_RECHECK_ROUNDS; round++) {
                await move();
                const checked = await recheck(action, options.nth);
                // A replaced target is re-resolved, and so is one that moved away from the point, or the
                // press would hit its neighbour. One that never stops moving is pressed where it was last
                // seen. Something that now covers the same element (a hover tooltip) does not stop the
                // action: the press goes to the point as before.
                const lastRound = round + 1 === PRE_PRESS_RECHECK_ROUNDS;
                if (checked.matchesResolvedTarget && (!checked.movedAway || lastRound)) { settled = true; break; }
                lastDescription = checked.description;
                if (!lastRound) {
                    action = await resolve();
                    if (action.alreadyInState) return undefined;
                }
            }
            if (!settled) throw new Error(`Element kept changing before the click: ${initialDescription} → ${lastDescription}.`);
        }
    }
    return step.act(action);
}

/** A document that is replaced during the check counts as a replaced target. */
async function recheck(action: ActionablePoint, nth: number | undefined): Promise<HitTargetRecheck> {
    try {
        await waitForTargetFrame(action.cdp, action.sessionId);
        return await recheckHitTarget(action, nth);
    } catch (error: unknown) {
        if (!isTransientLocatorError(error)) throw error;
        return { matchesResolvedTarget: false, description: action.description };
    }
}
