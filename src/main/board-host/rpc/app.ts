import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nativeImage } from "electron";
import type { BoardCallRequest } from "../../../ipc/board-bridge/port-protocol";
import type { OpenFileDialogParams, OpenFolderDialogParams, SaveFileDialogParams } from "../../../ipc/api-param-types";
import { BoardGrant, BoardGrantDeniedError } from "../../../shared/board/board-grant";
import { isBoardDataImageLink } from "../../../shared/board/board-link-target";
import { isValidBoardTreePath } from "../../../shared/board/board-tree-path";
import { isBoardOpenTreeRequest, isBoardRefreshTreeRequest } from "../../../shared/board/board-tree-request";
import { boardFileAccess } from "../../board/board-file-access";
import { isPrivateCopySource } from "../../clipboard/private-copy";
import { writeClipboardPng, writeClipboardText } from "../../clipboard/system-clipboard";
import { showOpenFileDialog, showOpenFolderDialog, showSaveFileDialog } from "../../windows/native-dialogs";
import { errMessage } from "../../../shared/utils";
import { isPositiveIntegerTimeout, resolveBoardCallTimeout } from "../../../shared/ai-vision-timeout";
import { boardThemeMethodOf } from "../../../shared/board/board-call-route";
import { comparePathKey } from "../../core/utils";
import { BoardRpcError, fileAccessError } from "./errors";
import { ownerWindow, requireOwnerWindow, hostRequest } from "./context";
import { toBytes } from "./file-bytes";
import type { BoardBridgeConnection } from "../BoardBridgeConnection";
import type { BoardJobRetention } from "../BoardJobRetention";
import type { BoardRpcSlice } from "./types";
import { refreshBoardTrees } from "./refresh-tree";
import { answerBoardGuidesCall, routeBoardCallPath } from "./main-owned-call";

const MAX_TS_PROJECTS_PER_FRAME = 8;

/** The native dialog contacts the computer of its start folder, so that is checked first. */
async function assertDialogStart(entry: BoardBridgeConnection, params: unknown): Promise<void> {
    const start = (params as { defaultPath?: unknown } | undefined)?.defaultPath;
    if (typeof start === "string" && !await boardFileAccess.mayContact(entry.root, start, "location", entry.hostedFilePath)) {
        throw new BoardRpcError("permission-denied", BoardGrant.deny("fileSystem").message);
    }
}

export interface AppHandlerDependencies {
    retention: BoardJobRetention;
    currentTimeout: () => number | undefined;
    hostRequest: typeof hostRequest;
}

function jsonSafe(value: unknown): unknown {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error("Board call returned a non-serializable value.");
    return JSON.parse(encoded);
}

async function runBoardCall(entry: BoardBridgeConnection, request: BoardCallRequest, dependencies: AppHandlerDependencies): Promise<unknown> {
    if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("Invalid board call request.");
    if (typeof request.path !== "string" || !request.path) throw new Error("persephone.call() needs a non-empty path.");
    if (request.args !== undefined && !Array.isArray(request.args)) throw new Error("persephone.call() options.args must be an array.");
    if (request.timeoutMs !== undefined && !isPositiveIntegerTimeout(request.timeoutMs)) {
        throw new Error("Board call timeoutMs must be a positive integer.");
    }
    const route = routeBoardCallPath(request.path);
    if (typeof route === "object") throw new BoardRpcError("not-found", route.error);
    if (route === "guides") {
        try { return jsonSafe(await answerBoardGuidesCall(entry.root, request)); }
        catch (error: unknown) { throw error instanceof BoardRpcError ? error : new BoardRpcError("error", errMessage(error, "Board call failed.")); }
    }
    const frameSessionId = entry.frameSessionId;
    const timeout = resolveBoardCallTimeout(request.timeoutMs, undefined, dependencies.currentTimeout());
    const themeMethod = boardThemeMethodOf(request.path);
    const canRouteTheme = themeMethod !== undefined && (request.args === undefined || Array.isArray(request.args));
    try {
        const result = canRouteTheme
            ? await dependencies.hostRequest(entry, "boardThemes", {
                ownerId: entry.ownerId,
                frameSessionId,
                method: themeMethod,
                args: request.args ?? [],
                ...(Object.prototype.hasOwnProperty.call(request, "value") ? { value: request.value } : {}),
            }, timeout.ms)
            : await dependencies.hostRequest(entry, "boardCall", { ownerId: entry.ownerId, frameSessionId, request }, timeout.ms);
        return jsonSafe(result);
    } catch (error: unknown) { throw new BoardRpcError("error", errMessage(error, "Board call failed.")); }
}

export function createAppHandlers(dependencies: AppHandlerDependencies) {
    /** Connection scope cleanup: one owner-wide release of the frame's TypeScript projects (only when it had any and the host lives). */
    function releaseTsProjects(entry: BoardBridgeConnection): void {
        const hadProjects = entry.tsProjectRoots.size > 0;
        entry.tsProjectRoots.clear();
        if (!hadProjects || entry.hostWebContents.isDestroyed()) return;
        void dependencies.hostRequest(entry, "releaseTsProjects", { owner: entry.frameSessionId })
            .catch((error: unknown) => console.warn(`Releasing TypeScript projects failed: ${errMessage(error)}`));
    }

    const handlers = {
openRawLink: { handle: async (entry, href, rawOptions) => {
        if (typeof href !== "string" || !href.trim()) {
            throw new BoardRpcError("invalid-argument", "A non-empty link is required.");
        }
        const trimmedHref = href.trim();
        const isAbsolutePath = path.isAbsolute(href);
        // The options are validated further down, so the editor is read defensively here.
        const editorOption = (rawOptions as { editor?: unknown } | null | undefined)?.editor;
        const isImageData = isBoardDataImageLink(trimmedHref, typeof editorOption === "string" ? editorOption : undefined);
        let parsedUrl: URL | undefined;
        if (!isAbsolutePath && !isImageData) {
            try { parsedUrl = new URL(trimmedHref); } catch { /* Not a URL; reject below. */ }
        }
        if (!isAbsolutePath && !isImageData && !parsedUrl) {
            throw new BoardRpcError(
                "invalid-argument",
                "openRawLink accepts only absolute paths or valid absolute URLs.",
            );
        }
        if (rawOptions !== undefined && (!rawOptions || typeof rawOptions !== "object" || Array.isArray(rawOptions))) {
            throw new BoardRpcError("invalid-argument", "openRawLink options must be an object.");
        }
        const options = (rawOptions ?? {}) as {
            editor?: unknown; revealLine?: unknown; highlightText?: unknown; reuseKey?: unknown; inPlace?: unknown;
        };
        if (options.editor !== undefined && typeof options.editor !== "string") {
            throw new BoardRpcError("invalid-argument", "openRawLink editor must be a string.");
        }
        if (options.revealLine !== undefined
            && (!Number.isSafeInteger(options.revealLine) || (options.revealLine as number) < 1)) {
            throw new BoardRpcError("invalid-argument", "openRawLink revealLine must be a positive integer.");
        }
        if (options.highlightText !== undefined && typeof options.highlightText !== "string") {
            throw new BoardRpcError("invalid-argument", "openRawLink highlightText must be a string.");
        }
        if (options.reuseKey !== undefined && typeof options.reuseKey !== "string") {
            throw new BoardRpcError("invalid-argument", "openRawLink reuseKey must be a string.");
        }
        if (options.inPlace !== undefined && typeof options.inPlace !== "boolean") {
            throw new BoardRpcError("invalid-argument", "openRawLink inPlace must be a boolean.");
        }
        if (options.inPlace === true && options.reuseKey !== undefined) {
            throw new BoardRpcError("invalid-argument", "openRawLink inPlace cannot be combined with reuseKey.");
        }
        const editor = typeof options.editor === "string" ? options.editor : undefined;
        const revealLine = typeof options.revealLine === "number" ? options.revealLine : undefined;
        const highlightText = typeof options.highlightText === "string" ? options.highlightText : undefined;
        const reuseKey = typeof options.reuseKey === "string" ? options.reuseKey : undefined;
        const inPlace = options.inPlace === true;
        let target = href;
        if (/^file:/i.test(trimmedHref)) {
            try { target = fileURLToPath(trimmedHref); }
            catch (error: unknown) { throw new BoardRpcError("invalid-argument", errMessage(error, "Invalid file URL.")); }
        }
        // The renderer looks a path up with no permission check, so another computer is refused here.
        if (!isImageData && !await boardFileAccess.mayContact(entry.root, target, "link", entry.hostedFilePath)) {
            throw new BoardRpcError("permission-denied", BoardGrant.deny("fileSystem").message);
        }
        ownerWindow(entry.hostWebContents)?.focus();
        await dependencies.hostRequest(entry, "openRawLink", {
            target, editor, revealLine, highlightText, reuseKey, inPlace, boardRoot: entry.root,
            // Also names the calling page, whose "session only" flag the open inherits.
            ownerId: entry.ownerId,
        });
        return undefined;
    } },
openTree: { handle: async (entry, rawRequest) => {
        if (!isBoardOpenTreeRequest(rawRequest) || !isValidBoardTreePath(rawRequest.rootPath)) {
            throw new BoardRpcError("invalid-argument", "Invalid openTree request.");
        }
        ownerWindow(entry.hostWebContents)?.focus();
        await dependencies.hostRequest(entry, "openTree", {
            ...rawRequest, boardRoot: entry.root, ownerId: entry.ownerId,
        });
        return undefined;
    } },
refreshTree: { handle: async (entry, rawRequest) => {
        if (!isBoardRefreshTreeRequest(rawRequest)) {
            throw new BoardRpcError("invalid-argument", "Invalid refreshTree request.");
        }
        return refreshBoardTrees(entry, rawRequest);
    } },
openBoard: { handle: async (entry, folder) => {
        if (typeof folder !== "string" || !folder.trim()) {
            throw new BoardRpcError("invalid-argument", "A non-empty board folder path is required.");
        }
        let canonicalFolder: string;
        try {
            canonicalFolder = await boardFileAccess.authorize(entry.root, folder, "list");
        } catch (error: unknown) {
            const errorCode = (error as NodeJS.ErrnoException)?.code;
            if (errorCode === "ENOENT") throw new BoardRpcError("not-found", "The board folder does not exist.");
            if (error instanceof BoardGrantDeniedError) {
                throw new BoardRpcError("permission-denied", error.message);
            }
            throw error;
        }
        await dependencies.hostRequest(entry, "openBoard", { folder: canonicalFolder });
        return undefined;
    } },
openFileDialog: { permission: "dialog", handle: async (entry, params) => {
        await assertDialogStart(entry, params);
        const result = await showOpenFileDialog(requireOwnerWindow(entry.hostWebContents), (params as OpenFileDialogParams) ?? {});
        await boardFileAccess.recordPickedPaths(entry.root, result, false);
        return result;
    } },
saveFileDialog: { permission: "dialog", handle: async (entry, params) => {
        await assertDialogStart(entry, params);
        const result = await showSaveFileDialog(requireOwnerWindow(entry.hostWebContents), (params as SaveFileDialogParams) ?? {});
        await boardFileAccess.recordPickedPaths(entry.root, result, false);
        return result;
    } },
openFolderDialog: { permission: "dialog", handle: async (entry, params) => {
        await assertDialogStart(entry, params);
        const result = await showOpenFolderDialog(requireOwnerWindow(entry.hostWebContents), (params as OpenFolderDialogParams) ?? {});
        await boardFileAccess.recordPickedPaths(entry.root, result, true);
        return result;
    } },
clipboardWriteImage: { handle: async (entry, data) => {
        const bytes = toBytes(data, "clipboard.writeImage");
        const image = nativeImage.createFromBuffer(Buffer.from(bytes));
        if (image.isEmpty()) throw new Error("clipboard.writeImage got bytes that are not a readable image.");
        await writeClipboardPng(image.toPNG(), isPrivateCopySource(entry.hostWebContents));
    } },
clipboardWriteText: { handle: async (entry, text) => {
        if (typeof text !== "string") throw new Error("clipboard.writeText needs a string.");
        await writeClipboardText(text, isPrivateCopySource(entry.hostWebContents));
    } },
registerTypeScriptProject: { handle: async (entry, requested) => {
        if (typeof requested !== "string" || !requested.trim()) throw new BoardRpcError("invalid-argument", "A project folder path is required.");
        let authorized: string; // realpath: used ONLY for the permission gate and the directory check
        try { authorized = await boardFileAccess.authorize(entry.root, requested, "list"); }
        catch (error: unknown) { throw fileAccessError(error); }
        // The renderer root keeps the board's own spelling so it matches the paths pages are opened with.
        const root = path.resolve(entry.root, requested);
        const stats = await fs.promises.stat(authorized).catch((): undefined => undefined);
        if (!stats?.isDirectory()) throw new BoardRpcError("not-directory", "The project path is not a folder.");
        const key = comparePathKey(root);
        if (entry.tsProjectRoots.size >= MAX_TS_PROJECTS_PER_FRAME && !entry.tsProjectRoots.has(key)) {
            throw new BoardRpcError("limit", "Too many TypeScript projects registered by this board.");
        }
        await dependencies.hostRequest(entry, "registerTsProject", { root, owner: entry.frameSessionId });
        entry.scope.addOnce("ts-projects", () => releaseTsProjects(entry));
        entry.tsProjectRoots.add(key);
        return undefined;
    } },
unregisterTypeScriptProject: { handle: async (entry, requested) => {
        if (typeof requested !== "string" || !requested.trim()) throw new BoardRpcError("invalid-argument", "A project folder path is required.");
        // Only removes this frame's own registration; the folder may already be gone, so no realpath or permission check.
        const root = path.resolve(entry.root, requested);
        await dependencies.hostRequest(entry, "unregisterTsProject", { root, owner: entry.frameSessionId });
        entry.tsProjectRoots.delete(comparePathKey(root));
        return undefined;
    } },
getJobs: { handle(entry) {
        return dependencies.retention.getJobs(entry.ownerId);
    } },
call: { handle: (entry, request) => runBoardCall(entry, request, dependencies) }
    } satisfies BoardRpcSlice<AppDomainKeys>;
    return handlers;
}

export type AppDomainKeys =
    | "openRawLink"
    | "openTree"
    | "refreshTree"
    | "openBoard"
    | "openFileDialog"
    | "saveFileDialog"
    | "openFolderDialog"
    | "clipboardWriteImage"
    | "clipboardWriteText"
    | "registerTypeScriptProject"
    | "unregisterTypeScriptProject"
    | "getJobs"
    | "call";
