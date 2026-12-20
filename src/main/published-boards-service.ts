import { net } from "electron";
import { electronStore } from "./e-store";
import { openWindows } from "./open-windows";
import { getPublishedBoardsCatalogBase } from "./test-mode/published-boards-catalog";
import { isBoardEditorKind } from "../shared/board/board-manifest-schema";
import { isSafeBoardId } from "../shared/board/board-data-id";
import { normalizeVersionRequirement } from "../shared/version-utils";
import {
    PublishedBoardInfo,
    PublishedBoardsCatalog,
    PublishedBoardsResult,
    PublishedBoardVersion,
    PublishedBoardVersions,
} from "../ipc/api-param-types";

/**
 * Published Boards catalog service. Mirrors `version-service.ts`:
 * `net.fetch` the raw `boards-manifest.json`, gate on a 24h `electronStore` timestamp
 * (`force` bypasses), cache the last-good catalog so the UI works offline, and broadcast
 * `ePublishedBoardsUpdated` when the content changes. No download / install here — the
 * install engine is +.
 */

const CATALOG_SCHEMA_VERSION = 1;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

const STORE_KEYS = {
    lastCheckTime: "published-boards-lastTime",
    catalog: "published-boards-catalog", // cached last-good PublishedBoardsCatalog
};

/** Dev-only source override: PERSEPHONE_BOARDS_BRANCH switches the raw base off `main`
 *  (e.g. `develop`) so the whole flow is testable before anything ships to `main`. */
function boardsRepoRawBase(): string {
    const branch = process.env.PERSEPHONE_BOARDS_BRANCH?.trim() || "main";
    return `https://raw.githubusercontent.com/andriy-viyatyk/persephone-boards/${branch}`;
}

function catalogBaseUrl(): string | undefined {
    const selection = getPublishedBoardsCatalogBase();
    if (selection.mode === "test") return selection.url;
    return boardsRepoRawBase();
}

function manifestUrl(): string | undefined {
    const base = catalogBaseUrl();
    return base ? `${base}/boards-manifest.json` : undefined;
}

/** Per-board version history lives in `boards/<id>/versions-manifest.json`, fetched on demand. */
function versionsUrl(id: string): string | undefined {
    const base = catalogBaseUrl();
    return base ? `${base}/boards/${encodeURIComponent(id)}/versions-manifest.json` : undefined;
}

/**
 * A board `id` becomes a folder name (`<userData>/data/boards/<id>`) and is interpolated into
 * install/staging paths, so it must never carry a path separator or `..`. Require it to start and
 * end with an alphanumeric, allowing `.`/`-`/`_` only in between — this rejects `.`, `..`, leading
 * dots, and any `/`/`\`, closing the catalog-driven path-traversal vector at the point of trust
 * (a malformed/hostile catalog entry is simply dropped, so it never reaches the install engine).
 */
/**
 * A catalog-declared asset name (currently only `screenshot`) is interpolated into a raw
 * URL under the board's own folder, so it must be a bare file name. The same charset rule
 * as `isSafeBoardId` rejects `/`, `\`, `..`, a leading dot, and anything carrying a scheme
 * — a hostile catalog entry cannot aim the app at an arbitrary host or escape the folder.
 */
function isSafeAssetName(name: string): boolean {
    return isSafeBoardId(name);
}

/** Raw URL of a board's screenshot, or undefined when it declares none. */
function screenshotUrl(id: string, screenshot: string | undefined): string | undefined {
    if (!screenshot) return undefined;
    const base = catalogBaseUrl();
    return base ? `${base}/boards/${encodeURIComponent(id)}/${encodeURIComponent(screenshot)}` : undefined;
}

function validateLocalizedText(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const text = value.trim();
    if (!text || /\{[\w.-]+\}/.test(text)) return undefined;
    return text;
}

function validateLocalized(value: unknown): PublishedBoardInfo["localized"] {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const localized: NonNullable<PublishedBoardInfo["localized"]> = {};
    for (const [code, rawText] of Object.entries(value)) {
        if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(code)) continue;
        if (!rawText || typeof rawText !== "object" || Array.isArray(rawText)) continue;
        const fields = rawText as Record<string, unknown>;
        const name = validateLocalizedText(fields.name);
        const description = validateLocalizedText(fields.description);
        if (name || description) localized[code] = { name, description };
    }
    return Object.keys(localized).length > 0 ? localized : undefined;
}

/**
 * Add the derived `screenshotUrl` to every entry. Applied when a catalog LEAVES the service
 * — never before it is cached — so the stored copy holds only what the manifest said and the
 * branch override stays live.
 */
function withScreenshotUrls(catalog: PublishedBoardsCatalog | null): PublishedBoardsCatalog | null {
    if (!catalog) return null;
    return {
        ...catalog,
        boards: catalog.boards.map((b) => ({
            ...b,
            screenshotUrl: screenshotUrl(b.id, b.screenshot),
        })),
    };
}

function validateBoard(entry: unknown): PublishedBoardInfo | null {
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    const archive = e.archive as Record<string, unknown> | undefined;
    if (
        typeof e.id !== "string" || !isSafeBoardId(e.id) ||
        typeof e.version !== "string" || !e.version ||
        typeof e.name !== "string" || !e.name ||
        !archive ||
        typeof archive.url !== "string" ||
        typeof archive.sha256 !== "string" ||
        typeof archive.size !== "number"
    ) {
        return null;
    }
    const editorKind = isBoardEditorKind(e.editorKind) ? e.editorKind : undefined;
    return {
        id: e.id,
        version: e.version,
        name: e.name,
        description: typeof e.description === "string" ? e.description : undefined,
        localized: validateLocalized(e.localized),
        fileMasks: Array.isArray(e.fileMasks)
            ? e.fileMasks.filter((m): m is string => typeof m === "string")
            : undefined,
        folderMasks: Array.isArray(e.folderMasks)
            ? e.folderMasks.filter((m): m is string => typeof m === "string")
            : undefined,
        folderEditorMasks: Array.isArray(e.folderEditorMasks)
            ? e.folderEditorMasks.filter((m): m is string => typeof m === "string")
            : undefined,
        folderEditorPriority:
            typeof e.folderEditorPriority === "number" && Number.isFinite(e.folderEditorPriority)
                ? e.folderEditorPriority
                : undefined,
        editorName: typeof e.editorName === "string" ? e.editorName : undefined,
        editorKind,
        standalone: typeof e.standalone === "boolean" ? e.standalone : undefined,
        minAppVersion: typeof e.minAppVersion === "string" ? e.minAppVersion : undefined,
        retiredInAppVersion: normalizeVersionRequirement(e.retiredInAppVersion),
        screenshot:
            typeof e.screenshot === "string" && isSafeAssetName(e.screenshot)
                ? e.screenshot
                : undefined,
        archive: {
            url: archive.url,
            size: archive.size,
            sha256: archive.sha256,
        },
    };
}

function validateVersion(entry: unknown): PublishedBoardVersion | null {
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    const archive = e.archive as Record<string, unknown> | undefined;
    if (
        typeof e.version !== "string" || !e.version ||
        !archive ||
        typeof archive.url !== "string" ||
        typeof archive.sha256 !== "string" ||
        typeof archive.size !== "number"
    ) {
        return null;
    }
    return {
        version: e.version,
        date: typeof e.date === "string" ? e.date : undefined,
        notes: typeof e.notes === "string" ? e.notes : undefined,
        minAppVersion: typeof e.minAppVersion === "string" ? e.minAppVersion : undefined,
        retiredInAppVersion: normalizeVersionRequirement(e.retiredInAppVersion),
        archive: {
            url: archive.url,
            size: archive.size,
            sha256: archive.sha256,
        },
    };
}

function validateVersions(data: unknown): PublishedBoardVersions | null {
    if (!data || typeof data !== "object") return null;
    const raw = data as { schemaVersion?: unknown; id?: unknown; versions?: unknown };
    if (raw.schemaVersion !== CATALOG_SCHEMA_VERSION) return null;
    if (typeof raw.id !== "string" || !isSafeBoardId(raw.id)) return null;
    if (!Array.isArray(raw.versions)) return null;
    const versions = raw.versions
        .map(validateVersion)
        .filter((v): v is PublishedBoardVersion => v !== null);
    return { schemaVersion: CATALOG_SCHEMA_VERSION, id: raw.id, versions };
}

function validateCatalog(data: unknown): PublishedBoardsCatalog | null {
    if (!data || typeof data !== "object") return null;
    const raw = data as { schemaVersion?: unknown; boards?: unknown };
    if (raw.schemaVersion !== CATALOG_SCHEMA_VERSION) return null;
    if (!Array.isArray(raw.boards)) return null;
    const boards = raw.boards
        .map(validateBoard)
        .filter((b): b is PublishedBoardInfo => b !== null);
    return { schemaVersion: CATALOG_SCHEMA_VERSION, boards };
}

function getCachedCatalog(): PublishedBoardsCatalog | null {
    return electronStore.get<PublishedBoardsCatalog>(STORE_KEYS.catalog) ?? null;
}

/** Structural equality via JSON — the payload is tiny (a handful of boards). */
function catalogsEqual(
    a: PublishedBoardsCatalog | null,
    b: PublishedBoardsCatalog | null,
): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

async function fetchCatalog(): Promise<PublishedBoardsCatalog | null> {
    const url = manifestUrl();
    if (!url) return null;
    try {
        const response = await net.fetch(url, {
            headers: { "User-Agent": "persephone" },
        });
        if (!response.ok) return null;
        const data = await response.json();
        return validateCatalog(data);
    } catch {
        return null;
    }
}

export async function getPublishedBoards(force = false): Promise<PublishedBoardsResult> {
    const cached = getCachedCatalog();
    const lastCheckTime = electronStore.get<number>(STORE_KEYS.lastCheckTime, 0) ?? 0;

    if (!force) {
        const now = Date.now();
        if (now - lastCheckTime < CHECK_INTERVAL_MS) {
            return {
                catalog: withScreenshotUrls(cached),
                fetchedAt: lastCheckTime,
                fromCache: true,
            };
        }
    }

    const fetched = await fetchCatalog();
    if (!fetched) {
        // Silent failure: keep serving the cached catalog (offline-friendly).
        return {
            catalog: withScreenshotUrls(cached),
            fetchedAt: lastCheckTime,
            fromCache: true,
            error: "fetch-failed",
        };
    }

    const now = Date.now();
    electronStore.set(STORE_KEYS.lastCheckTime, now);

    // Compare and store the RAW catalog (no derived URL), so a branch switch does not read
    // as a content change and the cache never pins a stale base URL.
    if (!catalogsEqual(cached, fetched)) {
        electronStore.set(STORE_KEYS.catalog, fetched);
        openWindows.send("ePublishedBoardsUpdated", withScreenshotUrls(fetched));
    }

    return { catalog: withScreenshotUrls(fetched), fetchedAt: now, fromCache: false };
}

/** On-demand fetch of a board's full version history. No cache gate — the file is tiny and only
 *  requested when the Board Info properties screen opens. Silent null on network/parse failure
 *  (the view offers a Retry). */
export async function getBoardVersions(id: string): Promise<PublishedBoardVersions | null> {
    const url = versionsUrl(id);
    if (!url) return null;
    try {
        const response = await net.fetch(url, {
            headers: { "User-Agent": "persephone" },
        });
        if (!response.ok) return null;
        return validateVersions(await response.json());
    } catch {
        return null;
    }
}

export const publishedBoardsService = { getPublishedBoards, getBoardVersions };
