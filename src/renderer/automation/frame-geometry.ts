/**
 * The frames around an element, and where a point of its document is in the page.
 *
 * A point is mapped hop by hop from the content quad of each `<iframe>` (`DOM.getBoxModel`) against the size of the
 * viewport inside it, so borders, padding, scrolling, nesting, scaling, rotation and zoom are in it. A quad is in the
 * viewport of the session that holds the `<iframe>`, and trusted input takes coordinates of the element's session.
 */
import type { CdpReadableFrames } from "../../ipc/browser-ipc";
import { cdpExceptionMessage, type CdpSession } from "./CdpSession";
import { DESCRIBE_ELEMENT_SOURCE, HIT_TEST_SOURCE, MISS_REASON_SOURCE } from "./page-scripts";
import { getRefSessionId, resolveRef } from "./ref";

export interface IPoint { x: number; y: number }

export interface IFrameHop {
    /** The session of the document that holds the `<iframe>`; undefined is the host's own session. */
    sessionId?: string;
    /** The `<iframe>` there. */
    ownerNodeId: number;
    /** The frame inside it. */
    frameId: string;
    /** The innermost hop only, when its frame is of the same process: the backend id of the document inside it. */
    documentNodeId?: number;
}

/** A framed element: its frames, and the size of the viewport of its own document. */
export interface IElementFrames {
    chain: IFrameHop[];
    view: [number, number];
}

interface IFrameTreeNode {
    frame: { id: string };
    childFrames?: IFrameTreeNode[];
}

/** `levels[i]` is the point in the viewport of the document that holds `chain[i]`; `page` is the last of them. */
interface IMappedPoint { input: IPoint; page: IPoint; levels: IPoint[] }

/** A frame around the element has no place in the page now (hidden, removed, loading): an action asks again. */
export class FrameNotDrawnError extends Error {
    constructor(options?: ErrorOptions) {
        super("The frame around the element is not visible.", options);
    }
}

/** Page code: how many windows are around the element's one (`depth`), and the size of its viewport (`view`). */
export const FRAME_PLACE_SOURCE = `let depth = 0;
for (let frame = window; frame !== frame.parent; frame = frame.parent) depth++;
const view = [innerWidth, innerHeight];`;

/** The frames around the element of a ref; for one whose window is deeper than the target's main document. */
export async function findRefFrames(cdp: CdpSession, ref: string): Promise<IFrameHop[]> {
    const sessionId = getRefSessionId(cdp, ref);
    const objectId = await resolveRef(cdp, ref);
    try {
        return await findFrameChain(cdp, sessionId, objectId);
    } finally {
        await release(cdp, objectId, sessionId);
    }
}

/**
 * The frames around the document of `nodeObjectId`, innermost first; empty for the main document of the target.
 * Call it only for an element that can be in a frame: it costs a few commands per level.
 */
export async function findFrameChain(cdp: CdpSession, sessionId: string | undefined, nodeObjectId: string): Promise<IFrameHop[]> {
    const chain: IFrameHop[] = [];
    let owned: CdpReadableFrames | undefined;
    let session = sessionId;
    let frameId = await frameIdOf(cdp, nodeObjectId, session);
    for (;;) {
        const { frameTree } = await cdp.send("Page.getFrameTree", {}, session);
        const path = framePath(frameTree, frameId);
        if (!path) throw new FrameNotDrawnError();
        for (let index = path.length - 1; index > 0; index--) {
            chain.push({ sessionId: session, frameId: path[index], ownerNodeId: await frameOwner(cdp, path[index], session) });
        }
        if (session === undefined) break;
        owned ??= await cdp.ownedFrames();
        const child = owned.frames.find(frame => frame.sessionId === session);
        // The session ended meanwhile. A chain that stops here would give a wrong point.
        if (!child) throw new FrameNotDrawnError();
        const parent = owned.frames.find(frame => frame.targetId === child.parentId)?.sessionId;
        const ownerNodeId = await frameOwner(cdp, child.targetId, parent);
        chain.push({ sessionId: parent, frameId: child.targetId, ownerNodeId });
        session = parent;
        frameId = await onNode(cdp, ownerNodeId, session, objectId => frameIdOf(cdp, objectId, session));
    }
    const inner = chain[0];
    if (inner && inner.sessionId === sessionId) {
        const { node } = await cdp.send("DOM.describeNode", { backendNodeId: inner.ownerNodeId }, sessionId);
        inner.documentNodeId = node.contentDocument?.backendNodeId;
    }
    return chain;
}

/** Where points of the element's document are: `input` in its session, `page` in the target's viewport. */
export async function mapThroughFrames(
    cdp: CdpSession, chain: IFrameHop[], sessionId: string | undefined, view: [number, number], points: IPoint[],
): Promise<IMappedPoint[]> {
    const quads: number[][] = [];
    const views = [view];
    /** `devicePixelRatio` of the document that holds each `<iframe>`; asked only when there are several levels. */
    const ratios: number[] = [];
    for (const hop of chain) {
        quads.push(await contentQuad(cdp, hop));
        if (chain.length === 1) continue;
        const [width, height, ratio] = await onNode(cdp, hop.ownerNodeId, hop.sessionId, objectId => callOn<[number, number, number]>(cdp, objectId, hop.sessionId,
            "function() { const view = this.ownerDocument.defaultView; return [view.innerWidth, view.innerHeight, view.devicePixelRatio]; }"));
        views.push([width, height]);
        ratios.push(ratio);
    }
    // Chromium answers a quad of a node in a zoomed frame's document divided by that zoom (US-2663, CSS zoom on an
    // outer <iframe>); the zoom is the ratio of its document to the one at the root of the session.
    for (let index = 0; index < ratios.length; index++) {
        const root = chain.map(hop => hop.sessionId).lastIndexOf(chain[index].sessionId);
        const zoom = ratios[index] / ratios[root];
        if (zoom !== 1) quads[index] = quads[index].map(value => value * zoom);
    }
    if (views.some(([width, height]) => !width || !height)) throw new FrameNotDrawnError();
    return points.map((point) => {
        let current = point;
        let input = point;
        const levels: IPoint[] = [];
        for (let index = 0; index < chain.length; index++) {
            const mapped = fromQuad(quads[index], current.x / views[index][0], current.y / views[index][1]);
            if (index === 0 && chain[0].sessionId === sessionId) input = mapped;
            const next = chain[index + 1];
            // The same session: the document that holds this `<iframe>` is itself in a frame there.
            current = next && next.sessionId === chain[index].sessionId ? toQuad(quads[index + 1], mapped, views[index + 1]) : mapped;
            levels.push(current);
        }
        return { input, page: current, levels };
    });
}

/**
 * The input point of `local`, a point of the element's own document; `local` itself without frames. With `checkHit`
 * the point must reach the `<iframe>` of every level, or the action waits as for a covered element.
 */
export async function placeInFrames(
    cdp: CdpSession, sessionId: string | undefined, frames: IElementFrames | undefined, local: IPoint, checkHit: boolean,
): Promise<IPoint> {
    if (!frames) return local;
    const [mapped] = await mapThroughFrames(cdp, frames.chain, sessionId, frames.view, [local]);
    if (checkHit) {
        const reason = await coveredAt(cdp, frames.chain, mapped.levels);
        if (reason) throw new Error(`ACTIONABILITY_TRANSIENT: ${reason}`);
    }
    return mapped.input;
}

/** The box around a box of the element's document (left, top, width, height) in the target's viewport. */
export async function boxInPage(
    cdp: CdpSession, sessionId: string | undefined, frames: IElementFrames,
    box: { x: number; y: number; width: number; height: number },
): Promise<{ x: number; y: number; width: number; height: number }> {
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => ({ x: box.x + u * box.width, y: box.y + v * box.height }));
    const mapped = await mapThroughFrames(cdp, frames.chain, sessionId, frames.view, corners);
    const xs = mapped.map(corner => corner.page.x);
    const ys = mapped.map(corner => corner.page.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Why a level's point does not reach its `<iframe>`, from the innermost out; undefined when all do. */
async function coveredAt(cdp: CdpSession, chain: IFrameHop[], levels: IPoint[]): Promise<string | undefined> {
    for (let index = 0; index < chain.length; index++) {
        const hop = chain[index];
        const { x, y } = levels[index];
        const reason = await onNode(cdp, hop.ownerNodeId, hop.sessionId, objectId => callOn<string | null>(cdp, objectId, hop.sessionId,
            `function() {
                const describe = ${DESCRIBE_ELEMENT_SOURCE};
                const around = ' (around the frame ' + describe(this) + ')';
                const x = ${JSON.stringify(x)}, y = ${JSON.stringify(y)};
                if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return 'Element is outside the visible area of the page' + around + '.';
                const { hit, reaches } = (${HIT_TEST_SOURCE})(this, x, y);
                return reaches ? null : (${MISS_REASON_SOURCE})(this, x, y, hit, describe) + around;
            }`));
        if (reason) return reason;
    }
    return undefined;
}

/** The corner `(u, v)` of a content quad (top left, top right, bottom right, bottom left), in units of its edges. */
function fromQuad(quad: number[], u: number, v: number): IPoint {
    return {
        x: quad[0] + u * (quad[2] - quad[0]) + v * (quad[6] - quad[0]),
        y: quad[1] + u * (quad[3] - quad[1]) + v * (quad[7] - quad[1]),
    };
}

/** The inverse of `fromQuad`, scaled to the viewport inside the quad. */
function toQuad(quad: number[], point: IPoint, [width, height]: [number, number]): IPoint {
    const ax = quad[2] - quad[0], ay = quad[3] - quad[1];
    const bx = quad[6] - quad[0], by = quad[7] - quad[1];
    const det = ax * by - ay * bx;
    if (!det) throw new FrameNotDrawnError();
    const dx = point.x - quad[0], dy = point.y - quad[1];
    return { x: (dx * by - dy * bx) / det * width, y: (ax * dy - ay * dx) / det * height };
}

async function contentQuad(cdp: CdpSession, hop: IFrameHop): Promise<number[]> {
    try {
        const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: hop.ownerNodeId }, hop.sessionId);
        return model.content as number[];
    } catch (error: unknown) {
        // A hidden or removed <iframe> has no box.
        throw new FrameNotDrawnError({ cause: error });
    }
}

/** The frame ids from the root of a frame tree down to `frameId`. */
function framePath(tree: IFrameTreeNode, frameId: string): string[] | undefined {
    if (tree.frame.id === frameId) return [frameId];
    for (const child of tree.childFrames ?? []) {
        const path = framePath(child, frameId);
        if (path) return [tree.frame.id, ...path];
    }
    return undefined;
}

/** Only `<html>` and a frame element answer a frame id, so the document element of a node's document is asked. */
async function frameIdOf(cdp: CdpSession, nodeObjectId: string, sessionId: string | undefined): Promise<string> {
    const result = await cdp.send("Runtime.callFunctionOn", {
        objectId: nodeObjectId,
        functionDeclaration: "function() { return (this.nodeType === 9 ? this : this.ownerDocument).documentElement; }",
    }, sessionId);
    const objectId: string | undefined = result.result?.objectId;
    if (!objectId) throw new FrameNotDrawnError();
    try {
        const { node } = await cdp.send("DOM.describeNode", { objectId }, sessionId);
        return node.frameId;
    } finally {
        await release(cdp, objectId, sessionId);
    }
}

async function frameOwner(cdp: CdpSession, frameId: string, sessionId: string | undefined): Promise<number> {
    // getFrameOwner needs the DOM agent of the session. Not getDocument: that drops the node ids of a forced :hover.
    await cdp.send("DOM.enable", {}, sessionId);
    const { backendNodeId } = await cdp.send("DOM.getFrameOwner", { frameId }, sessionId);
    return backendNodeId;
}

/** Run with the node of a backend id as a remote object, and release it. */
async function onNode<T>(cdp: CdpSession, backendNodeId: number, sessionId: string | undefined, run: (objectId: string) => Promise<T>): Promise<T> {
    const { object } = await cdp.send("DOM.resolveNode", { backendNodeId }, sessionId);
    try {
        return await run(object.objectId);
    } finally {
        await release(cdp, object.objectId, sessionId);
    }
}

async function callOn<T>(cdp: CdpSession, objectId: string, sessionId: string | undefined, functionDeclaration: string): Promise<T> {
    const result = await cdp.send("Runtime.callFunctionOn", { objectId, functionDeclaration, returnByValue: true }, sessionId);
    if (result.exceptionDetails) throw new Error(cdpExceptionMessage(result.exceptionDetails, "The frame check failed."));
    return result.result?.value as T;
}

async function release(cdp: CdpSession, objectId: string, sessionId: string | undefined): Promise<void> {
    await cdp.send("Runtime.releaseObject", { objectId }, sessionId).catch((): undefined => undefined);
}
