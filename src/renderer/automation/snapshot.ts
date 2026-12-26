/** Accessibility snapshots for browser automation. */
import type { IBrowserElementLocator } from "../api/types/browser-editor";
import type { CdpSession } from "./CdpSession";
import { FrameDocuments, isFrameRole, mayHoldDocument, type AXNode, type FrameRefusal } from "./frame-documents";
import { resolveElementLocator } from "./locator";
import { refSelectorSuffix } from "../../shared/locator-grammar";
import { dropGoneFrames, frameNumber, getRefSessionId, parseRef } from "./ref";
import { looksLikeSecretField } from "./secret-field";
import { evaluateCandidateObject } from "./selector-execution";
import { FRAME_ANSWER_LIMIT_MS } from "../../shared/automation-timeouts";
import { withTimeout } from "../core/utils/utils";

export interface SnapshotOptions {
    root?: IBrowserElementLocator;
    interactive?: boolean;
    maxNodes?: number;
    maxChars?: number;
    /** false leaves field values and editable text out. */
    values?: boolean;
    host?: "browser" | "app" | "board";
    prefix?: string;
}

interface RenderedLine {
    text: string;
    node: AXNode;
    depth: number;
    rootable: boolean;
    ref?: string;
}

/** One document of the snapshot: the tree of a session, or of a frame in the process of that session. */
interface SnapshotDocument {
    sessionId?: string;
    /** Same-process frame: the backend id of its document node. */
    documentNodeId?: number;
    nodes: AXNode[];
    /** The frames of this document, by the AX node of their element. */
    frames: Map<AXNode, FrameContent>;
}

type FrameContent = { document: SnapshotDocument; loading: boolean } | { notShown: string };

/** What the reads of one snapshot share. */
interface SnapshotReads {
    cdp: CdpSession;
    frames: FrameDocuments;
    host: "browser" | "app" | "board";
    hideValues: boolean;
    /** The strings of every tree that no printed name may repeat. */
    secrets: Set<string>;
}

interface RenderView {
    registrationKey: string;
    interactive: boolean;
    hideValues: boolean;
    pointers: Map<string | undefined, Set<number>>;
}

/** Which narrowing the caller already uses, so a hint suggests only the others. */
interface SnapshotScope {
    rooted: boolean;
    interactive: boolean;
}

const DEFAULT_MAX_CHARS = 18_000;
// LayoutTable*: Chromium's roles for presentational (layout-only) tables — wrappers, like generic.
const SKIP_ROLES = new Set([
    "none", "generic", "InlineTextBox", "LineBreak", "RootWebArea", "LayoutTable", "LayoutTableRow", "LayoutTableCell",
]);
const LANDMARK_ROLES = new Set([
    "banner", "complementary", "contentinfo", "main", "navigation", "region", "search", "form",
]);
const ROOTABLE_ROLES = new Set(["dialog", "alertdialog", ...LANDMARK_ROLES]);
const INTERACTIVE_ROLES = new Set([
    "button", "link", "checkbox", "radio", "switch", "textbox", "searchbox", "combobox",
    "option", "slider", "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "tab",
    "treeitem",
]);
const CONTEXT_ROLES = new Set([
    "heading", ...LANDMARK_ROLES, "dialog", "alertdialog", "menu", "menubar", "tablist", "toolbar", "listbox", "Iframe",
]);
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const PASSWORD_CANDIDATE_ROLES = new Set(["textbox", "searchbox", "combobox"]);
/** Shorter values are not scrubbed from names: they are too often part of ordinary text. */
const MIN_SCRUBBED_CHARS = 3;
const MASK = "•••";
// Why a frame line has no content. No URL or title of a page goes into these.
const FRAME_TOO_SLOW = `the frame did not answer within ${FRAME_ANSWER_LIMIT_MS / 1000} s`;
const FRAME_FAILED = "the frame failed to load";
const FRAME_LOADING = "the frame is still loading";
const FRAME_PDF = "PDF viewer";
const FRAME_NOT_READ = "the frame could not be read";
// Most often a ref from an older snapshot: apps re-render containers (Gmail swaps the compose
// dialog node when its title changes), so say that first.
const SNAPSHOT_ROOT_HAS_NO_AX_NODE = "snapshot root is not in the current accessibility tree — the element was probably re-rendered; take a new snapshot() and use its fresh ref (or pass a selector for a semantic element)";

/** Build an accessibility snapshot of the host and of its frames, and number the frame sessions for refs. */
export async function buildSnapshot(cdp: CdpSession, options: SnapshotOptions = {}): Promise<string> {
    if (options.values !== undefined && typeof options.values !== "boolean") throw new Error("snapshot values must be true or false.");
    const requestedMaxChars = options.maxChars;
    const maxChars = Number.isFinite(requestedMaxChars)
        ? Math.max(1, Math.floor(requestedMaxChars as number))
        : DEFAULT_MAX_CHARS;
    let rootSessionId: string | undefined;
    let rootBackendNodeId: number | undefined;
    let rootFramePrefix = "";

    if (options.root !== undefined) {
        const root = resolveElementLocator(options.root);
        if ("ref" in root) {
            const parsed = parseRef(root.ref);
            rootBackendNodeId = parsed.backendNodeId;
            rootFramePrefix = parsed.frameIndex === null ? "" : `f${parsed.frameIndex}-`;
            rootSessionId = getRefSessionId(cdp, root.ref);
        } else {
            ({ backendNodeId: rootBackendNodeId, sessionId: rootSessionId } = await resolveSelectorRoot(cdp, root.selector));
            if (rootSessionId) rootFramePrefix = `f${frameNumber(cdp.registrationKey, rootSessionId)}-`;
        }
    }

    const reads: SnapshotReads = {
        cdp, frames: new FrameDocuments(cdp), host: options.host ?? "browser",
        hideValues: options.values === false, secrets: new Set(),
    };
    const tree = await cdp.send("Accessibility.getFullAXTree", {}, rootSessionId);
    const sessionDocument: SnapshotDocument = { sessionId: rootSessionId, nodes: (tree.nodes || []) as AXNode[], frames: new Map() };
    const start = rootBackendNodeId === undefined
        ? sessionDocument.nodes[0] && { document: sessionDocument, node: sessionDocument.nodes[0] }
        : await findRoot(reads, sessionDocument, rootBackendNodeId);
    if (rootBackendNodeId !== undefined && !start) throw new Error(SNAPSHOT_ROOT_HAS_NO_AX_NODE);

    const lines: RenderedLine[] = [];
    if (start) {
        const { document, node } = start;
        await rememberSecrets(reads, document.nodes, document.sessionId);
        await readFrames(reads, document, [node, ...descendants(node, new Map(document.nodes.map(item => [item.nodeId, item])))]);
        const documents = withFrameDocuments(document);
        const pointers = await findPointerNodes(cdp, documents, document.sessionId);
        // After every read: a name may repeat a value of another frame.
        scrubNames(documents, reads.secrets);
        const view: RenderView = {
            registrationKey: cdp.registrationKey, interactive: options.interactive === true,
            hideValues: reads.hideValues, pointers,
        };
        lines.push(...renderDocument(view, document, node, rootFramePrefix, 0));
    }
    if (options.root === undefined) dropGoneFrames(cdp.registrationKey, reads.frames.liveSessions());

    const prefixText = options.prefix ? `${options.prefix}\n` : "";
    const scope = { rooted: options.root !== undefined, interactive: options.interactive === true };
    return fitSnapshot(lines, prefixText, maxChars, scope, options.maxNodes);
}

/** Format one AX tree without composite iframe discovery or a result budget. */
export function formatAccessibilityTree(nodes: AXNode[], framePrefix = ""): string {
    const root = nodes[0];
    if (!root) return "";
    const lines: RenderedLine[] = [];
    collectLines(root, nodes, framePrefix, 0, false, new Set(), lines);
    return lines.map(line => line.text).join("\n");
}

/** The node with that backend id and its document: the given one, or a same-process frame below it. */
async function findRoot(
    reads: SnapshotReads, document: SnapshotDocument, backendNodeId: number,
): Promise<{ document: SnapshotDocument; node: AXNode } | undefined> {
    const node = document.nodes.find(item => item.backendDOMNodeId === backendNodeId);
    if (node) return { document, node };
    for (const owner of document.nodes.filter(mayHoldDocument)) {
        const inner = await withTimeout(sameProcessDocument(reads, document, owner.backendDOMNodeId), FRAME_ANSWER_LIMIT_MS, undefined);
        const found = inner && await findRoot(reads, inner, backendNodeId);
        if (found) return found;
    }
    return undefined;
}

/** A backend id is unique in its process only, so the search stays in the session of the root ref. */
async function sameProcessDocument(reads: SnapshotReads, parent: SnapshotDocument, ownerNodeId: number): Promise<SnapshotDocument | undefined> {
    const location = await reads.frames.locate(ownerNodeId, parent.sessionId);
    if (!location || "refused" in location || location.sessionId !== parent.sessionId) return undefined;
    return {
        sessionId: location.sessionId, documentNodeId: location.documentNodeId,
        nodes: await reads.frames.tree(location), frames: new Map(),
    };
}

/** Read the frames at `candidates`, and theirs. Siblings are read together, so one limit covers a level. */
async function readFrames(reads: SnapshotReads, parent: SnapshotDocument, candidates: AXNode[]): Promise<void> {
    await Promise.all(candidates.filter(mayHoldDocument).map(async (owner) => {
        const content = await readFrame(reads, parent, owner);
        if (!content) return;
        parent.frames.set(owner, content);
        if ("document" in content) await readFrames(reads, content.document, content.document.nodes);
    }));
}

/**
 * One frame under its limit, or null when the element is no frame. A tree is answered only when its password
 * fields are masked: after the limit it is dropped.
 */
async function readFrame(
    reads: SnapshotReads, parent: SnapshotDocument, owner: AXNode & { backendDOMNodeId: number },
): Promise<FrameContent | null> {
    // An empty container is a frame only when it is found to be one.
    let isFrame = isFrameRole(owner);
    const unread = (reason: string): FrameContent | null => (isFrame ? { notShown: reason } : null);
    const read = async (): Promise<{ content: FrameContent | null; secrets?: Set<string> }> => {
        const location = await reads.frames.locate(owner.backendDOMNodeId, parent.sessionId);
        if (!location) return { content: null };
        isFrame = true;
        if ("refused" in location) return { content: { notShown: refusalText(location.refused, reads.host) } };
        const info = await reads.frames.info(location);
        if (info?.unreachableUrl) return { content: { notShown: FRAME_FAILED } };
        if (info?.mimeType === "application/pdf") return { content: { notShown: FRAME_PDF } };
        const nodes = await reads.frames.tree(location);
        const secrets = await maskPasswords(reads, nodes, location.sessionId);
        const { sessionId, documentNodeId } = location;
        return { content: { document: { sessionId, documentNodeId, nodes, frames: new Map() }, loading: info?.url === "" }, secrets };
    };
    const result = await withTimeout<Awaited<ReturnType<typeof read>> | undefined>(
        read().catch(() => ({ content: unread(FRAME_NOT_READ) })), FRAME_ANSWER_LIMIT_MS, undefined);
    if (!result) return unread(FRAME_TOO_SLOW);
    for (const secret of result.secrets ?? []) reads.secrets.add(secret);
    return result.content;
}

function refusalText(refused: FrameRefusal, host: "browser" | "app" | "board"): string {
    if (refused !== "origin" || host === "browser") return FRAME_NOT_READ;
    return host === "board" ? "cross-origin frame" : "a separate page; for a browser tab use pages[i].editor.snapshot()";
}

function withFrameDocuments(document: SnapshotDocument): SnapshotDocument[] {
    return [document, ...[...document.frames.values()].flatMap(content => "document" in content ? withFrameDocuments(content.document) : [])];
}

/** A frame's lines go below its frame line, at its depth; a frame that was not read says why on that line. */
function renderDocument(view: RenderView, document: SnapshotDocument, start: AXNode, prefix: string, depth: number): RenderedLine[] {
    const lines: RenderedLine[] = [];
    collectLines(start, document.nodes, prefix, depth, view.interactive, view.pointers.get(document.sessionId) ?? new Set(),
        lines, view.hideValues, document.frames);
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const content = document.frames.get(line.node);
        if (!content) continue;
        let reason = "notShown" in content ? content.notShown : undefined;
        let inner: RenderedLine[] = [];
        if ("document" in content) {
            const child = content.document;
            // The prefix of a ref names a session: a frame of the parent's session keeps the parent's prefix.
            const childPrefix = child.sessionId && child.sessionId !== document.sessionId
                ? `f${frameNumber(view.registrationKey, child.sessionId)}-`
                : prefix;
            if (child.nodes[0]) inner = renderDocument(view, child, child.nodes[0], childPrefix, line.depth + 1);
            if (!inner.length && content.loading) reason = FRAME_LOADING;
        }
        if (reason) line.text += ` [content not shown: ${reason}]`;
        lines.splice(index + 1, 0, ...inner);
        index += inner.length;
    }
    return lines;
}

async function resolveSelectorRoot(cdp: CdpSession, selector: string): Promise<{ backendNodeId: number; sessionId?: string }> {
    await cdp.send("DOM.getDocument", { depth: 0 });
    const { objectId, sessionId } = await evaluateCandidateObject(cdp, selector, `(resolve) => {
        const { selected } = selectTargets(resolve, 'read', { ambiguous: count => 'snapshot root selector matched ' + count + ' elements: ' + ${JSON.stringify(selector)} });
        if (selected.length === 0) throw new Error('snapshot root selector matched no elements: ' + ${JSON.stringify(selector)} + ${JSON.stringify(refSelectorSuffix(selector))});
        return selected[0];
    }`);
    try {
        const { node } = await cdp.send("DOM.describeNode", { objectId }, sessionId);
        if (!node.backendNodeId) throw new Error(`Could not resolve snapshot root selector: ${selector}`);
        return { backendNodeId: node.backendNodeId, sessionId };
    } finally {
        await cdp.send("Runtime.releaseObject", { objectId }, sessionId).catch((): undefined => undefined);
    }
}

/** The pointer nodes of each session. One query per session: a second `DOM.getDocument` drops the node ids of the first. */
async function findPointerNodes(
    cdp: CdpSession, documents: SnapshotDocument[], startSessionId: string | undefined,
): Promise<Map<string | undefined, Set<number>>> {
    const sessions = new Map<string | undefined, SnapshotDocument[]>();
    for (const document of documents) {
        const group = sessions.get(document.sessionId);
        if (group) group.push(document);
        else sessions.set(document.sessionId, [document]);
    }
    const result = new Map<string | undefined, Set<number>>();
    await Promise.all([...sessions].map(async ([sessionId, group]) => {
        const query = getPointerBackendNodeIds(cdp, sessionId, group);
        // A frame that stopped answering after its tree was read costs its markers only.
        result.set(sessionId, sessionId === startSessionId ? await query : await withTimeout(query, FRAME_ANSWER_LIMIT_MS, new Set<number>()));
    }));
    return result;
}

/**
 * Backend ids of the AX trees' nodes whose computed `cursor` is `pointer`. One batch query per
 * document, never one per node: `cursor` is inherited, so a large app has thousands of matching
 * elements. The outermost-only rule is applied by `collectLines` over the AX ancestry.
 */
async function getPointerBackendNodeIds(
    cdp: CdpSession,
    sessionId: string | undefined,
    documents: SnapshotDocument[],
): Promise<Set<number>> {
    const result = new Set<number>();
    const backendIds = documents.flatMap(document => document.nodes)
        .map(node => node.backendDOMNodeId)
        .filter((id): id is number => id !== undefined);
    if (!backendIds.length) return result;
    try {
        const { root: documentRoot } = await cdp.send("DOM.getDocument", { depth: 0 }, sessionId);
        await cdp.send("CSS.enable", {}, sessionId);
        // The query does not enter frames: a same-process frame is asked on its own document node.
        const frameDocumentIds = documents.flatMap(document => document.documentNodeId === undefined ? [] : [document.documentNodeId]);
        const rootNodeIds: number[] = frameDocumentIds.length < documents.length ? [documentRoot.nodeId] : [];
        if (frameDocumentIds.length) {
            const pushed = await cdp.send("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: frameDocumentIds }, sessionId);
            rootNodeIds.push(...(pushed.nodeIds as number[] || []).filter(Boolean));
        }
        const pointerNodeIds = new Set<number>();
        for (const nodeId of rootNodeIds) {
            const { nodeIds } = await cdp.send("DOM.getNodesForSubtreeByStyle", {
                nodeId,
                computedStyles: [{ name: "cursor", value: "pointer" }],
            }, sessionId);
            for (const id of (nodeIds || []) as number[]) pointerNodeIds.add(id);
        }
        if (!pointerNodeIds.size) return result;
        const { nodeIds: candidateNodeIds } = await cdp.send("DOM.pushNodesByBackendIdsToFrontend", {
            backendNodeIds: backendIds,
        }, sessionId);
        (candidateNodeIds as number[] || []).forEach((nodeId, index) => {
            if (nodeId && pointerNodeIds.has(nodeId)) result.add(backendIds[index]);
        });
    } catch {
        // The experimental query is optional; snapshots remain useful without pointer markers.
    }
    return result;
}

const isEditable = (node: AXNode): boolean => node.properties?.some(property => property.name === "editable") === true;

function fieldValue(node: AXNode): string {
    const value = node.value?.value ?? node.properties?.find(property => property.name === "value")?.value?.value;
    return value == null ? "" : String(value);
}

/** DOM hints only: nothing in the accessibility tree tells that a revealed field holds a password. */
function isPasswordInput(nodeName: string, attributes: string[]): boolean {
    if (nodeName !== "INPUT") return false;
    const attribute = new Map<string, string>();
    for (let index = 0; index + 1 < attributes.length; index += 2) attribute.set(attributes[index], attributes[index + 1]);
    return attribute.get("type")?.toLowerCase() === "password" || looksLikeSecretField({
        autocomplete: attribute.get("autocomplete"), name: attribute.get("name"), id: attribute.get("id"),
    });
}

/** A field whose lookup fails counts as a password field: not knowing is no reason to show it. */
async function isPasswordField(cdp: CdpSession, node: AXNode, sessionId?: string): Promise<boolean> {
    try {
        const { node: element } = await cdp.send("DOM.describeNode", { backendNodeId: node.backendDOMNodeId }, sessionId);
        return isPasswordInput(element.nodeName, element.attributes ?? []);
    } catch {
        return true;
    }
}

/** Iterative: a large contenteditable has tens of thousands of nodes. In no particular order. */
function descendants(node: AXNode, map: Map<string, AXNode>): AXNode[] {
    const result: AXNode[] = [];
    const seen = new Set([node.nodeId]);
    const stack = [node];
    let current: AXNode | undefined;
    while ((current = stack.pop())) {
        for (const childId of current.childIds || []) {
            const child = map.get(childId);
            if (!child || seen.has(childId)) continue;
            seen.add(childId);
            result.push(child);
            stack.push(child);
        }
    }
    return result;
}

/** Mask the password fields of a tree that is printed, and keep what its names must not repeat. */
async function rememberSecrets(reads: SnapshotReads, nodes: AXNode[], sessionId: string | undefined): Promise<void> {
    for (const secret of await maskPasswords(reads, nodes, sessionId)) reads.secrets.add(secret);
}

/**
 * Mask the password fields of one tree in place. The answer holds the strings that no name may repeat:
 * the masked values, and without values every value and the text of every editable element.
 */
async function maskPasswords(reads: SnapshotReads, nodes: AXNode[], sessionId: string | undefined): Promise<Set<string>> {
    const map = new Map(nodes.map(node => [node.nodeId, node]));
    const secrets = new Set<string>();
    const remember = (text: string | undefined): void => {
        const trimmed = text?.trim() ?? "";
        if (trimmed.length >= MIN_SCRUBBED_CHARS && !/^[•*●]+$/.test(trimmed)) secrets.add(trimmed);
    };

    if (reads.hideValues) {
        for (const node of nodes) {
            if (node.role?.value === "progressbar") continue;
            remember(fieldValue(node));
            // A contenteditable without a value holds its text in its descendants only.
            const parent = node.parentId ? map.get(node.parentId) : undefined;
            if (isEditable(node) && !fieldValue(node) && !(parent && isEditable(parent))) {
                for (const child of descendants(node, map)) {
                    if (child.role?.value === "StaticText") remember(child.name?.value);
                }
            }
        }
    } else {
        const candidates = nodes.filter(node => PASSWORD_CANDIDATE_ROLES.has(node.role?.value || "")
            && node.backendDOMNodeId !== undefined && isEditable(node)
            && fieldValue(node) !== "" && !/^[•*●]+$/.test(fieldValue(node)));
        const passwords = await Promise.all(candidates.map(node => isPasswordField(reads.cdp, node, sessionId)));
        candidates.forEach((node, index) => {
            if (!passwords[index]) return;
            remember(fieldValue(node));
            node.value = { value: MASK };
            node.properties = node.properties?.filter(property => property.name !== "value");
            for (const child of descendants(node, map)) {
                if (child.name?.value) child.name = { value: MASK };
            }
        });
    }
    return secrets;
}

/**
 * Change the trees' nodes in place so that no name repeats a secret.
 * Chromium builds names from embedded fields (a label, heading or table cell around one).
 */
function scrubNames(documents: SnapshotDocument[], secrets: Set<string>): void {
    if (!secrets.size) return;
    // Longest first, so a value that contains another one is replaced as a whole.
    const alternatives = [...secrets].sort((a, b) => b.length - a.length)
        .map(secret => secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "gu");
    for (const document of documents) {
        for (const node of document.nodes) {
            // Options of a select are its choices, not what was typed.
            if (node.role?.value === "option" || !node.name?.value) continue;
            node.name = { value: node.name.value.replace(pattern, MASK) };
        }
    }
}

function collectLines(
    root: AXNode,
    nodes: AXNode[],
    framePrefix: string,
    depth: number,
    interactive: boolean,
    pointerIds: Set<number>,
    lines: RenderedLine[],
    hideValues = false,
    frames: ReadonlyMap<AXNode, unknown> = new Map(),
): boolean {
    const map = new Map(nodes.map(node => [node.nodeId, node]));
    const included = new Set<string>();
    if (interactive) {
        const includeAncestors = (node: AXNode): void => {
            let current: AXNode | undefined = node;
            while (current) {
                included.add(current.nodeId);
                current = current.parentId ? map.get(current.parentId) : undefined;
            }
        };
        for (const node of nodes) {
            const role = node.role?.value || "";
            const focusable = node.properties?.some(property => property.name === "focusable" && property.value.value === true);
            const pointer = node.backendDOMNodeId !== undefined && pointerIds.has(node.backendDOMNodeId);
            // A frame line stays: what can be used in it is in another tree.
            if (focusable || INTERACTIVE_ROLES.has(role) || CONTEXT_ROLES.has(role) || pointer || frames.has(node)) includeAncestors(node);
        }
    }

    const pushLine = (node: AXNode, currentDepth: number, isPointer: boolean, named: boolean): void => {
        const role = node.role?.value || "";
        lines.push({
            text: formatNode(named ? node : { ...node, name: undefined }, currentDepth, framePrefix, isPointer, map, hideValues),
            node,
            depth: currentDepth,
            rootable: ROOTABLE_ROLES.has(role),
            ref: node.backendDOMNodeId ? `${framePrefix}e${node.backendDOMNodeId}` : undefined,
        });
    };

    // `underPointer`: inside a [cursor=pointer] line, whose name already carries the text.
    const visit = (node: AXNode, currentDepth: number, underPointer = false): boolean => {
        const role = node.role?.value || "";
        const pointerCandidate = node.backendDOMNodeId !== undefined
            && pointerIds.has(node.backendDOMNodeId)
            && !hasPointerAncestor(node, map, pointerIds)
            && !hasSemanticInteractiveAncestor(node, map);
        const isPointer = pointerCandidate && role === "generic";
        const focusable = node.properties?.some(property => property.name === "focusable" && property.value.value === true);
        // Without values an editable element is one line, before the wrapper rule below: a
        // contenteditable is often `generic`, and its ref must stay. Its content is not visited.
        if (hideValues && !node.ignored && isEditable(node)) {
            if (role === "StaticText" || role === "InlineTextBox" || role === "LineBreak") return false;
            if (interactive && !included.has(node.nodeId)) return false;
            pushLine(node, currentDepth, false, role === "generic" || FIELD_ROLES.has(role));
            return true;
        }
        // Wrapper roles pass through to their children BEFORE the ignored check: Chromium marks
        // wrappers such as <html>/<body> ignored, and their subtrees hold the whole page.
        if (SKIP_ROLES.has(role) && !(role === "generic" && isPointer)) {
            let kept = false;
            for (const childId of node.childIds || []) {
                const child = map.get(childId);
                if (child) kept = visit(child, currentDepth, underPointer) || kept;
            }
            return kept;
        }
        if (node.ignored || (interactive && !included.has(node.nodeId))) return false;
        if (interactive && (role === "gridcell" || role === "row") && !focusable && !pointerCandidate) return false;
        if (role === "StaticText" && (underPointer || hasNamedSemanticAncestor(node, map))) return false;
        const previousLength = lines.length;
        pushLine(node, currentDepth, isPointer, true);
        // A field without values is its own line only: its children repeat what it holds.
        if (hideValues && (role === "textbox" || role === "searchbox") && fieldValue(node)) return true;
        let childKept = false;
        for (const childId of node.childIds || []) {
            const child = map.get(childId);
            if (child) childKept = visit(child, currentDepth + 1, underPointer || isPointer) || childKept;
        }
        if (interactive && !childKept && !focusable && !INTERACTIVE_ROLES.has(role)
            && !CONTEXT_ROLES.has(role) && !isPointer && !frames.has(node)) {
            lines.splice(previousLength, lines.length - previousLength);
            return false;
        }
        return true;
    };
    return visit(root, depth);
}

function hasSemanticInteractiveAncestor(node: AXNode, map: Map<string, AXNode>): boolean {
    let parent = node.parentId ? map.get(node.parentId) : undefined;
    while (parent) {
        if (INTERACTIVE_ROLES.has(parent.role?.value || "")) return true;
        parent = parent.parentId ? map.get(parent.parentId) : undefined;
    }
    return false;
}

function hasPointerAncestor(node: AXNode, map: Map<string, AXNode>, pointerIds: Set<number>): boolean {
    let parent = node.parentId ? map.get(node.parentId) : undefined;
    while (parent) {
        if (parent.backendDOMNodeId !== undefined && pointerIds.has(parent.backendDOMNodeId)) return true;
        parent = parent.parentId ? map.get(parent.parentId) : undefined;
    }
    return false;
}

function hasValue(node: AXNode): boolean {
    const value = node.value?.value;
    return value != null && String(value) !== "";
}

function hasNamedSemanticAncestor(node: AXNode, map: Map<string, AXNode>): boolean {
    let parent = node.parentId ? map.get(node.parentId) : undefined;
    while (parent) {
        const role = parent.role?.value || "";
        // A field's value already carries its text (a textbox's inner StaticText repeats it).
        if (!SKIP_ROLES.has(role) && !parent.ignored) return Boolean(parent.name?.value) || hasValue(parent);
        parent = parent.parentId ? map.get(parent.parentId) : undefined;
    }
    return false;
}

function formatNode(
    node: AXNode,
    depth: number,
    framePrefix: string,
    pointer: boolean,
    map: Map<string, AXNode>,
    hideValues: boolean,
): string {
    const role = node.role?.value || "generic";
    const name = pointer ? descendantStaticText(node, map, hideValues) || node.name?.value : node.name?.value;
    let line = `${"  ".repeat(depth)}- ${role}`;
    if (name) line += ` ${JSON.stringify(pointer ? name.slice(0, 80) : name)}`;
    for (const property of node.properties || []) {
        const value = property.value?.value;
        if (property.name === "level" && value != null) line += ` [level=${escapeInline(String(value))}]`;
        if (property.name === "checked" && value === true) line += " [checked]";
        if (property.name === "expanded" && value != null) line += value ? " [expanded]" : " [collapsed]";
        if (property.name === "required" && value === true) line += " [required]";
        if (property.name === "disabled" && value === true) line += " [disabled]";
    }
    if (pointer) line += " [cursor=pointer]";
    if (node.backendDOMNodeId) line += ` [ref=${framePrefix}e${node.backendDOMNodeId}]`;
    const value = hideValues ? "" : fieldValue(node);
    if (value) line += `: ${JSON.stringify(value)}`;
    return line;
}

function descendantStaticText(node: AXNode, nodes: Map<string, AXNode>, hideValues: boolean): string {
    const texts: string[] = [];
    const walk = (current: AXNode): void => {
        if (hideValues && current !== node && (isEditable(current) || hasValue(current))) return;
        if (current.role?.value === "StaticText" && current.name?.value) texts.push(current.name.value);
        for (const childId of current.childIds || []) {
            const child = nodes.get(childId);
            if (child) walk(child);
        }
    };
    walk(node);
    return texts.join(" ").trim() || node.name?.value || "";
}

function escapeInline(value: string): string {
    return JSON.stringify(value).slice(1, -1);
}

function fitSnapshot(
    lines: RenderedLine[],
    prefix: string,
    maxChars: number,
    scope: SnapshotScope,
    maxNodes?: number,
): string {
    // Track the body length incrementally: re-joining every line per step is quadratic, and a
    // large app (Gmail) renders thousands of lines.
    const nodeLimit = maxNodes == null ? Number.POSITIVE_INFINITY : Math.max(0, maxNodes);
    let count = 0;
    let bodyLength = 0;
    let truncatedBy: "chars" | "nodes" | undefined;
    for (; count < lines.length; count++) {
        if (count >= nodeLimit) { truncatedBy = "nodes"; break; }
        const next = bodyLength + (count ? 1 : 0) + lines[count].text.length;
        if (prefix.length + next > maxChars) { truncatedBy = "chars"; break; }
        bodyLength = next;
    }
    if (!truncatedBy) return prefix + lines.map(line => line.text).join("\n");

    // Shortened: drop lines from the end until the hint (which lists the omitted rootable
    // containers, so it grows as lines are dropped) fits after the body.
    const hintFor = (kept: number) => makeHint(maxChars, truncatedBy as "chars" | "nodes",
        collectOmittedRootables(lines.slice(kept)), scope, maxNodes);
    let hint = hintFor(count);
    while (count > 0 && prefix.length + bodyLength + 1 + hint.length > maxChars) {
        count--;
        bodyLength -= lines[count].text.length + (count ? 1 : 0);
        hint = hintFor(count);
    }
    const body = lines.slice(0, count).map(line => line.text).join("\n");
    return `${prefix}${body}${body ? "\n" : ""}${hint}`.slice(0, maxChars);
}

function collectOmittedRootables(lines: RenderedLine[]): string[] {
    return lines.filter(line => line.rootable)
        .slice(0, 10)
        .map(line => {
            const role = line.node.role?.value || "";
            const name = line.node.name?.value?.slice(0, 80);
            const ref = line.ref ? ` [ref=${line.ref}]` : "";
            return `${role}${name ? ` ${JSON.stringify(name)}` : ""}${ref}`;
        });
}

function makeHint(maxChars: number, reason: "chars" | "nodes", omitted: string[], scope: SnapshotScope, maxNodes?: number): string {
    const limit = reason === "nodes" ? `node limit ${maxNodes}` : `${maxChars} chars`;
    const roots = omitted.length ? ` Not shown: ${omitted.join(", ")}.` : "";
    return `# Shortened at ${limit}.${roots} ${hintAdvice(scope, reason)}`;
}

function hintAdvice({ rooted, interactive }: SnapshotScope, reason: "chars" | "nodes"): string {
    if (!rooted) return interactive ? "Pass root: { ref }." : "Pass root: { ref } or interactive: true.";
    if (!interactive) return "Pass interactive: true or a root deeper in the tree.";
    return `Pass a root deeper in the tree, or a larger ${reason === "nodes" ? "maxNodes" : "maxChars"}.`;
}

/** Detect modal overlays/popups that may block interaction. */
export async function detectOverlay(cdp: CdpSession): Promise<string | null> {
    return await cdp.evaluate(`(() => {
        const dialog = document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]');
        if (dialog) return 'Modal dialog detected: ' + (dialog.getAttribute('aria-label') || 'unnamed');
        const vw = window.innerWidth, vh = window.innerHeight;
        const center = document.elementFromPoint(vw / 2, vh / 2);
        if (center) {
            const s = getComputedStyle(center);
            if ((s.position === 'fixed' || s.position === 'absolute') && parseInt(s.zIndex) > 1000) {
                const r = center.getBoundingClientRect();
                if (r.width > vw * 0.5 && r.height > vh * 0.5) {
                    return 'Overlay detected: ' + (center.getAttribute('aria-label') || center.className?.split(' ')[0] || 'unnamed');
                }
            }
        }
        return null;
    })()`);
}
