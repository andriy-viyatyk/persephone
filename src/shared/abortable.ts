import { codedError } from "./coded-error";

/**
 * Races `promise` against `signal`: rejects with `signal.reason` (or a coded "cancelled") when the signal aborts
 * first, otherwise follows `promise`. Settles once and always detaches its abort listener.
 */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        promise.catch((): void => undefined); // The source is abandoned; its later rejection must not surface as unhandled.
        return Promise.reject(signal.reason ?? codedError("cancelled"));
    }
    return new Promise<T>((resolve, reject) => {
        let settled = false;
        const settle = (complete: () => void): void => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            complete();
        };
        const onAbort = (): void => settle(() => reject(signal.reason ?? codedError("cancelled")));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then((value) => settle(() => resolve(value)), (error: unknown) => settle(() => reject(error)));
    });
}
