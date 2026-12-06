import fs from "node:fs";
import { frameEvent } from "../../ipc/board-bridge/frame-protocol";
import { isPositiveIntegerTimeout, resolveBoardCallTimeout } from "../../shared/ai-vision-timeout";
import {
    assertJsonSafeArguments,
    cleanBoardSessionMessage,
    parseBoardSessionOpenOptions,
    toBoardSessionState,
    type BoardBrowserSessionEvent,
    type BoardBrowserSessionOpened,
    type BoardBrowserSessionState,
} from "../../shared/board/board-browser-session-api";
import type { BoardBrowserSessionDeclaration } from "../../shared/board/board-browser-sessions";
import { BoardGrant } from "../../shared/board/board-grant";
import { BoardRoot } from "../../shared/board/board-root";
import { codedError } from "../../shared/coded-error";
import type { BrowserSessionEvent, BrowserSessionOwner } from "../../shared/browser-session/browser-session-types";
import { errMessage } from "../../shared/utils";
import * as boardLog from "../board-log";
import { boardFileAccess } from "../board-file-access";
import { boardTrustService } from "../board-trust-service";
import { browserSessionSiteScripts } from "../browser-session/BrowserSessionSiteScripts";
import { browserSessions } from "../browser-session/BrowserSessionService";
import type { BoardBridgeConnection } from "./BoardBridgeConnection";
import type { BoardBridgeConnections } from "./BoardBridgeConnections";
import { BoardRpcError } from "./rpc/errors";
import { boardName } from "./rpc/context";

// Same cap as a temporary site extension's inline `source`.
const MAX_SITE_SCRIPT_BYTES = 1024 * 1024;
const MAX_METHOD_NAME_LENGTH = 200;

function ignoreError(): void { /* best effort */ }

interface TrackedSession {
    boardRoot: string;
    declaration: BoardBrowserSessionDeclaration;   // the declaration this session was opened under
}

function permissionDenied(): BoardRpcError {
    return new BoardRpcError("permission-denied", BoardGrant.deny("browser session").message);
}

function sameDeclaration(left: BoardBrowserSessionDeclaration, right: BoardBrowserSessionDeclaration): boolean {
    return left.script === right.script && left.hosts.length === right.hosts.length
        && left.hosts.every((host, index) => host === right.hosts[index]);
}

/** Board-to-session policy: owner mapping, open/show/hide/close/call, script reader, event forwarding, lifetime. */
export class BoardBrowserSessions {
    private readonly tracked = new Map<string, TrackedSession>();

    constructor(private readonly deps: {
        connections: BoardBridgeConnections;
        currentTimeout: () => number | undefined;
    }) {
        browserSessions.subscribe((event) => this.onSessionEvent(event));
    }

    async open(entry: BoardBridgeConnection, id: unknown, rawOptions: unknown): Promise<BoardBrowserSessionOpened> {
        if (typeof id !== "string" || !id) throw new BoardRpcError("invalid-argument", "A browser session id is required.");
        const declaration = this.declaration(entry, id);
        const parsed = parseBoardSessionOpenOptions(rawOptions, declaration);
        await this.readScript(entry.root, id);   // fail fast: a missing or escaping script is reported before a window exists
        const boardLabel = await boardName(entry);
        const owner: BrowserSessionOwner = {
            id: entry.boardId,
            label: boardLabel,
            boardRoot: entry.root,
            hostWebContentsId: entry.hostWebContents.id,
            pageId: entry.ownerId,   // the board editor's id (BoardFrameSession passes model.id); US-2275 matches page and editor ids
        };
        const state = await browserSessions.open(owner, {
            url: parsed.url,
            profile: parsed.profile,
            hosts: declaration.hosts,
            visible: parsed.visible,
            ...(parsed.message ? { message: parsed.message } : {}),
        });
        this.tracked.set(state.id, { boardRoot: entry.root, declaration });
        try {
            await browserSessionSiteScripts.attach(owner.id, state.id, `${boardLabel} · ${id}`, () => this.readScript(entry.root, id));
            if (!entry.isCurrent()) throw codedError("cancelled", "The board frame closed while the session was opening.");
        } catch (error: unknown) {
            await browserSessions.close(owner.id, state.id).catch(ignoreError);
            throw error;
        }
        return { sessionId: state.id, state: toBoardSessionState(browserSessions.get(owner.id, state.id)) };
    }

    show(entry: BoardBridgeConnection, sessionId: string, options?: { message?: string }): BoardBrowserSessionState {
        if (options !== undefined && (typeof options !== "object" || options === null || Array.isArray(options))) {
            throw new BoardRpcError("invalid-argument", "Show options must be an object.");
        }
        const message = cleanBoardSessionMessage(options?.message);
        return toBoardSessionState(browserSessions.show(entry.boardId, sessionId, message === undefined ? undefined : { message }));
    }

    hide(entry: BoardBridgeConnection, sessionId: string): BoardBrowserSessionState {
        return toBoardSessionState(browserSessions.hide(entry.boardId, sessionId));
    }

    close(entry: BoardBridgeConnection, sessionId: string): Promise<void> {
        return browserSessions.close(entry.boardId, sessionId);
    }

    async openInBrowserTab(entry: BoardBridgeConnection, sessionId: string): Promise<{ sameProfile: boolean }> {
        const { sameProfile } = await browserSessions.openInBrowserTab(entry.boardId, sessionId);
        return { sameProfile };
    }

    /** The result is the page's structured-clone value, returned as is: no jsonSafe, no length cap, no reshaping. */
    call(
        entry: BoardBridgeConnection,
        sessionId: string,
        method: unknown,
        args: unknown,
        options: { timeoutMs?: number } | undefined,
    ): Promise<unknown> {
        if (typeof method !== "string" || !method || method.length > MAX_METHOD_NAME_LENGTH) {
            throw new BoardRpcError("invalid-argument", `method must be a non-empty string of at most ${MAX_METHOD_NAME_LENGTH} characters.`);
        }
        const callArgs = assertJsonSafeArguments(args);
        if (options !== undefined && (typeof options !== "object" || options === null || Array.isArray(options))) {
            throw new BoardRpcError("invalid-argument", "Call options must be an object.");
        }
        if (options?.timeoutMs !== undefined && !isPositiveIntegerTimeout(options.timeoutMs)) {
            throw new BoardRpcError("invalid-argument", "timeoutMs must be a positive integer.");
        }
        const { ms } = resolveBoardCallTimeout(options?.timeoutMs, undefined, this.deps.currentTimeout());
        const controller = new AbortController();
        const timer = setTimeout(
            () => controller.abort(codedError("timeout", `The site script call timed out after ${ms} ms`)),
            ms,
        );
        return browserSessions.requestPage(entry.boardId, sessionId, "browserSessionCallApp", { method, args: callArgs }, controller.signal)
            .finally(() => clearTimeout(timer));
    }

    /** Ends every session of a closing board connection (fire and forget; the service snapshots the ids synchronously). */
    closeAll(boardId: string): void {
        void browserSessions.closeOwned(boardId, "owner")
            .catch((error: unknown) => console.warn(`[browser-session] closing board sessions failed: ${errMessage(error)}`));
    }

    /** Trust narrowed or the grant changed: close sessions whose declaration is no longer granted identically. */
    async recheck(boardRoot: string): Promise<void> {
        const root = BoardRoot.from(boardRoot);
        const grant = boardTrustService.getGrantFromSnapshot(boardRoot);
        for (const state of browserSessions.list()) {
            const record = this.tracked.get(state.id);
            if (!record || !root.equals(record.boardRoot)) continue;
            const current = grant?.browserSession(record.declaration.id);
            if (current && sameDeclaration(current, record.declaration)) continue;
            await browserSessions.close(state.ownerId, state.id).catch(ignoreError);
        }
    }

    private declaration(entry: BoardBridgeConnection, id: string): BoardBrowserSessionDeclaration {
        const grant = boardTrustService.getGrantFromSnapshot(entry.root);
        if (!grant) throw permissionDenied();
        const declaration = grant.browserSession(id);
        if (!declaration) throw new BoardRpcError("not-declared", `This board does not declare a browser session "${id}".`);
        return declaration;
    }

    /** The injection reader: runs on every injection against the current grant, with real-path containment. */
    private async readScript(boardRoot: string, id: string): Promise<string> {
        try {
            const declaration = boardTrustService.getGrantFromSnapshot(boardRoot)?.browserSession(id);
            if (!declaration) throw codedError("permission-denied", "The board no longer declares this browser session.");
            let real: string;
            try { real = await boardFileAccess.authorizeInsideRoot(boardRoot, declaration.script); }
            catch (error: unknown) {
                if ((error as { code?: unknown } | null)?.code === "ENOENT") throw codedError("script-unavailable", "The site script file does not exist.");
                // authorizeInsideRoot reports an escape as a fileSystem denial; for a site script the cause is the path.
                throw codedError("permission-denied", `The site script "${declaration.script}" resolves outside the board folder.`);
            }
            const stat = await fs.promises.stat(real).catch((): undefined => undefined);
            if (!stat?.isFile() || stat.size > MAX_SITE_SCRIPT_BYTES) {
                throw codedError("script-unavailable", "The site script must be a file of at most 1 MiB.");
            }
            return await fs.promises.readFile(real, "utf8");
        } catch (error: unknown) {
            void boardLog.append(boardRoot, "error", `Browser session "${id}" site script: ${errMessage(error)}`).catch(ignoreError);
            throw error;
        }
    }

    private onSessionEvent(event: BrowserSessionEvent): void {
        const { state } = event;
        if (event.type === "close") this.tracked.delete(state.id);
        const entry = this.deps.connections.get(state.ownerId);
        if (!entry?.isCurrent()) return;
        const payload: BoardBrowserSessionEvent = {
            sessionId: state.id,
            type: event.type,
            state: toBoardSessionState(state),
            ...(event.type === "close" ? { reason: event.reason } : {}),
        };
        try { entry.port.postMessage(frameEvent("browserSessionEvent", payload)); } catch { /* port closed */ }
    }
}
