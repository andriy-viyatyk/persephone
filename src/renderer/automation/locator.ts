import { callOnRef, getRefSessionId, resolveRef } from "./ref";
import { findRefFrames, FRAME_PLACE_SOURCE, FrameNotDrawnError, placeInFrames, type IElementFrames, type IFrameHop } from "./frame-geometry";
import { frameHint } from "./frame-scope";
import { errMessage } from "../../shared/utils";
import type { IAutomationTarget, IInputSession } from "./types";
import { isTransientLocatorError, transientLocatorReason } from "./context-loss";
import {
    DESCRIBE_ELEMENT_SOURCE, FIELD_KIND_SOURCE, HIT_TEST_SOURCE, MISS_REASON_SOURCE, NODE_IDENTITY_SOURCE, type FieldKind,
} from "./page-scripts";
import { VISIBLE_FN } from "../../shared/automation-page-primitives";
import {
    FRAME_STEP_PATTERN, hasInvalidRegexFlags, LOCATOR_ENGINE_NAMES, refSelectorHint, ROLE_NAME_SOURCE, SELECTOR_KEY,
} from "../../shared/locator-grammar";
import { evaluateCandidateObject, evaluateScoped, evaluateWithCandidates, type IFoundElement } from "./selector-execution";
import type { JsonValue } from "./json-value";
import { AUTOMATION_POLL_INTERVAL_MS, AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";


export interface RefLocator {
    ref: string;
}

export interface SelectorLocator {
    selector: string;
}

interface LocatorRegex { regex: string; flags?: string }
interface LocatorModifiers {
    name?: string | LocatorRegex;
    exact?: boolean;
    within?: string | RefLocator | LocatorObject;
    hasText?: string;
    visible?: boolean;
    nth?: number;
}
export type LocatorObject = LocatorModifiers & (
    | { role: string; label?: never; placeholder?: never; testId?: never; title?: never; alt?: never; text?: never; selector?: never }
    | { label: string; role?: never; placeholder?: never; testId?: never; title?: never; alt?: never; text?: never; selector?: never }
    | { placeholder: string; role?: never; label?: never; testId?: never; title?: never; alt?: never; text?: never; selector?: never }
    | { testId: string; role?: never; label?: never; placeholder?: never; title?: never; alt?: never; text?: never; selector?: never }
    | { title: string; role?: never; label?: never; placeholder?: never; testId?: never; alt?: never; text?: never; selector?: never }
    | { alt: string; role?: never; label?: never; placeholder?: never; testId?: never; title?: never; text?: never; selector?: never }
    | { text: string; role?: never; label?: never; placeholder?: never; testId?: never; title?: never; alt?: never; selector?: never }
    | { selector: string; role?: never; label?: never; placeholder?: never; testId?: never; title?: never; alt?: never; text?: never }
);
export type LocatorInput = string | RefLocator | LocatorObject;

export type ElementLocator = RefLocator | SelectorLocator;

export interface MousePosition { x: number; y: number }
export type MouseModifier = "Alt" | "Control" | "Meta" | "Shift";
export interface MouseActionOptions {
    tabId?: string;
    position?: MousePosition;
    modifiers?: MouseModifier[];
    force?: boolean;
    synthetic?: boolean;
    nth?: number;
    timeout?: number;
}
export interface ClickActionOptions extends MouseActionOptions {
    button?: "left" | "right" | "middle";
    clickCount?: number;
    nativeMenu?: boolean;
    hoverFirst?: boolean;
    checkClick?: boolean;
}
export interface PointerActionOptions extends MouseActionOptions {
    button?: "left" | "right" | "middle";
    nativeMenu?: boolean;
    steps?: number;
}
export interface WheelActionOptions extends Omit<MouseActionOptions, "position"> {
    position?: MousePosition;
}
export interface DragOptions {
    tabId?: string; position?: MousePosition; targetPosition?: MousePosition; modifiers?: MouseModifier[];
    force?: boolean; nth?: number; timeout?: number; steps?: number; holdMs?: number;
}

export interface ActionablePoint {
    x: number;
    y: number;
    width: number;
    height: number;
    description: string;
    identity: number;
    locator: ElementLocator;
    cdp: IInputSession["cdp"];
    sessionId?: string;
    /** The hover reveal ran, so `nth` indexed all matches (the list the reveal used), not only the visible ones. */
    selectedAmongAll?: boolean;
    /** `checkable` only: the control already has the wanted state, and the rest of the point is empty. */
    alreadyInState?: true;
    /** `checkable` only: the point is on the control's label, because the control itself cannot be pressed. */
    viaLabel?: true;
    /** The point in the element's own document; `x` and `y` differ from it only for an element in a frame. */
    documentPoint?: { x: number; y: number };
    /** Set for an element in a frame. */
    frames?: IElementFrames;
    /** `editable` only: how the element takes text. */
    field?: FieldKind;
}

function actionabilityFunction(): string {
    // checkHit=false (programmatic operations such as select) keeps the other checks but skips
    // the receives-pointer-events test: nothing is dispatched at a point.
    return `async function(resolve, selector, nth, force, position, checkHit = true, selectAmongAll = false, extra = {}) {
        const requireStable = extra.requireStable !== false;
        const checkable = extra.checkable ?? null;
        const describe = ${DESCRIBE_ELEMENT_SOURCE};
        const identity = ${NODE_IDENTITY_SOURCE};
        const hitTest = ${HIT_TEST_SOURCE};
        ${VISIBLE_FN}
        let el = this;
        if (resolve !== null) {
            if (!force && !checkable) {
                const allMatches = resolve('query');
                if (allMatches.length > 0 && !allMatches.some(displayed)) throw new Error('ACTIONABILITY_TRANSIENT: Element is not visible.');
            }
            if (nth != null && (!Number.isInteger(nth) || nth < 0))
                throw new Error('ACTIONABILITY_FATAL: { nth } must be a non-negative integer.');
            const { selected } = selectTargets(resolve, 'action', { nth, force: force || (selectAmongAll && nth != null), allowHidden: checkable !== null, ambiguous: (count, all) =>
                'ACTIONABILITY_FATAL: Ambiguous selector ' + JSON.stringify(selector) + ': ' + count + ' visible matches (' + all.slice(0, 5).map((m, i) => i + ': ' + describe(m)).join('; ') + (all.length > 5 ? '; …' : '') + '). Use a ref, narrow the selector, or pass { nth } (zero-based among visible matches).' });
            el = selected[0];
            if (!el && checkable && resolve('query').length > 0) throw new Error('ACTIONABILITY_TRANSIENT: Element is not visible.');
        }
        if (!el) throw new Error('ACTIONABILITY_TRANSIENT: Element not found.');
        if (checkable) {
            if (el.localName !== 'input' || !/^(checkbox|radio)$/.test(el.type)) throw new Error('ACTIONABILITY_FATAL: check and uncheck require a checkbox or radio input.');
            if (!checkable.checked && el.type === 'radio') throw new Error('ACTIONABILITY_FATAL: A radio button cannot be unchecked.');
            if (el.checked === checkable.checked) return { alreadyInState: true };
            if (!force && (el.disabled || el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true')) throw new Error('ACTIONABILITY_TRANSIENT: Element is disabled.');
        }
        /* Before the waits: an element that can never take text fails at once, also with force. */
        const field = extra.editable ? (${FIELD_KIND_SOURCE})(el) : undefined;
        /* The waiting checks on one node, then the first of \`points(bounds)\` that receives pointer events
           (and passes \`blocked\`). Returns the box and that point, or throws the transient reason. */
        const attempt = async (el, points, requireEnabled, blocked) => {
        if (!force) {
            if (!el.isConnected) throw new Error('ACTIONABILITY_TRANSIENT: Element is detached.');
            if (!displayed(el)) throw new Error('ACTIONABILITY_TRANSIENT: Element is not visible.');
            const beforeScroll = el.getBoundingClientRect();
            if (beforeScroll.top < 0 || beforeScroll.left < 0 || beforeScroll.bottom > innerHeight || beforeScroll.right > innerWidth) {
                el.scrollIntoView({ block: 'center', inline: 'center' });
            } else {
                el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            const rect = el.getBoundingClientRect();
            if (!rect.width || !rect.height) throw new Error('ACTIONABILITY_TRANSIENT: Element has zero size.');
            const waitFrame = () => Promise.race([
                new Promise(resolve => requestAnimationFrame(resolve)),
                new Promise(resolve => setTimeout(resolve, 50)),
            ]);
            /* Stable means the same box for two consecutive frames: a CSS transition (the sidebar panel
               stack animates flex) can still sit at its start value one frame after the state change. */
            const sameBox = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
            if (requireStable) {
                const first = el.getBoundingClientRect();
                await waitFrame();
                if (!el.isConnected) throw new Error('ACTIONABILITY_TRANSIENT: Element is detached.');
                const second = el.getBoundingClientRect();
                await waitFrame();
                if (!el.isConnected) throw new Error('ACTIONABILITY_TRANSIENT: Element is detached.');
                const third = el.getBoundingClientRect();
                if (!sameBox(first, second) || !sameBox(second, third))
                    throw new Error('ACTIONABILITY_TRANSIENT: Element is unstable.');
            }
            if (requireEnabled && (el.disabled || el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true'))
                throw new Error('ACTIONABILITY_TRANSIENT: Element is disabled.');
        }
        const bounds = el.getBoundingClientRect();
        let failed = null;
        for (const point of points(bounds)) {
            const localX = point.x, localY = point.y;
            if (!Number.isFinite(localX) || !Number.isFinite(localY) || localX < 0 || localY < 0 || localX > bounds.width || localY > bounds.height)
                throw new Error('ACTIONABILITY_FATAL: position must be inside the element border box.');
            if (force || !checkHit) return { bounds, localX, localY };
            const x = localX + bounds.left, y = localY + bounds.top;
            const { hit, reaches } = hitTest(el, x, y);
            if (reaches && !blocked?.(hit)) return { bounds, localX, localY };
            failed ??= { x, y, hit, reaches };
        }
        const { x, y, hit } = failed;
            throw new Error('ACTIONABILITY_TRANSIENT: ' + (${MISS_REASON_SOURCE})(el, x, y, hit, describe));
        };
        const at = node => bounds => [{ x: position?.x ?? bounds.width / 2, y: position?.y ?? bounds.height / 2 }];
        let reached;
        let viaLabel = false;
        try {
            reached = await attempt(el, at(el), extra.requireEnabled !== false);
        } catch (error) {
            if (!checkable || force || !String(error?.message).includes('ACTIONABILITY_TRANSIENT:')) throw error;
            const label = [...(el.labels ?? [])].find(candidate => displayed(candidate) && candidate.getBoundingClientRect().width > 0 && candidate.getBoundingClientRect().height > 0)
                ?? el.closest('label');
            if (!label) throw error;
            /* A link or button inside the label must not get the click that is meant for the control. */
            const interactive = hit => {
                for (let node = hit; node && node !== label; node = node.parentElement ?? node.getRootNode().host) {
                    if (node !== el && node.matches?.('a[href],button,input,select,textarea,summary,[role=button],[role=link]')) return true;
                }
                return false;
            };
            const labelPoints = bounds => {
                const y = bounds.height / 2, inset = Math.min(10, bounds.width / 2);
                return [{ x: bounds.width / 2, y }, { x: inset, y }, { x: bounds.width - inset, y }];
            };
            try {
                reached = await attempt(label, labelPoints, false, interactive);
                viaLabel = true;
            } catch (labelError) {
                if (!String(labelError?.message).includes('ACTIONABILITY_TRANSIENT:')) throw labelError;
                throw error;
            }
        }
        const { bounds, localX, localY } = reached;
        const x = bounds.left + localX, y = bounds.top + localY;
        ${FRAME_PLACE_SOURCE}
        return { x, y, depth, view, width: bounds.width, height: bounds.height, description: describe(el), identity: identity(el), ...(viaLabel ? { viaLabel: true } : {}), ...(field ? { field } : {}) };
    }`;
}

export interface HitTargetRecheck {
    matchesResolvedTarget: boolean;
    /** The element is the same, but its box no longer holds the point. */
    movedAway?: boolean;
    description: string;
}

/** Recheck the current locator identity and hit target after its pointer-move hover work settles. */
export async function recheckHitTarget(action: ActionablePoint, nth?: number): Promise<HitTargetRecheck> {
    const checked = await recheckInDocument(action, nth);
    if (!action.frames || !action.documentPoint || !checked.matchesResolvedTarget) return checked;
    try {
        // The <iframe> can move while the element stays where it was in its document.
        const point = await placeInFrames(action.cdp, action.sessionId, action.frames, action.documentPoint, false);
        const moved = Math.abs(point.x - action.x) > 1 || Math.abs(point.y - action.y) > 1;
        return moved ? { ...checked, movedAway: true } : checked;
    } catch {
        return { matchesResolvedTarget: false, description: action.description };
    }
}

async function recheckInDocument(action: ActionablePoint, nth: number | undefined): Promise<HitTargetRecheck> {
    const body = recheckTail(action);
    if ("ref" in action.locator) {
        try {
            return await callOnRef(action.cdp, action.locator.ref, `function() { const el = this; ${body} }`, true);
        } catch {
            return { matchesResolvedTarget: false, description: action.description };
        }
    }
    return runOnResolved<HitTargetRecheck>(action, nth, body, { matchesResolvedTarget: false, description: "unknown element" });
}

/** Run `body` (page code with `el` in scope) on the element of a selector locator that was resolved. */
function runOnResolved<T extends JsonValue | HitTargetRecheck>(action: ActionablePoint, nth: number | undefined, body: string, missing: T): Promise<T> {
    return runOnLocator<T>(action.cdp, action.locator, "action", nth, `const el = this; ${body}`, {
        strict: false,
        force: action.selectedAmongAll === true && nth !== undefined,
        // A control that is pressed through its label is usually hidden.
        allowHidden: action.viaLabel === true,
        missing: { value: missing as JsonValue },
    });
}

/**
 * Whether the element of a resolved point is still under it: one read, no scroll, no wait.
 * False also when the page cannot answer.
 */
export async function isStillAt(
    action: ActionablePoint,
    options: Pick<MouseActionOptions, "position" | "nth">,
): Promise<boolean> {
    const body = `const identity = ${NODE_IDENTITY_SOURCE};
        const rect = el.getBoundingClientRect();
        ${FRAME_PLACE_SOURCE}
        return { same: identity(el) === ${action.identity}, left: rect.left, top: rect.top, width: rect.width, height: rect.height, view };`;
    interface IState { same: boolean; left: number; top: number; width: number; height: number; view: [number, number] }
    try {
        const state = "ref" in action.locator
            ? await callOnRef(action.cdp, action.locator.ref, `function() { const el = this; ${body} }`, true) as IState
            : await runOnResolved(action, options.nth, body, null) as unknown as IState | null;
        if (!state?.same) return false;
        const point = await placeInFrames(action.cdp, action.sessionId, action.frames && { ...action.frames, view: state.view }, {
            x: state.left + (options.position?.x ?? state.width / 2),
            y: state.top + (options.position?.y ?? state.height / 2),
        }, false);
        return Math.abs(point.x - action.x) <= 1 && Math.abs(point.y - action.y) <= 1;
    } catch {
        return false;
    }
}

/** Page code shared by both recheck branches; expects `el` (the element the locator resolved to) in scope. */
function recheckTail(action: ActionablePoint): string {
    return `const describe = ${DESCRIBE_ELEMENT_SOURCE};
        const identity = ${NODE_IDENTITY_SOURCE};
        const hitTest = ${HIT_TEST_SOURCE};
        const { hit } = hitTest(el, ${JSON.stringify(action.documentPoint?.x ?? action.x)}, ${JSON.stringify(action.documentPoint?.y ?? action.y)});
        /* A late layout change (a toolbar that gets one more button) leaves a neighbour under the point. */
        const point = ${JSON.stringify(action.viaLabel ? null : action.documentPoint ?? null)};
        const box = el.getBoundingClientRect();
        const movedAway = point !== null && (point.x < box.left - 1 || point.x > box.right + 1 || point.y < box.top - 1 || point.y > box.bottom + 1);
        return { matchesResolvedTarget: identity(el) === ${action.identity}, movedAway, description: describe(hit) };`;
}

/** Resolve a locator and wait for the selected element to be actionable. */
export async function resolveActionablePoint(
    target: IAutomationTarget,
    locator: ElementLocator,
    options: MouseActionOptions & {
        hitTest?: boolean; requireEnabled?: boolean; hoverFirst?: boolean; onNotVisible?: () => Promise<void>;
        checkable?: { checked: boolean };
        /** Report how the element takes text (`field`), and fail at once when it cannot. */
        editable?: boolean;
        /** Take a box that is never stable as it is after this long. Without it a stable box is required. */
        stableWaitMs?: number;
    } = {},
): Promise<ActionablePoint> {
    const baseCdp = target.cdp(options.tabId);
    const refSessionId = "ref" in locator ? getRefSessionId(baseCdp, locator.ref) : undefined;
    const timeout = clampAutomationTimeout("action", options.timeout ?? AUTOMATION_TIMEOUTS.action.defaultMs);
    const deadline = Date.now() + timeout;
    let lastReason: string;
    let triedNotVisibleAction = false;
    let revealed = false;
    let unstableSince: number | undefined;
    let requireStable = true;
    while (true) {
        const extra = JSON.stringify({ requireStable, requireEnabled: options.requireEnabled, checkable: options.checkable, editable: options.editable });
        try {
            let result, sessionId = refSessionId, chain: IFrameHop[] = [];
            if ("ref" in locator) {
                result = await callOnRef(baseCdp, locator.ref, `function() { return (${actionabilityFunction()}).call(this, null, null, null, ${Boolean(options.force)}, ${JSON.stringify(options.position ?? null)}, ${options.hitTest !== false}, false, ${extra}); }`, true);
                if (result.depth > target.automationCapabilities.rootFrameDepth) chain = await findRefFrames(baseCdp, locator.ref);
            } else {
                ({ value: result, sessionId, chain } = await evaluateScoped<any>(baseCdp, locator.selector, // eslint-disable-line @typescript-eslint/no-explicit-any
                    `(resolve) => (${actionabilityFunction()}).call(null, resolve, ${JSON.stringify(locator.selector)}, ${JSON.stringify(options.nth ?? null)}, ${Boolean(options.force)}, ${JSON.stringify(options.position ?? null)}, ${options.hitTest !== false}, ${revealed}, ${extra})`, { withChain: true }));
            }
            const input = target.inputCdp(options.tabId, sessionId);
            if (result.alreadyInState) {
                return { x: 0, y: 0, width: 0, height: 0, description: "", identity: 0, locator, cdp: input.cdp, sessionId, alreadyInState: true };
            }
            const documentPoint = { x: result.x, y: result.y };
            const frames = chain.length ? { chain, view: result.view } : undefined;
            const point = await placeInFrames(input.cdp, sessionId, frames, documentPoint, !options.force && options.hitTest !== false);
            return { ...result, ...point, documentPoint, frames, locator, cdp: input.cdp, sessionId, selectedAmongAll: revealed && options.nth !== undefined };
        } catch (error: unknown) {
            const message = errMessage(error, "Mouse action failed.");
            if (message.includes("ACTIONABILITY_FATAL:")) throw new Error(message.replace("ACTIONABILITY_FATAL: ", ""), { cause: error });
            if (message.includes("ACTIONABILITY_TRANSIENT:")) {
                lastReason = message.replace("ACTIONABILITY_TRANSIENT: ", "");
            } else if (error instanceof FrameNotDrawnError) {
                lastReason = message;
            } else if ("ref" in locator && /detached|No node with given id/i.test(message)) {
                lastReason = "Element is detached.";
            } else if (!("ref" in locator) && isTransientLocatorError(error)) {
                lastReason = transientLocatorReason(error);
            } else {
                throw error;
            }
            // A selector that is really a snapshot ref will not appear: say so at once.
            const refHint = lastReason === "Element not found." && "selector" in locator ? refSelectorHint(locator.selector) : undefined;
            if (refHint) throw new Error(`${lastReason} ${refHint}`, { cause: error });
            if (lastReason === "Element is not visible." && options.hoverFirst !== false && options.onNotVisible && !triedNotVisibleAction) {
                triedNotVisibleAction = true;
                // Best effort: a reveal that cannot be applied (no unique hidden match, a detached
                // debugger) leaves the normal retry and its "not visible" hint in charge.
                await options.onNotVisible().then(() => { revealed = true; }, (): undefined => undefined);
            }
            if (lastReason === "Element is unstable." && requireStable && options.stableWaitMs !== undefined) {
                unstableSince ??= Date.now();
                if (Date.now() - unstableSince >= options.stableWaitMs || Date.now() >= deadline) {
                    requireStable = false;
                    continue;
                }
            }
            if (Date.now() >= deadline) {
                const hoverHint = lastReason === "Element is not visible."
                    && (options.hoverFirst === false || triedNotVisibleAction)
                    ? " If it appears on hover, hover its container first with hover()."
                    : "";
                const framed = lastReason === "Element not found." && "selector" in locator && !FRAME_STEP_PATTERN.test(locator.selector)
                    ? await frameHint(baseCdp) : "";
                throw new Error(`Timed out after ${timeout} ms: ${lastReason}${hoverHint}${framed}`, { cause: error });
            }
            await new Promise(resolve => setTimeout(resolve, Math.min(AUTOMATION_POLL_INTERVAL_MS, deadline - Date.now())));
        }
    }
}

/** Resolve the explicit facade locator forms. Plain strings are always selectors. */
export function resolveElementLocator(value: string): SelectorLocator;
export function resolveElementLocator(value: unknown): ElementLocator;
export function resolveElementLocator(value: unknown): ElementLocator {
    if (typeof value === "string") return { selector: value };
    if (value && typeof value === "object"
        && typeof (value as { ref?: unknown }).ref === "string") {
        return { ref: (value as { ref: string }).ref };
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
        return { selector: compileLocatorObject(value as Record<string, unknown>, new Set()) };
    }
    throw new Error("Expected a selector string, { ref: string }, or a supported object locator.");
}

const ROLE_NAME_PATTERN = new RegExp(`^${ROLE_NAME_SOURCE}$`);
/** Object keys in grammar order: the engine names with `testid` spelled `testId`, then `selector`. */
const LOCATOR_KEYS: readonly string[] = [...LOCATOR_ENGINE_NAMES.map(name => (name === "testid" ? "testId" : name)), SELECTOR_KEY];
const LOCATOR_MODIFIERS = ["name", "exact", "within", "hasText", "visible", "nth"] as const;
const LOCATOR_SUPPORTED = [...LOCATOR_KEYS, ...LOCATOR_MODIFIERS].join(", ");

function compileLocatorObject(value: Record<string, unknown>, ancestors: Set<object>): string {
    if (ancestors.has(value)) throw new Error("Object locator within contains a cycle.");
    ancestors.add(value);
    try {
        const keys = Object.keys(value);
        const unknown = keys.filter(key => !LOCATOR_KEYS.includes(key)
            && !(LOCATOR_MODIFIERS as readonly string[]).includes(key));
        if (unknown.length) throw new Error(`Unknown locator key "${unknown[0]}". Supported keys: ${LOCATOR_SUPPORTED}.`);
        const whatKeys = keys.filter(key => LOCATOR_KEYS.includes(key));
        if (whatKeys.length !== 1) throw new Error(`Object locator requires exactly one of: ${LOCATOR_KEYS.join(", ")}.`);
        const engine = whatKeys[0];
        const raw = value[engine];
        if (typeof raw !== "string" || !raw.length) throw new Error(`Locator ${engine} must be a non-empty string.`);
        if (value.name !== undefined && engine !== "role") throw new Error("Locator name is only supported with role.");
        if (value.exact !== undefined && typeof value.exact !== "boolean") throw new Error("Locator exact must be a boolean.");
        if (value.exact !== undefined && (engine === "selector" || engine === "testId" || (engine === "role" && value.name === undefined))) {
            throw new Error("Locator exact requires a role name or a label, placeholder, title, alt, or text value.");
        }
        if (engine === "role" && !ROLE_NAME_PATTERN.test(raw)) throw new Error("Locator role must match ^[\\w-]+$.");
        let ownStep: string;
        if (engine === "role") {
            let name = "";
            if (value.name !== undefined) {
                let encoded: string;
                if (typeof value.name === "string") encoded = JSON.stringify(value.name);
                else if (value.name && typeof value.name === "object" && !Array.isArray(value.name)) {
                    const regex = value.name as Record<string, unknown>;
                    if (Object.keys(regex).some(key => key !== "regex" && key !== "flags") || typeof regex.regex !== "string") {
                        throw new Error("Role name regex must be { regex: string, flags?: string }.");
                    }
                    if (value.exact !== undefined) throw new Error("Locator exact cannot be combined with a regex role name.");
                    const flags = regex.flags === undefined ? "" : regex.flags;
                    if (typeof flags !== "string" || hasInvalidRegexFlags(flags)) {
                        throw new Error("Role name regex flags are invalid.");
                    }
                    try { new RegExp(regex.regex, flags); } catch { throw new Error("Role name regex is invalid."); }
                    encoded = `/${escapeRegexDelimiters(regex.regex)}/${flags}`;
                } else throw new Error("Role name must be a string or { regex, flags? }.");
                name = `[name=${encoded}${value.exact === true ? "s" : ""}]`;
            }
            ownStep = `role=${raw}${name}`;
        } else if (engine === "selector") {
            if (value.exact !== undefined) throw new Error("Locator exact is not supported with selector.");
            ownStep = raw;
        } else {
            if (value.name !== undefined) throw new Error("Locator name is only supported with role.");
            const exact = value.exact === true;
            ownStep = engine === "testId" ? `testid=${JSON.stringify(raw)}`
                : engine === "text" ? `text=${JSON.stringify(raw)}${exact ? "" : "i"}`
                    : `${engine.toLowerCase()}=${JSON.stringify(raw)}${exact ? "s" : ""}`;
        }
        if (value.hasText !== undefined && typeof value.hasText !== "string") throw new Error("Locator hasText must be a string.");
        if (value.visible !== undefined && typeof value.visible !== "boolean") throw new Error("Locator visible must be a boolean.");
        if (value.nth !== undefined && (typeof value.nth !== "number" || !Number.isSafeInteger(value.nth))) throw new Error("Locator nth must be a safe signed integer.");
        let selector = "";
        if (value.within !== undefined) {
            if (typeof value.within === "string") {
                if (!value.within.trim()) throw new Error("Locator within cannot be an empty string.");
                selector = value.within;
            } else if (value.within && typeof value.within === "object" && !Array.isArray(value.within)) {
                const within = value.within as Record<string, unknown>;
                if (typeof within.ref === "string") selector = `ref=${within.ref}`;
                else selector = compileLocatorObject(within, ancestors);
            } else throw new Error("Locator within must be a selector string or locator object.");
        }
        selector = selector ? `${selector} >> ${ownStep}` : ownStep;
        if (value.hasText !== undefined || value.visible === true) {
            const filters = value.hasText !== undefined ? `:has-text(${JSON.stringify(value.hasText)})` : "";
            selector += ` >> :scope${filters}${value.visible === true ? ":visible" : ""}`;
        }
        if (value.nth !== undefined) selector += ` >> nth=${value.nth}`;
        return selector;
    } finally {
        ancestors.delete(value);
    }
}

function escapeRegexDelimiters(value: string): string {
    let result = "", escaped = false, inClass = false;
    for (const char of value) {
        if (char === "/" && !escaped && !inClass) result += "\\";
        result += char;
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "[") inClass = true;
        else if (char === "]") inClass = false;
    }
    return result;
}

export type SelectionPurpose = "action" | "read" | "first";
export interface SelectionOptions {
    force?: boolean;       // action: all matches, hidden included (the hover reveal)
    allowHidden?: boolean; // action: accept one hidden match when none is displayed (check/uncheck)
    operation?: string;    // read: the member name in "Strict locator matched N elements for <operation>"
    missing?: { value: JsonValue }; // return this when nothing is selected instead of throwing
    strict?: boolean;      // default true for action/read: more than one selected match throws; false = no ambiguity check
    /** Selector locators: where the body ran, for a caller that maps a box to the page. */
    placed?: (place: { sessionId?: string; chain: IFrameHop[] }) => void;
}

/** The one definition of "ref + nth": a ref names exactly one element. Reads treat { nth } as a position in
 *  that one-element list, so nth > 0 selects nothing; actions ignore nth (the ref already disambiguates). */
export function refSelectsElement(purpose: SelectionPurpose, nth: number | undefined): boolean {
    return purpose !== "read" || nth === undefined || nth === 0;
}

/** Page-side expression text of the strict read message; `countExpr` is a page expression for the match count. */
function strictReadMessageExpr(operation: string, countExpr: string): string {
    return `'Strict locator matched ' + ${countExpr} + ' elements for ${operation}; use { nth } or nth=.'`;
}

/** `hint`: the selector looks like a ref. Then nothing is never answered with `null`. */
function selectionTail(selector: string, purpose: SelectionPurpose, body: string, options: SelectionOptions, hint?: string): string {
    const failure = (message: string) => `throw new Error(${message}${hint ? ` + ${JSON.stringify(` ${hint}`)}` : ""});`;
    const notFound = options.missing && !(hint && options.missing.value === null) ? `return ${JSON.stringify(options.missing.value)};`
        : purpose === "read" ? failure(strictReadMessageExpr(options.operation ?? "read", "0"))
            : purpose === "action" ? failure(`'Element not found or not visible: ' + ${JSON.stringify(selector)}`)
                : failure(`'Element not found: ' + ${JSON.stringify(selector)}`);
    return `if (!selected.length) { ${notFound} } return (function() { ${body} }).call(selected[0]);`;
}

function ambiguousExpr(selector: string, purpose: SelectionPurpose, options: SelectionOptions): string | undefined {
    if (options.strict === false) return undefined;
    if (purpose === "action") return `() => 'Ambiguous selector: ' + ${JSON.stringify(selector)}`;
    if (purpose === "read") return `count => ${strictReadMessageExpr(options.operation ?? "read", "count")}`;
    return undefined;
}

function selectorPageFunction(selector: string, purpose: SelectionPurpose, nth: number | undefined, tail: (selected: string) => string, options: SelectionOptions): string {
    const ambiguous = ambiguousExpr(selector, purpose, options);
    const selectOptions = `{ nth: ${JSON.stringify(nth ?? null)}, force: ${options.force === true}, allowHidden: ${options.allowHidden === true}${ambiguous ? `, ambiguous: ${ambiguous}` : ""} }`;
    return `(resolve) => { const { selected } = selectTargets(resolve, '${purpose}', ${selectOptions}); ${tail("selected")} }`;
}

function refSelectionList(purpose: SelectionPurpose, nth: number | undefined): string {
    return refSelectsElement(purpose, nth) ? "[this]" : "[]";
}

/** Run `body` (page code, `this` = the selected element) on the locator's element. */
export async function runOnLocator<T>(
    cdp: ActionablePoint["cdp"], locator: ElementLocator, purpose: SelectionPurpose, nth: number | undefined, body: string, options: SelectionOptions = {},
): Promise<T> {
    if ("ref" in locator) {
        return callOnRef(cdp, locator.ref, `function() { const selected = ${refSelectionList(purpose, nth)}; ${selectionTail(locator.ref, purpose, body, options)} }`, true) as Promise<T>;
    }
    const read = selectorPageFunction(locator.selector, purpose, nth,
        () => selectionTail(locator.selector, purpose, body, options, refSelectorHint(locator.selector)), options);
    if (!options.placed) return evaluateWithCandidates<T>(cdp, locator.selector, read);
    const found = await evaluateScoped<T>(cdp, locator.selector, read, { withChain: true });
    options.placed(found);
    return found.value;
}

/** `read` only: run `body` (page code) with `matches` = the selected elements (zero, one or all). */
export async function runOnReadMatches<T>(
    cdp: ActionablePoint["cdp"], locator: ElementLocator, nth: number | undefined, body: string,
): Promise<T> {
    if ("ref" in locator) {
        return callOnRef(cdp, locator.ref, `function() { const matches = ${refSelectionList("read", nth)}; ${body} }`, true) as Promise<T>;
    }
    return evaluateWithCandidates<T>(cdp, locator.selector,
        selectorPageFunction(locator.selector, "read", nth, selected => `return (function(matches) { ${body} })(${selected});`, { strict: false }));
}

/** The selected element as a remote object (forceHover keeps the object to apply CDP pseudo states). */
export async function locateElementObject(
    cdp: ActionablePoint["cdp"], locator: ElementLocator, purpose: SelectionPurpose, nth: number | undefined, options: SelectionOptions = {},
): Promise<IFoundElement> {
    if ("ref" in locator) return { sessionId: getRefSessionId(cdp, locator.ref), objectId: await resolveRef(cdp, locator.ref) };
    return evaluateCandidateObject(cdp, locator.selector,
        selectorPageFunction(locator.selector, purpose, nth,
            () => selectionTail(locator.selector, purpose, "return this;", options, refSelectorHint(locator.selector)), options));
}
