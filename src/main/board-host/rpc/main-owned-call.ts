import { parsePath, resolveCall, type IAiVisible, type IAiVisionDescriptor } from "ai-vision";
import type { BoardCallRequest } from "../../../ipc/board-bridge/port-protocol";
import { BoardGrant } from "../../../shared/board/board-grant";
import { UNBOUNDED_CALL_MAX_LENGTH } from "../../../shared/ai-vision-call-limits";
import { boardRootMembers, findMainOwnedRoot } from "../../../shared/ai-vision-main-roots";
import { boardTrustService } from "../../board/board-trust-service";
import { createMainGuidesNode } from "../../mcp/ai-vision/main-root";
import type { GuidesNode } from "../../mcp/ai-vision/guides";
import { BoardRpcError } from "./errors";

/**
 * Top-level names the MCP `call` tool answers in the main process (`routeCallPath` in
 * `mcp/tools/call-tools.ts`); they come from `shared/ai-vision-main-roots.ts`. A board's `persephone.call()` goes to the window hosting it, which
 * lists these names in its overview but holds no value for them, so they are settled here first:
 * - `guides` is read-only documentation; it is answered from the main process, under the same
 *   `appScripting` grant the window checks for every other board call.
 * - `main` (diagnostics and main-process scripting) and `windows` (every window) stay MCP-only.
 */
export type BoardCallRoute = "guides" | "window" | { error: string };

export function routeBoardCallPath(path: string): BoardCallRoute {
    let first;
    try { first = parsePath(path)[0]; }
    catch { return "window"; } // The window reports the parse error in its usual words.
    if (!first || first.type !== "member") return "window";
    const root = findMainOwnedRoot(first.name);
    if (!root) return "window";
    // `guides` is the only root with `from: "mcp-and-board"`; BoardGuidesRoot answers it (a second board-readable root needs its own node there).
    if (root.from === "mcp-and-board") return "guides";
    return { error: `"${first.name}" is answered only for MCP agents; persephone.call() in a board cannot reach it.` };
}

const BOARD_ROOT_MEMBERS = boardRootMembers();

/** Only `guides`: the part of the main-process root a board may read. */
class BoardGuidesRoot implements IAiVisible {
    readonly guides: GuidesNode = createMainGuidesNode();

    get aiVision(): IAiVisionDescriptor {
        return { kind: "PersephoneMain", summary: "Main-process documentation.", members: BOARD_ROOT_MEMBERS };
    }
}

let guidesRoot: BoardGuidesRoot | undefined;

/** Answer a `guides` path for a board, as the window answers its own paths: the plain value, unbounded by default. */
export async function answerBoardGuidesCall(boardRoot: string, request: BoardCallRequest): Promise<unknown> {
    if (!(await boardTrustService.allows(boardRoot, "appScripting"))) {
        throw new BoardRpcError("permission-denied", BoardGrant.deny("appScripting").message);
    }
    guidesRoot ??= new BoardGuidesRoot();
    const result = await resolveCall(guidesRoot, {
        path: request.path,
        hints: "never",
        maxLength: typeof request.maxLength === "number" ? request.maxLength : UNBOUNDED_CALL_MAX_LENGTH,
        ...(request.args !== undefined ? { args: request.args } : {}),
        ...(Object.prototype.hasOwnProperty.call(request, "value") ? { value: request.value } : {}),
    }, new Set<string>());
    if (result.error) throw new BoardRpcError("error", result.error);
    return result.result;
}
