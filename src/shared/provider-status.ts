import type { ProviderWireStatus } from "../ipc/module-service-channels";
import { isPlainRecord } from "./utils";

const STATUS_STATES: ReadonlySet<string> = new Set(["idle", "connecting", "active", "done", "error"]);
const MAX_STATUS_TEXT = 120;
const MAX_STATUS_DETAIL = 512;

/** Validating copy of a provider status; over-long text/detail is truncated, anything malformed returns undefined. */
export function copyProviderStatus(value: unknown): ProviderWireStatus | undefined {
    if (!isPlainRecord(value) || typeof value.state !== "string" || !STATUS_STATES.has(value.state)) return undefined;
    const status: ProviderWireStatus = { state: value.state as ProviderWireStatus["state"] };
    if (value.text !== undefined) {
        if (typeof value.text !== "string") return undefined;
        status.text = value.text.slice(0, MAX_STATUS_TEXT);
    }
    if (value.detail !== undefined) {
        if (typeof value.detail !== "string") return undefined;
        status.detail = value.detail.slice(0, MAX_STATUS_DETAIL);
    }
    if (value.progress !== undefined) {
        const progress = value.progress;
        if (!isPlainRecord(progress)
            || typeof progress.loaded !== "number"
            || !Number.isFinite(progress.loaded) || progress.loaded < 0
            || (progress.total !== undefined
                && (typeof progress.total !== "number"
                    || !Number.isFinite(progress.total) || progress.total < 0))) return undefined;
        status.progress = { loaded: progress.loaded };
        if (typeof progress.total === "number") status.progress.total = progress.total;
    }
    if (value.rate !== undefined) {
        if (typeof value.rate !== "number" || !Number.isFinite(value.rate) || value.rate < 0) return undefined;
        status.rate = value.rate;
    }
    return status;
}
