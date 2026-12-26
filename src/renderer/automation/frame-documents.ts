/**
 * Which document a frame element holds, in which CDP session it is read, and whether this host may read it.
 *
 * A frame of another process has its own session. A frame of the same process is read in the session of its
 * parent; with access "parent" (a board, the app window) only when the parent document could read it itself.
 */
import type { CdpReadableFrames } from "../../ipc/browser-ipc";
import { cdpExceptionMessage, type CdpSession } from "./CdpSession";

export interface AXNode {
    nodeId: string;
    backendDOMNodeId?: number;
    parentId?: string;
    childIds?: string[];
    ignored?: boolean;
    role?: { value: string };
    name?: { value: string };
    /** A control's current value (an input's text, a slider's number) — a top-level AXNode
     *  field, not one of `properties`. */
    value?: { value?: unknown };
    properties?: Array<{ name: string; value: { value: unknown } }>;
}

export interface FrameLocation {
    frameId: string;
    /** The session that reads the frame; undefined is the host's own session. */
    sessionId?: string;
    /** Same-process frame: the backend id of its document node. Undefined for a session's own document. */
    documentNodeId?: number;
}

/** "origin": the access rule bars the frame. "unreachable": no session reaches it. */
export type FrameRefusal = "origin" | "unreachable";

export interface FrameInfo {
    url: string;
    unreachableUrl?: string;
    mimeType?: string;
}

interface FrameTreeNode {
    frame: FrameInfo & { id: string };
    childFrames?: FrameTreeNode[];
}

const FRAME_ROLES: ReadonlySet<string> = new Set(["Iframe", "IframePresentational", "PluginObject", "EmbeddedObject"]);
/** Roles an author gives a frame element that replace its own role. `button` and `img` leaves are too common to ask. */
const CONTAINER_ROLES: ReadonlySet<string> = new Set([
    "application", "article", "dialog", "alertdialog", "document", "group",
    "banner", "complementary", "contentinfo", "main", "navigation", "region", "search", "form",
]);
/** `<html>` also answers a frame id (its own), so the element's name decides. */
const FRAME_ELEMENTS: ReadonlySet<string> = new Set(["IFRAME", "FRAME", "OBJECT", "EMBED"]);

/** Whether an AX node has the role of a frame element, so it is a frame line even before it is asked. */
export function isFrameRole(node: AXNode): boolean {
    return FRAME_ROLES.has(node.role?.value ?? "");
}

/** Whether an AX node can be a frame element: a frame role, or an empty container that may be one. */
export function mayHoldDocument(node: AXNode): node is AXNode & { backendDOMNodeId: number } {
    if (node.ignored || node.backendDOMNodeId === undefined) return false;
    return isFrameRole(node) || (CONTAINER_ROLES.has(node.role?.value ?? "") && !node.childIds?.length);
}

/** The frames of one host, as one snapshot sees them: the owned sessions and frame trees are read once. */
export class FrameDocuments {
    private owned?: Promise<CdpReadableFrames>;
    private sessions?: ReadonlySet<string>;
    private readonly frameTrees = new Map<string | undefined, Promise<FrameTreeNode | undefined>>();

    constructor(private readonly cdp: CdpSession) {}

    /** null: the element holds no document (no frame element, or an `<object>` without data). */
    async locate(ownerNodeId: number, sessionId?: string): Promise<FrameLocation | { refused: FrameRefusal } | null> {
        const { node } = await this.cdp.send("DOM.describeNode", { backendNodeId: ownerNodeId }, sessionId);
        const frameId: string | undefined = node?.frameId;
        if (!frameId || !FRAME_ELEMENTS.has(String(node.nodeName).toUpperCase())) return null;
        const { frames, access } = await this.ownedFrames();
        // By id only: a cross-site frame below a same-process frame has another parent target.
        const child = frames.find(frame => frame.targetId === frameId);
        if (child) return { frameId, sessionId: child.sessionId };
        const documentNodeId: number | undefined = node.contentDocument?.backendNodeId;
        if (documentNodeId === undefined) return { refused: access === "parent" ? "origin" : "unreachable" };
        if (access === "parent" && !await this.parentCanRead(ownerNodeId, sessionId)) return { refused: "origin" };
        return { frameId, sessionId, documentNodeId };
    }

    async info(location: FrameLocation): Promise<FrameInfo | undefined> {
        let tree = this.frameTrees.get(location.sessionId);
        if (!tree) {
            tree = this.cdp.send("Page.getFrameTree", {}, location.sessionId).then(result => result.frameTree as FrameTreeNode | undefined);
            this.frameTrees.set(location.sessionId, tree);
        }
        const stack = [await tree];
        while (stack.length) {
            const current = stack.pop();
            if (!current) continue;
            if (current.frame.id === location.frameId) return current.frame;
            stack.push(...current.childFrames ?? []);
        }
        return undefined;
    }

    async tree(location: FrameLocation): Promise<AXNode[]> {
        const params = location.documentNodeId === undefined ? {} : { frameId: location.frameId };
        const result = await this.cdp.send("Accessibility.getFullAXTree", params, location.sessionId);
        return (result.nodes || []) as AXNode[];
    }

    /** Sessions of the owned frames, or undefined when they are not known. */
    liveSessions(): ReadonlySet<string> | undefined {
        return this.sessions;
    }

    private ownedFrames(): Promise<CdpReadableFrames> {
        return this.owned ??= this.cdp.ownedFrames().then(
            (owned) => {
                this.sessions = new Set(owned.frames.map(frame => frame.sessionId));
                return owned;
            },
            (): CdpReadableFrames => ({ frames: [], access: "parent" }),
        );
    }

    private async parentCanRead(ownerNodeId: number, sessionId?: string): Promise<boolean> {
        const { object } = await this.cdp.send("DOM.resolveNode", { backendNodeId: ownerNodeId }, sessionId);
        try {
            const result = await this.cdp.send("Runtime.callFunctionOn", {
                objectId: object.objectId,
                functionDeclaration: "function() { try { return !!(this.contentDocument || this.getSVGDocument?.()); } catch { return false; } }",
                returnByValue: true,
            }, sessionId);
            if (result.exceptionDetails) throw new Error(cdpExceptionMessage(result.exceptionDetails, "The frame check failed."));
            return result.result?.value === true;
        } finally {
            await this.cdp.send("Runtime.releaseObject", { objectId: object.objectId }, sessionId).catch((): undefined => undefined);
        }
    }
}
