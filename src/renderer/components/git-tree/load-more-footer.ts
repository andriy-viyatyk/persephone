/**
 * "Load more · Load all" below the last row of the Git Tree: the option `extraElement` of the grid. It is no cell, so it may
 * have listeners.
 */
import { t } from "../../../shared/i18n/t";

export interface LoadMoreFooter {
    /** Pass to `extraElement` of the grid. */
    readonly element: HTMLElement;
    /** Swap between the two states: a disabled "Loading…" line, or the two links. */
    setLoading(loading: boolean): void;
    dispose(): void;
}

export interface LoadMoreFooterHandlers {
    onLoadMore(): void;
    onLoadAll(): void;
}

/** Build the footer. The caller owns it for the life of the grid and calls `dispose()` on unmount. */
export function createLoadMoreFooter(handlers: LoadMoreFooterHandlers): LoadMoreFooter {
    const element = document.createElement("div");
    element.className = "git-tree-load-more";
    element.dataset.type = "git-tree-load-more";

    // One listener on the root, dispatching by `data-action`, so `setLoading` can replace the
    // children freely without rebinding anything.
    const onClick = (event: MouseEvent): void => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const action = target.closest("[data-action]")?.getAttribute("data-action");
        if (action === "load-more") handlers.onLoadMore();
        else if (action === "load-all") handlers.onLoadAll();
    };
    element.addEventListener("click", onClick);

    let loading: boolean | undefined;

    const setLoading = (next: boolean): void => {
        if (loading === next) return;
        loading = next;
        const item = (label: string, action?: string): HTMLSpanElement => {
            const span = document.createElement("span");
            span.className = "git-tree-load-more-link";
            if (action) span.dataset.action = action;
            else span.dataset.disabled = "";
            span.textContent = label;
            return span;
        };
        if (next) {
            element.replaceChildren(item(t("common.loading")));
        } else {
            const separator = document.createElement("span");
            separator.className = "git-tree-load-more-sep";
            separator.textContent = "·";
            element.replaceChildren(item(t("menus.loadMore"), "load-more"), separator, item(t("menus.loadAll"), "load-all"));
        }
    };

    setLoading(false);

    return {
        element,
        setLoading,
        dispose: () => element.removeEventListener("click", onClick),
    };
}
