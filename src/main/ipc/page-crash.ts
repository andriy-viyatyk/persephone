import type { WebContents } from "electron";
import { PAGE_CRASHED_MESSAGE } from "../../shared/browser-page-globals";
import { onWebContentsGone } from "./webcontents-lifetime";

/** Runs `work`, which asks the page's process; fails instead of waiting when that process is or goes away. */
export function whileAlive<T>(contents: WebContents, work: () => Promise<T>): Promise<T> {
    if (contents.isCrashed()) return Promise.reject(new Error(PAGE_CRASHED_MESSAGE));
    return new Promise<T>((resolve, reject) => {
        const stop = onWebContentsGone(contents, () => reject(new Error(PAGE_CRASHED_MESSAGE)),
            { events: ["render-process-gone", "destroyed"] });
        work().then(
            (value) => { stop(); resolve(value); },
            (error: unknown) => { stop(); reject(error); },
        );
    });
}
