import { api } from "../../../ipc/renderer/api";
import { pages } from "../pages";
import { isSessionOnlyPage } from "../pages/page-session-privacy";

/**
 * Tells main whether the page that a copy would come from is private or session only. Main knows its browser guests,
 * but not which page a window shows. The source is the pane that last had focus or the selection, else the focused page.
 */
export class CopySourcePrivacyService {
    private focusedId: string | undefined;
    private paneId: string | undefined;
    private sent: boolean | undefined;
    private unsubscribePage: (() => void) | undefined;

    async init(): Promise<void> {
        // Process-lifetime subscriptions, like the other startup services.
        pages.state.subscribe(() => this.refresh());
        document.addEventListener("focusin", (event) => this.takePane(event.target as Node | null));
        document.addEventListener("selectionchange", () => this.takePane(document.getSelection()?.anchorNode ?? null));
        this.refresh();
    }

    private takePane(node: Node | null): void {
        const element = node instanceof Element ? node : node?.parentElement;
        const id = element?.closest<HTMLElement>('[data-name="page-slot"]')?.dataset.pageId;
        // Focus outside a pane (a menu, a dialog, the sidebar) keeps the last one.
        if (!id || id === this.paneId || !pages.query.isPageVisible(id)) return;
        this.paneId = id;
        this.refresh();
    }

    private refresh(): void {
        const focused = pages.query.focusedPage;
        if (focused?.id !== this.focusedId) {
            this.focusedId = focused?.id;
            this.paneId = undefined;
            this.unsubscribePage?.();
            this.unsubscribePage = focused?.state.subscribe(() => this.refresh());
        }
        // Ungrouping or closing takes the pane away without a focus event.
        if (this.paneId && !pages.query.isPageVisible(this.paneId)) this.paneId = undefined;
        const isPrivate = isSessionOnlyPage(pages.query.findPage(this.paneId) ?? focused);
        if (isPrivate === this.sent) return;
        this.sent = isPrivate;
        void api.setClipboardSourcePrivacy(isPrivate)
            .catch((error: unknown) => console.error("Failed to report the copy source:", error));
    }
}
