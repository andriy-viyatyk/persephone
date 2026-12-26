import path from "node:path";
import type { FSWatcher } from "node:fs";
import { errMessage } from "../../shared/utils";
import { isPathInside } from "../core/utils";
import type { PathWatchBatch, PathWatchChange, PathWatchOwner } from "../../ipc/api-types";
import { isWindows } from "../../shared/platform";
import { originalFs } from "./original-fs";
import { PathWatchRecovery, type RecoveryOutcome } from "./path-watch-recovery";
import {
    assertLocalPath, assertWatchTarget, canonicalPath, isMissingPathError, isSymbolicLink, pathKey, probePath,
    statFileIdentity, statOrThrow, statPath, type FileIdentity, type PathProbe,
} from "./path-watch-paths";
import {
    classify, findIdentityMove, intentMatchesPath, mapMovePath, pruneRecentRenamePaths, recordRecentRenamePath,
    type MoveIntent, type RecentRenamePaths, type WatchEventType,
} from "./path-watch-changes";
import {
    getRecent, getRecentMoves, getTotals, recordBatch, recordConfirmedMove, recordRawEvent,
} from "./path-watch-diagnostics";

const DEFAULT_DEBOUNCE_MS = 300;
const MIN_DEBOUNCE_MS = 50;
const MAX_PENDING_PATHS = 1000;
const MAX_MOVE_INTENTS = 256;
const BEGUN_MOVE_TTL_MS = 60_000;
const COMPLETED_MOVE_TTL_MS = 5_000;
/** A watcher that lasted this long starts the recovery delays again. */
const RECOVERY_STABLE_MS = 10_000;

type SubscriptionKind = "file" | "folder";

interface WatcherRecord {
    id: string;
    key: string;
    root: string;
    recursive: boolean;
    watcher?: FSWatcher;
    subscriptionIds: Set<string>;
    createdAt: string;
    eventCount: number;
    lastEventAt: string | null;
    lastError: string | null;
    suspensionOwners: Set<string>;
    recentRenamePaths: RecentRenamePaths;
}

interface PathWatchSubscribeOptions {
    owner: PathWatchOwner;
    recursive?: boolean;
    debounceMs?: number;
    label: string;
    pathFilter?: (candidatePath: string) => boolean;
    /** A lost target ends the subscription with `ended` (the board `watch` contract) instead of waiting. */
    endOnLoss?: boolean;
}

interface SubscriptionRecord {
    id: string;
    path: string;
    key: string;
    recursive: boolean;
    /** Unknown only when the volume was away at subscribe and the watch is not recursive. */
    kind: SubscriptionKind | undefined;
    owner: PathWatchOwner;
    label: string;
    /** "" while the subscription waits for its target to come back. */
    watcherKey: string;
    endOnLoss: boolean;
    /** The target is reported or known to be missing. */
    gone: boolean;
    /** Raised by every loss, so a flush that was running gives up. */
    epoch: number;
    losses: number;
    attachedAt: number;
    /** Every batch of the subscription goes through this, in order. */
    chain: Promise<void>;
    lastError?: string;
    debounceMs: number;
    pathFilter?: (candidatePath: string) => boolean;
    onBatch: (batch: PathWatchBatch) => void;
    fileIdentity?: FileIdentity;
    pending: Map<string, { events: WatchEventType[]; path: string }>;
    pendingRescan: boolean;
    timer?: NodeJS.Timeout;
    batchesSent: number;
    lastBatchAt: string | null;
}

export interface PathWatchSubscribeResult {
    id: string;
    dispose: () => void;
}

let idCounter = 0;
const watchers = new Map<string, WatcherRecord>();
const subscriptions = new Map<string, SubscriptionRecord>();
const moveIntents = new Map<string, MoveIntent>();
/** Folders that Persephone is removing, by token: nothing under them is watched again until it is over. */
const releaseHolds = new Map<string, string>();
const recovery = new PathWatchRecovery(recoverSubscription);

function now(): string {
    return new Date().toISOString();
}

function makeId(): string {
    idCounter += 1;
    return `path-watch-${idCounter}`;
}

function moveId(): string {
    return `path-move-${Date.now()}-${++idCounter}`;
}

/** Work started by an event has no caller: a rejection is logged, not lost. */
function report(work: Promise<void>): void {
    void work.catch((error: unknown) => console.warn(`Path-watch event handling failed: ${errMessage(error)}`));
}

function watcherId(key: string, recursive: boolean): string {
    return `${key}\0${recursive ? "recursive" : "single"}`;
}

function findWatcher(key: string, recursive: boolean, kind: SubscriptionKind, targetPath: string): WatcherRecord | undefined {
    // W2(a): a recursive watcher on the requested path or nearest existing ancestor.
    const recursiveCandidates = [...watchers.values()]
        .filter(record => record.recursive && isPathInside(record.root, targetPath))
        .sort((left, right) => right.root.length - left.root.length);
    if (recursiveCandidates.length) return recursiveCandidates[0];

    if (!recursive && kind === "folder") {
        const exact = [...watchers.values()].find(record => record.key === key && !record.recursive);
        if (exact) return exact;
    }
    if (kind === "file") {
        const parent = pathKey(path.dirname(targetPath));
        const exact = [...watchers.values()].find(record => record.key === parent.key && !record.recursive);
        if (exact) return exact;
    }
    return undefined;
}

function openWatcher(rootPath: string, recursive: boolean): WatcherRecord {
    const normalizedRoot = pathKey(rootPath);
    const id = watcherId(normalizedRoot.key, recursive);
    const existing = watchers.get(id);
    if (existing && existing.recursive === recursive) return existing;

    const record: WatcherRecord = {
        id,
        key: normalizedRoot.key,
        root: normalizedRoot.path,
        recursive,
        subscriptionIds: new Set(),
        createdAt: now(),
        eventCount: 0,
        lastEventAt: null,
        lastError: null,
        suspensionOwners: new Set(),
        recentRenamePaths: new Map(),
    };
    watchers.set(record.id, record);
    try {
        openWatcherHandle(record);
    } catch (error: unknown) {
        watchers.delete(record.id);
        throw error;
    }
    return record;
}

function openWatcherHandle(record: WatcherRecord): void {
    if (record.watcher || record.suspensionOwners.size > 0 || watchers.get(record.id) !== record) return;
    // Unpatched: on Linux Node walks a watched tree itself, and an `.asar` that is not an archive made that walk throw
    // in main, outside any handler.
    const watcher = originalFs.watch(record.root, record.recursive ? { recursive: true } : {}, (eventType, filename) => {
        if (watchers.get(record.id) === record && record.watcher === watcher) {
            report(handleRawEvent(record, eventType, filename === null ? null : filename.toString()));
        }
    });
    record.watcher = watcher;
    watcher.on("error", error => {
        if (record.watcher === watcher) report(handleWatcherError(record, errMessage(error, "Filesystem watcher failed.")));
    });
}

function scopeAccepts(subscription: SubscriptionRecord, candidate: string): boolean {
    if (subscription.kind === "file") return pathKey(candidate).key === subscription.key;
    if (subscription.recursive) return isPathInside(subscription.path, candidate);
    return pathKey(path.dirname(candidate)).key === subscription.key || pathKey(candidate).key === subscription.key;
}

function scheduleIntentExpiry(intent: MoveIntent): void {
    const delay = Math.max(0, intent.expiresAt - Date.now());
    const timer = setTimeout(() => {
        if (moveIntents.get(intent.moveId) !== intent || intent.expiresAt > Date.now()) return;
        expireMoveIntent(intent);
    }, delay);
    timer.unref?.();
}

function expireMoveIntent(intent: MoveIntent): void {
    if (moveIntents.get(intent.moveId) !== intent) return;
    moveIntents.delete(intent.moveId);
    for (const watcherId of intent.suspendedWatcherIds) {
        const watcher = watchers.get(watcherId);
        if (!watcher) continue;
        watcher.suspensionOwners.delete(intent.moveId);
        // After a success the matched subscriptions are gone; one that was not matched learns here that its path is.
        if (watcher.suspensionOwners.size === 0) report(restoreWatcher(watcher));
    }
    for (const subscription of subscriptions.values()) {
        if ([...subscription.pending.values()].some(candidate => intentMatchesPath(intent, candidate.path))) scheduleFlush(subscription);
    }
}

async function beginMove(fromInput: string, toInput: string): Promise<string> {
    const fromPath = pathKey(await canonicalPath(fromInput));
    const toPath = pathKey(await canonicalPath(toInput));
    if (!(await statPath(fromPath.path))) throw new Error("The move source does not exist.");
    const id = moveId();
    const intent: MoveIntent = {
        moveId: id,
        from: fromPath.path,
        fromKey: fromPath.key,
        to: toPath.path,
        toKey: toPath.key,
        phase: "begun",
        createdAt: now(),
        expiresAt: Date.now() + BEGUN_MOVE_TTL_MS,
        matchedSubscriptionIds: new Set(),
        suspendedWatcherIds: new Set(),
        confirmedPaths: new Set(),
    };
    if (moveIntents.size >= MAX_MOVE_INTENTS) {
        const oldestIntent = moveIntents.values().next();
        if (!oldestIntent.done) expireMoveIntent(oldestIntent.value);
    }
    moveIntents.set(id, intent);
    for (const watcher of watchers.values()) {
        if (!isPathInside(intent.from, watcher.root)) continue;
        intent.suspendedWatcherIds.add(watcher.id);
        watcher.suspensionOwners.add(id);
        const handle = watcher.watcher;
        watcher.watcher = undefined;
        try { handle?.close(); }
        catch (error: unknown) { watcher.lastError = errMessage(error, "Failed to suspend filesystem watcher."); }
    }
    scheduleIntentExpiry(intent);
    return id;
}

function completeMove(id: string, succeeded: boolean): void {
    const intent = moveIntents.get(id);
    if (!intent || intent.phase !== "begun") return;
    if (!succeeded) {
        expireMoveIntent(intent);
        return;
    }
    intent.phase = "completed";
    intent.expiresAt = Date.now() + COMPLETED_MOVE_TTL_MS;
    scheduleIntentExpiry(intent);
    for (const subscription of subscriptions.values()) {
        if (!subscription.watcherKey || intent.matchedSubscriptionIds.has(subscription.id)
            || !isPathInside(intent.from, subscription.path)) continue;
        const ownPathKey = subscription.key;
        if (!subscription.pending.has(ownPathKey)) enqueue(subscription, subscription.path, "rename");
        else scheduleFlush(subscription);
    }
}

function enqueue(subscription: SubscriptionRecord, candidate: string, eventType: WatchEventType): void {
    const key = pathKey(candidate).key;
    const pending = subscription.pending.get(key);
    if (pending) pending.events.push(eventType);
    else subscription.pending.set(key, { events: [eventType], path: pathKey(candidate).path });
    scheduleFlush(subscription);
}

function scheduleFlush(subscription: SubscriptionRecord): void {
    if (subscription.timer) clearTimeout(subscription.timer);
    subscription.timer = setTimeout(() => {
        subscription.timer = undefined;
        flush(subscription);
    }, subscription.debounceMs);
}

function flush(subscription: SubscriptionRecord, ended?: PathWatchBatch["ended"]): void {
    const watcher = watchers.get(subscription.watcherKey); // taken before the watcher is closed
    subscription.chain = subscription.chain.then(() => runFlush(subscription, watcher, ended))
        .catch((error: unknown) => console.warn(`Path-watch event handling failed: ${errMessage(error)}`));
}

function post(subscription: SubscriptionRecord, batch: PathWatchBatch): void {
    subscription.chain = subscription.chain.then(() => sendBatch(subscription, batch))
        .catch((error: unknown) => console.warn(`Path-watch event handling failed: ${errMessage(error)}`));
}

function sendBatch(subscription: SubscriptionRecord, batch: PathWatchBatch): void {
    if (!subscriptions.has(subscription.id)) return;
    subscription.batchesSent += 1;
    subscription.lastBatchAt = now();
    recordBatch(subscription.lastBatchAt, subscription.id, batch);
    try {
        subscription.onBatch(batch);
    } catch (error: unknown) {
        console.warn(`Path-watch batch delivery failed: ${errMessage(error)}`);
    }
}

async function runFlush(
    subscription: SubscriptionRecord,
    watcher: WatcherRecord | undefined,
    ended?: PathWatchBatch["ended"],
): Promise<void> {
    if (!subscriptions.has(subscription.id) || (!subscription.watcherKey && !ended)) return;
    const epoch = subscription.epoch;
    const stale = () => !subscriptions.has(subscription.id) || subscription.epoch !== epoch;
    const allEntries = [...subscription.pending.entries()];
    const blockedKeys = new Set(allEntries
        .filter(([, candidate]) => [...moveIntents.values()].some(intent => intent.phase === "begun" && intent.expiresAt > Date.now() && intentMatchesPath(intent, candidate.path)))
        .map(([key]) => key));
    const pendingEntries = allEntries.filter(([key]) => !blockedKeys.has(key));
    for (const [key] of pendingEntries) subscription.pending.delete(key);
    if (blockedKeys.size > 0) scheduleFlush(subscription);
    let changes: PathWatchChange[] = [];
    let rescan = subscription.pendingRescan;
    subscription.pendingRescan = false;
    const matchedIntents = new Set<MoveIntent>();
    if (watcher) pruneRecentRenamePaths(watcher.recentRenamePaths);

    if (pendingEntries.length > MAX_PENDING_PATHS) {
        rescan = true;
    } else {
        const candidates = pendingEntries.map(([key, value]) => ({ key, ...value }));
        const rootKey = subscription.key;
        const hasChildEvent = candidates.some(candidate => candidate.key !== rootKey && isPathInside(subscription.path, candidate.path));
        for (const candidate of candidates) {
            const moveEligible = subscription.key === candidate.key && [...moveIntents.values()].some(intent =>
                intent.phase === "completed" && intent.expiresAt > Date.now()
                && !intent.matchedSubscriptionIds.has(subscription.id) && intentMatchesPath(intent, candidate.path));
            const displayPath = candidate.path;
            const isOwnPath = candidate.key === rootKey;
            let existsNow: boolean;
            if (isOwnPath) {
                const probe = await probePath(displayPath);
                if (stale()) return;
                if (probe.state === "away" && !subscription.endOnLoss) { lose(subscription); return; }
                existsNow = probe.state === "present" || (probe.state === "unreadable" && !subscription.endOnLoss);
            } else {
                existsNow = Boolean(await statPath(displayPath));
                if (stale()) return;
            }
            if (isOwnPath && hasChildEvent && !moveEligible && existsNow && !subscription.gone) continue;
            if (isOwnPath && existsNow && subscription.gone) {
                subscription.gone = false;
                // A folder may hold anything now; for a file its own change says enough.
                if (subscription.kind === "folder") rescan = true;
            }
            // The events of the folder and of the file are mixed for the own path: the rename parity cannot say "missing".
            const result = !isOwnPath ? classify(candidate.events, existsNow)
                : existsNow ? classify(candidate.events, true) ?? "changed"
                    : subscription.gone ? undefined : "deleted";
            changes = changes.filter(change => pathKey(change.path).key !== candidate.key);
            if (result === "deleted" || candidate.key === subscription.key) {
                const intent = [...moveIntents.values()].find(value => value.phase === "completed"
                    && value.expiresAt > Date.now()
                    && !value.matchedSubscriptionIds.has(subscription.id)
                    && intentMatchesPath(value, displayPath));
                if (intent) {
                    const destination = mapMovePath(intent, displayPath);
                    const moved = !(await statPath(displayPath)) && Boolean(await statPath(destination));
                    if (stale()) return;
                    if (moved) {
                        changes.push({ path: displayPath, type: "moved", to: destination });
                        intent.matchedSubscriptionIds.add(subscription.id);
                        matchedIntents.add(intent);
                        const confirmedKey = pathKey(displayPath).key;
                        if (!intent.confirmedPaths.has(confirmedKey)) {
                            intent.confirmedPaths.add(confirmedKey);
                            recordConfirmedMove(displayPath, destination, "intent");
                        }
                        if (isOwnPath) subscription.gone = true;
                        if (subscription.kind === "file" && candidate.key === subscription.key) subscription.fileIdentity = undefined;
                        continue;
                    }
                }
            }
            if (result === "deleted" && subscription.kind === "file" && candidate.key === subscription.key && subscription.fileIdentity && watcher) {
                const destination = await findIdentityMove(watcher.recentRenamePaths, displayPath, subscription.fileIdentity, stale);
                if (stale()) return;
                if (destination) {
                    changes.push({ path: subscription.path, type: "moved", to: destination });
                    recordConfirmedMove(subscription.path, destination, "identity");
                    subscription.fileIdentity = undefined;
                    subscription.gone = true;
                    continue;
                }
            }
            if (subscription.kind === "file" && candidate.key === subscription.key) {
                if (result === "created" || result === "changed") {
                    subscription.fileIdentity = await statFileIdentity(subscription.path);
                    if (stale()) return;
                } else if (result === "deleted") {
                    subscription.fileIdentity = undefined;
                }
            }
            if (result) changes.push({ path: displayPath, type: result });
            if (isOwnPath && result === "deleted") subscription.gone = true;
        }
    }

    const ownFolderDeleted = subscription.kind === "folder"
        && changes.some(change => pathKey(change.path).key === subscription.key && change.type === "deleted");
    const movedWatcherEnd = [...matchedIntents].some(intent => intent.suspendedWatcherIds.has(subscription.watcherKey));
    const terminal = ended ?? (subscription.endOnLoss && ownFolderDeleted ? "removed" : undefined);
    const last = movedWatcherEnd ? undefined : terminal;
    if (changes.length || rescan || last) {
        sendBatch(subscription, { changes, ...(rescan ? { rescan: true as const } : {}), ...(last ? { ended: last } : {}) });
    }
    if (movedWatcherEnd) {
        if (subscription.endOnLoss) {
            sendBatch(subscription, { changes: [], ended: "removed" });
            removeSubscription(subscription.id);
        } else {
            subscription.gone = true;
            lose(subscription); // waits for the old path
        }
    } else if (terminal) removeSubscription(subscription.id);
}

async function handleRawEvent(record: WatcherRecord, eventType: string, filename: string | null): Promise<void> {
    if (watchers.get(record.id) !== record || !record.watcher) return;
    const normalizedType: WatchEventType = eventType === "rename" ? "rename" : "change";
    const at = now();
    record.eventCount += 1;
    record.lastEventAt = at;
    recordRawEvent(at, record.root, normalizedType, filename);

    // When the watched folder itself is deleted or moved, libuv reports the root as an absolute
    // `\\?\C:\...` filename, repeatedly until the watcher closes. Strip the prefix so it resolves
    // to the root. A rename of the root ends the watch: stat cannot confirm it, because our open
    // handle keeps a deleted folder "delete pending" (stat fails with EPERM, not ENOENT).
    const plainFilename = filename?.startsWith("\\\\?\\") ? filename.slice(4) : filename;
    const candidate = plainFilename === null || plainFilename === undefined ? undefined : path.resolve(record.root, plainFilename);
    const isRootEvent = candidate !== undefined && pathKey(candidate).key === record.key;
    if (isRootEvent && normalizedType === "rename") {
        loseWatcher(record, "removed");
        return;
    }
    // inotify reports a self event of the watched folder with its base name.
    if (normalizedType === "rename" && filename === path.basename(record.root) && !(await statPath(record.root))) {
        if (watchers.get(record.id) === record && record.watcher) loseWatcher(record, "removed");
        return;
    }
    if (watchers.get(record.id) !== record || !record.watcher) return;
    if (candidate && normalizedType === "rename" && !isRootEvent && isPathInside(record.root, candidate)) {
        recordRecentRenamePath(record.recentRenamePaths, candidate);
    }
    if (filename === null || isRootEvent) {
        try {
            await statOrThrow(record.root);
            if (watchers.get(record.id) !== record || !record.watcher) return;
        } catch (error: unknown) {
            if (watchers.get(record.id) !== record || !record.watcher) return;
            if (isMissingPathError(error) || (error as NodeJS.ErrnoException).code === "EPERM") {
                loseWatcher(record, "removed");
                return;
            }
            record.lastError = errMessage(error, "Failed to inspect filesystem watcher root.");
        }
    }

    for (const id of [...record.subscriptionIds]) {
        const subscription = subscriptions.get(id);
        if (!subscription) continue;
        if (filename === null) {
            subscription.pendingRescan = true;
            scheduleFlush(subscription);
            continue;
        }
        if (!candidate) continue;
        if (!scopeAccepts(subscription, candidate)) {
            // A folder above the target came or went: no event names the target itself.
            if (normalizedType === "rename" && isPathInside(candidate, subscription.path)) enqueue(subscription, subscription.path, "rename");
            continue;
        }
        if (subscription.pathFilter) {
            try {
                if (!subscription.pathFilter(candidate)) continue;
            } catch (error: unknown) {
                console.warn(`Path-watch filter failed: ${errMessage(error)}`);
                continue;
            }
        }
        enqueue(subscription, candidate, normalizedType);
    }
}

async function handleWatcherError(record: WatcherRecord, message: string): Promise<void> {
    if (watchers.get(record.id) !== record) return;
    record.lastError = message;
    // Only a subscription that ends needs the reason; the others wait, so an unreachable volume is not asked.
    if (![...record.subscriptionIds].some(id => subscriptions.get(id)?.endOnLoss)) {
        loseWatcher(record, "error");
        return;
    }
    let reason: "removed" | "error" = "error";
    try {
        await statOrThrow(record.root);
    } catch (error: unknown) {
        if (isMissingPathError(error)) reason = "removed";
        else record.lastError = errMessage(error, message);
    }
    if (watchers.get(record.id) === record) loseWatcher(record, reason);
}

/** The watcher is over: its subscriptions wait, except those that end with it. */
function loseWatcher(record: WatcherRecord, reason: "removed" | "error"): void {
    for (const id of [...record.subscriptionIds]) {
        const subscription = subscriptions.get(id);
        if (!subscription) continue;
        if (!subscription.endOnLoss) {
            lose(subscription);
            continue;
        }
        if (subscription.timer) clearTimeout(subscription.timer);
        subscription.timer = undefined;
        flush(subscription, reason);
    }
    closeWatcher(record);
}

/** Synchronous: nothing may await between finding a watcher and registering. */
function attach(subscription: SubscriptionRecord): void {
    const kind = subscription.kind ?? "file";
    const root = kind === "file" ? path.dirname(subscription.path) : subscription.path;
    const watcher = findWatcher(subscription.key, subscription.recursive, kind, subscription.path)
        ?? openWatcher(root, kind === "folder" && subscription.recursive);
    subscription.watcherKey = watcher.id;
    watcher.subscriptionIds.add(subscription.id);
    subscription.attachedAt = Date.now();
}

function detach(subscription: SubscriptionRecord): void {
    const watcher = watchers.get(subscription.watcherKey);
    subscription.watcherKey = "";
    if (watcher?.subscriptionIds.delete(subscription.id) && watcher.subscriptionIds.size === 0) closeWatcher(watcher);
}

function lose(subscription: SubscriptionRecord): void {
    detach(subscription);
    if (subscription.timer) clearTimeout(subscription.timer);
    subscription.timer = undefined;
    subscription.pending.clear(); // recovery reports the truth: deleted, or rescan
    subscription.pendingRescan = false;
    subscription.epoch += 1;
    if (Date.now() - subscription.attachedAt >= RECOVERY_STABLE_MS) subscription.losses = 0;
    recovery.wait(subscription.id, subscription.path, subscription.losses++);
}

function reportGone(subscription: SubscriptionRecord): void {
    if (subscription.gone) return;
    subscription.gone = true;
    subscription.fileIdentity = undefined;
    post(subscription, { changes: [{ path: subscription.path, type: "deleted" }] });
}

/** Persephone is moving or removing a folder above the path. */
function isHeld(target: string): boolean {
    const begun = [...moveIntents.values()].filter(intent => intent.phase === "begun").map(intent => intent.from);
    return [...releaseHolds.values(), ...begun].some(folder => isPathInside(folder, target));
}

/** One check of a waiting subscription. */
async function recoverSubscription(id: string, isCurrent: () => boolean): Promise<RecoveryOutcome> {
    const subscription = subscriptions.get(id);
    if (!subscription || subscription.watcherKey) return "done";
    let probe: PathProbe = await probePath(subscription.path);
    if (!isCurrent()) return "done";
    if (probe.state === "away") return "away";
    if (probe.state === "unreadable") return "failed";
    if (probe.state === "present") {
        subscription.kind ??= probe.stats.isDirectory() ? "folder" : "file";
        if (subscription.kind === "folder" && !probe.stats.isDirectory()) probe = { state: "missing" };
    }
    if (probe.state === "missing") {
        reportGone(subscription);
        if (subscription.kind !== "file") return "missing";
        const parent = await probePath(path.dirname(subscription.path));
        if (!isCurrent()) return "done";
        if (parent.state === "away") return "away";
        if (parent.state !== "present" || !parent.stats.isDirectory()) return "missing";
    }
    if (isHeld(subscription.path)) return "missing";
    const epoch = subscription.epoch;
    try {
        attach(subscription);
    } catch (error: unknown) {
        const message = errMessage(error);
        if (message !== subscription.lastError) console.warn(`Path-watch recovery failed for ${subscription.label}: ${message}`);
        subscription.lastError = message;
        return isMissingPathError(error) ? "missing" : "failed";
    }
    // The watcher is open: look again, so nothing between the check and the watcher is lost.
    if (subscription.kind === "file") {
        const current = await probePath(subscription.path);
        const identity = current.state === "present" ? await statFileIdentity(subscription.path) : undefined;
        if (subscriptions.get(id) !== subscription || subscription.epoch !== epoch) return "done";
        if (current.state === "away") {
            lose(subscription);
            return "away";
        }
        if (current.state === "missing") {
            reportGone(subscription);
            return "done";
        }
        subscription.fileIdentity = identity;
    }
    subscription.gone = false;
    subscription.pendingRescan = true;
    flush(subscription);
    return "done";
}

/** Opens a suspended watcher again, or lets its subscriptions wait. */
async function restoreWatcher(record: WatcherRecord): Promise<void> {
    const probe = await probePath(record.root);
    if (watchers.get(record.id) !== record || record.watcher || record.suspensionOwners.size > 0) return;
    if (probe.state !== "present" || !probe.stats.isDirectory()) return loseWatcher(record, "removed");
    try {
        openWatcherHandle(record);
    } catch (error: unknown) {
        record.lastError = errMessage(error, "Failed to restore filesystem watcher.");
        return loseWatcher(record, "removed");
    }
    // Events were lost while it was closed.
    for (const id of record.subscriptionIds) {
        const subscription = subscriptions.get(id);
        if (!subscription) continue;
        subscription.pendingRescan = true;
        scheduleFlush(subscription);
    }
}

function closeWatcher(record: WatcherRecord): void {
    if (watchers.get(record.id) !== record) return;
    watchers.delete(record.id);
    try {
        record.watcher?.close();
    } catch (error: unknown) {
        record.lastError = errMessage(error, "Failed to close filesystem watcher.");
    }
}

function removeSubscription(id: string): void {
    const subscription = subscriptions.get(id);
    if (!subscription) return;
    recovery.forget(id);
    subscriptions.delete(id);
    if (subscription.timer) clearTimeout(subscription.timer);
    detach(subscription);
}

async function createSubscription(targetPath: string, options: PathWatchSubscribeOptions, onBatch: (batch: PathWatchBatch) => void): Promise<PathWatchSubscribeResult> {
    const requestedFolder = isWindows ? /[\\/]$/.test(targetPath) : /\/$/.test(targetPath);
    const endOnLoss = options.endOnLoss ?? false;
    assertWatchTarget(targetPath);
    let canonical: string;
    try {
        canonical = await canonicalPath(targetPath);
    } catch (error: unknown) {
        const resolved = pathKey(targetPath).path;
        if (endOnLoss || (await probePath(resolved)).state !== "away") throw error;
        canonical = resolved;
    }
    assertWatchTarget(canonical); // a link may lead into an archive
    const target = pathKey(canonical);
    const recursive = options.recursive ?? false;
    const label = typeof options.label === "string" ? options.label.slice(0, 120) : "unknown";
    const owner: PathWatchOwner = options.owner.kind === "board"
        ? { ...options.owner, boardName: options.owner.boardName.slice(0, 120) }
        : { ...options.owner };
    const probe = await probePath(target.path);
    const stats = probe.state === "present" ? probe.stats : undefined;
    // A target on a volume that does not answer is accepted and waits (not for boards).
    const away = probe.state === "away" && !endOnLoss;
    const parentPath = path.dirname(target.path);
    const parentStats = stats || away ? undefined : await statPath(parentPath);
    const kind: SubscriptionKind | undefined = stats ? (stats.isDirectory() ? "folder" : "file")
        : away ? (recursive || requestedFolder ? "folder" : undefined) : "file";
    if (!stats && !away && (!parentStats?.isDirectory() || recursive || requestedFolder)) {
        throw new Error("A missing path can only be watched as a file when its parent folder exists.");
    }
    if (stats && !stats.isDirectory() && recursive) {
        throw new Error("Recursive path watches require a folder.");
    }

    // Read the identity before choosing a watcher: nothing may await between attach() finding and registering.
    const fileIdentity = kind === "file" && !away ? await statFileIdentity(target.path) : undefined;

    const id = makeId();
    const requestedDebounce = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    const debounceMs = Number.isFinite(requestedDebounce)
        ? Math.max(MIN_DEBOUNCE_MS, Math.floor(requestedDebounce))
        : DEFAULT_DEBOUNCE_MS;
    const subscription: SubscriptionRecord = {
        id,
        path: target.path,
        key: target.key,
        recursive,
        kind,
        owner,
        label,
        watcherKey: "",
        endOnLoss,
        gone: !stats && !away,
        epoch: 0,
        losses: 0,
        attachedAt: 0,
        chain: Promise.resolve(),
        debounceMs,
        pathFilter: options.pathFilter,
        onBatch,
        ...(fileIdentity ? { fileIdentity } : {}),
        pending: new Map(),
        pendingRescan: false,
        batchesSent: 0,
        lastBatchAt: null,
    };
    subscriptions.set(id, subscription);
    if (away) recovery.wait(id, target.path, 0);
    else {
        try {
            attach(subscription);
        } catch (error: unknown) {
            subscriptions.delete(id);
            throw error;
        }
    }
    return { id, dispose: () => removeSubscription(id) };
}

/**
 * Closes every watch inside `targetInput` before it is removed: the Windows shell never answers when a watched
 * subfolder is inside the folder it moves. Returns `finish(removed)`, which ends those watches as removed or
 * restores them.
 */
async function releaseWatchersInside(targetInput: string): Promise<(removed: boolean) => void> {
    assertLocalPath(targetInput);
    const resolved = pathKey(targetInput).path;
    // A link is removed by itself; watches of its target stay. So only the parent of a link is canonicalized.
    const isLink = await isSymbolicLink(resolved);
    const target = isLink
        ? path.join(await canonicalPath(path.dirname(resolved)), path.basename(resolved))
        : await canonicalPath(resolved);
    const token = moveId();
    const released: WatcherRecord[] = [];
    releaseHolds.set(token, target);
    for (const watcher of watchers.values()) {
        if (!isPathInside(target, watcher.root)) continue;
        released.push(watcher);
        watcher.suspensionOwners.add(token);
        const handle = watcher.watcher;
        watcher.watcher = undefined;
        try { handle?.close(); }
        catch (error: unknown) { watcher.lastError = errMessage(error, "Failed to suspend filesystem watcher."); }
    }
    return (removed: boolean) => {
        releaseHolds.delete(token);
        for (const watcher of released) {
            if (watchers.get(watcher.id) !== watcher) continue;
            watcher.suspensionOwners.delete(token);
            if (removed) {
                for (const id of [...watcher.subscriptionIds]) {
                    const subscription = subscriptions.get(id);
                    if (!subscription) continue;
                    subscription.pending.clear();
                    reportGone(subscription);
                }
                loseWatcher(watcher, "removed");
            } else if (watcher.suspensionOwners.size === 0) report(restoreWatcher(watcher));
        }
    };
}

export const pathWatchService = {
    subscribe: createSubscription,
    releaseWatchersInside,
    beginMove,
    completeMove,
    unsubscribeOwner(owner: PathWatchOwner): void {
        for (const subscription of [...subscriptions.values()]) {
            if (JSON.stringify(subscription.owner) === JSON.stringify(owner)) removeSubscription(subscription.id);
        }
    },
    endSubscription(id: string, ended: "revoked"): void {
        const subscription = subscriptions.get(id);
        if (!subscription) return;
        if (subscription.timer) clearTimeout(subscription.timer);
        subscription.timer = undefined;
        flush(subscription, ended);
    },
    getSummary() {
        return {
            watcherCount: watchers.size,
            subscriptionCount: subscriptions.size,
            waitingCount: recovery.size,
            ...getTotals(),
        };
    },
    getWatchers() {
        return [...watchers.values()].slice(0, 100).map(record => ({
            root: record.root,
            recursive: record.recursive,
            subscriptionCount: record.subscriptionIds.size,
            createdAt: record.createdAt,
            eventCount: record.eventCount,
            lastEventAt: record.lastEventAt,
            lastError: record.lastError,
        }));
    },
    getSubscriptions() {
        return [...subscriptions.values()].slice(0, 100).map(subscription => ({
            id: subscription.id,
            path: subscription.path,
            recursive: subscription.recursive,
            owner: { ...subscription.owner },
            label: subscription.label,
            servedBy: subscription.watcherKey ? watchers.get(subscription.watcherKey)?.root ?? subscription.watcherKey : null,
            waiting: !subscription.watcherKey,
            debounceMs: subscription.debounceMs,
            batchesSent: subscription.batchesSent,
            lastBatchAt: subscription.lastBatchAt,
            pendingChanges: subscription.pending.size,
        }));
    },
    getRecentMoves,
    getPendingMoves() {
        return [...moveIntents.values()].filter(intent => intent.expiresAt > Date.now()).slice(0, MAX_MOVE_INTENTS).map(intent => ({
            from: intent.from,
            to: intent.to,
            phase: intent.phase,
            createdAt: intent.createdAt,
            expiresAt: new Date(intent.expiresAt).toISOString(),
            matchedSubscriptionCount: intent.matchedSubscriptionIds.size,
        }));
    },
    getRecent,
};

export function shutdownPathWatchService(): void {
    recovery.dispose();
    for (const subscription of [...subscriptions.values()]) removeSubscription(subscription.id);
    for (const watcher of [...watchers.values()]) closeWatcher(watcher);
}
