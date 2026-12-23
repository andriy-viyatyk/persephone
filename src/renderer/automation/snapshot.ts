/** Accessibility snapshots for browser automation. */
import type { CdpOwnedFrames } from "../../ipc/browser-ipc";
import type { CdpSession } from "./CdpSession";
import { getRefSessionId, parseRef, setFrameSessions } from "./ref";
import { evaluateCandidateObject } from "./selector-execution";

interface AXNode {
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

interface TargetInfo {
    targetId: string;
    parentId?: string;
}

export interface SnapshotOptions {
    root?: string | { ref: string };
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
// Most often a ref from an older snapshot: apps re-render containers (Gmail swaps the compose
// dialog node when its title changes), so say that first.
const SNAPSHOT_ROOT_HAS_NO_AX_NODE = "snapshot root is not in the current accessibility tree — the element was probably re-rendered; take a new snapshot() and use its fresh ref (or pass a selector for a semantic element)";

/** Build an accessibility snapshot and refresh the frame-ref map for this host. */
export async function buildSnapshot(cdp: CdpSession, options: SnapshotOptions = {}): Promise<string> {
    if (options.values !== undefined && typeof options.values !== "boolean") throw new Error("snapshot values must be true or false.");
    const hideValues = options.values === false;
    const host = options.host ?? "browser";
    const requestedMaxChars = options.maxChars;
    const maxChars = Number.isFinite(requestedMaxChars)
        ? Math.max(1, Math.floor(requestedMaxChars as number))
        : DEFAULT_MAX_CHARS;
    let rootSessionId: string | undefined;
    let rootBackendNodeId: number | undefined;
    let rootFramePrefix = "";

    if (options.root !== undefined) {
        if (typeof options.root === "object") {
            const parsed = parseRef(options.root.ref);
            rootBackendNodeId = parsed.backendNodeId;
            rootFramePrefix = parsed.frameIndex === null ? "" : `f${parsed.frameIndex}-`;
            rootSessionId = getRefSessionId(cdp, options.root.ref);
        } else {
            rootBackendNodeId = await resolveSelectorRoot(cdp, options.root);
        }
    }

    const mainTree = await cdp.send("Accessibility.getFullAXTree", {}, rootSessionId);
    const mainNodes = (mainTree.nodes || []) as AXNode[];
    const mainRoot = rootBackendNodeId === undefined
        ? mainNodes[0]
        : mainNodes.find(node => node.backendDOMNodeId === rootBackendNodeId);
    if (rootBackendNodeId !== undefined && !mainRoot) throw new Error(SNAPSHOT_ROOT_HAS_NO_AX_NODE);

    const sessionMap = new Map<number, string>();
    const targetTrees = new Map<string, { target: TargetInfo; sessionId: string; nodes: AXNode[] }>();
    let ownTargetId: string | undefined;
    if (host !== "board" && rootSessionId === undefined && mainRoot) {
        const { rootTargetId, frames } = await cdp.ownedFrames().catch((): CdpOwnedFrames => ({ frames: [] }));
        ownTargetId = rootTargetId;
        for (const frame of frames) {
            const nodes = await getIframeAXTree(cdp, frame.sessionId);
            if (nodes) targetTrees.set(frame.targetId, { target: frame, sessionId: frame.sessionId, nodes });
        }

        const childByParentAndOwner = new Map<string, Map<number, string>>();
        for (const [targetId, tree] of targetTrees) {
            const parentSessionId = tree.target.parentId === ownTargetId
                ? undefined
                : tree.target.parentId ? targetTrees.get(tree.target.parentId)?.sessionId : undefined;
            if (tree.target.parentId !== ownTargetId && !parentSessionId) continue;
            try {
                const frameTree = await cdp.send("Page.getFrameTree", {}, tree.sessionId);
                const childFrameId = frameTree.frameTree?.frame?.id;
                if (!childFrameId) continue;
                // DOM.getDocument must run first to initialize the parent's DOM domain.
                await cdp.send("DOM.getDocument", { depth: 0 }, parentSessionId);
                const owner = await cdp.send("DOM.getFrameOwner", { frameId: childFrameId }, parentSessionId);
                if (owner.backendNodeId) {
                    const parentKey = tree.target.parentId || ownTargetId || "";
                    const owners = childByParentAndOwner.get(parentKey) ?? new Map<number, string>();
                    owners.set(owner.backendNodeId, targetId);
                    childByParentAndOwner.set(parentKey, owners);
                }
            } catch {
                // A detached or unsupported frame is omitted; other owned frames remain usable.
            }
        }
        let frameIndex = 0;
        const buildLines = async (
            nodes: AXNode[], prefix: string, parentKey: string, sessionId?: string, root: AXNode | undefined = nodes[0],
        ): Promise<RenderedLine[]> => {
            if (!root) return [];
            const treeLines: RenderedLine[] = [];
            const pointerIds = await getPointerBackendNodeIds(cdp, nodes, sessionId);
            await protectValues(cdp, nodes, sessionId, hideValues);
            collectLines(root, nodes, prefix, 0, options.interactive === true, pointerIds, treeLines, hideValues);
            const owners = childByParentAndOwner.get(parentKey);
            if (!owners) return treeLines;
            for (let lineIndex = 0; lineIndex < treeLines.length; lineIndex++) {
                const line = treeLines[lineIndex];
                if (line.node.role?.value !== "Iframe" || !line.node.backendDOMNodeId) continue;
                const childTargetId = owners.get(line.node.backendDOMNodeId);
                const child = childTargetId ? targetTrees.get(childTargetId) : undefined;
                if (!child || !childTargetId) continue;
                frameIndex++;
                sessionMap.set(frameIndex, child.sessionId);
                const childLines = await buildLines(child.nodes, `f${frameIndex}-`, childTargetId, child.sessionId);
                treeLines.splice(lineIndex + 1, 0, ...childLines.map(childLine => ({
                    ...childLine,
                    depth: childLine.depth + line.depth + 1,
                })));
                lineIndex += childLines.length;
            }
            return treeLines;
        };
        // A scoped snapshot starts at the resolved root, not the document root.
        const lines = await buildLines(mainNodes, "", ownTargetId || "", undefined, mainRoot);
        setFrameSessions(cdp.registrationKey, sessionMap);
        const prefixText = options.prefix ? `${options.prefix}\n` : "";
        return fitSnapshot(lines, prefixText, maxChars, options.maxNodes);
    }
    // A snapshot rooted inside a frame skips frame discovery, and its refs keep the frame index of
    // the snapshot that minted the root — so the existing map stays authoritative. Replacing it
    // with the empty map would break every f<N>- ref, the root's own frame included.
    if (rootSessionId === undefined) setFrameSessions(cdp.registrationKey, sessionMap);

    const pointerIds = await getPointerBackendNodeIds(cdp, mainNodes, rootSessionId);
    const mainPrefix = rootFramePrefix;
    const lines: RenderedLine[] = [];
    if (mainRoot) {
        await protectValues(cdp, mainNodes, rootSessionId, hideValues);
        collectLines(mainRoot, mainNodes, mainPrefix, 0, options.interactive === true, pointerIds, lines, hideValues);
    }

    const prefixText = options.prefix ? `${options.prefix}\n` : "";
    return fitSnapshot(lines, prefixText, maxChars, options.maxNodes);
}

/** Format one AX tree without composite iframe discovery or a result budget. */
export function formatAccessibilityTree(nodes: AXNode[], framePrefix = ""): string {
    const root = nodes[0];
    if (!root) return "";
    const lines: RenderedLine[] = [];
    collectLines(root, nodes, framePrefix, 0, false, new Set(), lines);
    return lines.map(line => line.text).join("\n");
}

async function resolveSelectorRoot(cdp: CdpSession, selector: string): Promise<number> {
    await cdp.send("DOM.getDocument", { depth: 0 });
    const objectId = await evaluateCandidateObject(cdp, selector, `(resolve) => {
        const { selected } = selectTargets(resolve, 'read', { ambiguous: count => 'snapshot root selector matched ' + count + ' elements: ' + ${JSON.stringify(selector)} });
        if (selected.length === 0) throw new Error('snapshot root selector matched no elements: ' + ${JSON.stringify(selector)});
        return selected[0];
    }`);
    try {
        const { node } = await cdp.send("DOM.describeNode", { objectId });
        if (!node.backendNodeId) throw new Error(`Could not resolve snapshot root selector: ${selector}`);
        return node.backendNodeId;
    } finally {
        await cdp.send("Runtime.releaseObject", { objectId }).catch((): undefined => undefined);
    }
}

/** How long one iframe's AX tree may take before the snapshot leaves that frame out. A frame
 *  whose renderer is blocked — every board frame while a board dialog awaits its answer 
 *  — never replies, and must not hang the whole host snapshot that shows the dialog. */
const IFRAME_AX_TREE_TIMEOUT_MS = 1500;

async function getIframeAXTree(cdp: CdpSession, sessionId: string): Promise<AXNode[] | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), IFRAME_AX_TREE_TIMEOUT_MS);
    });
    try {
        const tree = cdp.send("Accessibility.getFullAXTree", {}, sessionId)
            .then(result => (result.nodes || []) as AXNode[], (): null => null);
        return await Promise.race([tree, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Backend ids of the AX tree's nodes whose computed `cursor` is `pointer`. Two batch calls, never
 * one per node: `cursor` is inherited, so a large app has thousands of matching elements. The
 * outermost-only rule is applied by `collectLines` over the AX ancestry.
 */
async function getPointerBackendNodeIds(
    cdp: CdpSession,
    nodes: AXNode[],
    sessionId?: string,
): Promise<Set<number>> {
    const result = new Set<number>();
    const backendIds = nodes
        .map(node => node.backendDOMNodeId)
        .filter((id): id is number => id !== undefined);
    if (!backendIds.length) return result;
    try {
        const { root: documentRoot } = await cdp.send("DOM.getDocument", { depth: 0 }, sessionId);
        await cdp.send("CSS.enable", {}, sessionId);
        const { nodeIds } = await cdp.send("DOM.getNodesForSubtreeByStyle", {
            nodeId: documentRoot.nodeId,
            computedStyles: [{ name: "cursor", value: "pointer" }],
        }, sessionId);
        const pointerNodeIds = new Set<number>(nodeIds || []);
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
    for (let index = 0; index + 1 < attributes.length; index += 2) attribute.set(attributes[index], attributes[index + 1].toLowerCase());
    return attribute.get("type") === "password"
        || /current-password|new-password/.test(attribute.get("autocomplete") ?? "")
        || /passw|pwd/.test(`${attribute.get("name") ?? ""} ${attribute.get("id") ?? ""}`);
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

/**
 * Change one tree's nodes in place so that no line prints what must not be shown: password fields
 * are masked, and with `hideValues` no name repeats a value or the text of an editable element.
 * Chromium builds names from embedded fields (a label, heading or table cell around one).
 */
async function protectValues(cdp: CdpSession, nodes: AXNode[], sessionId: string | undefined, hideValues: boolean): Promise<void> {
    const map = new Map(nodes.map(node => [node.nodeId, node]));
    const secrets = new Set<string>();
    const remember = (text: string | undefined): void => {
        const trimmed = text?.trim() ?? "";
        if (trimmed.length >= MIN_SCRUBBED_CHARS && !/^[•*●]+$/.test(trimmed)) secrets.add(trimmed);
    };

    if (hideValues) {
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
        const passwords = await Promise.all(candidates.map(node => isPasswordField(cdp, node, sessionId)));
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

    if (!secrets.size) return;
    // Longest first, so a value that contains another one is replaced as a whole.
    const alternatives = [...secrets].sort((a, b) => b.length - a.length)
        .map(secret => secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "gu");
    for (const node of nodes) {
        // Options of a select are its choices, not what was typed.
        if (node.role?.value === "option" || !node.name?.value) continue;
        node.name = { value: node.name.value.replace(pattern, MASK) };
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
            if (focusable || INTERACTIVE_ROLES.has(role) || CONTEXT_ROLES.has(role) || pointer) includeAncestors(node);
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
            && !CONTEXT_ROLES.has(role) && !isPointer) {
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
        collectOmittedRootables(lines.slice(kept), lines.slice(0, kept)), maxNodes);
    let hint = hintFor(count);
    while (count > 0 && prefix.length + bodyLength + 1 + hint.length > maxChars) {
        count--;
        bodyLength -= lines[count].text.length + (count ? 1 : 0);
        hint = hintFor(count);
    }
    const body = lines.slice(0, count).map(line => line.text).join("\n");
    return `${prefix}${body}${body ? "\n" : ""}${hint}`.slice(0, maxChars);
}

function collectOmittedRootables(lines: RenderedLine[], selected: RenderedLine[]): string[] {
    const selectedIds = new Set(selected.map(line => line.node.nodeId));
    return lines.filter(line => line.rootable && !selectedIds.has(line.node.nodeId))
        .slice(0, 10)
        .map(line => {
            const role = line.node.role?.value || "";
            const name = line.node.name?.value?.slice(0, 80);
            const ref = line.ref ? ` [ref=${line.ref}]` : "";
            return `${role}${name ? ` ${JSON.stringify(name)}` : ""}${ref}`;
        });
}

function makeHint(maxChars: number, reason: "chars" | "nodes", omitted: string[], maxNodes?: number): string {
    const limit = reason === "nodes" ? `node limit ${maxNodes}` : `${maxChars} chars`;
    const roots = omitted.length ? ` Not shown: ${omitted.join(", ")}.` : "";
    return `# Shortened at ${limit}.${roots} Pass root: { ref } or interactive: true.`;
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
