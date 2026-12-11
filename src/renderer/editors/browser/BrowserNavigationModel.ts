import { settings } from "../../api/settings";
import { searchHistoryManager } from "./browser-search-history";
import { isPrivateBrowserSession } from "./agent-access";
import { SEARCH_ENGINES, detectSearchEngine, type SearchEngine } from "./search-engines";
import { DEFAULT_URL, type BrowserTabData } from "./browser-state";
import type { BrowserEditor } from "./BrowserEditor";

/** Address resolution, search engines, tab navigation and per-tab navigation history for one browser page. */
export class BrowserNavigationModel {
    /** Newest-first navigation history kept per tab. */
    private static readonly NAV_HISTORY_LIMIT = 100;

    constructor(private readonly model: BrowserEditor) {}

    getSearchEngine(): SearchEngine {
        const id = this.model.state.get().searchEngineId;
        return SEARCH_ENGINES.find((e) => e.id === id) || SEARCH_ENGINES[0];
    }

    private get searchEngineSettingKey(): "browser-search-engine" | "browser-private-search-engine" {
        const s = this.model.state.get();
        return isPrivateBrowserSession(s) ? "browser-private-search-engine" : "browser-search-engine";
    }

    applyRememberedSearchEngine(): void {
        const engineId = settings.get(this.searchEngineSettingKey);
        this.model.state.update((s) => { s.searchEngineId = engineId; });
    }

    setSearchEngine = (engineId: string) => {
        this.model.state.update((s) => { s.searchEngineId = engineId; });
        settings.set(this.searchEngineSettingKey, engineId);
    };

    switchSearchEngine = (engineId: string) => {
        const s = this.model.state.get();
        const currentUrl = this.model.currentUrl || "";
        const detected = detectSearchEngine(currentUrl);
        this.setSearchEngine(engineId);
        const query = detected?.query || s.lastSearchQuery;
        if (detected && query) {
            const newEngine = SEARCH_ENGINES.find((e) => e.id === engineId);
            if (newEngine) {
                const newUrl = newEngine.searchUrl.replace("%s", encodeURIComponent(query));
                this.navigate(newUrl);
            }
        }
    };

    navigate = (url: string) => {
        const normalizedUrl = this.resolveAddressInput(url);
        if (!normalizedUrl) return;

        const tab = this.model.activeTab;
        if (!tab) return;
        this.model.state.update((state) => {
            const active = state.tabs.find((item) => item.id === tab.id);
            if (active) active.homeUrl = normalizedUrl;
        });
        if (!this.model.webview.get(tab.id)) this.setFutureUrl(tab.id, normalizedUrl);
        this.model.urlBar.syncFromUrl(normalizedUrl);
        this.model.webview.load(tab.id, normalizedUrl);
    };

    /** Set the URL that a tab without a guest will use as its future webview source. */
    setFutureUrl = (internalTabId: string, url: string): void => {
        if (this.model.webview.get(internalTabId)) return;
        this.model.state.update((state) => {
            const tab = state.tabs.find((item) => item.id === internalTabId);
            if (tab) tab.url = url;
        });
    };

    /** Commit the URL reported by Chromium, the only runtime URL write for an attached guest. */
    commitNavigation = (internalTabId: string, url: string, updates: Partial<Pick<BrowserTabData, "canGoBack" | "canGoForward" | "favicon">>): void => {
        let active = false;
        this.model.state.update((state) => {
            const tab = state.tabs.find((item) => item.id === internalTabId);
            if (!tab) return;
            tab.url = url;
            if (updates.canGoBack !== undefined) tab.canGoBack = updates.canGoBack;
            if (updates.canGoForward !== undefined) tab.canGoForward = updates.canGoForward;
            if (updates.favicon !== undefined) tab.favicon = updates.favicon;
            active = internalTabId === state.activeTabId;
        });
        if (active) this.model.urlBar.syncFromUrl(url);
    };

    /** Normalize address input and record searches; blank input resolves to an empty string. */
    resolveAddressInput = (url: string): string => {
        let normalizedUrl = url.trim();
        if (!normalizedUrl) return "";

        // Convert pasted Windows paths to file URLs.
        if (
            /^[a-zA-Z]:[\\/]/.test(normalizedUrl) ||
            normalizedUrl.startsWith("\\\\")
        ) {
            try {
                const { pathToFileURL } = require("url") as typeof import("url");
                normalizedUrl = pathToFileURL(normalizedUrl).href;
            } catch {
                // Fall through to the existing search/scheme heuristic.
            }
        }

        const isHostWithPort = /^[^:/\s]+:\d+(?:\/|$)/.test(normalizedUrl);
        const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(normalizedUrl) && !isHostWithPort;

        if (!hasScheme) {
            if (
                normalizedUrl.includes(".") &&
                !normalizedUrl.includes(" ")
            ) {
                normalizedUrl = "https://" + normalizedUrl;
            } else {
                const engine = this.getSearchEngine();
                this.model.state.update((s) => { s.lastSearchQuery = normalizedUrl; });
                searchHistoryManager.forSession(this.model.state.get())?.add(normalizedUrl);
                normalizedUrl = engine.searchUrl.replace(
                    "%s",
                    encodeURIComponent(normalizedUrl),
                );
            }
        }
        return normalizedUrl;
    };

    /** Navigate the active tab to its home URL. */
    goHome = () => {
        const tab = this.model.activeTab;
        if (tab?.homeUrl) {
            this.navigate(tab.homeUrl);
        }
    };

    /** Record a navigation in the tab's history and add hostname to search history. */
    addNavHistory = (internalTabId: string, url: string) => {
        if (!url || url === DEFAULT_URL) return;
        this.model.state.update((s) => {
            const tab = s.tabs.find((item) => item.id === internalTabId);
            if (!tab) return;
            tab.navHistory = [
                url,
                ...tab.navHistory.filter((u) => u !== url),
            ].slice(0, BrowserNavigationModel.NAV_HISTORY_LIMIT);
        });
        // Add hostname to the profile's search history; a private session has none.
        const storage = searchHistoryManager.forSession(this.model.state.get());
        if (storage) {
            try {
                const hostname = new URL(url).hostname;
                if (hostname) void storage.add(hostname);
            } catch { /* invalid URL */ }
        }
    };
}
