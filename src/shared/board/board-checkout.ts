import { parseCatalogReleaseTag } from "./catalog-release";
import { parseBoardManifest, type NormalizedBoardManifest } from "./board-manifest-schema";
import { parseStrictSemVer } from "../version-utils";
import type { CatalogCheckoutStatus } from "../catalog/catalog-checkout";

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

export interface BoardCheckoutStatus extends CatalogCheckoutStatus {}

export type BoardAdoptionResult =
    | { kind: "adopted"; tag: string; commit: string; treeHash: string; path: string; changes: BoardCheckoutStatus }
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

/** The checkout ref an installed Git board is on: its branch, else its release tag, else the bare commit. */
export function installedBoardRef(entry: { version: string; tag?: string; branch?: string; commit: string }): BoardCheckoutRef {
    if (entry.branch) return { kind: "branch", name: entry.branch };
    if (entry.tag) return { kind: "release", version: entry.version, expectedCommit: entry.commit };
    return { kind: "commit", commit: entry.commit };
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

export interface ReleaseManifestParse {
    /** The normalized manifest. */
    manifest: NormalizedBoardManifest;
    /** The raw top-level JSON object; `version` and `screenshot` are read from it. */
    record: Record<string, unknown>;
    /** The raw `version` string (strict SemVer, or equal to `tagVersion` when one was given). */
    version: string;
}

/**
 * Validate the text of a release's board-manifest.json. Without `tagVersion` the manifest version must be strict
 * SemVer (checkout, publish, release). With `tagVersion` it must be that exact string (catalog refresh).
 * The error texts are persisted in refresh.json and shown in Board Info; do not reword them.
 */
export function parseReleaseManifest(text: string, tagVersion?: string): ReleaseManifestParse | { error: string } {
    let raw: unknown;
    try { raw = JSON.parse(text) as unknown; } catch { return { error: "board-manifest.json does not contain valid JSON." }; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "board-manifest.json must contain a JSON object." };
    const record = raw as Record<string, unknown>;
    const manifest = parseBoardManifest(raw);
    if (!manifest) return { error: "board-manifest.json could not be normalized." };
    const version = record.version;
    if (tagVersion !== undefined) {
        if (typeof version !== "string" || version !== tagVersion) {
            return { error: `Manifest version must exactly match tag version ${tagVersion}.` };
        }
    } else if (typeof version !== "string" || !parseStrictSemVer(version)) {
        return { error: "board-manifest.json must contain a valid version." };
    }
    return { manifest, record, version };
}

export const MAX_BOARD_MANIFEST_BYTES = 4 * 1024 * 1024;

export function parseBoardCheckoutManifest(text: string): ParsedBoardCheckoutManifest {
    const parsed = parseReleaseManifest(text);
    if ("error" in parsed) throw new Error(parsed.error);
    const screenshot = safeBoardAssetName(parsed.record.screenshot);
    return {
        version: parsed.version,
        ...(screenshot ? { screenshot } : {}),
        ...(parsed.manifest.minAppVersion ? { minAppVersion: parsed.manifest.minAppVersion } : {}),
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
