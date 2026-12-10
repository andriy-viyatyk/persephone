/**
 * What `releaseFromTestRun()` undoes on a browser page, and the hidden `testRunStatus` read. Shared because the renderer
 * produces them and the web-app test runner (`src/test-host/`) consumes them. The result carries counts, internal tab
 * ids and fixed error texts only: never script sources, route patterns, URLs or clipboard text.
 */
export type BrowserTestRunReleaseItem = "init-script" | "route" | "clock" | "clipboard" | "input";

export interface BrowserTestRunRelease {
    version: 1;
    wasActive: boolean;
    removed: { initScripts: number; routes: number; clock: number; clipboard: number };
    alreadyGone: { initScripts: number; routes: number };
    errors: Array<{ item: BrowserTestRunReleaseItem; tabId?: string; message: string }>;
}

export interface BrowserTestRunStatus {
    version: 1;
    active: boolean;
    recorded: { initScripts: number; routes: number; features: number };
}

const RELEASE_ITEMS: readonly string[] = ["init-script", "route", "clock", "clipboard", "input"];

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasCounts(value: unknown, keys: readonly string[]): boolean {
    return isRecord(value) && keys.every((key) => typeof value[key] === "number" && Number.isFinite(value[key]));
}

export function isBrowserTestRunRelease(value: unknown): value is BrowserTestRunRelease {
    if (!isRecord(value) || value.version !== 1 || typeof value.wasActive !== "boolean") return false;
    if (!hasCounts(value.removed, ["initScripts", "routes", "clock", "clipboard"])) return false;
    if (!hasCounts(value.alreadyGone, ["initScripts", "routes"])) return false;
    if (!Array.isArray(value.errors)) return false;
    return value.errors.every((entry) => isRecord(entry)
        && typeof entry.item === "string" && RELEASE_ITEMS.includes(entry.item)
        && typeof entry.message === "string"
        && (entry.tabId === undefined || typeof entry.tabId === "string"));
}
