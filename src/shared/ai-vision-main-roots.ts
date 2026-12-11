import { parsePath, type IAiMember } from "ai-vision";

/** Who may reach a main-owned root: MCP agents only, or MCP agents and a board's `persephone.call()`. */
export type MainRootReach = "mcp" | "mcp-and-board";

/**
 * `local`: main answers the whole subtree. `per-window`: main answers the collection and each
 * window's own members (`routeCallPath` in `mcp/tools/call-tools.ts`) and forwards deeper paths.
 */
export type MainRootRouting = "local" | "per-window";

export interface IMainOwnedRoot {
    readonly name: string;
    readonly from: MainRootReach;
    readonly routing: MainRootRouting;
    /** Row text in the main root descriptor and in a board's `guides` root. */
    readonly summary: string;
    /** Row text and `node` flag in the renderer's root hint (what an agent sees for an empty path). */
    readonly rootSummary: string;
    readonly rootNode: boolean;
}

/** The roots the main process owns; the renderer's root lists them but holds no value for them. Order is the hint order. */
export const MAIN_OWNED_ROOTS: readonly IMainOwnedRoot[] = [
    { name: "windows", from: "mcp", routing: "per-window", summary: "All windows; windows[i] addresses one.", rootSummary: "All Persephone windows, open and closed (MCP only).", rootNode: false },
    { name: "main", from: "mcp", routing: "local", summary: "Main-process diagnostics and gated scripting.", rootSummary: "Main-process diagnostics and settings-gated scripting (MCP only).", rootNode: false },
    { name: "guides", from: "mcp-and-board", routing: "local", summary: "Documentation tree and text search.", rootSummary: "Documentation: tree and text search.", rootNode: true },
];

export function findMainOwnedRoot(name: string): IMainOwnedRoot | undefined {
    return MAIN_OWNED_ROOTS.find(root => root.name === name);
}

/** The main-owned root a path starts with; a path that does not parse starts with none. */
export function mainOwnedRootOfPath(path: string): IMainOwnedRoot | undefined {
    try {
        const first = parsePath(path)[0];
        return first?.type === "member" ? findMainOwnedRoot(first.name) : undefined;
    } catch { return undefined; }
}

const toMainRow = (root: IMainOwnedRoot): IAiMember => ({ name: root.name, kind: "property", node: true, summary: root.summary });

/** Rows of `MainAiRoot` (the main process's own root descriptor). */
export function mainRootMembers(): readonly IAiMember[] { return MAIN_OWNED_ROOTS.map(toMainRow); }

/** Rows of a board's `guides`-only root (`BoardGuidesRoot`). */
export function boardRootMembers(): readonly IAiMember[] {
    return MAIN_OWNED_ROOTS.filter(root => root.from === "mcp-and-board").map(toMainRow);
}

/** Rows the renderer's root hint shows for the roots it forwards to main. */
export function rendererRootMembers(): readonly IAiMember[] {
    return MAIN_OWNED_ROOTS.map((root): IAiMember => ({
        name: root.name, kind: "property", ...(root.rootNode ? { node: true } : {}), summary: root.rootSummary,
    }));
}
