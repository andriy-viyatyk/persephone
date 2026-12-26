// Shared types + helpers for the Mneme config/monitoring editor.
//
// These mirror the JSON contracts returned by Mneme's control-plane MCP tools
// (`mneme/src/mcp/results.rs`). Field names match the serialized JSON exactly
// (camelCase where Rust applies `#[serde(rename)]`, otherwise as-is).

import { t } from "../../../shared/i18n/t";

/** State of a root. A sidecar that sends none has every root ready. `noIndex` serves the file tools, not search. */
export type WikiRootState = "ready" | "opening" | "noIndex" | "unavailable";

/** Per-root entry of `status`. Note: `model` here is the model *name*
 *  (a plain string), not the model object — that lives at the top level. */
export interface WikiRootStatus {
    name: string;
    folder: string;
    docCount: number;
    model: string;
    precision: string;
    schemaVer: number;
    indexPath: string;
    indexBytes: number;
    reindex?: WikiReindexProgress;
    state?: WikiRootState;
    /** Why the root is not ready. */
    error?: string;
}

/** Per-root entry of `list_roots`. */
export interface WikiRootInfo {
    name: string;
    folder: string;
    state?: WikiRootState;
    error?: string;
}

export interface WikiReindexProgress {
    phase: "idle" | "scanning" | "embedding" | "done" | "cancelled" | "error" | string;
    processed: number;
    total: number;
    /** Count of problems of the pass. */
    errors?: number;
    /** The last problem of the pass, in the service's English. */
    error?: string;
}

export interface WikiModelFile {
    filename: string;
    present: boolean;
    verified: boolean;
    bytes: number;
}

/** Live model-download progress, present while a background
 *  `model_update` is in flight or errored. Mirrors Rust `ModelDownloadStatus`. */
export interface WikiModelDownload {
    phase: "idle" | "downloading" | "verifying" | "done" | "error" | string;
    bytesDone: number;
    bytesTotal: number;
    /** Why the download failed. */
    error?: string;
}

export interface WikiModelStatus {
    name: string;
    precision: string;
    version: number;
    dir: string;
    complete: boolean;
    files: WikiModelFile[];
    download?: WikiModelDownload;
    /** State of the embedding engine. A downloaded model is `idle` until it is first used. */
    engine?: "missing" | "idle" | "loading" | "loaded" | "failed";
    /** Why the engine failed. */
    engineError?: string;
}

/** Result of `stat`. `size` is for files only; `mtime` is RFC 3339, compared as a string. */
export interface MnemeStat {
    exists: boolean;
    isDir: boolean;
    size?: number;
    mtime?: string;
}

/** Result of `status` — the primary monitoring source. */
export interface WikiStatus {
    roots: WikiRootStatus[];
    model?: WikiModelStatus;
}

/** Result of `root_config`. */
export interface WikiRootConfig {
    name: string;
    folder: string;
    include: string[];
    ignore: string[];
}

/** Per-root stats from `reindex`. */
export interface WikiReindexRootStat {
    name: string;
    scanned: number;
    indexed: number;
    refreshed: number;
    skipped: number;
    vectorized: number;
    deleted: number;
    errors: number;
}

export interface WikiReindexResult {
    roots: WikiReindexRootStat[];
}

/** A discovered on-disk index DB under `{folder}/.mneme/`. */
export interface StaleIndexEntry {
    /** `{model}-{precision}` — the `modelId` arg for `index_delete`. */
    modelId: string;
    /** schema version `N` from `index-v{N}.db`. */
    schemaVer: number;
    bytes: number;
    path: string;
    /** True when this is the root's currently-active index DB. */
    active: boolean;
}

/** One ranked `search` result. `uri` is a scheme-less `{root}/{path}`. */
export interface WikiSearchHit {
    uri: string;
    title: string;
    tags: string[];
    snippet: string;
    score: number;
}

/** `search` structured result. `note` is set when vector/hybrid degraded to text. */
export interface WikiSearchResult {
    results: WikiSearchHit[];
    note?: string;
}

/** One `tree` entry (flat depth-first node). */
export interface MnemeTreeEntry {
    uri: string;
    name: string;
    isDir: boolean;
    depth: number;
}

/** `modelReady` is the green/yellow signal: the model is complete and its engine has not failed.
 *  An `idle` or `loading` engine counts as ready. */
export function isModelReady(status: WikiStatus | null): boolean {
    const model = status?.model;
    return !!model && model.complete === true && model.engine !== "failed";
}

/** No complete model on disk: there is something to download. */
export function isModelMissing(status: WikiStatus | null): boolean {
    return !status?.model?.complete;
}

export function mnemeRootState(root: { state?: WikiRootState }): WikiRootState {
    return root.state ?? "ready";
}

/** `noIndex` still serves the files; `opening` and `unavailable` cannot list or change them. */
export function mnemeRootServesFiles(state: WikiRootState): boolean {
    return state === "ready" || state === "noIndex";
}

/** What to tell the user about a root that is not ready; "" for a ready one. */
export function mnemeRootStateText(state: WikiRootState, error = ""): string {
    if (state === "opening") return t("mneme.rootOpening");
    if (state === "noIndex") return t("mneme.rootNoIndex", { error });
    if (state === "unavailable") return t("mneme.rootUnavailable", { error });
    return "";
}

/** True while a root's background reindex pass is active —
 *  `scanning`/`embedding`, as opposed to `idle`/`done`/`cancelled`/`error`. */
export function isReindexActive(p?: WikiReindexProgress): boolean {
    return !!p && (p.phase === "scanning" || p.phase === "embedding");
}

/** True while a background model download is active. */
export function isDownloadActive(d?: WikiModelDownload): boolean {
    return !!d && (d.phase === "downloading" || d.phase === "verifying");
}

/** Whether any background job (a root being opened, reindex of any root, model download or load) is
 *  running — drives the editor's status-poll loop. */
export function isStatusBusy(status: WikiStatus | null): boolean {
    if (!status) return false;
    return (
        status.roots.some((r) => r.state === "opening" || isReindexActive(r.reindex)) ||
        isDownloadActive(status.model?.download) ||
        status.model?.engine === "loading"
    );
}
