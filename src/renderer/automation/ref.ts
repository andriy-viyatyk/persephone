/**
 * Centralized ref resolution for browser automation.
 *
 * Refs from accessibility snapshots:
 * - The host's own session: [ref=e123] where 123 is backendDOMNodeId
 * - Another session: `f1-e456`, where 1 is the number of the frame session and 456 is the backendDOMNodeId.
 *
 * The prefix names a CDP session, not a frame: a frame of the same process as its parent has the
 * parent's prefix. Frame-scoped refs use the frame's CDP sessionId to resolve
 * in the correct iframe context via CDP DOM.resolveNode + Runtime.callFunctionOn.
 */
import { cdpExceptionMessage, type CdpSession } from "./CdpSession";
import { errMessage } from "../../shared/utils";
import { isFrameSessionGone } from "./context-loss";

// ── Frame Session Map ───────────────────────────────────────────────

/** Per host: a frame session keeps its number while it lives, and a number is never given twice. */
interface HostFrames {
    last: number;
    sessions: Map<number, string>;
    numbers: Map<string, number>;
}

/** By CDP registration key: each browser tab, board frame and the app window has its own numbers. */
const hostFrames = new Map<string, HostFrames>();

function framesOfHost(registrationKey: string): HostFrames {
    let host = hostFrames.get(registrationKey);
    if (!host) {
        host = { last: 0, sessions: new Map(), numbers: new Map() };
        hostFrames.set(registrationKey, host);
    }
    return host;
}

/** The number of a frame session in the refs of this host. */
export function frameNumber(registrationKey: string, sessionId: string): number {
    const host = framesOfHost(registrationKey);
    let number = host.numbers.get(sessionId);
    if (number === undefined) {
        number = ++host.last;
        host.numbers.set(sessionId, number);
        host.sessions.set(number, sessionId);
    }
    return number;
}

/** After a snapshot of the whole host: forget the frames that are gone. `live` is undefined when it is not known. */
export function dropGoneFrames(registrationKey: string, live: ReadonlySet<string> | undefined): void {
    const host = framesOfHost(registrationKey);
    if (!live) return;
    for (const [sessionId, number] of host.numbers) {
        if (live.has(sessionId)) continue;
        host.numbers.delete(sessionId);
        host.sessions.delete(number);
    }
}

/** The element of a ref is gone: removed, its document replaced, or its frame closed. */
export class GoneRefError extends Error {}

// ── Ref Parsing ─────────────────────────────────────────────────────

/** Parsed ref with its optional frame session. */
export interface ParsedRef {
    /** Number of the frame session; null is the host's own session. */
    frameIndex: number | null;
    /** CDP backendDOMNodeId within the frame. */
    backendNodeId: number;
}

/**
 * Parse a ref string to frame session number + backendNodeId.
 * - "e123" → { frameIndex: null, backendNodeId: 123 }
 * - `f1-e456` → { frameIndex: 1, backendNodeId: 456 }
 */
export function parseRef(ref: string): ParsedRef {
    if (ref.includes("-")) {
        const [framePart, nodePart] = ref.split("-");
        const frameIndex = parseInt(framePart.replace(/^f/, ""), 10);
        const backendNodeId = parseInt(nodePart.replace(/^e/, ""), 10);
        if (isNaN(frameIndex) || isNaN(backendNodeId)) {
            throw new Error(`Invalid ref "${ref}". Expected format: f1-e123`);
        }
        return { frameIndex, backendNodeId };
    }
    const backendNodeId = parseInt(ref.replace(/^e/, ""), 10);
    if (isNaN(backendNodeId)) {
        throw new Error(`Invalid ref "${ref}". Expected format: e123`);
    }
    return { frameIndex: null, backendNodeId };
}

function getFrameSessionId(cdp: CdpSession, ref: string, frameIndex: number): string {
    const host = hostFrames.get(cdp.registrationKey);
    if (!host) {
        throw new Error(
            `No frame-session map is available for ref "${ref}" on this host. `
            + "Take a snapshot on this host before using iframe refs.",
        );
    }

    const sessionId = host.sessions.get(frameIndex);
    if (sessionId) return sessionId;
    if (frameIndex <= host.last) throw new GoneRefError(`Ref "${ref}" belongs to an iframe that is gone. Re-take the snapshot.`);
    throw new Error(
        `Ref "${ref}" names frame ${frameIndex}, which no snapshot of this host has shown. `
        + "Take a snapshot and use a ref from it.",
    );
}

/** Get the flattened CDP session used by a ref, when the ref belongs to an OOPIF. */
export function getRefSessionId(cdp: CdpSession, ref: string): string | undefined {
    const { frameIndex } = parseRef(ref);
    return frameIndex === null ? undefined : getFrameSessionId(cdp, ref, frameIndex);
}

// ── Ref Resolution ──────────────────────────────────────────────────

/**
 * Resolve a ref to a CDP remote object ID.
 * For frame-scoped refs, uses the session of the ref's frame number.
 * Throws with a helpful message if the ref is stale.
 */
export async function resolveRef(cdp: CdpSession, ref: string): Promise<string> {
    const { frameIndex, backendNodeId } = parseRef(ref);
    const sessionId = frameIndex !== null ? getFrameSessionId(cdp, ref, frameIndex) : undefined;

    try {
        const { object } = await cdp.send("DOM.resolveNode", { backendNodeId }, sessionId);
        if (!object?.objectId) {
            throw new Error(
                `Could not resolve ref "${ref}". The element may have been removed. Re-take the snapshot.`,
            );
        }
        return object.objectId;
    } catch (err: unknown) {
        const msg = errMessage(err);
        // Not one of the "stale" spellings: an action retries those until its timeout.
        if (isFrameSessionGone(err)) {
            throw new GoneRefError(`Ref "${ref}" belongs to an iframe that is gone. Re-take the snapshot.`, { cause: err });
        }
        // CDP has two spellings for "this id is not usable here", and they mean different
        // things to the caller: the node is gone, or the node belongs to a different document —
        // which is what a ref minted in one frame or tab and used against another produces.
        // Both are recovered the same way, and neither may reach the agent as a raw
        // `Error invoking remote method 'browser:cdp-send'` string.
        if (msg.includes("does not belong to the document")) {
            throw new GoneRefError(
                `Ref "${ref}" belongs to a different document — it was taken from another frame or `
                + "tab than the one being acted on. Take a snapshot of this one and use a ref from it.",
                { cause: err },
            );
        }
        if (msg.includes("No node with given id")) {
            throw new GoneRefError(
                `Ref "${ref}" is stale — the element is no longer in the DOM. Re-take the snapshot.`,
                { cause: err },
            );
        }
        throw err;
    }
}

/**
 * Resolve a ref and call a function on the resolved DOM element.
 * The function receives `this` bound to the element.
 * For frame-scoped refs, the function executes in the iframe's JS context.
 *
 * `fn` must be a plain `function () {…}` expression — it is invoked with `.call(element)`, so an
 * arrow function would keep its lexical `this` and silently act on the wrong object.
 *
 * `fn` must also stay code authored in this repo. It is interpolated into the function declaration
 * sent to the page, so a body built from agent- or user-supplied input would be an injection
 * surface. Callers embed untrusted values with `JSON.stringify` (see `fillInput` in `synthetic.ts`)
 * rather than concatenating them into the body.
 */
export async function callOnRef(
    cdp: CdpSession,
    ref: string,
    fn: string,
    returnByValue = false,
): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const { frameIndex } = parseRef(ref);
    const sessionId = frameIndex !== null ? getFrameSessionId(cdp, ref, frameIndex) : undefined;
    const objectId = await resolveRef(cdp, ref);

    // A ref is a backendDOMNodeId, and a StaticText node's id backs a DOM *text* node — which has
    // none of the Element methods every caller body uses (scrollIntoView/click/focus/value/...).
    // In a list of roleless <div>s the StaticText ref is often the only ref on the row, so those
    // rows would be unclickable by ref at all. Coerce to the element that displays the text: it is
    // what the snapshot line denotes, and since DOM events bubble, acting on the inner element
    // still reaches a handler bound to the row around it.
    const notAnElement = JSON.stringify(`Ref "${ref}" resolved to a `);
    const noParent = JSON.stringify(" node with no element parent. Re-take the snapshot.");
    const wrapped = `function() {
        const el = this.nodeType === 1 ? this : this.parentElement;
        if (!el) throw new Error(${notAnElement} + this.nodeName + ${noParent});
        return (${fn}).call(el);
    }`;

    try {
        const result = await cdp.send("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration: wrapped,
            returnByValue,
            awaitPromise: true,
        }, sessionId);

        if (result.exceptionDetails) {
            const message = cdpExceptionMessage(result.exceptionDetails, "callOnRef failed");
            // A removed text node has no element parent.
            throw message.includes("no element parent") ? new GoneRefError(message) : new Error(message);
        }
        return returnByValue ? result.result?.value : result;
    } finally {
        await cdp.send("Runtime.releaseObject", { objectId }, sessionId).catch((): undefined => undefined);
    }
}
