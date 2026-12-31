import { notify, showProgress as showKitProgress, type Progress, type ProgressOptions } from "@persephone-ui/core";

/**
 * Handle returned by createProgress(). Allows updating the label
 * and showing the overlay for a promise.
 */
export interface ProgressHandle {
    label: string;
    /**
     * Covers the window while the promise is pending, and returns the same promise. Work that is done within 300 ms
     * shows nothing.
     */
    show<T>(promise: Promise<T>): Promise<T>;
}

export interface CancelableProgressHandle extends ProgressHandle {
    readonly signal: AbortSignal;
    cancel(): void;
}

/** What is covered, and what beside it can't be used meanwhile. The buttons of the window have to stay usable. */
export type ProgressPlace = Pick<ProgressOptions, "over" | "beside" | "onFocusLost">;

let findPlace: (() => ProgressPlace) | undefined;

/** Without it the whole window is covered, with its buttons. */
export function setProgressPlace(find: () => ProgressPlace): void {
    findPlace = find;
}

/**
 * @example
 * const progress = createProgress("Loading files...");
 * await progress.show(run()); // `run` sets progress.label meanwhile
 */
export function createProgress(label: string): ProgressHandle;
export function createProgress(label: string, options: { canCancel: true }): CancelableProgressHandle;
export function createProgress(label: string, options?: { canCancel: true }): ProgressHandle | CancelableProgressHandle {
    let text = label;
    let shown: Progress | undefined;
    const controller = new AbortController();
    return {
        signal: controller.signal,
        cancel: () => controller.abort(),
        get label() { return text; },
        set label(value: string) {
            text = value;
            if (shown) shown.text = value;
        },
        show<T>(promise: Promise<T>): Promise<T> {
            return showKitProgress((progress) => {
                shown = progress;
                progress.signal.addEventListener("abort", () => controller.abort());
                return promise;
            }, { ...findPlace?.(), text, canCancel: options?.canCancel });
        },
    };
}

/** Covers the window while the promise is pending, and returns the same promise. */
export function showProgress<T>(promise: Promise<T>, label: string): Promise<T> {
    return createProgress(label).show(promise);
}

/** A short notification that goes by itself. */
export function notifyProgress(label: string, timeout = 2000): void {
    const notification = notify(label, { stays: true });
    setTimeout(() => notification.close(), timeout);
}

/** Covers the window at once, until `release` is called. */
export function addScreenLock(): { release: () => void } {
    let release = (): void => undefined;
    void showKitProgress(new Promise<void>((resolve) => { release = resolve; }), { ...findPlace?.(), text: "", delay: 0 });
    return { release: () => release() };
}
