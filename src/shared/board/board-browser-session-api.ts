import { codedError } from "../coded-error";
import { isUrlWithinSessionHosts } from "../browser-session/session-hosts";
import type { BrowserSessionAttention, BrowserSessionProfile, BrowserSessionState } from "../browser-session/browser-session-types";
import type { BoardBrowserSessionDeclaration } from "./board-browser-sessions";

/** What a board passes to persephone.browserSession.open(id, options). */
export interface BoardBrowserSessionOpenOptions {
    url?: string;          // default https://<first declared host>/ ; must be within the declared hosts
    profile?: string;      // a named profile; never a keyword
    private?: boolean;     // a private session; exclusive with profile / tor
    tor?: boolean;
    visible?: boolean;     // default false
    message?: string;      // window title text while shown (cleaned, at most 120 characters)
}
export interface BoardBrowserSessionState { visible: boolean; url: string; attention?: BrowserSessionAttention }
export interface BoardBrowserSessionOpened { sessionId: string; state: BoardBrowserSessionState }
export type BoardBrowserSessionEventType = "navigate" | "visibility" | "attention" | "close";
export interface BoardBrowserSessionEvent {
    sessionId: string;
    type: BoardBrowserSessionEventType;
    state: BoardBrowserSessionState;
    reason?: string;
}
/** Codes a board can see (Error.code). */
export type BoardBrowserSessionErrorCode =
    | "permission-denied" | "not-declared" | "invalid-argument" | "off-hosts" | "profile-unknown" | "refused"
    | "not-found" | "script-unavailable" | "no-model" | "not-a-method" | "script-error"
    | "result-not-cloneable" | "page-navigated" | "timeout" | "cancelled";

export interface ParsedBoardSessionOpen {
    url: string;
    profile: BrowserSessionProfile;
    visible: boolean;
    message?: string;
}

const MAX_MESSAGE_LENGTH = 120;
const MAX_PROFILE_LENGTH = 200;
const OPEN_OPTION_KEYS: ReadonlySet<string> = new Set(["url", "profile", "private", "tor", "visible", "message"]);
// Same character class as the declaration purpose: controls, bidi marks, exotic spaces, zero-width characters, BOM.
// eslint-disable-next-line no-control-regex -- the message is shown in a window title, so control characters must be stripped
const UNSAFE_MESSAGE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\u00a0\u2000-\u200d\u202f\u205f\u3000\ufeff]/g;

export function toBoardSessionState(state: BrowserSessionState): BoardBrowserSessionState {
    return { visible: state.visible, url: state.url, ...(state.attention ? { attention: { ...state.attention } } : {}) };
}

/** Cleans a window-title message the way a declaration purpose is cleaned. */
export function cleanBoardSessionMessage(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw codedError("invalid-argument", "message must be a string.");
    return value.replace(UNSAFE_MESSAGE_CHARACTERS, " ").replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE_LENGTH);
}

function optionalBoolean(options: Record<string, unknown>, key: string): boolean | undefined {
    const value = options[key];
    if (value === undefined) return undefined;
    if (typeof value !== "boolean") throw codedError("invalid-argument", `${key} must be a boolean.`);
    return value;
}

function isHttpUrl(value: string): boolean {
    try {
        const { protocol } = new URL(value);
        return protocol === "http:" || protocol === "https:";
    } catch { return false; }
}

export function parseBoardSessionOpenOptions(raw: unknown, declaration: BoardBrowserSessionDeclaration): ParsedBoardSessionOpen {
    if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw)
        || (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null))) {
        throw codedError("invalid-argument", "Session options must be a plain object.");
    }
    const options = (raw ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(options)) {
        if (!OPEN_OPTION_KEYS.has(key)) throw codedError("invalid-argument", `Unknown session option "${key}".`);
    }
    let url = `https://${declaration.hosts[0]}/`;
    if (options.url !== undefined) {
        if (typeof options.url !== "string" || !isHttpUrl(options.url)) {
            throw codedError("invalid-argument", "url must be an http(s) URL.");
        }
        url = options.url;
    }
    if (options.profile !== undefined
        && (typeof options.profile !== "string" || !options.profile || options.profile.length > MAX_PROFILE_LENGTH)) {
        throw codedError("invalid-argument", `profile must be a non-empty string of at most ${MAX_PROFILE_LENGTH} characters.`);
    }
    const isPrivate = optionalBoolean(options, "private") === true;
    const isTor = optionalBoolean(options, "tor") === true;
    const visible = optionalBoolean(options, "visible") === true;
    const profileName = options.profile as string | undefined;
    if (Number(profileName !== undefined) + Number(isPrivate) + Number(isTor) > 1) {
        throw codedError("invalid-argument", "Give at most one of profile, private and tor.");
    }
    if (!isUrlWithinSessionHosts(url, declaration.hosts)) {
        throw codedError("off-hosts", "The session URL is outside the declared hosts.");
    }
    const message = cleanBoardSessionMessage(options.message);
    const profile: BrowserSessionProfile = isPrivate ? { kind: "private" }
        : isTor ? { kind: "tor" }
        : { kind: "profile", ...(profileName ? { name: profileName } : {}) };
    return { url, profile, visible, ...(message ? { message } : {}) };
}

export function assertJsonSafeArguments(args: unknown): unknown[] {
    if (!Array.isArray(args)) throw codedError("invalid-argument", "Arguments must be an array.");
    let encoded: string | undefined;
    try { encoded = JSON.stringify(args); } catch { encoded = undefined; }
    let roundTrip: unknown;
    try { roundTrip = encoded === undefined ? undefined : JSON.parse(encoded); } catch { roundTrip = undefined; }
    if (!Array.isArray(roundTrip) || roundTrip.length !== args.length || args.some((item) => item === undefined)) {
        throw codedError("invalid-argument", "Arguments must be JSON-safe values");
    }
    return args;
}
