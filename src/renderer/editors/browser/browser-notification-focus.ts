import { api } from "../../../ipc/renderer/api";
import type { BrowserEditor } from "./BrowserEditor";

/** Presents the owning app page and internal tab for a click from a live guest. One per editor, owned by the guest-message router. */
export class BrowserNotificationFocus {
    constructor(private readonly model: BrowserEditor) {}

    show(tabId: string, webview: Electron.WebviewTag): void {
        const pageId = this.model.page?.id;
        if (!pageId || !this.isCurrent(tabId, webview, pageId)) return;
        // No cache: a click is rare, and a cached index could go stale if the editor outlives a window move.
        void api.getWindowIndex().then(
            (index) => this.present(index, tabId, webview, pageId),
            (): undefined => undefined,
        );
    }

    private present(windowIndex: number, tabId: string, webview: Electron.WebviewTag, pageId: string): void {
        if (!this.isCurrent(tabId, webview, pageId)) return;
        void api.showWindowPage(windowIndex, pageId);
        this.model.tabs.switchTab(tabId);
    }

    private isCurrent(tabId: string, webview: Electron.WebviewTag, pageId: string): boolean {
        return this.model.page?.id === pageId
            && this.model.findTab(tabId) !== undefined
            && webview.isConnected
            && this.model.webview.isRegistered(tabId)
            && this.model.webview.get(tabId) === webview;
    }
}
