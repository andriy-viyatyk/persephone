import { errMessage } from "../../shared/utils";

/** One thing to release when the app exits. */
export interface Disposer {
    readonly name: string;
    dispose(): void | Promise<void>;
}

/**
 * The one owner of the main process's start, quit and disposal state: a launch from outside is held
 * until the app has started and while a quit is in progress, and everything is disposed once.
 */
class AppLifecycle {
    private started = false;
    private quitting = false;
    private disposing = false;
    private disposed = false;
    private disposal: Promise<void> | undefined;
    private held: Array<() => void> = [];
    private readonly quitStartedListeners: Array<() => void> = [];
    private readonly quitCancelledListeners: Array<() => void> = [];

    get isQuitting(): boolean { return this.quitting; }
    get isDisposing(): boolean { return this.disposing; }
    get isDisposed(): boolean { return this.disposed; }

    markStarted(): void {
        this.started = true;
        this.runHeld();
    }

    /** Runs a launch now, or holds it. Returns false when a quit holds it. */
    launch(run: () => void): boolean {
        if (this.disposing) {
            console.warn("A launch was dropped: the app is exiting.");
            return true;
        }
        if (this.started && !this.quitting) {
            this.runLaunch(run);
            return true;
        }
        this.held.push(run);
        return !this.quitting;
    }

    beginQuit(): void {
        if (this.quitting) return;
        this.quitting = true;
        for (const listener of this.quitStartedListeners) {
            try {
                listener();
            } catch (error) {
                console.warn(`Quit listener failed: ${errMessage(error)}`);
            }
        }
    }

    /** Runs as the quit begins, before any window is asked about unsaved changes. */
    onQuitStarted(listener: () => void): void {
        this.quitStartedListeners.push(listener);
    }

    /** False when no quit is in progress or it can no longer be cancelled. */
    cancelQuit(): boolean {
        if (!this.quitting || this.disposing) return false;
        this.quitting = false;
        for (const listener of this.quitCancelledListeners) listener();
        this.runHeld();
        return true;
    }

    onQuitCancelled(listener: () => void): void {
        this.quitCancelledListeners.push(listener);
    }

    /** Starts every disposer in list order, then `drain`; gives up after `limitMs`. Runs once. */
    dispose(disposers: readonly Disposer[], drain: () => Promise<unknown>, limitMs: number): Promise<void> {
        this.disposal ??= this.runDisposal(disposers, drain, limitMs);
        return this.disposal;
    }

    private async runDisposal(
        disposers: readonly Disposer[],
        drain: () => Promise<unknown>,
        limitMs: number,
    ): Promise<void> {
        this.disposing = true;
        this.quitting = true;
        if (this.held.length) console.warn(`Held launches dropped on exit: ${this.held.length}`);
        this.held = [];

        const pending = new Set<string>();
        // An async callback runs up to its first await inside `map`: every disposer has started
        // before the limit does, and a synchronous throw is caught.
        const started = disposers.map(async ({ name, dispose }) => {
            pending.add(name);
            try {
                await dispose();
            } catch (error) {
                console.warn(`Disposal of "${name}" failed: ${errMessage(error)}`);
            }
            pending.delete(name);
        });
        const work = Promise.all(started)
            .then(drain)
            .then((): void => undefined, (error: unknown) => {
                console.warn(`Pending writes were not finished: ${errMessage(error)}`);
            });

        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<void>((resolve) => {
            timer = setTimeout(() => {
                console.warn(`Disposal timed out; still pending: ${[...pending].join(", ") || "pending writes"}`);
                resolve();
            }, limitMs);
        });
        await Promise.race([work, limit]);
        clearTimeout(timer);
        this.disposed = true;
    }

    private runHeld(): void {
        while (this.started && !this.quitting && this.held.length) {
            const run = this.held.shift();
            if (run) this.runLaunch(run);
        }
    }

    private runLaunch(run: () => void): void {
        try {
            run();
        } catch (error) {
            console.warn(`Launch failed: ${errMessage(error)}`);
        }
    }
}

export const appLifecycle = new AppLifecycle();
