import { boardDataIdFromRoot, isSafeBoardId } from "./board-data-id";
import { BoardRoot } from "./board-root";
import { parseCatalog, validateCatalogBoardPath } from "./catalog-format";
import { codedError } from "../coded-error";
import { compareVersions, parseStrictSemVer } from "../version-utils";
import { parseBoardCheckoutManifest } from "./board-checkout";

export const BOARD_PUBLISH_CONFLICT = "BOARD_PUBLISH_CONFLICT";
export const BOARD_PUSH_REJECTED = "BOARD_PUSH_REJECTED";
export const BOARD_PUSH_REFUSED = "BOARD_PUSH_REFUSED";
export const BOARD_ID_TAKEN = "BOARD_ID_TAKEN";
export const BOARD_GIT_IDENTITY_MISSING = "BOARD_GIT_IDENTITY_MISSING";

export type BoardPublishErrorCode = typeof BOARD_PUBLISH_CONFLICT | typeof BOARD_PUSH_REJECTED
    | typeof BOARD_PUSH_REFUSED | typeof BOARD_ID_TAKEN | typeof BOARD_GIT_IDENTITY_MISSING;

export const BOARD_PUBLISH_EXCLUDES = [
    "node_modules/", ".env*", "*.log", "data/", "*.db", "*.sqlite", "*.sqlite3",
    "*.db-journal", "*.db-wal", "*.db-shm", ".git",
] as const;

export interface BoardPublishFile { path: string; kind: "file" | "directory"; included: boolean; }
export interface ListBoardPublishFilesRequest { sourceKey: string; root: string; boardId: string; }
export interface PublishGitBoardRequest extends ListBoardPublishFilesRequest { path: string; include: string[]; pullRequest?: boolean; }
export interface PublishGitBoardDone { kind: "done"; commit: string; treeHash: string; version: string; branch: string; }
export type PublishGitBoardResult = PublishGitBoardDone | BoardPushRefused | BoardPullRequestResult;
export interface SetGitIdentityRequest { name: string; email: string; }

export interface BoardPushRequest {
    sourceKey: string; boardId: string; root: string; commit: string; treeHash: string;
    branch?: string; include: string[]; pullRequest?: boolean; message?: string;
}
export interface BoardReleaseRequest extends Omit<BoardPushRequest, "message"> {
    version: string; notes?: string;
}
export interface BoardPushDone { kind: "done"; commit: string; treeHash: string; version: string; branch: string; }
export interface BoardReleaseDone { kind: "done"; commit: string; treeHash: string; version: string; tag: string; }
export interface BoardPushConflict { kind: "conflict"; remote: string[]; local: string[]; }
export interface BoardPushRefused { kind: "refused"; }
export interface BoardPullRequestResult { kind: "pull-request"; branch: string; url?: string; reason?: string; }
export type BoardPushResult = BoardPushDone | BoardPushConflict | BoardPushRefused | BoardPullRequestResult;
export type BoardReleaseResult = BoardReleaseDone | BoardPushConflict | BoardPushRefused | BoardPullRequestResult;
export interface ListBoardPushFilesRequest extends ListBoardPublishFilesRequest { commit: string; treeHash: string; include?: string[]; }

export function validateBoardPublishIdentity(rootPath: string, boardId: string): BoardRoot {
    if (!isSafeBoardId(boardId)) throw new TypeError("Invalid board id.");
    const root = BoardRoot.from(rootPath);
    if (boardDataIdFromRoot(root) !== boardId) throw new TypeError("Board id must match the board folder name.");
    return root;
}

export function proposeBoardCatalogPath(boardId: string): string {
    if (!isSafeBoardId(boardId)) throw new TypeError("Invalid board id.");
    return validateCatalogBoardPath(boardId, `boards/${boardId}`);
}

/** Match the default exclusions at every path depth. */
export function isDefaultBoardPublishExcluded(relativePath: string): boolean {
    const segments = relativePath.split("/");
    return segments.some((segment) => {
        if (segment === ".git" || segment === "node_modules" || segment === "data") return true;
        if (segment.startsWith(".env")) return true;
        if (/\.(?:log|db|sqlite|sqlite3|db-journal|db-wal|db-shm)$/.test(segment)) return true;
        return false;
    });
}

export function insertBoardCatalogEntry(catalogText: string | undefined, id: string, path: string): string {
    if (!isSafeBoardId(id)) throw new TypeError("Invalid board id.");
    validateCatalogBoardPath(id, path);
    const catalog = catalogText === undefined
        ? { schemaVersion: 1 as const, boards: [] as { id: string; path: string }[] }
        : parseCatalog(catalogText);
    if (catalog.boards.some((entry) => entry.id === id)) throw codedError(BOARD_ID_TAKEN, `Board id "${id}" is already listed in the catalog.`);
    if (catalog.boards.some((entry) => entry.path === path)) throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${path}" is already occupied.`);
    const boards = [...catalog.boards, { id, path }].sort((left, right) => left.id.localeCompare(right.id));
    const output = `${JSON.stringify({ schemaVersion: 1, boards }, null, 2)}\n`;
    parseCatalog(output);
    return output;
}

export type PushRejection = "moved" | "refused" | "other";

export function classifyBoardPushRejection(output: string): PushRejection {
    if (/\[remote rejected\]/i.test(output)) return "refused";
    if (/\[rejected\].*(?:fetch first|non-fast-forward)|(?:fetch first|non-fast-forward).*\[rejected\]/i.test(output)) return "moved";
    return "other";
}

export function validateGitIdentity(name: string, email: string): SetGitIdentityRequest {
    for (const [label, value] of [["name", name], ["email", email]] as const) {
        if (typeof value !== "string" || !value.trim() || /[\r\n\0]/.test(value)) throw new TypeError(`Git ${label} must be a nonblank single-line value.`);
    }
    return { name: name.trim(), email: email.trim() };
}

export function validateBoardReleaseVersion(current: string, proposed: string): string {
    if (!parseStrictSemVer(current) || !parseStrictSemVer(proposed)) throw new TypeError("Release versions must use strict SemVer.");
    if (proposed !== current && compareVersions(current, proposed) !== 1) throw new TypeError("Release version must be greater than the current board version.");
    return proposed;
}

/** Replace only the top-level JSON string token, preserving all surrounding bytes and line endings. */
export function replaceBoardManifestVersion(text: string, version: string): string {
    const manifest = parseBoardCheckoutManifest(text);
    validateBoardReleaseVersion(manifest.version, version);
    const topLevelKeys: { key: string; start: number; end: number; valueStart: number; valueEnd: number }[] = [];
    let index = 0;
    const skipWhitespace = () => { while (/\s/.test(text[index] ?? "")) index++; };
    const readString = (): { value: string; start: number; end: number } => {
        const start = index++;
        let escaped = false;
        while (index < text.length) {
            const character = text[index++];
            if (escaped) escaped = false;
            else if (character === "\\") escaped = true;
            else if (character === '"') break;
        }
        return { value: JSON.parse(text.slice(start, index)) as string, start, end: index };
    };
    skipWhitespace();
    if (text[index++] !== "{") throw new TypeError("board-manifest.json must be a JSON object.");
    skipWhitespace();
    while (text[index] !== "}") {
        if (text[index] !== '"') throw new TypeError("board-manifest.json has an invalid top-level key.");
        const key = readString();
        skipWhitespace();
        if (text[index++] !== ":") throw new TypeError("board-manifest.json has an invalid property.");
        skipWhitespace();
        const valueStart = index;
        let depth = 0;
        let inString = false;
        let escaped = false;
        while (index < text.length) {
            const character = text[index];
            if (inString) {
                index++;
                if (escaped) escaped = false;
                else if (character === "\\") escaped = true;
                else if (character === '"') inString = false;
            } else if (character === '"') { inString = true; index++; }
            else if (character === "{" || character === "[") { depth++; index++; }
            else if (character === "}" || character === "]") {
                if (depth === 0) break;
                depth--; index++;
            } else if (character === "," && depth === 0) break;
            else index++;
        }
        let valueEnd = index;
        while (valueEnd > valueStart && /\s/.test(text[valueEnd - 1])) valueEnd--;
        topLevelKeys.push({ key: key.value, start: key.start, end: key.end, valueStart, valueEnd });
        skipWhitespace();
        if (text[index] === ",") { index++; skipWhitespace(); continue; }
        if (text[index] !== "}") throw new TypeError("board-manifest.json has invalid JSON structure.");
    }
    const seenKeys = new Set<string>();
    for (const { key } of topLevelKeys) {
        if (seenKeys.has(key)) throw new TypeError(`board-manifest.json has an ambiguous duplicate top-level key "${key}".`);
        seenKeys.add(key);
    }
    const versions = topLevelKeys.filter(({ key }) => key === "version");
    if (versions.length !== 1 || text[versions[0].valueStart] !== '"' || text[versions[0].valueEnd - 1] !== '"') {
        throw new TypeError("board-manifest.json must contain exactly one top-level version string.");
    }
    const token = JSON.stringify(version);
    const updated = text.slice(0, versions[0].valueStart) + token + text.slice(versions[0].valueEnd);
    parseBoardCheckoutManifest(updated);
    return updated;
}

export function parseGitHubRepositoryUrl(value: string): { owner: string; repo: string } | undefined {
    let url: URL;
    try { url = new URL(value); } catch { return undefined; }
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com" || url.port || url.username || url.password || url.search || url.hash) return undefined;
    const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.pathname);
    if (!match || match[1] === "." || match[1] === ".." || match[2] === "." || match[2] === "..") return undefined;
    return { owner: match[1], repo: match[2] };
}

export function boardPullRequestBranch(boardId: string, commit: string): string {
    if (!isSafeBoardId(boardId) || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(commit)) throw new TypeError("Invalid pull-request branch input.");
    const branch = `persephone/${boardId}-${commit.slice(0, 7).toLowerCase()}`;
    if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes("..") || branch.endsWith("/")) throw new TypeError("Invalid pull-request branch.");
    return branch;
}
