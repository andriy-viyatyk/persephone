/**
 * Per-route input state held by browser automation: held keys, held pointer buttons, last pointer point and
 * forced :hover and "the pointer rests in the page", with one release. Held keys belong to a registration (all its
 * frames); the rest is keyed by registration key plus CDP session id.
 */
import type { CdpSession } from "./CdpSession";
import { isAutomationContextLoss } from "./context-loss";
import { MODIFIER_BITS } from "./key-chord";

export type PointerButton = "left" | "middle" | "right";
export type KeyInputRoute = "cdp" | "electron";

export interface HeldKey {
    route: KeyInputRoute;
    /** The CDP session the key was pressed in; release sends the keyUp there. */
    sessionId?: string;
}

export interface PointerRouteState {
    cdp: CdpSession;
    sessionId?: string;
    point?: { x: number; y: number };
    buttons: Map<PointerButton, { menuTabId?: string }>;
}

/** The CDP `buttons` bit of one pointer button (left 1, right 2, middle 4). */
export function buttonFlag(button: PointerButton): number {
    return button === "left" ? 1 : button === "right" ? 2 : 4;
}

/** The CDP `buttons` bitmask of a set of held buttons. */
export function buttonsMask(buttons: Iterable<PointerButton>): number {
    let mask = 0;
    for (const button of buttons) mask |= buttonFlag(button);
    return mask;
}

/** What `release` needs from the CDP-facing modules, injected so this module imports neither. */
export interface IInputRouteUndo {
    keyUp(cdp: CdpSession, key: string, sessionId: string | undefined): Promise<void>;
    clearHover(cdp: CdpSession, sessionId: string | undefined): Promise<void>;
}

export function routeKey(cdp: CdpSession, sessionId?: string): string {
    return `${cdp.registrationKey}|${sessionId ?? ""}`;
}

export class InputRouteState {
    // Keys held by keyDown() until keyUp(), per CDP target. Keyed by the registration key, not the
    // CdpSession object: targets create a fresh CdpSession for every operation.
    private readonly keysByRegistration = new Map<string, Map<string, HeldKey>>();
    private readonly modifiersSuppressed = new Map<string, number>();
    private readonly pointerByRoute = new Map<string, PointerRouteState>();
    private readonly forcedHoverRoutes = new Set<string>();
    private readonly pointerInPageRoutes = new Set<string>();

    // keys
    heldKeys(cdp: CdpSession): Map<string, HeldKey> {
        let keys = this.keysByRegistration.get(cdp.registrationKey);
        if (!keys) { keys = new Map(); this.keysByRegistration.set(cdp.registrationKey, keys); }
        return keys;
    }

    releaseHeldKey(cdp: CdpSession, key: string): void {
        const keys = this.keysByRegistration.get(cdp.registrationKey);
        if (!keys) return;
        keys.delete(key);
        if (keys.size === 0) this.keysByRegistration.delete(cdp.registrationKey);
    }

    /** CDP `modifiers` bits of the held modifier keys, for mouse events. */
    heldModifierMask(cdp: CdpSession): number {
        if (this.modifiersSuppressed.has(cdp.registrationKey)) return 0;
        let mask = 0;
        for (const key of this.keysByRegistration.get(cdp.registrationKey)?.keys() ?? []) mask |= MODIFIER_BITS[key] ?? 0;
        return mask;
    }

    /** Run mouse input that is not the user's action, such as a focus click, without the held modifiers. */
    async withoutHeldModifiers<T>(cdp: CdpSession, run: () => Promise<T>): Promise<T> {
        const registrationKey = cdp.registrationKey;
        this.modifiersSuppressed.set(registrationKey, (this.modifiersSuppressed.get(registrationKey) ?? 0) + 1);
        try {
            return await run();
        } finally {
            const depth = (this.modifiersSuppressed.get(registrationKey) ?? 1) - 1;
            if (depth > 0) this.modifiersSuppressed.set(registrationKey, depth);
            else this.modifiersSuppressed.delete(registrationKey);
        }
    }

    // pointer
    getPointerState(cdp: CdpSession, sessionId?: string): PointerRouteState | undefined {
        return this.pointerByRoute.get(routeKey(cdp, sessionId));
    }

    /** Same registration; prefers a state with held buttons. */
    findPointerState(cdp: CdpSession): PointerRouteState | undefined {
        let last: PointerRouteState | undefined;
        for (const state of this.pointerByRoute.values()) {
            if (state.cdp.registrationKey !== cdp.registrationKey) continue;
            if (state.buttons.size) return state;
            last = state;
        }
        return last;
    }

    ensurePointerState(cdp: CdpSession, sessionId?: string): PointerRouteState {
        const key = routeKey(cdp, sessionId);
        let state = this.pointerByRoute.get(key);
        if (!state) {
            state = { cdp, sessionId, buttons: new Map() };
            this.pointerByRoute.set(key, state);
        }
        return state;
    }

    clearPointerRoute(cdp: CdpSession, sessionId?: string): void {
        this.pointerByRoute.delete(routeKey(cdp, sessionId));
    }

    pointerButtonsMask(state: PointerRouteState | undefined): number {
        if (!state) return 0;
        return buttonsMask(state.buttons.keys());
    }

    // forced :hover (the flag only; the CDP calls stay in hover-pseudo-state.ts)
    markForcedHover(cdp: CdpSession, sessionId?: string): void {
        this.forcedHoverRoutes.add(routeKey(cdp, sessionId));
    }

    /** The sessions of one registration that have a forced :hover. */
    forcedHoverSessions(cdp: CdpSession): Array<string | undefined> {
        const prefix = `${cdp.registrationKey}|`;
        return [...this.forcedHoverRoutes].filter(route => route.startsWith(prefix)).map(route => route.slice(prefix.length) || undefined);
    }

    hasForcedHover(cdp: CdpSession, sessionId?: string): boolean {
        return this.forcedHoverRoutes.has(routeKey(cdp, sessionId));
    }

    unmarkForcedHover(cdp: CdpSession, sessionId?: string): void {
        this.forcedHoverRoutes.delete(routeKey(cdp, sessionId));
    }

    // emulated pointer resting in the page (the last dispatched mouse event); release moves it out
    markPointerInPage(cdp: CdpSession, sessionId?: string): void {
        this.pointerInPageRoutes.add(routeKey(cdp, sessionId));
    }

    unmarkPointerInPage(cdp: CdpSession, sessionId?: string): void {
        this.pointerInPageRoutes.delete(routeKey(cdp, sessionId));
    }

    /** Context loss: forget held keys and the pointer route of one target. */
    clearTarget(cdp: CdpSession, sessionId?: string): void {
        for (const [key, held] of this.keysByRegistration.get(cdp.registrationKey) ?? []) {
            if ((held.sessionId ?? "") === (sessionId ?? "")) this.releaseHeldKey(cdp, key);
        }
        this.clearPointerRoute(cdp, sessionId);
        this.unmarkPointerInPage(cdp, sessionId);
    }

    /** Undo everything held on every CDP session of one browser registration. */
    async release(cdp: CdpSession, undo: IInputRouteUndo): Promise<void> {
        const registrationKey = cdp.registrationKey;
        const prefix = `${registrationKey}|`;
        let failure: unknown;
        const routes = new Set<string>();
        for (const route of this.pointerByRoute.keys()) if (route.startsWith(prefix)) routes.add(route);
        // Keys first, so no modifier is held when the buttons are released.
        for (const [key, held] of [...this.keysByRegistration.get(registrationKey) ?? []]) {
            try {
                await undo.keyUp(cdp, key, held.sessionId);
            } catch (error: unknown) {
                if (isAutomationContextLoss(error)) this.clearTarget(cdp, held.sessionId);
                else if (failure === undefined) failure = error;
            }
        }
        for (const route of routes) {  // held buttons
            const sessionId = route.slice(prefix.length) || undefined;
            const state = this.pointerByRoute.get(route);
            try {
                if (state?.point) {
                    for (const button of [...state.buttons.keys()]) {
                        const remaining = buttonsMask([...state.buttons.keys()].filter(held => held !== button));
                        await cdp.send("Input.dispatchMouseEvent", {
                            type: "mouseReleased", x: state.point.x, y: state.point.y, button,
                            buttons: remaining, clickCount: 1,
                        }, sessionId);
                        state.buttons.delete(button);
                    }
                }
                if (state && state.buttons.size === 0) this.clearPointerRoute(cdp, sessionId);
            } catch (error: unknown) {
                if (isAutomationContextLoss(error)) this.clearTarget(cdp, sessionId);
                else if (failure === undefined) failure = error;
            }
        }
        let hoverFailure: unknown;
        for (const route of [...this.forcedHoverRoutes]) {
            if (!route.startsWith(prefix)) continue;
            try { await undo.clearHover(cdp, route.slice(prefix.length) || undefined); }
            catch (error: unknown) { if (hoverFailure === undefined) hoverFailure = error; }
        }
        // After CSS.disable, so Chromium recomputes :hover on unforced state once the pointer leaves the page.
        for (const route of [...this.pointerInPageRoutes]) {
            if (!route.startsWith(prefix)) continue;
            const sessionId = route.slice(prefix.length) || undefined;
            try {
                await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1, button: "none", buttons: 0 }, sessionId);
            } catch (error: unknown) { if (hoverFailure === undefined) hoverFailure = error; }
            finally { this.pointerInPageRoutes.delete(route); }
        }
        if (hoverFailure !== undefined && !isAutomationContextLoss(hoverFailure) && failure === undefined) failure = hoverFailure;
        if (failure !== undefined) throw failure;
    }
}

export const inputRouteState = new InputRouteState();
