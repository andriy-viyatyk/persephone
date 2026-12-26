/** The plumbing of an automation wait: one result, one clock, and the cleanups of whatever armed it. */
import type { WebContents } from "electron";

export interface PendingWait<T> {
    readonly token: string;
    readonly promise: Promise<T>;
    readonly ended: boolean;
    /** The first call wins: it stops the clock and runs the cleanups. */
    finish(error?: Error, result?: T): void;
    /** Runs at once when the wait has already ended, so a late arm step leaves nothing behind. */
    onEnd(cleanup: () => void): void;
}

/** The timeout counts from here, so arming is part of it. */
export function createWait<T>(timeoutMs: number, timeoutError: () => Error): PendingWait<T> {
    let resolve!: (result: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    // The wait can fail before the caller awaits it.
    promise.catch((): void => undefined);
    const cleanups: Array<() => void> = [];
    let ended = false;
    const finish = (error?: Error, result?: T): void => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        for (const cleanup of cleanups.splice(0)) cleanup();
        if (error) reject(error); else resolve(result as T);
    };
    const timer = setTimeout(() => finish(timeoutError()), timeoutMs);
    return {
        token: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        promise,
        get ended() { return ended; },
        finish,
        onEnd: (cleanup) => { if (ended) cleanup(); else cleanups.push(cleanup); },
    };
}

/**
 * Returns when `arm` has armed the wait, or when the wait has ended without it: a page that answers nothing must not
 * hold the caller. `arm` then goes on in the background and checks `wait.ended` after each await.
 */
export async function armWithin<T>(wait: PendingWait<T>, wc: WebContents, arm: () => Promise<void>, cancelled: () => Error): Promise<void> {
    try {
        await Promise.race([arm(), wait.promise.then((): void => undefined, (): void => undefined)]);
    } catch (error: unknown) {
        if (wc.isDestroyed()) wait.finish(cancelled());
        if (!wait.ended) throw error;
    }
}
