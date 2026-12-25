import { boardDataIdFromRoot, isSafeBoardId } from "./board-data-id";
import { BoardRoot } from "./board-root";
import { validateCatalogBoardPath } from "./catalog-format";
import { codedError } from "../coded-error";
import { parseBoardCheckoutManifest } from "./board-checkout";
import {
    DEFAULT_CATALOG_PUBLISH_EXCLUDES, catalogPullRequestBranch, compareCatalogReleaseVersion,
    insertCatalogEntry, isCatalogEntryConflict, isDefaultCatalogPublishExcluded,
    parseGitHubRepositoryUrl as parseCatalogGitHubRepositoryUrl,
    replaceCatalogManifestVersion, validateGitIdentity as validateCatalogGitIdentity,
    type CatalogChangedFile, type CatalogGitIdentity, type CatalogPullRequestOutcome,
} from "../catalog/catalog-publish";
import { boardCatalogKind } from "./catalog-kind";

export const BOARD_PUBLISH_CONFLICT = "BOARD_PUBLISH_CONFLICT";
export const BOARD_PUSH_REJECTED = "BOARD_PUSH_REJECTED";
export const BOARD_PUSH_REFUSED = "BOARD_PUSH_REFUSED";
export const BOARD_ID_TAKEN = "BOARD_ID_TAKEN";
export const BOARD_GIT_IDENTITY_MISSING = "BOARD_GIT_IDENTITY_MISSING";

export type BoardPublishErrorCode = typeof BOARD_PUBLISH_CONFLICT | typeof BOARD_PUSH_REJECTED
    | typeof BOARD_PUSH_REFUSED | typeof BOARD_ID_TAKEN | typeof BOARD_GIT_IDENTITY_MISSING;

export const BOARD_PUBLISH_EXCLUDES = DEFAULT_CATALOG_PUBLISH_EXCLUDES;

export interface BoardPublishFile { path: string; kind: "file" | "directory"; included: boolean; }
export interface ListBoardPublishFilesRequest { sourceKey: string; root: string; boardId: string; }
export interface PublishGitBoardRequest extends ListBoardPublishFilesRequest { path: string; include: string[]; pullRequest?: boolean; }
export interface PublishGitBoardDone { kind: "done"; commit: string; treeHash: string; version: string; branch: string; path: string; }
export type PublishGitBoardResult = PublishGitBoardDone | BoardPushRefused | BoardPullRequestResult;
export interface SetGitIdentityRequest { name: string; email: string; }

export interface BoardPushRequest {
    sourceKey: string; boardId: string; root: string; commit: string; treeHash: string;
    /** Catalog path kept in the install record; absent for older records. */
    path?: string;
    branch?: string; include: string[]; pullRequest?: boolean; message?: string; reviewed?: CatalogChangedFile[];
}
export interface BoardReleaseRequest extends Omit<BoardPushRequest, "message"> {
    version: string; notes?: string;
}
export interface BoardPushDone { kind: "done"; commit: string; treeHash: string; version: string; branch: string; path: string; }
export interface BoardReleaseDone { kind: "done"; commit: string; treeHash: string; version: string; tag: string; path: string; }
export interface BoardPushConflict { kind: "conflict"; remote: string[]; local: string[]; }
export interface BoardPushRefused { kind: "refused"; }
export type BoardPullRequestResult = CatalogPullRequestOutcome;
export type BoardPushResult = BoardPushDone | BoardPushConflict | BoardPushRefused | BoardPullRequestResult;
export type BoardReleaseResult = BoardReleaseDone | BoardPushConflict | BoardPushRefused | BoardPullRequestResult;
export interface ListBoardPushFilesRequest extends ListBoardPublishFilesRequest { commit: string; treeHash: string; path?: string; include?: string[]; }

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
    return isDefaultCatalogPublishExcluded(relativePath);
}

export function insertBoardCatalogEntry(catalogText: string | undefined, id: string, path: string): string {
    if (!isSafeBoardId(id)) throw new TypeError("Invalid board id.");
    validateCatalogBoardPath(id, path);
    try { return insertCatalogEntry(catalogText, id, path, boardCatalogKind); }
    catch (error) {
        if (!isCatalogEntryConflict(error)) throw error;
        if (error.reason === "id-taken") throw codedError(BOARD_ID_TAKEN, `Board id "${id}" is already listed in the catalog.`);
        throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${path}" is already occupied.`);
    }
}

export function validateGitIdentity(name: string, email: string): SetGitIdentityRequest {
    return validateCatalogGitIdentity(name, email) satisfies CatalogGitIdentity;
}

export function validateBoardReleaseVersion(current: string, proposed: string): string {
    const order = compareCatalogReleaseVersion(current, proposed);
    if (order === "invalid") throw new TypeError("Release versions must use strict SemVer.");
    if (order === "lower") throw new TypeError("Release version must be greater than the current board version.");
    return proposed;
}

/** Replace only the top-level JSON string token, preserving all surrounding bytes and line endings. */
export function replaceBoardManifestVersion(text: string, version: string): string {
    const manifest = parseBoardCheckoutManifest(text);
    validateBoardReleaseVersion(manifest.version, version);
    return replaceCatalogManifestVersion(text, version, (updated) => { parseBoardCheckoutManifest(updated); }, {
        invalidObject: () => new TypeError("board-manifest.json must be a JSON object."),
        invalidKey: () => new TypeError("board-manifest.json has an invalid top-level key."),
        invalidProperty: () => new TypeError("board-manifest.json has an invalid property."),
        invalidStructure: () => new TypeError("board-manifest.json has invalid JSON structure."),
        duplicateKey: (key) => new TypeError(`board-manifest.json has an ambiguous duplicate top-level key "${key}".`),
        invalidVersion: () => new TypeError("board-manifest.json must contain exactly one top-level version string."),
    });
}

export function parseGitHubRepositoryUrl(value: string): { owner: string; repo: string } | undefined {
    return parseCatalogGitHubRepositoryUrl(value);
}

export function boardPullRequestBranch(boardId: string, commit: string): string {
    return catalogPullRequestBranch(boardId, commit, isSafeBoardId);
}
