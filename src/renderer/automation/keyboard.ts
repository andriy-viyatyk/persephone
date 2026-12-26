import { resolveElementLocator } from "./locator";
import { clickToFocus } from "./mouse";
import { focusElement } from "./focus";
import { dispatchKeyDown, dispatchKeyUp, dispatchSyntheticKey, pressKey, type KeyElement } from "./input";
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

type KeySender = (cdp: ActionablePoint["cdp"], sessionId: string | undefined, on?: KeyElement) => Promise<void>;

/** Give the target the focus, if one is named, then run `send` for the frame it is in. */
async function keyboardAction(
    target: IAutomationTarget & ISyntheticInputHost, options: KeyboardActionOptions, send: KeySender,
): Promise<void> {
    if (!options.target) {
        // Keys go to the page's focused element, so the page must hold the embedder's focus.
        await target.focusWebview(options.tabId);
        const input = target.inputCdp(options.tabId);
        return send(input.cdp, input.sessionId);
    }
    const locator = resolveElementLocator(options.target);
    const on: KeyElement = { locator, nth: options.nth };
    if (options.focus === "focus") {
        const action = await focusElement(target, locator, options);
        return send(action.cdp, action.sessionId, on);
    }
    await clickToFocus(target, locator, options, action => send(action.cdp, action.sessionId, on));
}

/** Press a key or compound key on the focused element or an explicitly targeted locator. */
export async function pressKeyOnTarget(target: IAutomationTarget & ISyntheticInputHost, key: string, options: KeyboardActionOptions = {}): Promise<void> {
    requireKeyName("pressKey", key);
    parseKeyChord(key);
    await keyboardAction(target, options, (cdp, sessionId, on) =>
        pressKey(cdp, key, { sessionId, synthetic: options.synthetic, on }));
}

export async function keyDownOnTarget(target: IAutomationTarget & ISyntheticInputHost, key: string, options: KeyboardActionOptions = {}): Promise<void> {
    requireKeyName("keyDown", key);
    const id = parseSingleKey(key, "keyDown");
    await keyboardAction(target, options, (cdp, sessionId, on) => options.synthetic
        ? dispatchSyntheticKey(cdp, id, ["keydown", "keypress"], on)
        : dispatchKeyDown(cdp, id, sessionId));
}

export async function keyUpOnTarget(target: IAutomationTarget & ISyntheticInputHost, key: string, options: KeyboardActionOptions = {}): Promise<void> {
    requireKeyName("keyUp", key);
    const id = parseSingleKey(key, "keyUp");
    await keyboardAction(target, options, (cdp, sessionId, on) => options.synthetic
        ? dispatchSyntheticKey(cdp, id, ["keyup"], on)
        : dispatchKeyUp(cdp, id, sessionId));
}
