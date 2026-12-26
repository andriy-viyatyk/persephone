/**
 * The document that a selector runs in: after its `frame=` steps, or after a leading `ref=` of an element in a frame.
 * Which document an `<iframe>` holds and whether this host may read it is asked of `FrameDocuments`.
 */
import type { CdpSession } from "./CdpSession";
import { cdpExceptionMessage } from "./CdpSession";
import { isFrameSessionGone } from "./context-loss";
import { COMPOSED_TREE_SOURCE } from "./composed-tree";
import { findFrameChain } from "./frame-geometry";
import { FrameDocuments, type FrameLocation } from "./frame-documents";
import { VISIBLE_FN } from "./page-scripts";
import { getRefSessionId, resolveRef } from "./ref";

/** A frame's document; the holder releases `documentObjectId`. */
export interface IFrameScope {
    sessionId?: string;
    documentObjectId: string;
    /** Same-process frame: its frame id, which the accessibility tree of its session needs. */
    frameId?: string;
}

/** One `frame=` step: the selector that finds the `<iframe>`, which of several, and the text of the step. */
export interface IFrameStep {
    find: string;
    nth: number | null;
    text: string;
}

/** Runs a selector body in a scope (undefined: the main document) and answers the element that it returns. */
type FindElement = (selector: string, body: string, scope: IFrameScope | undefined) => Promise<{ objectId?: string; sessionId?: string }>;

/**
 * Enter the frames one after the other. `missing`: why there is no such document yet, which a wait reads like an
 * element that is not there. A frame that this host may not read, and a step that finds no frame element, throw.
 */
export async function enterFrames(
    cdp: CdpSession, frames: IFrameStep[], find: FindElement,
): Promise<{ scope?: IFrameScope; missing?: string }> {
    const documents = new FrameDocuments(cdp);
    let scope: IFrameScope | undefined;
    let entered = false;
    try {
        for (const step of frames) {
            const next = await enterFrame(cdp, documents, step, find, scope);
            if (!next) return { missing: `No frame matches ${JSON.stringify(step.text)}.` };
            await releaseScope(cdp, scope);
            scope = next;
        }
        entered = true;
        return { scope };
    } finally {
        if (!entered) await releaseScope(cdp, scope);
    }
}

async function enterFrame(
    cdp: CdpSession, documents: FrameDocuments, { find: selector, nth, text }: IFrameStep, find: FindElement,
    scope: IFrameScope | undefined,
): Promise<IFrameScope | undefined> {
    const step = JSON.stringify(text);
    // A negative nth counts from the end, as an nth= step does.
    const body = `(resolve) => {
        let nth = ${JSON.stringify(nth)};
        if (nth !== null && nth < 0) nth += resolve('query').length;
        const { selected } = selectTargets(resolve, 'read', { nth, ambiguous: count => 'Ambiguous frame step ' + ${JSON.stringify(step)} + ': ' + count + ' matches. Add >> nth=… after it (zero-based).' });
        const element = selected[0];
        if (element && !/^(IFRAME|FRAME)$/.test(element.nodeName)) throw new Error(${JSON.stringify(step)} + ' is not an <iframe>: it finds <' + element.localName + '>.');
        return element ?? null;
    }`;
    try {
        const { objectId, sessionId } = await find(selector, body, scope);
        if (!objectId) return undefined;
        let backendNodeId: number;
        try {
            backendNodeId = (await cdp.send("DOM.describeNode", { objectId }, sessionId)).node.backendNodeId;
        } finally {
            await cdp.send("Runtime.releaseObject", { objectId }, sessionId).catch((): undefined => undefined);
        }
        const location = await readable(documents, backendNodeId, sessionId, step);
        return location && await openDocument(cdp, location);
    } catch (error: unknown) {
        // The frame of the scope went away: ask again.
        if (isFrameSessionGone(error)) return undefined;
        throw error;
    }
}

/** The document of a frame element, undefined while no session reaches it. Throws for one that may not be read. */
async function readable(
    documents: FrameDocuments, ownerNodeId: number, sessionId: string | undefined, what: string,
): Promise<FrameLocation | undefined> {
    const location = await documents.locate(ownerNodeId, sessionId);
    if (!location) return undefined;
    if (!("refused" in location)) return location;
    if (location.refused !== "origin") return undefined;
    throw new Error(`${what} is in a frame that this page cannot read (another origin).`);
}

async function openDocument(cdp: CdpSession, location: FrameLocation): Promise<IFrameScope> {
    const { sessionId, frameId, documentNodeId } = location;
    if (documentNodeId !== undefined) {
        const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: documentNodeId }, sessionId);
        return { sessionId, frameId, documentObjectId: object.objectId };
    }
    const result = await cdp.send("Runtime.evaluate", { expression: "document" }, sessionId);
    return { sessionId, documentObjectId: result.result.objectId };
}

/** The document of the element of a ref, which scopes a chain. The frames around it must be readable. */
export async function refScope(cdp: CdpSession, ref: string): Promise<IFrameScope> {
    const sessionId = getRefSessionId(cdp, ref);
    const refObjectId = await resolveRef(cdp, ref);
    let documentObjectId: string | undefined;
    let entered = false;
    try {
        const result = await cdp.send("Runtime.callFunctionOn", {
            objectId: refObjectId, functionDeclaration: "function() { return this.ownerDocument; }",
        }, sessionId);
        if (result.exceptionDetails) throw new Error(cdpExceptionMessage(result.exceptionDetails, "Could not read the document of the ref."));
        documentObjectId = result.result.objectId as string;
        const chain = await findFrameChain(cdp, sessionId, documentObjectId);
        const documents = new FrameDocuments(cdp);
        for (const hop of [...chain].reverse()) {
            if (!await readable(documents, hop.ownerNodeId, hop.sessionId, `Ref ${JSON.stringify(ref)}`)) {
                throw new Error(`The frame of ref ${JSON.stringify(ref)} cannot be read now.`);
            }
        }
        entered = true;
        const frameId = chain[0]?.sessionId === sessionId ? chain[0].frameId : undefined;
        return { sessionId, frameId, documentObjectId };
    } finally {
        await cdp.send("Runtime.releaseObject", { objectId: refObjectId }, sessionId).catch((): undefined => undefined);
        if (!entered && documentObjectId) await releaseScope(cdp, { sessionId, documentObjectId });
    }
}

export async function releaseScope(cdp: CdpSession, scope: IFrameScope | undefined): Promise<void> {
    if (!scope) return;
    await cdp.send("Runtime.releaseObject", { objectId: scope.documentObjectId }, scope.sessionId).catch((): undefined => undefined);
}

/** For a "not found" of a selector without `frame=`: a sentence when the page shows a frame, else nothing. */
export async function frameHint(cdp: CdpSession): Promise<string> {
    const shown = await cdp.evaluate(`(() => { ${COMPOSED_TREE_SOURCE} ${VISIBLE_FN}
        return rootsBelow(document).some(root => Array.from(root.querySelectorAll('iframe,frame')).some(visible));
    })()`).catch((): boolean => false);
    return shown ? " The page has frames, and this selector reads only the main one: start it with frame=<iframe selector> >> or use a ref from snapshot()." : "";
}
