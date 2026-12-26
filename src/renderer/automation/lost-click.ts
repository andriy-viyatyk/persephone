import { codedError } from "../../shared/coded-error";
import type { CdpSession } from "./CdpSession";
import { DESCRIBE_ELEMENT_SOURCE, NODE_IDENTITY_SOURCE } from "./page-scripts";

// One frame for settle/re-hit-test and post-release evidence; 50 ms caps a throttled frame.
// Three pre-press moves bound re-resolution when hover handlers keep replacing the target.
export const PRE_PRESS_RECHECK_ROUNDS = 3;
export const FRAME_FALLBACK_MS = 50;

export interface ClickEventRecord {
    type: string;
    button: number;
    detail: number;
    description: string;
    identity: number;
}

export interface LostClickEvidence {
    complete: boolean;
    events: ClickEventRecord[];
    /** The recorder: the window that carries its mark, and the frame document when it is not the session's own. */
    key?: string;
    documentObjectId?: string;
}

export interface LostClickRecorder {
    readAfterSettle(): Promise<LostClickEvidence>;
    cleanup(): Promise<void>;
}

export async function waitForTargetFrame(cdp: CdpSession, sessionId?: string): Promise<void> {
    await evaluateInFrame(cdp, `new Promise(resolve => {
        let done = false;
        const finish = () => { if (done) return; done = true; resolve(true); };
        requestAnimationFrame(finish);
        setTimeout(finish, ${FRAME_FALLBACK_MS});
    })`, sessionId);
}

/** A window keeps the key of the recorder that was armed in it last: silence there means something. */
const CLICK_WINDOW_MARK = "Symbol.for('persephone.automation.click-window')";

/**
 * Arms a one-shot page-local recorder in the window of the element that receives trusted input. `documentNodeId`:
 * the element is in a frame of the same process as the session's own document.
 */
export async function armLostClickRecorder(cdp: CdpSession, sessionId?: string, documentNodeId?: number): Promise<LostClickRecorder> {
    const key = `__persephoneLostClick_${Math.random().toString(36).slice(2)}`;
    const source = `(() => {
        const key = Symbol.for(${JSON.stringify(key)});
        const records = [];
        const describe = ${DESCRIBE_ELEMENT_SOURCE};
        const identity = ${NODE_IDENTITY_SOURCE};
        const listener = event => {
            /* For a window listener the target of an event from a shadow root is the host. */
            const target = event.composedPath()[0] ?? event.target;
            records.push({ type: event.type, button: event.button, detail: event.detail,
                description: describe(target), identity: identity(target) });
        };
        const types = ['pointerdown', 'mousedown', 'mouseup', 'click'];
        for (const type of types) window.addEventListener(type, listener, true);
        const dispose = () => { for (const type of types) window.removeEventListener(type, listener, true); };
        window[key] = { records, dispose };
        window[${CLICK_WINDOW_MARK}] = ${JSON.stringify(key)};
        return true;
    })()`;
    let documentObjectId: string | undefined;
    const release = async (): Promise<void> => {
        if (documentObjectId) await cdp.send("Runtime.releaseObject", { objectId: documentObjectId }, sessionId).catch((): undefined => undefined);
    };
    try {
        if (documentNodeId !== undefined) documentObjectId = (await cdp.send("DOM.resolveNode", { backendNodeId: documentNodeId }, sessionId)).object.objectId;
        await evaluateInFrame(cdp, source, sessionId, documentObjectId);
    } catch {
        await release();
        return { readAfterSettle: async () => ({ complete: false, events: [] }), cleanup: async () => undefined };
    }
    let finished = false;
    let released = false;
    const cleanup = async (): Promise<void> => {
        if (!finished) {
            finished = true;
            await evaluateInFrame(cdp, `(() => { const key = Symbol.for(${JSON.stringify(key)}); const recorder = window[key]; if (recorder) recorder.dispose(); delete window[key]; })()`, sessionId, documentObjectId).catch((): undefined => undefined);
        }
        if (released) return;
        released = true;
        await release();
    };
    return {
        async readAfterSettle(): Promise<LostClickEvidence> {
            if (finished) return { complete: false, events: [] };
            await waitForTargetFrame(cdp, sessionId).catch((): undefined => undefined);
            try {
                const value = await evaluateInFrame(cdp, `(() => {
                    const key = Symbol.for(${JSON.stringify(key)}); const recorder = window[key];
                    if (!recorder) return null;
                    recorder.dispose(); delete window[key];
                    return recorder.records;
                })()`, sessionId, documentObjectId);
                finished = true;
                return Array.isArray(value)
                    ? { complete: true, events: value as ClickEventRecord[], key, documentObjectId }
                    : { complete: false, events: [] };
            } catch {
                return { complete: false, events: [] };
            }
        },
        cleanup,
    };
}

/** Where the click was sent, in the coordinates of its CDP session. */
export interface IClickPlace {
    cdp: CdpSession;
    sessionId?: string;
    x: number;
    y: number;
}

export async function assertClickWasDispatched(evidence: LostClickEvidence, place: IClickPlace): Promise<void> {
    const hasClick = evidence.events.some(event => event.type === "click");
    if (!evidence.complete || hasClick) return;
    if (!evidence.events.length) {
        if (await silenceMeansNoClick(place, evidence)) {
            throw codedError("click-not-dispatched", "The page received no pointer event for this click, so nothing was clicked. "
                + "Retry the click, or pass { checkClick: false } to skip this check.");
        }
        return;
    }
    const down = evidence.events.find(event => event.type === "pointerdown");
    const up = evidence.events.find(event => event.type === "mouseup");
    // Certain evidence only: without both a recorded press and release the recorder may simply
    // not have seen the input (another frame or window), so the click stays as it was.
    if (!down || !up) return;
    const changed = down.identity !== up.identity;
    const targetChange = changed
        ? `The element under the pointer changed between press and release (${down.description} → ${up.description}), so no click was dispatched.`
        : "The press and release reached the page but no click was dispatched.";
    throw codedError("click-not-dispatched", `${targetChange} If the page acts on mousedown, pass { checkClick: false }.`);
}

/** What is under the point when the recorder saw nothing at all. False: the silence proves nothing. */
const SILENT_TARGET = `function(key) {
    let element = this.nodeType === 1 ? this : this.parentElement;
    // Another window than the recorder's (a child frame of it, or a document around it): its events stay there.
    if ((this.nodeType === 9 ? this : this.ownerDocument).defaultView?.[${CLICK_WINDOW_MARK}] !== key) return true;
    if (element && /^(IFRAME|FRAME|OBJECT|EMBED|WEBVIEW|FENCEDFRAME)$/.test(element.nodeName)) return true;
    // A disabled control gets no mouse events.
    for (; element; element = element.parentElement || element.getRootNode().host) {
        if (element.matches(':disabled')) return true;
    }
    return false;
}`;

/** A false error is as bad as a false success: every way in which a delivered click stays unseen answers false. */
async function silenceMeansNoClick(
    { cdp, sessionId, x, y }: IClickPlace, { key, documentObjectId }: LostClickEvidence,
): Promise<boolean> {
    try {
        // The page stops events at the window before the recorder, which is added after its listeners.
        const root = documentObjectId
            ? await cdp.send("Runtime.callFunctionOn", { objectId: documentObjectId, functionDeclaration: "function() { return window; }" }, sessionId)
            : await cdp.send("Runtime.evaluate", { expression: "window", returnByValue: false }, sessionId);
        const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: root.result.objectId }, sessionId);
        const stops = (listeners as Array<{ type: string; useCapture: boolean }>)
            .some(listener => listener.useCapture && /^(pointerdown|mousedown|mouseup|click)$/.test(listener.type));
        if (stops) return false;
        const [scrollX, scrollY] = await evaluateInFrame(cdp, "[scrollX, scrollY]", sessionId) as [number, number];
        await cdp.send("DOM.getDocument", { depth: 0 }, sessionId);
        // The hit test of the browser sees into child frames and closed shadow roots.
        const { backendNodeId } = await cdp.send("DOM.getNodeForLocation",
            { x: Math.round(x + scrollX), y: Math.round(y + scrollY) }, sessionId);
        const { object } = await cdp.send("DOM.resolveNode", { backendNodeId }, sessionId);
        const result = await cdp.send("Runtime.callFunctionOn",
            { objectId: object.objectId, functionDeclaration: SILENT_TARGET, arguments: [{ value: key }], returnByValue: true }, sessionId);
        return result.result?.value === false;
    } catch {
        return false;
    }
}

/** Evaluate in the session's own document, or in the window of the frame document `documentObjectId`. */
async function evaluateInFrame(cdp: CdpSession, expression: string, sessionId?: string, documentObjectId?: string): Promise<unknown> {
    const result = documentObjectId
        ? await cdp.send("Runtime.callFunctionOn", {
            objectId: documentObjectId, functionDeclaration: `function() { return (${expression}); }`, returnByValue: true, awaitPromise: true,
        }, sessionId)
        : await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "Page evaluation failed.");
    return result.result?.value;
}
