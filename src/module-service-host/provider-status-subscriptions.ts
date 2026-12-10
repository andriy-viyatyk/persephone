import type { ProviderResult, ProviderWireStatus } from "../ipc/module-service-channels";
import { providerFailure as failure } from "../ipc/provider-wire";
import type { RendererLease, ProviderSubscription } from "./renderer-lease";
import { copyProviderStatus } from "../shared/provider-status";
import { errMessage } from "../shared/utils";

/** A status event is delivered at most once per this interval; the latest value wins. */
const PROVIDER_STATUS_INTERVAL_MS = 250;

export function subscribeProviderStatus(
    lease: RendererLease,
    key: string,
    isLeaseCurrent: () => boolean,
    postStatus: (status: ProviderWireStatus | null) => void,
    register: (emit: (status: unknown) => void) => unknown,
): ProviderResult {
    const previous = lease.subscriptions.get(key);
    if (previous) {
        lease.subscriptions.delete(key);
        previous.dispose();
    }
    const subscription: ProviderSubscription = {
        dispose: (): void => undefined, clear: (): void => undefined,
        timer: undefined, pending: undefined, lastSentAt: 0,
    };
    const isCurrent = (): boolean => isLeaseCurrent() && lease.subscriptions.get(key) === subscription;
    const send = (status: ProviderWireStatus): void => {
        if (!isCurrent()) return;
        postStatus(status);
        subscription.lastSentAt = Date.now();
    };
    subscription.clear = (): void => {
        if (isLeaseCurrent()) postStatus(null);
    };
    const flush = (): void => {
        subscription.timer = undefined;
        const status = subscription.pending;
        subscription.pending = undefined;
        if (status !== undefined) send(status);
    };
    const emit = (value: unknown): void => {
        const status = copyProviderStatus(value);
        if (!status || !isCurrent()) return;
        const delay = Math.max(0, PROVIDER_STATUS_INTERVAL_MS - (Date.now() - subscription.lastSentAt));
        if (delay === 0 && !subscription.settingUp) {
            send(status);
            return;
        }
        subscription.pending = status;
        if (!subscription.timer) subscription.timer = setTimeout(flush, Math.max(delay, subscription.settingUp ? 0 : 1));
    };
    subscription.settingUp = true;
    lease.subscriptions.set(key, subscription);
    let disposer: unknown;
    try {
        disposer = register(emit);
    } catch (error: unknown) {
        lease.subscriptions.delete(key);
        return failure("provider-failed", errMessage(error, "status() failed."));
    }
    if (typeof disposer !== "function") {
        lease.subscriptions.delete(key);
        clearTimeout(subscription.timer);
        return failure("provider-invalid-result", "status() must return a disposer.");
    }
    subscription.dispose = (): void => {
        subscription.clear();
        clearTimeout(subscription.timer);
        subscription.timer = undefined;
        subscription.pending = undefined;
        try { disposer(); } catch { /* Lease teardown is best effort. */ }
    };
    subscription.settingUp = false;
    if (subscription.pending !== undefined && !subscription.timer) {
        subscription.timer = setTimeout(flush, 0);
    }
    return { kind: "provider-result", operation: "statusSubscribe", ok: true };
}
