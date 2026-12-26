import type { BrowserEditor } from "./BrowserEditor";
import { PAGE_CRASHED_MESSAGE } from "../../../shared/browser-page-globals";
import { CdpSession } from "../../automation/CdpSession";
import type { IAutomationCapabilities, IAutomationTarget, IMutableTabTarget, INavigableTarget, IRenderLease, ISyntheticInputHost, ITargetTab } from "../../automation/types";
import { createInputSession } from "../../automation/input-session";
import { offstageLeases } from "../../components/page-manager/offstage-leases";

/**
 * Lightweight automation adapter for BrowserEditor.
 * Exposes only what the automation layer needs — navigation, tabs, and CDP.
 * Follows the same sub-model pattern as BrowserWebviewModel.
 */
export class BrowserTargetModel implements IAutomationTarget, ISyntheticInputHost, INavigableTarget, IMutableTabTarget {
    constructor(private readonly model: BrowserEditor) {}

    get id(): string {
        return this.model.id;
    }

    readonly automationCapabilities: IAutomationCapabilities = {
        forcedHover: true,
        verifiesClicks: true,
        guardsNativeDrag: false,
        rootFrameDepth: 0,
    };

    async ensureReady(tabId?: string): Promise<void> {
        const id = tabId || this.model.state.get().activeTabId;
        if (this.model.popups.has(id)) return;
        if (!this.model.state.get().tabs.some((tab) => tab.id === id)) throw new Error(`Unknown, closed, or foreign browser target "${id}".`);
        // A page that crashed before `dom-ready` never becomes ready; main refuses its reads.
        if (this.model.findTab(id)?.crashed) return;
        const ready = this.model.webview.waitForLoaded(id);
        this.model.tabs.materialize(id);
        await ready;
    }

    get pageId(): string | undefined {
        return this.model.page?.id;
    }

    /** The application page and the inner tab. A pop-up is a window of its own. */
    acquireRender(tabId?: string): IRenderLease {
        const id = tabId || this.model.state.get().activeTabId;
        if (this.model.popups.has(id)) return { element: (): undefined => undefined, release: (): void => undefined };
        const releases = [this.pageId, id].filter((key): key is string => !!key).map(key => offstageLeases.acquire(key));
        return {
            element: () => this.model.webview.get(id),
            release: () => releases.forEach(release => release()),
        };
    }

    cdp(tabId?: string): CdpSession {
        const state = this.model.state.get();
        const targetTab = tabId || state.activeTabId;
        return new CdpSession(this.registrationKey(targetTab));
    }

    inputCdp(tabId?: string, sessionId?: string) {
        return createInputSession(this.cdp(tabId), sessionId);
    }

    automationContextMenu(tabId: string | undefined, phase: "arm" | "release"): string | undefined {
        const targetTabId = tabId ?? this.model.state.get().activeTabId;
        if (!targetTabId || this.model.popups.has(targetTabId) || !this.model.findTab(targetTabId)) return undefined;
        if (phase === "arm") this.model.automationMenuGuard.arm(targetTabId);
        else this.model.automationMenuGuard.release(targetTabId);
        return targetTabId;
    }

    async focusWebview(tabId?: string): Promise<void> {
        const state = this.model.state.get();
        const targetTab = tabId || state.activeTabId;
        if (this.model.popups.has(targetTab)) {
            // Awaited: input sent before the popup window is raised and has drawn a frame can be
            // dropped silently (the click "succeeds" and the page never sees it).
            await this.model.popups.focus(targetTab).catch((): undefined => undefined);
            return;
        }
        const webview = this.model.webview.get(targetTab);
        webview?.focus();
    }

    async insertText(text: string, tabId?: string): Promise<void> {
        const state = this.model.state.get();
        const targetTab = tabId || state.activeTabId;
        await this.ensureReady(targetTab);
        if (this.model.popups.has(targetTab)) {
            await this.model.popups.insertText(targetTab, text);
            return;
        }
        if (this.model.findTab(targetTab)?.crashed) throw new Error(PAGE_CRASHED_MESSAGE);
        const webview = this.model.webview.get(targetTab);
        if (!webview) throw new Error("Browser tab webview is not ready.");
        if (webview) {
            webview.focus();
            await webview.insertText(text);
        }
    }

    navigate(url: string): void {
        this.model.navigation.navigate(url);
    }

    back(): void {
        this.model.webview.goBack();
    }

    forward(): void {
        this.model.webview.goForward();
    }

    reload(): void {
        this.model.webview.reload();
    }

    get tabs(): ReadonlyArray<ITargetTab> {
        const state = this.model.state.get();
        return [...state.tabs.map(t => ({
            id: t.id,
            url: t.url,
            title: t.pageTitle,
            loading: t.loading,
            active: t.id === state.activeTabId,
        })), ...this.model.popups.list().map(popup => ({
            id: popup.id, url: popup.url, title: popup.title, loading: popup.loading, active: false,
        }))];
    }

    get activeTab(): ITargetTab | undefined {
        const tab = this.model.activeTab;
        if (!tab) return undefined;
        return {
            id: tab.id,
            url: tab.url,
            title: tab.pageTitle,
            loading: tab.loading,
            active: true,
        };
    }

    addTab(url?: string): string {
        return this.model.addTab(url);
    }

    closeTab(tabId?: string): void {
        const id = tabId || this.model.state.get().activeTabId;
        this.model.tabs.closeTab(id);
    }

    switchTab(tabId: string): void {
        if (this.model.popups.has(tabId)) throw new Error("switchTab() accepts browser tab IDs; popup IDs cannot be switched in the tab strip.");
        if (!this.model.findTab(tabId)) throw new Error(`Unknown browser tab "${tabId}".`);
        this.model.tabs.switchTab(tabId);
    }

    isPopup(id: string): boolean { return this.model.popups.has(id); }

    assertTabId(id: string, method: string): void {
        if (this.model.popups.has(id)) throw new Error(`${method} accepts browser tab IDs; popup IDs are not supported.`);
        if (!this.model.findTab(id)) throw new Error(`${method} received an unknown browser tab ID "${id}".`);
    }

    /** Throws "Invalid browser tab options" unless `options` is undefined or an object whose tabId is undefined or a string. */
    assertTabOptions(options: unknown): void {
        if (options === undefined) return;
        if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("Invalid browser tab options");
        const tabId = (options as { tabId?: unknown }).tabId;
        if (tabId !== undefined && typeof tabId !== "string") throw new Error("Invalid browser tab options");
    }

    /**
     * Validates `{ tabId? }`, defaults to the active tab, asserts the id: the shared start of every tab-scoped member.
     * Sites with their own order and labels (routes, download, clipboard, clock, storage state) are candidates for the
     * gate helper of US-2356.
     */
    resolveTabOption(options: { tabId?: string } | undefined, method: string): string {
        this.assertTabOptions(options);
        const tabId = options?.tabId ?? this.model.state.get().activeTabId;
        if (!tabId) throw new Error("No active browser tab.");
        this.assertTabId(tabId, method);
        return tabId;
    }

    private registrationKey(id: string): string {
        if (this.model.popups.has(id)) return this.model.popups.key(id);
        if (!this.model.findTab(id)) throw new Error(`Unknown, closed, or foreign browser target "${id}".`);
        return this.model.guest.key(id);
    }
}
