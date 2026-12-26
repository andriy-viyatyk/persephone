import { formatPath, parsePath, type IAiMember, type PathSegment } from "ai-vision";

import {
    AUTOMATION_BRIDGE_ALLOWANCE_MS, AUTOMATION_TIMEOUTS, AUTOMATION_WAIT_MAX_MS, DEFAULT_BRIDGE_TIMEOUT_MS, MAX_CALL_BRIDGE_MS,
} from "./automation-timeouts";

export type CallPolicyHost = "browser" | "board" | "screen";

export interface ICallWaitField { readonly name: "timeout" | "time"; readonly unit: "ms" | "s" }

/** How a member's requested wait is read from its call arguments. */
export interface ICallWaitPolicy {
    /** Index of the argument that carries the wait. */
    readonly argIndex: number;
    /** `"value"`: the argument is the wait in ms. Otherwise the argument is an options object and the first
     *  finite number among these fields (in order) is the wait. */
    readonly read: "value" | readonly ICallWaitField[];
    /** The renderer's own default when no wait is given. */
    readonly defaultMs: number;
    /** The renderer's own clamp, when it is below `AUTOMATION_WAIT_MAX_MS`. Omit for the shared ceiling. */
    readonly maxMs?: number;
}

/** `editor` members that carry sign-in or clipboard material; each kind has a rule in SENSITIVE_KIND_RULES. */
export type SensitiveMemberKind =
    | "storage-state" | "storage-set" | "init-script" | "apply-storage-state"
    | "clipboard-read" | "clipboard-write" | "clipboard-reset";

/** One rule per kind; the request log and the test runner both read it. */
export interface ISensitiveKindRule {
    /** Fixed text for `params.args` in the request log; absent means the count summary. */
    readonly argumentsText?: string;
    /** Fixed text for a value (request log `params.value`; runner step arguments and results). */
    readonly valueText?: string;
    /** The result of the call carries no secret, so it is logged as is (storage.set acknowledges with void). */
    readonly resultIsPublic?: boolean;
    /** Runner: message that replaces the failure text (no redactor can know what a clipboard error echoes). */
    readonly failureText?: string;
}

export const SENSITIVE_KIND_RULES: Readonly<Record<SensitiveMemberKind, ISensitiveKindRule>> = {
    "storage-state": {},
    "init-script": {},
    "apply-storage-state": {},
    "storage-set": {
        argumentsText: "[sensitive storage arguments omitted]",
        valueText: "[sensitive storage value omitted]",
        resultIsPublic: true,
    },
    "clipboard-read": { failureText: "Sensitive browser clipboard operation failed." },
    "clipboard-write": {
        argumentsText: "[sensitive clipboard arguments omitted]",
        valueText: "[sensitive clipboard value omitted]",
        failureText: "Sensitive browser clipboard operation failed.",
    },
    "clipboard-reset": { failureText: "Sensitive browser clipboard operation failed." },
};

/** Request-log error text for any failed call of a sensitive member. */
export const SENSITIVE_REQUEST_FAILURE = "[sensitive operation failed]";

/** Bounds of the sensitive-value walk: children visited per level and nesting depth. */
export const SENSITIVE_SUMMARY_LIMITS = { maxItemsPerLevel: 100_000, maxDepth: 20 } as const;

/** A Persephone-local descriptor row; the `ai-vision` package type is unchanged. */
export interface IPersephoneAiMember extends IAiMember {
    readonly wait?: ICallWaitPolicy;
    readonly sensitive?: SensitiveMemberKind;
}

export interface IMemberCallPolicy {
    /** Hosts whose descriptors carry this member row (read by the describe check, US-2328). */
    readonly hosts: readonly CallPolicyHost[];
    readonly wait?: ICallWaitPolicy;
    readonly sensitive?: SensitiveMemberKind;
}

const waitFields: readonly ICallWaitField[] = [{ name: "timeout", unit: "ms" }];
const navWait = (kind: "navigation" | "wait" | "response" | "download", argIndex: number): ICallWaitPolicy =>
    ({ argIndex, read: waitFields, defaultMs: AUTOMATION_TIMEOUTS[kind].defaultMs });
const NAV_WAIT = navWait("navigation", 1);
const NAV_WAIT_FIRST = navWait("navigation", 0);          // back, forward, reload, waitForNavigation
const SELECTOR_WAIT = navWait("wait", 1);                 // waitForSelector
const RESPONSE_WAIT = navWait("response", 1);             // waitForResponse
const DOWNLOAD_WAIT = navWait("download", 0);             // waitForDownload
const SLEEP: ICallWaitPolicy = { argIndex: 0, read: "value", defaultMs: 0 };

/**
 * Forwarded-call facts per member, keyed by the member path under its host (`waitFor`). Aliases share the
 * target's policy object, so they cannot diverge.
 *
 * Members bounded by the short renderer ceiling (`AUTOMATION_SHORT_WAIT_MAX_MS`, 28 s: `waitForFunction`, the
 * locator actions' `timeout`) are not listed because the 30 s default bridge deadline covers them; raising either
 * ceiling past `DEFAULT_BRIDGE_TIMEOUT_MS` means adding it here.
 */
export const CALL_MEMBER_POLICY: Readonly<Record<string, IMemberCallPolicy>> = {
    waitFor:           { hosts: ["browser", "board", "screen"], wait: { argIndex: 0, read: [{ name: "time", unit: "s" }, { name: "timeout", unit: "ms" }], defaultMs: AUTOMATION_TIMEOUTS.wait.defaultMs } },
    waitForSelector:   { hosts: ["browser"], wait: SELECTOR_WAIT },
    waitForURL:        { hosts: ["browser"], wait: NAV_WAIT },
    waitForResponse:   { hosts: ["browser", "board", "screen"], wait: RESPONSE_WAIT },
    navigateAndWait:   { hosts: ["browser"], wait: NAV_WAIT },
    goto:              { hosts: ["browser"], wait: NAV_WAIT },          // alias of navigateAndWait
    waitForNavigation: { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    back:              { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    goBack:            { hosts: ["browser"], wait: NAV_WAIT_FIRST },    // alias of back
    forward:           { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    goForward:         { hosts: ["browser"], wait: NAV_WAIT_FIRST },    // alias of forward
    reload:            { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    waitForDownload:   { hosts: ["browser"], wait: DOWNLOAD_WAIT },
    wait:              { hosts: ["browser"], wait: SLEEP },
    waitForTimeout:    { hosts: ["browser"], wait: SLEEP },             // alias of wait
    // Sensitive members: sign-in or clipboard material (kinds and their summaries: SENSITIVE_KIND_RULES).
    storageState:                { hosts: ["browser"], sensitive: "storage-state" },
    applyStorageStateForTestRun: { hosts: ["browser"], sensitive: "apply-storage-state" },
    addInitScript:               { hosts: ["browser"], sensitive: "init-script" },
    "storage.set":               { hosts: ["browser"], sensitive: "storage-set" },
    "clipboard.readText":        { hosts: ["browser"], sensitive: "clipboard-read" },
    "clipboard.writeText":       { hosts: ["browser"], sensitive: "clipboard-write" },
    clearClipboardForTestRun:    { hosts: ["browser"], sensitive: "clipboard-reset" },
};

/** The wait policy of a table member; throws at module load if a descriptor names a member the table lacks. */
export function callWaitPolicy(memberPath: string): ICallWaitPolicy {
    const wait = CALL_MEMBER_POLICY[memberPath]?.wait;
    if (!wait) throw new Error(`ai-vision-call-policy: no wait policy for member "${memberPath}".`);
    return wait;
}

/** The sensitive kind of a table member; throws at module load if a descriptor names a member without one. */
export function callSensitivePolicy(memberPath: string): SensitiveMemberKind {
    const sensitive = CALL_MEMBER_POLICY[memberPath]?.sensitive;
    if (!sensitive) throw new Error(`ai-vision-call-policy: no sensitive policy for member "${memberPath}".`);
    return sensitive;
}

/** Drops BOTH policy fields (`wait` and `sensitive`) so `$describe` output stays what agents see today. */
export function toAgentMember<T extends IPersephoneAiMember>(member: T): IAiMember {
    if (!("wait" in member) && !("sensitive" in member)) return member;
    const { wait: _wait, sensitive: _sensitive, ...agentMember } = member;
    return agentMember;
}

export interface ICallPathPolicy {
    /** The member answers "pending" itself; the generic dialog and time race is skipped. */
    readonly ownsPendingState?: boolean;
    /** Fixed bridge window for a member that blocks until the user or an event answers. */
    readonly bridgeTimeoutMs?: number;
}

const BLOCKING_CALL_BRIDGE_MS = 125_000;

/** Keyed by the member path from the renderer root; also covers what is read from the result (`x().field`). */
export const CALL_PATH_POLICY: Readonly<Record<string, ICallPathPolicy>> = {
    "script.execute": { ownsPendingState: true },
    "script.result":  { ownsPendingState: true },
    "events.wait":    { bridgeTimeoutMs: BLOCKING_CALL_BRIDGE_MS },
    "ui.guide.step":  { bridgeTimeoutMs: BLOCKING_CALL_BRIDGE_MS },
    "ui.guide.end":   { bridgeTimeoutMs: BLOCKING_CALL_BRIDGE_MS },
};

function pathPolicyOf(segments: readonly PathSegment[]): ICallPathPolicy | undefined {
    return Object.entries(CALL_PATH_POLICY).find(([key]) =>
        key.split(".").every((part, index) => segmentName(segments[index]) === part))?.[1];
}

export interface IClassifiedCall {
    /** Set only when the renderer call may outlive the 30 s default; never shorter than the default. */
    readonly bridgeTimeoutMs?: number;
    readonly needsStartupRestore: boolean;
    readonly sensitive?: SensitiveMemberKind;
    /** The member answers "pending" itself; see `ICallPathPolicy`. */
    readonly ownsPendingState?: boolean;
}

export interface ICallTarget {
    readonly segments: readonly PathSegment[];
    /** Name of the first segment after `windows[i]` / `app` are stripped. */
    readonly rootName?: string;
    /** Segments after the host anchor (`window.screen` or the first `editor` under a page root). */
    readonly afterHost?: readonly PathSegment[];
}

/** Parses a forwarded path and strips `windows[i]` and `app`; undefined when it does not parse. */
function parseCallSegments(path: string): PathSegment[] | undefined {
    let segments: PathSegment[];
    try { segments = parsePath(path); }
    catch { return undefined; }
    if (segments[0]?.type === "member" && segments[0].name === "windows" && segments[1]?.type === "index") {
        segments = segments.slice(2);
    }
    if (segments[0]?.type === "member" && segments[0].name === "app") segments = segments.slice(1);
    return segments;
}

/** Parses a forwarded path once: names the root and locates the host anchor. */
export function parseCallTarget(path: string): ICallTarget | undefined {
    const segments = parseCallSegments(path);
    if (!segments) return undefined;
    const first = segments[0];
    const rootName = first && (first.type === "member" || first.type === "call") ? first.name : undefined;
    let afterHost: PathSegment[] | undefined;
    if (rootName === "window") {
        const second = segments[1];
        if (second && (second.type === "member" || second.type === "call") && second.name === "screen") {
            afterHost = segments.slice(2);
        }
    } else if (rootName === "page" || rootName === "pages") {
        const editorIndex = segments.findIndex((segment, index) =>
            index >= 1 && (segment.type === "member" || segment.type === "call") && segment.name === "editor");
        if (editorIndex >= 0) afterHost = segments.slice(editorIndex + 1);
    }
    return { segments, rootName, afterHost };
}

function finiteNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function requestedWaitMs(policy: ICallWaitPolicy, args: readonly unknown[]): number {
    const argument = args[policy.argIndex];
    let requestedMs = policy.defaultMs;
    if (policy.read === "value") {
        requestedMs = finiteNumber(argument) ?? policy.defaultMs;
    } else if (argument && typeof argument === "object" && !Array.isArray(argument)) {
        const options = argument as Record<string, unknown>;
        for (const field of policy.read) {
            const value = finiteNumber(options[field.name]);
            if (value !== undefined) {
                requestedMs = field.unit === "s" ? value * 1000 : value;
                break;
            }
        }
    }
    return Math.min(Math.max(requestedMs, 0), policy.maxMs ?? AUTOMATION_WAIT_MAX_MS);
}

function bridgeTimeoutFor(afterHost: readonly PathSegment[], args: readonly unknown[] | undefined): number | undefined {
    if (!afterHost.length) return undefined;
    const names: string[] = [];
    for (let index = 0; index < afterHost.length; index++) {
        const segment = afterHost[index];
        // `app` (remote model), an index, `$help` or `$describe` are not table members.
        if (segment.type !== "member" && segment.type !== "call") return undefined;
        if (index === 0 && segment.name === "app") return undefined;
        names.push(segment.name);
    }
    const last = afterHost[afterHost.length - 1];
    // Only the last segment may carry the invocation; a bare member without args only describes.
    const effectiveArgs = args ?? (last.type === "call" ? last.args : undefined);
    if (!effectiveArgs) return undefined;
    const wait = CALL_MEMBER_POLICY[names.join(".")]?.wait;
    if (!wait) return undefined;
    const bridge = Math.min(requestedWaitMs(wait, effectiveArgs) + AUTOMATION_BRIDGE_ALLOWANCE_MS, MAX_CALL_BRIDGE_MS);
    // `>=`: a 25 s wait is a declared limit too, or it would tie with the default pending limit.
    return bridge >= DEFAULT_BRIDGE_TIMEOUT_MS ? bridge : undefined;
}

/**
 * Classifies a forwarded `call` path: how long main's renderer bridge must wait and whether the renderer waits
 * for startup restore first. A path that does not parse returns the empty classification; the resolver reports
 * the syntax error and needs no restored pages for it.
 */
export function classifyCall(path: string, args?: readonly unknown[]): IClassifiedCall {
    const sensitive = sensitiveKindOfPath(path);
    const sensitivePart = sensitive ? { sensitive } : {};
    const target = parseCallTarget(path);
    if (!target) return { needsStartupRestore: false, ...sensitivePart };
    const { segments, rootName, afterHost } = target;
    const second = segments[1];
    const needsStartupRestore = rootName === "page" || rootName === "pages"
        || (rootName === "script" && !!second && (second.type === "member" || second.type === "call") && second.name === "execute");
    const effectiveArgs = Array.isArray(args) ? args : undefined;
    const pathPolicy = pathPolicyOf(segments);
    const bridgeTimeoutMs = pathPolicy?.bridgeTimeoutMs
        ?? (afterHost ? bridgeTimeoutFor(afterHost, effectiveArgs) : undefined);
    return {
        needsStartupRestore,
        ...(bridgeTimeoutMs !== undefined ? { bridgeTimeoutMs } : {}),
        ...(pathPolicy?.ownsPendingState ? { ownsPendingState: true } : {}),
        ...sensitivePart,
    };
}

// ---- Sensitive members: classifier and summaries ----

interface ISensitiveRow { readonly parts: readonly string[]; readonly kind: SensitiveMemberKind }

const SENSITIVE_ROWS: readonly ISensitiveRow[] = Object.entries(CALL_MEMBER_POLICY)
    .flatMap(([memberPath, row]) => row.sensitive ? [{ parts: memberPath.split("."), kind: row.sensitive }] : []);

/** Fallback for a path that does not parse; generated from the table, the shape the old per-kind regexes had. */
const SENSITIVE_FALLBACKS: readonly { readonly pattern: RegExp; readonly kind: SensitiveMemberKind }[] = SENSITIVE_ROWS.map((row) => ({
    pattern: new RegExp(`(?:^|[.\\]])editor\\.${row.parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\.")}$`),
    kind: row.kind,
}));

function segmentName(segment: PathSegment | undefined): string | undefined {
    return segment && (segment.type === "member" || segment.type === "call") ? segment.name : undefined;
}

/**
 * The sensitive kind of a call path, or undefined. Deliberately broader than the wait anchor walk: an `editor`
 * segment at any position (index 0 included, after `grouped`, or addressed as `["editor"]`), and the declared
 * member path is a prefix match, so inline call segments and members read from the result are covered too.
 * It never classifies by member name alone: the declared path must follow an `editor` segment.
 */
export function sensitiveKindOfPath(path: string | undefined): SensitiveMemberKind | undefined {
    if (!path) return undefined;
    const trimmed = path.trim();
    const segments = parseCallSegments(trimmed);
    if (!segments) return SENSITIVE_FALLBACKS.find((entry) => entry.pattern.test(trimmed))?.kind;
    for (let editorIndex = 0; editorIndex < segments.length; editorIndex++) {
        const segment = segments[editorIndex];
        const isEditor = segmentName(segment) === "editor" || (segment.type === "index" && segment.key === "editor");
        if (!isEditor) continue;
        const tail = segments.slice(editorIndex + 1);
        const row = SENSITIVE_ROWS.find((candidate) =>
            candidate.parts.length <= tail.length && candidate.parts.every((part, index) => segmentName(tail[index]) === part));
        if (row) return row.kind;
    }
    return undefined;
}

/** The path with every inline call argument removed, so a secret written in the path never reaches a log row. */
export function pathWithoutCallArguments(path: string): string {
    try {
        const emptyArguments: unknown[] = [];
        return formatPath(parsePath(path).map((segment) => segment.type === "call" ? { ...segment, args: emptyArguments } : segment));
    } catch {
        return path;   // unparseable: nothing executable, logged as given
    }
}

/** Calls `consume` for the value and each nested child (bounded by SENSITIVE_SUMMARY_LIMITS). */
export function visitSensitiveValue(value: unknown, consume: (item: unknown) => void, depth = 0): void {
    if (depth > SENSITIVE_SUMMARY_LIMITS.maxDepth) return;
    consume(value);
    const limit = SENSITIVE_SUMMARY_LIMITS.maxItemsPerLevel;
    if (Array.isArray(value)) for (const item of value.slice(0, limit)) visitSensitiveValue(item, consume, depth + 1);
    else if (value && typeof value === "object") for (const item of Object.values(value).slice(0, limit)) visitSensitiveValue(item, consume, depth + 1);
}

/** Strings and primitives counted (`undefined` included, `null` not); characters are the sum of string lengths. */
export function summarizeSensitiveCounts(value: unknown): { items: number; characters: number } {
    let items = 0;
    let characters = 0;
    visitSensitiveValue(value, (item) => {
        if (typeof item === "string") { items++; characters += item.length; }
        else if (item !== null && typeof item !== "object") items++;
    });
    return { items, characters };
}

export function sensitiveDataSummary(value: unknown): string {
    const { items, characters } = summarizeSensitiveCounts(value);
    return `[sensitive data omitted: ${items} items, ${characters} characters]`;
}

/** Text for one logged field of a call of `kind`. Callers check `resultIsPublic` before asking for a result. */
export function summarizeSensitive(kind: SensitiveMemberKind, field: "arguments" | "value" | "result", value: unknown): string {
    const rule = SENSITIVE_KIND_RULES[kind];
    const fixed = field === "arguments" ? rule.argumentsText : field === "value" ? rule.valueText : undefined;
    return fixed ?? sensitiveDataSummary(value);
}
