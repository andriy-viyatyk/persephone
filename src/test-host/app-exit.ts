import { APP_EXIT_SETTLE_MS } from "./timeouts.js";

/** What is known about the app process that the runner started. */
export interface AppProcess {
    exit: Promise<unknown>;
    exited?: string | number | null;
    /** The runner itself asked the app to close, so its exit is not a crash. */
    stopRequested?: boolean;
    logFile?: string;
    /** Built once, so every later call reports the same crash with the same text. */
    crash?: AppExitedError;
}

export class AppExitedError extends Error {}

/** Whether the promise settled (resolved or rejected) within the time limit. */
export async function settlesWithin(promise: Promise<unknown> | undefined, ms: number): Promise<boolean> {
    if (!promise) return true;
    let timer: NodeJS.Timeout | undefined;
    const settled = promise.then(() => true, () => true);
    const timedOut = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
    try { return await Promise.race([settled, timedOut]); }
    finally { clearTimeout(timer); }
}

export function describeExit(exited: string | number | null | undefined): string {
    if (typeof exited === "string") return `signal ${exited}`;
    // Windows reports a crash as a status number that is known by its hex form.
    const hex = typeof exited === "number" && exited >= 0x80000000 ? ` (0x${exited.toString(16).toUpperCase()})` : "";
    return `code ${exited}${hex}`;
}

const crashed = (app: AppProcess): boolean => app.exited !== undefined && !app.stopRequested;

function crashError(app: AppProcess, when: "before" | "during", step: string): AppExitedError {
    const output = app.logFile ? `Its output is in ${app.logFile}.` : "Its output was not saved (--log writes no app-main.log).";
    return app.crash ??= new AppExitedError(`The app under test exited (${describeExit(app.exited)}) ${when} ${step}. ${output}`);
}

/** Run one request to the app; a crash of the app ends it at once instead of at its timeout. */
export async function untilAppExit<T>(app: AppProcess | undefined, during: () => string, operation: () => Promise<T>): Promise<T> {
    if (!app) return operation();
    if (crashed(app)) throw crashError(app, "before", during());
    let settled = false;
    const crash = app.exit.then(() => {
        // A call that has ended must not name its step as the one that was waiting. An exit that the runner asked
        // for: the pending request answers by itself.
        if (settled || app.stopRequested) return new Promise<never>(() => {});
        throw crashError(app, "during", during());
    });
    try {
        return await Promise.race([operation(), crash]);
    } catch (error) {
        if (error instanceof AppExitedError || app.stopRequested) throw error;
        // The socket error can arrive before the process reports its exit.
        if (!await settlesWithin(app.exit, APP_EXIT_SETTLE_MS) || !crashed(app)) throw error;
        throw crashError(app, "during", during());
    } finally {
        settled = true;
    }
}
