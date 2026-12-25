/**
 * Trusted key dispatch for browser automation, plus the single release entry point for held input
 * (`releaseAutomationInputs`). Key names live in `key-chord.ts`; held keys, pointer buttons and forced :hover in
 * `input-route-state.ts`.
 */
import { CdpSession } from "./CdpSession";
import type { BrowserKeyboardInputEvent } from "../../ipc/browser-ipc";
import { isAutomationContextLoss } from "./context-loss";
import { clearForcedHover } from "./hover-pseudo-state";
import { inputRouteState, type HeldKey, type KeyInputRoute } from "./input-route-state";
import { hasKeyOfItsOwn, keyDefinition, MODIFIER_BITS, parseKeyChord } from "./key-chord";
import { runOnLocator, type ElementLocator } from "./locator";

/** Release held keys, pointer buttons and forced :hover for each browser registration owned by a page. */
export async function releaseAutomationInputs(registrationKeys: readonly string[]): Promise<void> {
    let failure: unknown;
    for (const registrationKey of registrationKeys) {
        try {
            await inputRouteState.release(new CdpSession(registrationKey), { keyUp: dispatchKeyUp, clearHover: clearForcedHover });
        } catch (error: unknown) {
            if (failure === undefined) failure = error;
        }
    }
    if (failure !== undefined) throw failure;
}


// ── Dispatch ────────────────────────────────────────────────────────

type KeyEventType = "keyDown" | "rawKeyDown" | "keyUp" | "char";
interface CdpKeyEvent {
    type: KeyEventType;
    key: string;
    code: string;
    windowsVirtualKeyCode: number;
    modifiers: number;
    location?: number;
    text?: string;
    unmodifiedText?: string;
}

function modifierMask(keys: ReadonlyMap<string, HeldKey>): number {
    return [...keys.keys()].reduce((mask, key) => mask | (MODIFIER_BITS[key] ?? 0), 0);
}

function keyInputRoute(key: string, modifiers: number): KeyInputRoute {
    const needsElectron = Boolean(modifiers & (MODIFIER_BITS.Control | MODIFIER_BITS.Alt | MODIFIER_BITS.Meta))
        || key === "Control" || key === "Alt" || key === "Meta" || key === "F5" || key === "F12";
    return needsElectron && keyDefinition(key, false).accelerator !== null ? "electron" : "cdp";
}

function electronKeyboardInputEvent(key: string, type: "keyDown" | "keyUp", modifiers: number): BrowserKeyboardInputEvent {
    const keyCode = keyDefinition(key, false).accelerator ?? key;
    const modifierNames = ([
        [MODIFIER_BITS.Control, "control"],
        [MODIFIER_BITS.Alt, "alt"],
        [MODIFIER_BITS.Shift, "shift"],
        [MODIFIER_BITS.Meta, "meta"],
    ] as const).filter(([bit]) => (modifiers & bit) !== 0).map(([, name]) => name);
    return { type, keyCode, modifiers: modifierNames };
}

async function dispatchKeyEvent(
    cdp: CdpSession,
    key: string,
    type: "keyDown" | "rawKeyDown" | "keyUp",
    modifiers: number,
    sessionId: string | undefined,
    route: KeyInputRoute,
): Promise<KeyInputRoute> {
    if (route === "electron") {
        const electronType = type === "keyUp" ? "keyUp" : "keyDown";
        const definition = keyDefinition(key, Boolean(modifiers & MODIFIER_BITS.Shift));
        const sent = await cdp.sendInputEvent(electronKeyboardInputEvent(key, electronType, modifiers),
            { key: definition.key, code: definition.code, inFrame: sessionId !== undefined });
        if (sent) return "electron";
    }
    await cdp.send("Input.dispatchKeyEvent", eventParams(key, type, modifiers), sessionId);
    return "cdp";
}
function eventParams(
    key: string, type: KeyEventType, modifiers: number, shift = Boolean(modifiers & MODIFIER_BITS.Shift),
): CdpKeyEvent {
    const definition = keyDefinition(key, shift);
    const params: CdpKeyEvent = {
        type,
        key: definition.key,
        code: definition.code,
        windowsVirtualKeyCode: definition.keyCode,
        modifiers,
    };
    if (definition.location !== undefined) params.location = definition.location;
    if (type === "keyDown" && definition.text !== undefined
        && !(modifiers & (MODIFIER_BITS.Alt | MODIFIER_BITS.Control | MODIFIER_BITS.Meta))) {
        params.text = definition.text;
        params.unmodifiedText = definition.unmodifiedText;
    }
    return params;
}

function keyDownType(key: string): "keyDown" | "rawKeyDown" {
    return keyDefinition(key, false).text !== undefined ? "keyDown" : "rawKeyDown";
}

export async function dispatchKeyDown(cdp: CdpSession, key: string, sessionId?: string): Promise<void> {
    const keys = inputRouteState.heldKeys(cdp);
    const wasHeld = keys.has(key);
    const route = keyInputRoute(key, modifierMask(keys) | (MODIFIER_BITS[key] ?? 0));
    keys.set(key, { route, sessionId });
    try {
        const actualRoute = await dispatchKeyEvent(cdp, key, keyDownType(key), modifierMask(keys), sessionId, route);
        keys.set(key, { route: actualRoute, sessionId });
    } catch (error: unknown) {
        if (!wasHeld) keys.delete(key);
        if (isAutomationContextLoss(error)) inputRouteState.clearTarget(cdp, sessionId);
        throw error;
    }
}

export async function dispatchKeyUp(cdp: CdpSession, key: string, sessionId?: string): Promise<void> {
    const keys = inputRouteState.heldKeys(cdp);
    // The released key is no longer down, so its own bit is not reported.
    const modifiers = modifierMask(keys) & ~(MODIFIER_BITS[key] ?? 0);
    const route = keys.get(key)?.route ?? keyInputRoute(key, modifiers);
    try {
        await dispatchKeyEvent(cdp, key, "keyUp", modifiers, sessionId, route);
    } catch (error: unknown) {
        if (isAutomationContextLoss(error)) inputRouteState.clearTarget(cdp, sessionId);
        throw error;
    } finally {
        inputRouteState.releaseHeldKey(cdp, key);
    }
}

async function pressMappedKey(cdp: CdpSession, key: string, sessionId?: string): Promise<void> {
    const modifiers = modifierMask(inputRouteState.heldKeys(cdp));
    const route = keyInputRoute(key, modifiers);
    const actualRoute = await dispatchKeyEvent(cdp, key, keyDownType(key), modifiers, sessionId, route);
    await dispatchKeyEvent(cdp, key, "keyUp", modifiers, sessionId, actualRoute);
}

/** Press a key or compound key using trusted CDP input unless synthetic is explicitly selected. */
export async function pressKey(
    cdp: CdpSession,
    key: string,
    options: { sessionId?: string; synthetic?: boolean; on?: KeyElement } = {},
): Promise<void> {
    if (options.synthetic) {
        await dispatchSyntheticKey(cdp, key, ["keydown", "keypress", "keyup"], options.on);
        return;
    }
    const { modifiers, key: mainKey } = parseKeyChord(key);
    const pressed: string[] = [];
    let dispatchFailure: unknown;
    try {
        for (const modifier of modifiers) {
            const wasHeld = inputRouteState.heldKeys(cdp).has(modifier);
            await dispatchKeyDown(cdp, modifier, options.sessionId);
            if (!wasHeld) pressed.push(modifier);
        }
        await pressMappedKey(cdp, mainKey, options.sessionId);
    } catch (error: unknown) {
        dispatchFailure = error;
    }
    for (const modifier of pressed.reverse()) {
        try {
            await dispatchKeyUp(cdp, modifier, options.sessionId);
        } catch (error: unknown) {
            if (dispatchFailure === undefined) dispatchFailure = error;
        }
    }
    if (dispatchFailure !== undefined) throw dispatchFailure;
}

/**
 * Send a letter, digit or unshifted punctuation as trusted keyDown (carrying its text) + keyUp; return false for any
 * other character. No separate `char` event: a `keyDown` with `text` already inserts the character (it is
 * rawKeyDown + char in one), so adding `char` typed every character twice.
 */
export async function typeMappedCharacter(cdp: CdpSession, character: string, sessionId?: string): Promise<boolean> {
    const shifted = /^[A-Z]$/.test(character);
    const key = shifted ? character.toLowerCase() : character;
    if (!hasKeyOfItsOwn(key)) return false;
    const modifiers = modifierMask(inputRouteState.heldKeys(cdp)) | (shifted ? MODIFIER_BITS.Shift : 0);
    // Only a letter changes with Shift here: the character to insert is given.
    const shift = /^[a-z]$/.test(key) && Boolean(modifiers & MODIFIER_BITS.Shift);
    const downParams = eventParams(key, "keyDown", modifiers, shift);
    downParams.text = character;
    downParams.unmodifiedText = key;
    await cdp.send("Input.dispatchKeyEvent", downParams, sessionId);
    await cdp.send("Input.dispatchKeyEvent", eventParams(key, "keyUp", modifiers, shift), sessionId);
    return true;
}

export type SyntheticKeyType = "keydown" | "keypress" | "keyup";
/** The element a synthetic key is dispatched on. */
export interface KeyElement { locator: ElementLocator; nth?: number }

/**
 * Dispatch synthetic DOM key events, only for callers that ask for them: on the element of `on` (in any frame), else
 * on the focused element, followed into shadow roots and same-process iframes.
 */
export async function dispatchSyntheticKey(
    cdp: CdpSession, key: string, types: readonly SyntheticKeyType[], on?: KeyElement,
): Promise<void> {
    const chord = parseKeyChord(key);
    const modifiers = new Set<string>(chord.modifiers);
    const definition = keyDefinition(chord.key, modifiers.has("Shift"));
    const dispatch = `const opts = { key: ${JSON.stringify(definition.key)}, code: ${JSON.stringify(definition.code)}, keyCode: ${definition.keyCode}, which: ${definition.keyCode},
            ctrlKey: ${modifiers.has("Control")}, shiftKey: ${modifiers.has("Shift")}, altKey: ${modifiers.has("Alt")}, metaKey: ${modifiers.has("Meta")},
            bubbles: true, cancelable: true, composed: true };
        for (const type of ${JSON.stringify(types)}) el.dispatchEvent(new KeyboardEvent(type, opts));`;
    if (on) {
        await runOnLocator<void>(cdp, on.locator, "action", on.nth, `const el = this; el.focus?.(); ${dispatch}`);
        return;
    }
    await cdp.evaluate(`(() => {
        let el = document.activeElement;
        for (let inner = el; inner; inner = el.shadowRoot?.activeElement ?? el.contentDocument?.activeElement) el = inner;
        el ||= document.body;
        ${dispatch}
    })()`);
}
