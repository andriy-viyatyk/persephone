import type { HintMode } from "ai-vision";
import type { BoardCallRequest } from "./board-bridge/port-protocol";
import type { BoardServiceSettingValue } from "./board-service-settings-channels";
import type { ServiceBoardVarOperation } from "./module-service-channels";
import type { BoundOpenDispatch, CapabilityOutcome } from "./capability-bus-channels";
import type { WireError } from "../shared/wire-error";
import type { BoardFrameSessionId, BoardOwnerId } from "../shared/board/board-ids";
import type { BoardOpenTreeRequest, BoardRefreshTreeRequest } from "../shared/board/board-tree-request";
import type { BrowserSessionProfile } from "../shared/browser-session/browser-session-types";
import type { PageDescriptor } from "../shared/persistence";

export const RendererRpcChannel = {
    request: "renderer-rpc:request",
    reply: "renderer-rpc:reply",
    /** Main to renderer: the request id whose handler should stop (its signal aborts). No reply. */
    cancel: "renderer-rpc:cancel",
} as const;

/** `ownerIds`: the board owners present in the restored page; none for a recovery placeholder. */
export type MovePageInResult = { accepted: true; ownerIds: string[] } | { accepted: false };

export type RendererRpcReply =
    | { ok: true; result: unknown }
    | { ok: false; error: WireError };

export interface McpCallParams {
    path: string;
    args?: unknown[];
    hints?: HintMode;
    maxLength?: number;
    timeoutMs?: number;
    allowNavigation?: boolean;
    value?: unknown;
    seenKinds?: string[];
    eventCursor?: number;
    collectAgentTips?: boolean;
    /** Pages whose `editor.app` this session has read: only it hears that their model changed. */
    knownModelPages?: string[];
    /** Time (`Date.now()`) at which the renderer answers "pending". */
    pendingAtMs?: number;
}

/** Renderer-only codes are method-not-found and invalid-params; main may also send timeout,
 * window-unavailable, and cancelled. Settings handlers may send untrusted, service-exited, and
 * service-error. `capabilityOpen` handlers may fail with any capability error code (from the board
 * transport) or an uncoded error (validation); main maps them. Uncoded failures use the shared default error code.
 * `browserSessionOpenPage` handlers may also fail with profile-unknown and refused; `browserSessionOpenBrowserTab` with profile-unknown. */
export interface RendererRpcMethods {
    mcpCall: { params: McpCallParams; result: unknown };
    boardCall: { params: { ownerId: BoardOwnerId; frameSessionId: BoardFrameSessionId; request: BoardCallRequest }; result: unknown };
    boardThemes: { params: { ownerId: BoardOwnerId; frameSessionId: BoardFrameSessionId; method: string; args: unknown[]; value?: unknown }; result: unknown };
    openRawLink: { params: { target: string; boardRoot: string; editor?: string; revealLine?: number; highlightText?: string; reuseKey?: string; inPlace?: boolean; ownerId?: string }; result: null };
    openTree: { params: BoardOpenTreeRequest & { boardRoot: string; ownerId?: string }; result: null };
    refreshTree: { params: BoardRefreshTreeRequest & { boardRoot: string }; result: number };
    openBoard: { params: { folder: string }; result: null };
    registerTsProject: { params: { root: string; owner: string }; result: null };
    unregisterTsProject: { params: { root: string; owner: string }; result: null };
    releaseTsProjects: { params: { owner: string }; result: null };
    serviceSettingsGet: { params: { boardRoot: string; id: string }; result: BoardServiceSettingValue };
    serviceBoardVar: { params: { boardRoot: string; operation: ServiceBoardVarOperation; args: unknown[] }; result: unknown };
    serviceSettingsSubscribe: { params: { boardRoot: string; subscriptionId: string }; result: null };
    serviceSettingsUnsubscribe: { params: { boardRoot: string; subscriptionId: string }; result: null };
    capabilityOpen: { params: BoundOpenDispatch; result: CapabilityOutcome };
    /** Cross-window page move, target side, before the source is asked: answered once the window can take a page. */
    movePagePrepare: { params: Record<string, never>; result: null };
    /**
     * Cross-window page move, source side: saves the page, gives it up (it stays in this window's state file,
     * marked for `targetWindowIndex`, until `movePageSettle`) and returns its descriptor as saved, or null when
     * the page stays (not found or cannot move). Fails when the page or the window state cannot be written.
     */
    movePageOut: { params: { pageId: string; targetWindowIndex: number }; result: PageDescriptor | null };
    /** Cross-window page move, target side: accepted only when the page is in this window's state file. */
    movePageIn: { params: { page: PageDescriptor; targetPageId: string | undefined }; result: MovePageInResult };
    /** Cross-window page move, source side: the outcome. `page` is the descriptor `movePageOut` returned. */
    movePageSettle: { params: { pageId: string; outcome: "moved" | "restore"; page?: PageDescriptor }; result: null };
    browserSessionOpenPage: { params: { url: string; profile: BrowserSessionProfile }; result: null };            // session renderer
    browserSessionDispose: { params: Record<string, never>; result: null };                                      // session renderer
    browserSessionAttachScript: { params: { hosts: string[]; name: string }; result: null };                     // session renderer
    browserSessionCallApp: { params: { method: string; args: unknown[] }; result: unknown };                     // session renderer
    browserSessionOpenBrowserTab: { params: { url: string; profile: BrowserSessionProfile }; result: { pageId?: string; sameProfile: boolean } }; // normal renderer
    boardTerminalCommand: { params: Record<string, never>; result: string };
}

export type RendererRpcMethod = keyof RendererRpcMethods;

/**
 * Methods an owner may call on a session page through `requestPage`. `browserSessionCallApp` handlers fail with the codes in
 * `BoardBrowserSessionErrorCode`: `no-model`, `not-a-method`, `script-error`, `result-not-cloneable`, `page-navigated`.
 */
export type BrowserSessionPageMethod = "browserSessionAttachScript" | "browserSessionCallApp";
