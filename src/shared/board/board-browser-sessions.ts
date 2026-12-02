import { normalizeBoardRelativePath } from "../guides/mounted-source";
import { isExactSiteExtensionHost } from "../site-extension-validation";

export const MAX_BROWSER_SESSIONS = 8;
export const MAX_BROWSER_SESSION_HOSTS = 8;
export const MAX_BROWSER_SESSION_PURPOSE_LENGTH = 200;

const SESSION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
// C0/C1 controls, bidi marks/overrides/isolates, Arabic letter mark, line/paragraph separators, exotic spaces, zero-width characters, BOM.
// eslint-disable-next-line no-control-regex -- the purpose is shown in a dialog, so control characters must be stripped
const UNSAFE_PURPOSE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\u00a0\u2000-\u200d\u202f\u205f\u3000\ufeff]/g;

/** Raw `permissions.browserSessions[id]` as an author writes it. */
export interface RawBoardBrowserSession { hosts: string[]; script: string; purpose: string }

/** One declared, normalized browser session. `hosts` is sorted, lower-case and exact. */
export interface BoardBrowserSessionDeclaration {
    id: string;
    hosts: string[];
    script: string;     // board-relative, "/" separators, ends with .js
    purpose: string;
}

export type BoardBrowserSessionIssueReporter = (name: string, reason: string) => void;

export type BrowserSessionChange = "added" | "removed" | "narrowed" | "widened";

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

// Matching rule at run time (both http: and https:, default ports only): shared/browser-session/session-hosts.ts.
function normalizeSession(id: string, entry: unknown): BoardBrowserSessionDeclaration | string {
    if (!isPlainObject(entry)) return "must be an object with hosts, script and purpose";
    const { hosts, script, purpose } = entry;
    if (!Array.isArray(hosts) || !hosts.length || hosts.length > MAX_BROWSER_SESSION_HOSTS) {
        return `hosts must be an array of 1 to ${MAX_BROWSER_SESSION_HOSTS} host names`;
    }
    const normalizedHosts: string[] = [];
    for (const host of hosts) {
        const candidate = typeof host === "string" ? host.trim().toLowerCase() : "";
        if (!isExactSiteExtensionHost(candidate)) return "hosts must be exact lower-case host names (no scheme, port, path or wildcard)";
        if (!normalizedHosts.includes(candidate)) normalizedHosts.push(candidate);
    }
    normalizedHosts.sort();
    const normalizedScript = normalizeBoardRelativePath(script);
    if (!normalizedScript || !/\.js$/i.test(normalizedScript)) return "script must be a board-relative path to a .js file";
    const cleanPurpose = typeof purpose === "string" ? purpose.replace(UNSAFE_PURPOSE_CHARACTERS, " ").replace(/\s+/g, " ").trim() : "";
    if (!cleanPurpose || cleanPurpose.length > MAX_BROWSER_SESSION_PURPOSE_LENGTH) {
        return `purpose must be a non-empty string of at most ${MAX_BROWSER_SESSION_PURPOSE_LENGTH} characters`;
    }
    return { id, hosts: normalizedHosts, script: normalizedScript, purpose: cleanPurpose };
}

/** Raw `permissions.browserSessions` (an object keyed by session id) to a list sorted by id. Never throws. */
export function normalizeBrowserSessions(raw: unknown, report?: BoardBrowserSessionIssueReporter): BoardBrowserSessionDeclaration[] {
    if (raw === undefined) return [];
    if (!isPlainObject(raw)) {
        report?.("browserSessions", "must be an object keyed by session id");
        return [];
    }
    const sessions: BoardBrowserSessionDeclaration[] = [];
    for (const [id, entry] of Object.entries(raw)) {
        if (!SESSION_ID_PATTERN.test(id)) {
            report?.(`browserSessions.${id}`, "session id must be lower-case letters, digits and hyphens, starting with a letter or digit, at most 40 characters");
            continue;
        }
        const result = normalizeSession(id, entry);
        if (typeof result === "string") report?.(`browserSessions.${id}`, result);
        else sessions.push(result);
    }
    sessions.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    if (sessions.length > MAX_BROWSER_SESSIONS) {
        report?.("browserSessions", `at most ${MAX_BROWSER_SESSIONS} sessions are allowed; the rest were ignored`);
        sessions.length = MAX_BROWSER_SESSIONS;
    }
    return sessions;
}

/** Re-validate a persisted list (trustedBoards.json). Same rules; invalid entries are dropped silently. */
export function restoreBrowserSessions(stored: unknown): BoardBrowserSessionDeclaration[] {
    if (!Array.isArray(stored)) return [];
    const keyed: Record<string, unknown> = {};
    for (const entry of stored) {
        if (!isPlainObject(entry) || typeof entry.id !== "string") continue;
        keyed[entry.id] = { hosts: entry.hosts, script: entry.script, purpose: entry.purpose };
    }
    return normalizeBrowserSessions(keyed);
}

function sameSession(left: BoardBrowserSessionDeclaration, right: BoardBrowserSessionDeclaration): boolean {
    return JSON.stringify([left.hosts, left.script, left.purpose]) === JSON.stringify([right.hosts, right.script, right.purpose]);
}

/** How a proposed session list differs from a granted one, per id. Identical sessions yield no entry. */
export function browserSessionChanges(
    granted: readonly BoardBrowserSessionDeclaration[],
    proposed: readonly BoardBrowserSessionDeclaration[],
): { id: string; change: BrowserSessionChange }[] {
    const changes: { id: string; change: BrowserSessionChange }[] = [];
    for (const old of granted) {
        const next = proposed.find((session) => session.id === old.id);
        if (!next) changes.push({ id: old.id, change: "removed" });
        else if (!sameSession(old, next)) {
            const narrowed = old.script === next.script && old.purpose === next.purpose
                && next.hosts.every((host) => old.hosts.includes(host));
            changes.push({ id: old.id, change: narrowed ? "narrowed" : "widened" });
        }
    }
    for (const next of proposed) {
        if (!granted.some((session) => session.id === next.id)) changes.push({ id: next.id, change: "added" });
    }
    return changes;
}

/** Rows for BoardGrant.compare(): kept, removed, added (a narrowed/widened session shows as removed old + added new). */
export function compareBrowserSessions(
    granted: readonly BoardBrowserSessionDeclaration[],
    proposed: readonly BoardBrowserSessionDeclaration[],
): { session: BoardBrowserSessionDeclaration; mark: "kept" | "added" | "removed" }[] {
    const rows: { session: BoardBrowserSessionDeclaration; mark: "kept" | "added" | "removed" }[] = [];
    for (const old of granted) {
        const next = proposed.find((session) => session.id === old.id);
        if (next && sameSession(old, next)) rows.push({ session: old, mark: "kept" });
        else {
            rows.push({ session: old, mark: "removed" });
            if (next) rows.push({ session: next, mark: "added" });
        }
    }
    for (const next of proposed) {
        if (!granted.some((session) => session.id === next.id)) rows.push({ session: next, mark: "added" });
    }
    return rows;
}
