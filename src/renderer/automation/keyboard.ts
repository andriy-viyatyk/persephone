import { resolveElementLocator, resolveActionablePoint } from "./locator";
import { clickElement } from "./mouse";
import { focusElement } from "./focus";
import { dispatchKeyDown, dispatchKeyUp, pressKey, pressSyntheticKey } from "./input";
import { inputRouteState } from "./input-route-state";
import { parseKeyChord, parseSingleKey } from "./key-chord";
import type { IAutomationTarget, ISyntheticInputHost } from "./types";
import type { ActionablePoint, LocatorInput } from "./locator";

export interface KeyboardActionOptions {
    tabId?: string;
    target?: LocatorInput;
    nth?: number;
    timeout?: number;
    synthetic?: boolean;
    focus?: "focus" | "click";
}

function requireKeyName(method: string, key: unknown): void {
    if (typeof key !== "string" || !key) {
        throw new Error(`${method}(key, options?) takes the key name first, e.g. ${method}("Enter", { target: { ref: "e12" } }).`);
    }
}

async function keyboardAction(
    target: IAutomationTarget & ISyntheticInputHost, options: KeyboardActionOptions,
): Promise<{ cdp: ActionablePoint["cdp"]; sessionId?: string }> {
    if (!options.target) {
        // Keys go to the page's focused element, so the page must hold the embedder's focus.
        await target.focusWebview(options.tabId);
        const input = target.inputCdp(options.tabId);
        return { cdp: input.cdp, sessionId: input.sessionId };
    }
    const locator = resolveElementLocator(options.target);
    if (options.focus === "focus") return focusElement(target, locator, options);
    const action = await resolveActionablePoint(target, locator, options);
    await inputRouteState.withoutHeldModifiers(action.cdp, () => clickElement(target, locator, { ...options, checkClick: false }));
    return action;
}

/** Press a key or compound key on the focused element or an explicitly targeted locator. */
export async function pressKeyOnTarget(target: IAutomationTarget & ISyntheticInputHost, key: string, options: KeyboardActionOptions = {}): Promise<void> {
    requireKeyName("pressKey", key);
    parseKeyChord(key);
    const action = await keyboardAction(target, options);
    await pressKey(action.cdp, key, { sessionId: action.sessionId, synthetic: options.synthetic });
}

export async function keyDownOnTarget(target: IAutomationTarget & ISyntheticInputHost, key: string, options: KeyboardActionOptions = {}): Promise<void> {
    requireKeyName("keyDown", key);
    const id = parseSingleKey(key, "keyDown");
    const action = await keyboardAction(target, options);
    if (options.synthetic) await pressSyntheticKey(action.cdp, id);
    else await dispatchKeyDown(action.cdp, id, action.sessionId);
}

export async function keyUpOnTarget(target: IAutomationTarget & ISyntheticInputHost, key: string, options: KeyboardActionOptions = {}): Promise<void> {
    requireKeyName("keyUp", key);
    const id = parseSingleKey(key, "keyUp");
    const action = await keyboardAction(target, options);
    if (options.synthetic) await pressSyntheticKey(action.cdp, id);
    else await dispatchKeyUp(action.cdp, id, action.sessionId);
}

