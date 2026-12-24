import type { PageModel } from "./PageModel";

export type PageLoadState =
    | { status: "ready" }
    | { status: "loading" }
    | { status: "waiting" | "error"; message?: string };

/** What a page can show: its restore comes first, then the load of its main editor's document. */
export function pageLoadState(page: PageModel): PageLoadState {
    const restore = page.restore.state.get();
    if (restore.status === "loading") return { status: "loading" };
    if (restore.status === "error") return { status: "error", message: restore.error };
    const error = page.mainEditor?.contentHost?.loadError;
    if (!error) return { status: "ready" };
    return error.retrying ? { status: "loading" } : { status: error.kind, message: error.message };
}

/** Fires on restore, main editor and document load changes. */
export function subscribePageLoadState(page: PageModel, changed: () => void): () => void {
    let host = page.mainEditor?.contentHost;
    let releaseHost = host?.source.loadError.subscribe(changed);
    const rebind = () => {
        const next = page.mainEditor?.contentHost;
        if (next !== host) {
            releaseHost?.();
            host = next;
            releaseHost = next?.source.loadError.subscribe(changed);
        }
        changed();
    };
    const releaseRestore = page.restore.state.subscribe(rebind);
    const releasePage = page.state.subscribe(rebind);
    return () => {
        releaseRestore();
        releasePage();
        releaseHost?.();
    };
}

export function retryPageLoad(page: PageModel): void {
    if (page.restore.state.get().status === "error") void page.restore.retry?.();
    else void page.mainEditor?.contentHost?.io.retryByUser();
}
