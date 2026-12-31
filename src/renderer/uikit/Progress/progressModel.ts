import { notify, showProgress as showKitProgress, type Progress } from "@persephone-ui/core";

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
export interface ProgressPlace {
    over: HTMLElement;
    beside: readonly HTMLElement[];
}

/** When the kit covers the page, in ms. */
const COVER_DELAY = 300;

let findPlace: (() => ProgressPlace) | undefined;
let running = 0;
let blocked: HTMLElement[] = [];

/** Without it the whole window is covered, with its buttons. */
export function setProgressPlace(find: () => ProgressPlace): void {
    findPlace = find;
}

/** Blocks what lies beside the cover, as long as anything runs. */
function block(change: 1 | -1): void {
    running += change;
    if (change === 1 && running === 1) {
        blocked = (findPlace?.().beside ?? []).filter((element) => !element.inert);
        for (const element of blocked) element.inert = true;
    } else if (running === 0) {
        for (const element of blocked) element.inert = false;
        blocked = [];
    }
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
            let isBlocked = false;
            const timer = setTimeout(() => { isBlocked = true; block(1); }, COVER_DELAY);
            const end = () => {
                clearTimeout(timer);
                if (isBlocked) block(-1);
            };
            void promise.then(end, end);
            return showKitProgress((progress) => {
                shown = progress;
                progress.signal.addEventListener("abort", () => controller.abort());
                return promise;
            }, { text, over: findPlace?.().over, canCancel: options?.canCancel });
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

/** Covers the window until `release` is called. */
export function addScreenLock(): { release: () => void } {
    let release = (): void => undefined;
    void showProgress(new Promise<void>((resolve) => { release = resolve; }), "");
    return { release: () => release() };
}
