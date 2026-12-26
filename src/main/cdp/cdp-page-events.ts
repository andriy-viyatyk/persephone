import type { WebContents } from "electron";
import { APP_WINDOW_CDP_KEY } from "../../ipc/api-types";
import { errMessage } from "../../shared/utils";
import { quotePageDialogText } from "../../shared/page-dialog-text";
import { BrowserChannel, type PageConsoleLevel, type PageConsoleRecord, type PageDialogPolicy, type PageDialogRecord, type PageErrorRecord, type PageEventsSnapshot } from "../../ipc/browser-ipc";
import { boardOwnerLifetime } from "../board-host/BoardOwnerLifetime";
import type { BoardOwnerId } from "../../shared/board/board-ids";
import { isDocumentReplaced, isSessionGone } from "./cdp-child-sessions";
import { ensureNetworkCollector } from "./cdp-network-collector";
import type { CdpFeatureTarget, CdpTarget } from "./CdpTarget";

const MAX_PAGE_EVENTS = 500;
/** The events of one page or board. It outlives the sessions it listens on and rebinds to the current one. */
interface PageEventState {
    key: string;
    isBoard: boolean;
    sessionId?: string;
    wc: WebContents;
    cdp: CdpTarget;
    /** False once the debugger detached; the next use subscribes again. */
    bound: boolean;
    /** Chromium is sending the current document's earlier events again. */
    replaying: boolean;
    /** Stored records that already absorbed one replayed event. */
    replayed: Set<object>;
    policy: PageDialogPolicy;
    dialogs: PageDialogRecord[];
    consoleMessages: PageConsoleRecord[];
    pageErrors: PageErrorRecord[];
    /** Set by the first bind. */
    cleanup?: () => void;
}
const pageEventStates = new Map<string, PageEventState>();
/** `caller` is the window whose call drives the key. */
const automationActivity = new Map<string, { count: number; graceUntil: number; caller?: WebContents }>();
const dialogCommandPromises = new WeakMap<PageDialogRecord, Promise<boolean>>();
/** Frame that opened each dialog. Kept outside the record, so `dialogs()` output does not change. */
const dialogFrames = new WeakMap<PageDialogRecord, string>();
const NO_DIALOG_SHOWING = /\bNo dialog is showing\b/;
const NO_PENDING_DIALOG = "No pending JavaScript dialog is open on this page.";

export interface PageEventsTarget { webContents: WebContents; cdp: CdpTarget; sessionId?: string; isBoard: boolean; ownerId?: BoardOwnerId }
type ResolveBoardSession = (registration: Extract<CdpFeatureTarget, { kind: "board" }>['registration']) => Promise<string | undefined>;

/** Every app window has the same CDP key, so its state is kept per window. */
function stateKey(key: string, wc: WebContents): string {
    return key === APP_WINDOW_CDP_KEY ? `${key}:${wc.id}` : key;
}

function appendBounded<T>(items: T[], value: T): void {
    items.push(value);
    if (items.length > MAX_PAGE_EVENTS) items.splice(0, items.length - MAX_PAGE_EVENTS);
}

function remoteObjectDescription(value: unknown): string {
    if (!value || typeof value !== "object") return String(value ?? "");
    const object = value as { value?: unknown; unserializableValue?: unknown; description?: unknown; type?: unknown };
    if (object.value !== undefined) {
        try { return typeof object.value === "string" ? object.value : JSON.stringify(object.value) ?? String(object.value); }
        catch { return String(object.value); }
    }
    if (typeof object.unserializableValue === "string") return object.unserializableValue;
    return typeof object.description === "string" ? object.description : String(object.type ?? "object");
}

function normalizeConsoleLevel(value: unknown): PageConsoleLevel {
    if (value === "warning") return "warning";
    if (value === "error" || value === "assert") return "error";
    if (value === "debug" || value === "trace") return "debug";
    if (value === "info") return "info";
    return "log";
}

/** The one rule for leaving `pending`: the first close wins. */
function settleDialog(record: PageDialogRecord, accepted: boolean): void {
    if (record.disposition === "pending") record.disposition = accepted ? "accepted" : "dismissed";
}

/** The newest dialog that automation can answer (Chromium's handler holds only the newest). */
function latestAnswerableDialog(state: PageEventState): PageDialogRecord | undefined {
    return state.dialogs.findLast(dialog => dialog.disposition === "pending" && dialog.type !== "beforeunload");
}

/** The frame's document is gone, so its dialogs are gone too. No `frameId`: all frames. */
function dismissDialogs(state: PageEventState, frameId?: string): void {
    for (const record of state.dialogs) {
        if (!frameId || dialogFrames.get(record) === frameId) settleDialog(record, false);
    }
}

/** An automation call on the target is running, or ended less than the grace period ago. */
function inAutomationWindow(key: string, timestamp: number): boolean {
    const activity = automationActivity.get(key);
    return Boolean(activity && (activity.count > 0 || activity.graceUntil > timestamp));
}

/**
 * Whether browser automation answers a JavaScript dialog (`alert`/`confirm`/`prompt`) that this page
 * opens now: the page's events are observed and an automation call is in its window, so the dialog
 * policy answers it — or the agent does, through `handleDialog`, under `"manual"`. Otherwise the
 * dialog is the user's to answer. The page's dialog guard asks this before showing a native box.
 */
export function automationAnswersDialog(wc: WebContents): boolean {
    const timestamp = Date.now();
    for (const state of pageEventStates.values()) {
        if (state.wc !== wc || state.isBoard || state.key === APP_WINDOW_CDP_KEY) continue;
        if (inAutomationWindow(state.key, timestamp)) return true;
    }
    return false;
}

function pageEventState(key: string, target: PageEventsTarget): PageEventState {
    const mapKey = stateKey(key, target.webContents);
    let state = pageEventStates.get(mapKey);
    if (!state) {
        state = {
            key, isBoard: target.isBoard, wc: target.webContents, cdp: target.cdp, sessionId: target.sessionId,
            bound: false, replaying: false, replayed: new Set(),
            policy: "dismiss", dialogs: [], consoleMessages: [], pageErrors: [],
        };
        pageEventStates.set(mapKey, state);
    }
    return state;
}

/** Whether a replayed event is already stored; one stored record absorbs at most one event. */
function isReplay<T extends { timestamp: number }>(state: PageEventState, records: T[], next: T, same: (record: T) => boolean): boolean {
    if (!state.replaying) return false;
    const stored = records.find(record => record.timestamp === next.timestamp && !state.replayed.has(record) && same(record));
    if (!stored) return false;
    state.replayed.add(stored);
    return true;
}

/** Chromium's time of the event, in whole milliseconds: the same for a replayed event. */
function eventTime(params: Record<string, unknown>): number {
    return Math.floor(typeof params.timestamp === "number" ? params.timestamp : Date.now());
}

/** A dialog stays for the agent: tell the window that drives the page, so its waiting call can end now. */
function announceWaitingDialog(key: string): void {
    const caller = automationActivity.get(key)?.caller;
    if (caller && !caller.isDestroyed()) caller.send(BrowserChannel.pageDialogWaiting, key);
}

/** Listens on the state's current session; the dialogs of an earlier document are settled first. */
function bindPageEventState(state: PageEventState, target: PageEventsTarget): void {
    const { webContents: wc, cdp, sessionId } = target;
    const { key } = state;
    dismissDialogs(state);
    state.replaying = state.cleanup !== undefined;
    state.replayed.clear();
    state.cleanup?.();
    state.wc = wc;
    state.cdp = cdp;
    state.sessionId = sessionId;
    state.bound = true;
    const unsubscribe = cdp.subscribeCdpEvents((method, rawParams, eventSessionId) => {
        if (!rawParams || typeof rawParams !== "object") return;
        const params = rawParams as Record<string, unknown>;
        // Sent on the parent session, so it comes before the session filter.
        if (method === "Target.detachedFromTarget") {
            if (sessionId && params.sessionId === sessionId) dismissDialogs(state);
            return;
        }
        if ((eventSessionId || undefined) !== sessionId) return;
        const timestamp = Date.now();
        if (method === "Page.javascriptDialogOpening") {
            const type = typeof params.type === "string" ? params.type : "alert";
            const record: PageDialogRecord = {
                type,
                message: typeof params.message === "string" ? params.message : "",
                url: typeof params.url === "string" ? params.url : "",
                timestamp,
                disposition: "pending",
                reported: false,
            };
            if (typeof params.frameId === "string") dialogFrames.set(record, params.frameId);
            appendBounded(state.dialogs, record);
            if (type === "beforeunload" || key === APP_WINDOW_CDP_KEY) return;
            if (!inAutomationWindow(key, timestamp)) return;
            if (state.policy === "manual") {
                announceWaitingDialog(key);
                return;
            }
            const accept = state.policy === "accept";
            void sendDialogCommand(state, accept, undefined, record).catch(() => { /* Keep the dialog pending if Chromium rejects CDP handling. */ });
            return;
        }
        if (method === "Page.javascriptDialogClosed") {
            // Newest first: a second dialog is answered and closed before the one already open.
            const record = state.dialogs.findLast(dialog => {
                const frameId = dialogFrames.get(dialog);
                return dialog.disposition === "pending" && (!frameId || !params.frameId || frameId === params.frameId);
            });
            if (record) settleDialog(record, params.result === true);
            return;
        }
        if (method === "Page.frameNavigated") {
            const frame = params.frame as { id?: string; parentId?: string } | undefined;
            dismissDialogs(state, frame?.parentId ? frame.id : undefined);
            return;
        }
        if (method === "Page.frameDetached") {
            if (params.reason !== "swap" && typeof params.frameId === "string") dismissDialogs(state, params.frameId);
            return;
        }
        if (method === "Runtime.consoleAPICalled") {
            const stackTrace = params.stackTrace as { callFrames?: Array<Record<string, unknown>> } | undefined;
            const stack = stackTrace?.callFrames?.[0] ?? {};
            const message: PageConsoleRecord = {
                type: normalizeConsoleLevel(params.type),
                args: Array.isArray(params.args) ? params.args.map(remoteObjectDescription) : [],
                url: typeof stack.url === "string" ? stack.url : "",
                lineNumber: Number.isFinite(stack.lineNumber) ? stack.lineNumber as number : 0,
                columnNumber: Number.isFinite(stack.columnNumber) ? stack.columnNumber as number : 0,
                timestamp: eventTime(params),
            };
            const args = JSON.stringify(message.args);
            if (isReplay(state, state.consoleMessages, message, record => record.type === message.type && JSON.stringify(record.args) === args)) return;
            appendBounded(state.consoleMessages, message);
            return;
        }
        if (method === "Runtime.exceptionThrown") {
            const details = (params.exceptionDetails && typeof params.exceptionDetails === "object"
                ? params.exceptionDetails : {}) as Record<string, unknown>;
            const exception = details.exception;
            const exceptionText = remoteObjectDescription(exception);
            const pageError: PageErrorRecord = {
                text: exceptionText || (typeof details.text === "string" ? details.text : "Uncaught page exception"),
                url: typeof details.url === "string" ? details.url : "",
                lineNumber: typeof details.lineNumber === "number" && Number.isFinite(details.lineNumber) ? details.lineNumber : 0,
                columnNumber: typeof details.columnNumber === "number" && Number.isFinite(details.columnNumber) ? details.columnNumber : 0,
                timestamp: eventTime(params),
            };
            if (isReplay(state, state.pageErrors, pageError, record => record.text === pageError.text && record.lineNumber === pageError.lineNumber)) return;
            appendBounded(state.pageErrors, pageError);
        }
    });
    const onGone = () => dismissDialogs(state);
    if (!sessionId) wc.on("render-process-gone", onGone);
    state.cleanup = () => {
        if (!sessionId && !wc.isDestroyed()) wc.removeListener("render-process-gone", onGone);
        unsubscribe();
    };
}

/** Resolves `false` when there was nothing to answer. */
async function sendDialogCommand(
    state: PageEventState,
    accept: boolean,
    promptText?: string,
    selectedDialog?: PageDialogRecord,
): Promise<boolean> {
    const pending = selectedDialog ?? latestAnswerableDialog(state);
    if (!pending || pending.disposition !== "pending") return false;
    const existing = dialogCommandPromises.get(pending);
    if (existing) return existing;
    const command = Promise.resolve().then(() => state.cdp.send("Page.handleJavaScriptDialog", {
        accept,
        ...(promptText !== undefined ? { promptText } : {}),
    }, state.sessionId)).then(
        () => { settleDialog(pending, accept); return true; },
        (error: unknown) => {
            if (!NO_DIALOG_SHOWING.test(errMessage(error))) throw error;
            settleDialog(pending, false); // Chromium has no dialog: it was closed without an event.
            return false;
        });
    dialogCommandPromises.set(pending, command);
    try {
        return await command;
    } finally {
        if (dialogCommandPromises.get(pending) === command) dialogCommandPromises.delete(pending);
    }
}

export async function resolvePageEventsTarget(
    key: string,
    route: CdpFeatureTarget,
    resolveBoardSession: ResolveBoardSession,
): Promise<PageEventsTarget> {
    if (route.kind === "app") {
        const wc = route.webContents;
        if (!wc || wc.isDestroyed()) throw new Error("App window is gone");
        return { webContents: wc, cdp: route.attach(wc), isBoard: false };
    }
    if (route.kind === "board") {
        const board = route.registration;
        const sessionId = await resolveBoardSession(board);
        if (!sessionId) throw new Error("Board frame not ready for CDP (still loading?)");
        const cdp = route.attach(board.host);
        return { webContents: board.host, cdp, sessionId, isBoard: true, ownerId: board.ownerId };
    }
    const wc = route.webContents;
    if (!wc || wc.isDestroyed()) throw new Error("WebContents not found or destroyed");
    return { webContents: wc, cdp: route.attach(wc), isBoard: false };
}

async function pageEventsForTarget(key: string, target: PageEventsTarget): Promise<PageEventState> {
    const { webContents: wc, cdp, sessionId, ownerId } = target;
    // A crashed page answers nothing; its history stays readable and a reload can still be armed.
    if (!target.isBoard && wc.isCrashed()) return pageEventState(key, target);
    if (!target.isBoard && key !== APP_WINDOW_CDP_KEY) await ensureNetworkCollector(key, wc, cdp);
    const state = pageEventState(key, target);
    // A board's history lives as long as its editor, through frame reloads and window moves.
    if (ownerId) boardOwnerLifetime.scopeOf(ownerId).addOnce(`page-events:${key}`, () => clearKey(key));
    if (!state.bound || state.wc !== wc || state.sessionId !== sessionId) bindPageEventState(state, target);
    await cdp.enableDomain("Page", sessionId);
    await cdp.enableDomain("Runtime", sessionId);
    // Replayed events all arrive before the enable answer.
    if (state.wc === wc && state.sessionId === sessionId) state.replaying = false;
    return state;
}

async function pageEventsForSender(
    key: string,
    route: CdpFeatureTarget,
    resolveBoardSession: ResolveBoardSession,
): Promise<PageEventState> {
    const target = await resolvePageEventsTarget(key, route, resolveBoardSession);
    try {
        return await pageEventsForTarget(key, target);
    } catch (error: unknown) {
        // The board frame was replaced or reloaded between resolving its session and using it.
        const gone = isSessionGone(error);
        if (route.kind !== "board" || (!gone && !isDocumentReplaced(error))) throw error;
        let sessionId: string | undefined;
        try { sessionId = await resolveBoardSession(route.registration); }
        catch { throw error; }
        // A gone session must not be used again; a reloaded document keeps its session.
        if (!sessionId || (gone && sessionId === target.sessionId)) throw error;
        return pageEventsForTarget(key, { ...target, sessionId });
    }
}

/** Arm the existing Runtime exception collector before a registered init script can execute. */
export async function preparePageErrorCapture(
    key: string,
    route: CdpFeatureTarget,
    resolveBoardSession: ResolveBoardSession,
): Promise<void> {
    await pageEventsForSender(key, route, resolveBoardSession);
}

export async function getPageEvents(key: string, route: CdpFeatureTarget, resolveBoardSession: ResolveBoardSession): Promise<PageEventsSnapshot> {
    const state = await pageEventsForSender(key, route, resolveBoardSession);
    return { policy: state.policy, dialogs: state.dialogs.map(dialog => ({ ...dialog })),
        consoleMessages: state.consoleMessages.map(message => ({ ...message, args: [...message.args] })),
        pageErrors: state.pageErrors.map(error => ({ ...error })) } satisfies PageEventsSnapshot;
}

export async function markDialogReported(key: string, route: CdpFeatureTarget, resolveBoardSession: ResolveBoardSession): Promise<void> {
    const state = await pageEventsForSender(key, route, resolveBoardSession);
    const dialog = state.dialogs.find(record => !record.reported && record.disposition !== "pending");
    if (dialog) dialog.reported = true;
}

export async function setDialogPolicy(key: string, policy: PageDialogPolicy, route: CdpFeatureTarget, resolveBoardSession: ResolveBoardSession): Promise<PageDialogPolicy> {
    if (policy !== "accept" && policy !== "dismiss" && policy !== "manual") throw new Error("Dialog policy must be accept, dismiss, or manual.");
    const state = await pageEventsForSender(key, route, resolveBoardSession);
    state.policy = policy;
    if (policy !== "manual") {
        const pending = latestAnswerableDialog(state);
        if (pending) await sendDialogCommand(state, policy === "accept", undefined, pending);
    }
    return policy;
}

export async function handleDialog(key: string, accept: boolean, promptText: string | undefined, route: CdpFeatureTarget, resolveBoardSession: ResolveBoardSession): Promise<void> {
    const state = await pageEventsForSender(key, route, resolveBoardSession);
    const pending = key === APP_WINDOW_CDP_KEY ? undefined : latestAnswerableDialog(state);
    if (!pending || !await sendDialogCommand(state, accept, promptText, pending)) throw new Error(NO_PENDING_DIALOG);
}

export async function automationBegin(
    key: string,
    route: CdpFeatureTarget,
    resolveBoardSession: ResolveBoardSession,
    caller: WebContents,
): Promise<void> {
    const state = await pageEventsForSender(key, route, resolveBoardSession);
    const pending = key === APP_WINDOW_CDP_KEY ? undefined : latestAnswerableDialog(state);
    if (pending) {
        if (state.policy === "manual") throw new Error(`A ${pending.type}(${quotePageDialogText(pending.message)}) dialog is open on this page — call handleDialog(accept, promptText?) or set dialogs({ policy })`);
        await sendDialogCommand(state, state.policy === "accept", undefined, pending);
    }
    const activity = automationActivity.get(key) ?? { count: 0, graceUntil: 0 };
    activity.count++;
    activity.caller = caller;
    automationActivity.set(key, activity);
}

export function automationEnd(key: string): void {
    const activity = automationActivity.get(key);
    if (!activity || activity.count === 0) return;
    activity.count--;
    if (activity.count === 0) activity.graceUntil = Date.now() + 2000;
}

export function clearKey(key: string): void {
    pageEventStates.get(key)?.cleanup?.();
    pageEventStates.delete(key);
    automationActivity.delete(key);
}

export function onTargetDetached(wc: WebContents): void {
    for (const [mapKey, state] of pageEventStates) {
        if (state.wc !== wc) continue;
        state.cleanup?.();
        if (state.isBoard) {
            dismissDialogs(state);
            state.bound = false;
        } else {
            pageEventStates.delete(mapKey);
        }
    }
}
