import { parseCatalogReleaseTag } from "./catalog-release";
import { parseBoardManifest } from "./board-manifest-schema";
import { parseStrictSemVer } from "../version-utils";

export type BoardCheckoutRef =
    | { kind: "release"; version: string; expectedCommit?: string }
    | { kind: "branch"; name: string }
    | { kind: "commit"; commit: string };

export interface ResolvedBoardCheckout {
    commit: string;
    treeHash: string;
    version: string;
    tag?: string;
    pinned: boolean;
}

export interface BoardCheckoutStatus {
    commit: string;
    treeHash: string;
    modified: string[];
    deleted: string[];
    untracked: string[];
}

export type BoardAdoptionResult =
    | { kind: "adopted"; tag: string; commit: string; treeHash: string; changes: BoardCheckoutStatus }
    | { kind: "no-release" };

export interface BoardCommitEntry {
    commit: string;
    date: string;
    subject: string;
    author: string;
}

export interface BoardBranchEntry {
    name: string;
    commit: string;
}

export interface BoardReleaseEntry {
    version: string;
    tag: string;
    commit: string;
    treeHash?: string;
    date?: string;
    subject?: string;
    body?: string;
    error?: string;
    prerelease: boolean;
}

export interface BoardCatalogSourceEntry {
    key: string;
    url: string;
    branch: string;
    isDefault: boolean;
    name?: string;
    enabled: boolean;
    displayName: string;
    lastRefreshedAt?: string;
    lastError?: { at: string; code: import("./catalog-error").CatalogErrorCode; message: string };
}

export type AddCatalogSourceResult =
    | { ok: true; source: BoardCatalogSourceEntry }
    | { ok: false; code: import("./catalog-error").CatalogErrorCode; message: string };

export const BOARD_LOCAL_CHANGES = "BOARD_LOCAL_CHANGES" as const;
export const BOARD_INCOMPATIBLE = "BOARD_INCOMPATIBLE" as const;
export const BOARD_TARGET_MOVED = "BOARD_TARGET_MOVED" as const;

export type BoardCheckoutErrorCode =
    | typeof BOARD_LOCAL_CHANGES
    | typeof BOARD_INCOMPATIBLE
    | typeof BOARD_TARGET_MOVED;

export interface ParsedBoardCheckoutManifest {
    version: string;
    screenshot?: string;
    minAppVersion?: string;
}

export function isPinnedBoardRef(ref: BoardCheckoutRef): boolean {
    return ref.kind !== "release";
}

export function hasMovedBoardTag(
    installedTag: string | undefined,
    installedCommit: string,
    currentTagCommits: Readonly<Record<string, string>>,
): boolean {
    if (!installedTag) return false;
    const currentCommit = currentTagCommits[installedTag];
    return currentCommit !== undefined && currentCommit !== installedCommit;
}

export function isMatchingBoardRelease(tag: string, boardId: string, version: string): boolean {
    return parseCatalogReleaseTag(tag, [boardId])?.version === version && !!parseStrictSemVer(version);
}

export function safeBoardAssetName(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length === 0 || value !== value.trim()) return undefined;
    if (value === "." || value === ".." || /[\\/:\0]/.test(value) || /^[A-Za-z]:/.test(value)) return undefined;
    if (value.startsWith(".")) return undefined;
    if (Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return code <= 0x1f || code === 0x7f;
    })) return undefined;
    return value;
}

export function parseBoardCheckoutManifest(text: string): ParsedBoardCheckoutManifest {
    let raw: unknown;
    try { raw = JSON.parse(text) as unknown; } catch { throw new Error("board-manifest.json does not contain valid JSON."); }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("board-manifest.json must contain a JSON object.");
    const record = raw as Record<string, unknown>;
    const normalized = parseBoardManifest(raw);
    if (!normalized) throw new Error("board-manifest.json could not be normalized.");
    if (typeof record.version !== "string" || !parseStrictSemVer(record.version)) {
        throw new Error("board-manifest.json must contain a valid version.");
    }
    const screenshot = safeBoardAssetName(record.screenshot);
    return {
        version: record.version,
        ...(screenshot ? { screenshot } : {}),
        ...(normalized.minAppVersion ? { minAppVersion: normalized.minAppVersion } : {}),
    };
}

export function boardZipOmissionPaths(rawManifestText?: string): string[] {
    const paths = ["versions-manifest.json"];
    if (!rawManifestText) return paths;
    let raw: unknown;
    try { raw = JSON.parse(rawManifestText) as unknown; } catch { return paths; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return paths;
    const screenshot = safeBoardAssetName((raw as Record<string, unknown>).screenshot);
    if (screenshot) paths.push(screenshot);
    return paths;
}
