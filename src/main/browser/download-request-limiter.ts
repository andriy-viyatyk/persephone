import type { WebContents } from "electron";
import { webOrigin } from "./popup-gate";
import type { UserActivation } from "./user-activation";

interface PageDownloads {
    /** Origins that used their free download since the last renewal. */
    spent: Set<string>;
    notified: boolean;
    activation?: UserActivation;
    /** The pending navigation was started by the app (address bar, reload, back/forward, agent) or followed a gesture. */
    renews: boolean;
}

const originKey = (url: string): string => webOrigin(url) ?? "";

/**
 * Decides whether a browser page may start a download (Chrome's "automatic downloads" rule).
 *
 * A page may start one download on its own per origin; every further one needs a fresh user gesture in
 * the page, consumed by that download. The allowance renews when the tab commits a navigation started by
 * Persephone or by a gesture, so a page cannot renew it by reloading or navigating itself; another origin
 * has its own. A blocked attempt is reported to the user once per document.
 */
export class DownloadRequestLimiter {
    private readonly pages = new WeakMap<WebContents, PageDownloads>();

    /** `activation` undefined: the contents has no gesture source (a pending page), so only the free download is available. */
    allow(contents: WebContents, activation: UserActivation | undefined): boolean {
        const page = this.page(contents);
        page.activation = activation;
        const origin = originKey(contents.getURL());
        if (!activation?.consume() && page.spent.has(origin)) return false;
        page.spent.add(origin);
        return true;
    }

    /** True for the first blocked download of the current document. */
    shouldNotify(contents: WebContents): boolean {
        const page = this.page(contents);
        if (page.notified) return false;
        page.notified = true;
        return true;
    }

    private page(contents: WebContents): PageDownloads {
        let page = this.pages.get(contents);
        if (!page) {
            const state: PageDownloads = { spent: new Set(), notified: false, renews: false };
            page = state;
            this.pages.set(contents, state);
            contents.on("did-start-navigation", (details) => {
                if (!details.isMainFrame || details.isSameDocument) return;
                state.renews = !details.initiator || state.activation?.isActive() === true; // isActive() does not consume
            });
            contents.on("did-navigate", (_event, url) => {
                if (state.renews) state.spent.clear();
                state.renews = false;
                if (!state.spent.has(originKey(url))) state.notified = false;
            });
        }
        return page;
    }
}

export const downloadRequestLimiter = new DownloadRequestLimiter();
