import { codedError } from "../../shared/coded-error";
import { capabilityRegistry } from "../capability/capability-registry";
import type { ChannelDelivery } from "./channel-delivery";
import { onWebContentsGone, type WebContentsGoneEvent } from "./webcontents-lifetime";

/** Who a channel counts against: entries match on `key`, or on `owner` when the request names one. */
export interface ChannelCaller { readonly key: string; readonly owner?: object }

export interface MainChannelTableOptions<R extends { readonly id: string }> {
    /** Omit for a table with no limits (audio's `muteApp` channels). */
    readonly quota?: {
        /** Max entries matching one caller (live, plus pending when `countPending`). */
        readonly perCaller: number;
        /** Max entries in the table (live, plus pending when `countPending`). */
        readonly perService?: number;
        /** Whether reservations that are not yet records count toward the limits. */
        readonly countPending: boolean;
        /** Message of the `busy` error, unchanged from the backend's current text. */
        readonly busyMessage: string;
    };
    /** Re-run on every capability registry change for each live record; omit for no loop. */
    readonly authorization?: {
        readonly check: (record: R) => void;
        readonly onDenied: (record: R, error: unknown) => void;
    };
}

export interface ChannelReservation {
    readonly caller: ChannelCaller;
    /** Idempotent; a reservation turned into a record by `add` is already released. */
    release(): void;
}

export interface MainChannelBinding<R> {
    /** With a `quota`: the live entry inherits the reserved caller, and the reservation is released. */
    readonly reservation?: ChannelReservation;
    /** The invocation signal; `onAbort` runs when it aborts before the channel finishes. */
    readonly signal: AbortSignal;
    readonly onAbort: (record: R) => void;
    /** Owner-gone watch; omit for channels that end through their own port. */
    readonly delivery?: ChannelDelivery;
    /** Passed to `onWebContentsGone`; omit for its default set (includes `did-navigate`). */
    readonly goneEvents?: readonly WebContentsGoneEvent[];
    readonly onOwnerGone?: (record: R, owner: "service" | "window") => void;
}

export interface MainChannelHandle {
    /** `listener` runs once when the channel finishes (immediately if it already has); returns an unsubscribe. */
    readonly onClose: (listener: () => void) => () => void;
}

interface Entry<R> {
    readonly record: R;
    readonly caller?: ChannelCaller;
    closed: boolean;
    readonly listeners: Set<() => void>;
    stop: () => void;
}

/** The live channel records of one main-owned backend: quota, finish-once, `onClose`, owner watch, re-authorization. */
export class MainChannelTable<R extends { readonly id: string }> {
    private readonly entries = new Map<string, Entry<R>>();
    private readonly pending = new Set<ChannelReservation>();
    private stopWatching: (() => void) | undefined;

    constructor(private readonly options: MainChannelTableOptions<R> = {}) {}

    /** Live records. */
    get size(): number { return this.entries.size; }

    get(id: string): R | undefined { return this.entries.get(id)?.record; }

    /** Snapshot of the live records. */
    records(): R[] { return [...this.entries.values()].map((entry) => entry.record); }

    /** Quota check plus a pending entry. Throws `busy`. Without a `quota` it never throws. */
    reserve(caller: ChannelCaller): ChannelReservation {
        const quota = this.options.quota;
        if (quota) {
            const matches = (other: ChannelCaller): boolean => other.key === caller.key || (caller.owner !== undefined && other.owner === caller.owner);
            let count = 0;
            for (const entry of this.entries.values()) if (entry.caller && matches(entry.caller)) count++;
            let total = this.entries.size;
            if (quota.countPending) {
                for (const reservation of this.pending) if (matches(reservation.caller)) count++;
                total += this.pending.size;
            }
            if (count >= quota.perCaller || (quota.perService !== undefined && total >= quota.perService)) {
                throw codedError("busy", quota.busyMessage);
            }
        }
        const reservation: ChannelReservation = { caller, release: () => { this.pending.delete(reservation); } };
        this.pending.add(reservation);
        return reservation;
    }

    /**
     * Registers a live record (abort wiring, owner watch), then releases `binding.reservation`.
     * The caller has already checked `signal.aborted` synchronously (neither backend awaits between that check and `add`).
     */
    add(record: R, binding: MainChannelBinding<R>): MainChannelHandle {
        const { delivery, goneEvents, onOwnerGone, signal } = binding;
        const entry: Entry<R> = { record, caller: binding.reservation?.caller, closed: false, listeners: new Set(), stop: () => undefined };
        this.entries.set(record.id, entry);
        binding.reservation?.release();
        const onAbort = (): void => binding.onAbort(record);
        signal.addEventListener("abort", onAbort, { once: true });
        let removeOwnerWatch: () => void = () => undefined;
        if (delivery && onOwnerGone) {
            removeOwnerWatch = delivery.kind === "service"
                ? delivery.process.onExit(() => onOwnerGone(record, "service"))
                : onWebContentsGone(delivery.webContents, () => onOwnerGone(record, "window"), goneEvents ? { events: goneEvents } : undefined);
        }
        entry.stop = () => {
            signal.removeEventListener("abort", onAbort);
            removeOwnerWatch();
        };
        const onClose = (listener: () => void): (() => void) => {
            if (entry.closed) { listener(); return () => undefined; }
            entry.listeners.add(listener);
            return () => { entry.listeners.delete(listener); };
        };
        return { onClose };
    }

    /**
     * Ends the record exactly once: closed, abort and owner watch removed, `effects()`, removed from the map,
     * `onClose` listeners fired. Returns false (and runs nothing) when it was already finished.
     */
    finish(record: R, effects?: () => void): boolean {
        const entry = this.entries.get(record.id);
        if (!entry || entry.closed) return false;
        entry.closed = true;
        entry.stop();
        effects?.();
        this.entries.delete(record.id);
        for (const listener of entry.listeners) listener();
        entry.listeners.clear();
        return true;
    }

    /** Subscribes the re-authorize loop to `capabilityRegistry.onChange`; idempotent. */
    start(): void {
        const authorization = this.options.authorization;
        if (!authorization) return;
        this.stopWatching ??= capabilityRegistry.onChange(() => {
            for (const record of this.records()) {
                if (!this.entries.has(record.id)) continue;
                try { authorization.check(record); }
                catch (error) { authorization.onDenied(record, error); }
            }
        });
    }

    stop(): void {
        this.stopWatching?.();
        this.stopWatching = undefined;
    }
}
