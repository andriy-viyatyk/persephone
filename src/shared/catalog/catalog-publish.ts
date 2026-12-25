import { isGitObjectId } from "../git-object-id";
import { compareVersions, parseStrictSemVer } from "../version-utils";
import { parseCatalogDocument } from "./catalog-format";
import type { CatalogKindDescription } from "./catalog-kind";
import type { OnDemandCatalogKind } from "./catalog-result";

export const CATALOG_GIT_IDENTITY_MISSING = "catalog-git-identity-missing";
export const CATALOG_RELEASE_TAG_CONFLICT = "catalog-release-tag-conflict";
export const CATALOG_ENTRY_GONE = "catalog-entry-gone";

export const DEFAULT_CATALOG_PUBLISH_EXCLUDES = [
    "node_modules/", ".env*", "*.log", "data/", "*.db", "*.sqlite", "*.sqlite3",
    "*.db-journal", "*.db-wal", "*.db-shm", ".git",
] as const;

export interface CatalogPublishFile { path: string; kind: "file" | "directory"; included: boolean; }
export interface CatalogGitIdentity { name: string; email: string; }
/** A tracked file that a Push or Release sends. "kept" is absent on disk by a skip-worktree mark and stays as published. */
export interface CatalogChangedFile { path: string; change: "modified" | "deleted" | "kept"; }
export interface CatalogReleaseReview { files: CatalogPublishFile[]; changed: CatalogChangedFile[]; }
export const CATALOG_REVIEW_STALE = "catalog-review-stale";
export interface CatalogPublishRequest { kind: CatalogKindDescription["kind"]; id: string; sourceKey: string; root: string; include: string[]; }
export interface CatalogPushRequest extends CatalogPublishRequest { commit: string; treeHash: string; branch?: string; pullRequest?: boolean; message?: string; reviewed?: CatalogChangedFile[]; }
export interface CatalogReleaseRequest extends Omit<CatalogPushRequest, "message"> { version: string; notes?: string; }
export interface CatalogKindPublishRequest {
    kind: OnDemandCatalogKind;
    sourceKey: string;
    id: string;
    root: string;
    path: string;
    include: string[];
    version: string;
    pullRequest?: boolean;
}
export type CatalogKindPublishResult =
    | { kind: "done"; commit: string; treeHash: string; version: string; branch: string }
    | { kind: "refused" }
    | CatalogPullRequestOutcome;
/** `manifestWarning`: the branch is pushed, but the local manifest keeps the old version. */
export interface CatalogPullRequestOutcome { kind: "pull-request"; branch: string; url?: string; reason?: string; manifestWarning?: string; }
/** Release an installed item; main takes its folder, path and repository from its own record. */
export interface CatalogKindReleaseRequest {
    kind: OnDemandCatalogKind;
    id: string;
    commit: string;
    include: string[];
    version: string;
    pullRequest?: boolean;
    notes?: string;
    reviewed?: CatalogChangedFile[];
}
export type CatalogKindReleaseResult =
    | { kind: "done"; commit: string; treeHash: string; version: string; tag: string }
    | { kind: "conflict"; remote: string[]; local: string[] }
    | { kind: "refused" }
    | CatalogPullRequestOutcome;

export type CatalogVersionOrder = "invalid" | "same" | "greater" | "lower";
export type CatalogEntryConflict = { readonly kind: "catalog-entry-conflict"; readonly reason: "id-taken" | "path-occupied"; readonly id: string; readonly path: string };
export interface CatalogManifestVersionMessages {
    invalidObject(): Error;
    invalidKey(): Error;
    invalidProperty(): Error;
    invalidStructure(): Error;
    duplicateKey(key: string): Error;
    invalidVersion(): Error;
}

/** Path segments as Windows compares them: either separator, any case, no trailing dots or spaces. */
function publishPathSegments(relativePath: string): string[] {
    return relativePath.split(/[\\/]/).map((segment) => segment.toLowerCase().replace(/[. ]+$/, ""));
}

/** A secrets file or folder. It is never published, for any catalog kind. */
export function isSecretPath(relativePath: string): boolean {
    return publishPathSegments(relativePath).some((segment) => segment.startsWith(".env"));
}

/** The one file Persephone loads secrets from (`loadDotEnv`); a release must not own it. */
export function isDotEnvFileName(name: string): boolean {
    return publishPathSegments(name).join("/") === ".env";
}

export function isGitMetadataPath(relativePath: string): boolean {
    return publishPathSegments(relativePath).includes(".git");
}

export function assertNotSecretPath(relativePath: string): void {
    if (isSecretPath(relativePath)) throw new TypeError(`.env files are never published: ${relativePath}`);
}

/** Match the default exclusions at every path depth. */
export function isDefaultCatalogPublishExcluded(relativePath: string): boolean {
    return isSecretPath(relativePath) || isGitMetadataPath(relativePath)
        || publishPathSegments(relativePath).some((segment) => segment === "node_modules" || segment === "data"
            || /\.(?:log|db|sqlite|sqlite3|db-journal|db-wal|db-shm)$/.test(segment));
}

export function isCatalogChangedList(value: unknown): value is CatalogChangedFile[] {
    return Array.isArray(value) && value.length <= 100_000 && value.every((entry: unknown) => !!entry && typeof entry === "object"
        && "path" in entry && typeof entry.path === "string" && "change" in entry
        && (entry.change === "modified" || entry.change === "deleted" || entry.change === "kept"));
}

/** Changes that would be sent and were not in the reviewed list. "kept" sends nothing. */
export function unreviewedChanges(current: CatalogChangedFile[], reviewed: CatalogChangedFile[]): CatalogChangedFile[] {
    const seen = new Set(reviewed.map((entry) => `${entry.change}\0${entry.path}`));
    return current.filter((entry) => entry.change !== "kept" && !seen.has(`${entry.change}\0${entry.path}`));
}

/** The ticked paths of a reloaded file list: what the user had unticked in the old one stays unticked. */
export function keepUnticked(before: { files: readonly { path: string }[]; selected: readonly string[] }, selected: readonly string[]): string[] {
    const unticked = new Set(before.files.map((file) => file.path).filter((path) => !before.selected.includes(path)));
    return selected.filter((path) => !unticked.has(path));
}

export function assertCatalogPushRequestFields(
    request: { include?: unknown; pullRequest?: unknown; branch?: unknown; message?: unknown; notes?: unknown; reviewed?: unknown },
    isValidBranch: (branch: string) => boolean,
): void {
    const include = request && "include" in request ? request.include : undefined;
    if (include !== undefined && (!Array.isArray(include) || include.length > 10_000
        || include.some((entry) => typeof entry !== "string" || !entry || entry.length > 4096 || entry.includes("\0")))) {
        throw new TypeError("Invalid selected files.");
    }
    if ("reviewed" in request && request.reviewed !== undefined && !isCatalogChangedList(request.reviewed)) throw new TypeError("Invalid reviewed files.");
    if ("pullRequest" in request && request.pullRequest !== undefined && typeof request.pullRequest !== "boolean") throw new TypeError("Invalid pull-request option.");
    if ("branch" in request && request.branch !== undefined && (typeof request.branch !== "string" || !isValidBranch(request.branch))) throw new TypeError("Invalid target branch.");
    if ("message" in request && request.message !== undefined && (typeof request.message !== "string" || request.message.length > 10_000 || request.message.includes("\0"))) throw new TypeError("Invalid commit message.");
    if ("notes" in request && request.notes !== undefined && (typeof request.notes !== "string" || request.notes.length > 32_000 || request.notes.includes("\0"))) throw new TypeError("Invalid release notes.");
}

export function validateGitIdentity(name: string, email: string): CatalogGitIdentity {
    for (const [label, value] of [["name", name], ["email", email]] as const) {
        if (typeof value !== "string" || !value.trim() || /[\r\n\0]/.test(value)) throw new TypeError(`Git ${label} must be a nonblank single-line value.`);
    }
    return { name: name.trim(), email: email.trim() };
}

export function compareCatalogReleaseVersion(current: string, proposed: string): CatalogVersionOrder {
    if (!parseStrictSemVer(current) || !parseStrictSemVer(proposed)) return "invalid";
    if (current === proposed) return "same";
    return compareVersions(current, proposed) === 1 ? "greater" : "lower";
}

/**
 * The version a Release dialog offers: the manifest's when it was raised above the installed one (also by a release
 * that failed after its push), else the next patch.
 */
export function suggestedReleaseVersion(manifestVersion: string | undefined, installedVersion: string | undefined): string {
    const installed = installedVersion && parseStrictSemVer(installedVersion) ? installedVersion : undefined;
    if (installed && manifestVersion && compareCatalogReleaseVersion(installed, manifestVersion) === "greater") return manifestVersion;
    const parsed = parseStrictSemVer(installed ?? manifestVersion ?? "");
    return parsed ? `${parsed.major}.${parsed.minor}.${BigInt(parsed.patch) + 1n}` : "";
}

/** Insert one descriptor-owned entry while retaining the kind's catalog shape. */
export function insertCatalogEntry(text: string | undefined, id: string, entryPath: string, kind: CatalogKindDescription): string {
    if (!kind.isValidId(id)) throw new TypeError(`Invalid ${kind.kind} catalog id.`);
    const parsed = text === undefined
        ? { schemaVersion: 1 as const, entries: [] as { id: string; path: string }[] }
        : parseCatalogDocument(text, { entriesKey: kind.entriesKey, entryLabel: kind.kind, isValidId: kind.isValidId });
    if (parsed.entries.some((entry) => entry.id === id)) throw { kind: "catalog-entry-conflict", reason: "id-taken", id, path: entryPath } satisfies CatalogEntryConflict;
    if (parsed.entries.some((entry) => entry.path === entryPath)) throw { kind: "catalog-entry-conflict", reason: "path-occupied", id, path: entryPath } satisfies CatalogEntryConflict;
    const entries = [...parsed.entries, { id, path: entryPath }].sort((left, right) => left.id.localeCompare(right.id));
    const output = `${JSON.stringify({ schemaVersion: 1, [kind.entriesKey]: entries }, null, 2)}\n`;
    parseCatalogDocument(output, { entriesKey: kind.entriesKey, entryLabel: kind.kind, isValidId: kind.isValidId });
    return output;
}

export function isCatalogEntryConflict(error: unknown): error is CatalogEntryConflict {
    return !!error && typeof error === "object" && "kind" in error && error.kind === "catalog-entry-conflict"
        && "reason" in error && (error.reason === "id-taken" || error.reason === "path-occupied")
        && "id" in error && typeof error.id === "string" && "path" in error && typeof error.path === "string";
}

export function parseGitHubRepositoryUrl(value: string): { owner: string; repo: string } | undefined {
    let url: URL;
    try { url = new URL(value); } catch { return undefined; }
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com" || url.port || url.username || url.password || url.search || url.hash) return undefined;
    const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.pathname);
    if (!match || match[1] === "." || match[1] === ".." || match[2] === "." || match[2] === "..") return undefined;
    return { owner: match[1], repo: match[2] };
}

export function catalogPullRequestBranch(id: string, commit: string, isValidId: (value: string) => boolean): string {
    if (!isValidId(id) || !isGitObjectId(commit)) throw new TypeError("Invalid pull-request branch input.");
    const branch = `persephone/${id}-${commit.slice(0, 7).toLowerCase()}`;
    if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes("..") || branch.endsWith("/")) throw new TypeError("Invalid pull-request branch.");
    return branch;
}

/** Replace only one top-level JSON string token; the caller owns parsing and validation policy. */
export function replaceCatalogManifestVersion(text: string, version: string, validate: (text: string) => void, messages: CatalogManifestVersionMessages): string {
    const topLevelKeys: { key: string; valueStart: number; valueEnd: number }[] = [];
    let index = 0;
    const skipWhitespace = () => { while (/\s/.test(text[index] ?? "")) index++; };
    const readString = (): string => {
        const start = index++;
        let escaped = false;
        while (index < text.length) {
            const character = text[index++];
            if (escaped) escaped = false;
            else if (character === "\\") escaped = true;
            else if (character === '"') break;
        }
        return JSON.parse(text.slice(start, index)) as string;
    };
    skipWhitespace();
    if (text[index++] !== "{") throw messages.invalidObject();
    skipWhitespace();
    while (text[index] !== "}") {
        if (text[index] !== '"') throw messages.invalidKey();
        const key = readString();
        skipWhitespace();
        if (text[index++] !== ":") throw messages.invalidProperty();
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
        topLevelKeys.push({ key, valueStart, valueEnd });
        skipWhitespace();
        if (text[index] === ",") { index++; skipWhitespace(); continue; }
        if (text[index] !== "}") throw messages.invalidStructure();
    }
    const seenKeys = new Set<string>();
    for (const { key } of topLevelKeys) {
        if (seenKeys.has(key)) throw messages.duplicateKey(key);
        seenKeys.add(key);
    }
    const versions = topLevelKeys.filter(({ key }) => key === "version");
    if (versions.length !== 1 || text[versions[0].valueStart] !== '"' || text[versions[0].valueEnd - 1] !== '"') {
        throw messages.invalidVersion();
    }
    const updated = text.slice(0, versions[0].valueStart) + JSON.stringify(version) + text.slice(versions[0].valueEnd);
    validate(updated);
    return updated;
}
