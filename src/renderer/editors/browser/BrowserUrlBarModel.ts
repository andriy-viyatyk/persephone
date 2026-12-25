import {
    detectSearchEngine,
    SEARCH_ENGINES,
} from "./search-engines";
import { searchHistoryManager } from "./browser-search-history";
import type { MenuItem } from "../../uikit/Menu/index";
import { ContextMenuEvent } from "../../api/events/events";
import { t } from "../../../shared/i18n/t";
import type { BrowserEditor } from "./BrowserEditor";
import { TComponentState } from "../../core/state/state";
import { getDefaultBrowserUrlBarState, type BrowserUrlBarState } from "./browser-state";
import { stripUrlUserinfo } from "./url-display";
import { isRestoringFocus } from "../../uikit/shared/focus-restore";

/**
 * Manages URL bar input, suggestions dropdown, and search engine selection
 * for the browser editor.
 */
export class BrowserUrlBarModel {
    readonly model: BrowserEditor;
    readonly state = new TComponentState<BrowserUrlBarState>(getDefaultBrowserUrlBarState());

    /** DOM reference for the URL input element. */
    urlInputRef: HTMLInputElement | null = null;
    private focusScheduler: ((select: boolean) => void) | undefined;

    constructor(model: BrowserEditor) {
        this.model = model;
    }

    /** Ref setter for the URL input element. Used in the view. */
    setUrlInputRef = (ref: HTMLInputElement | null) => {
        this.urlInputRef = ref;
    };

    /** Install the owning view's cancellable after-paint focus path. */
    setFocusScheduler = (scheduler: ((select: boolean) => void) | undefined): void => {
        this.focusScheduler = scheduler;
    };

    /** Focus and select all text in the URL input. */
    focusUrlInput = () => {
        this.focusScheduler?.(true);
    };

    /**
     * Sync the URL input from an external source (navigation event, tab switch).
     * Closes suggestions dropdown.
     */
    syncFromUrl = (url: string) => {
        // Userinfo is never shown (as in Chrome): `https://bank.example@evil.test/` would read as the bank.
        const shown = stripUrlUserinfo(url);
        this.state.update((s) => {
            s.urlInput = shown;
            s.suggestionsOpen = false;
            s.userHasTyped = false;
        });
    };

    /** Refresh search entries from the search history storage. */
    loadSearchEntries = () => {
        const storage = this.searchStorage;
        if (storage) {
            this.state.update((s) => {
                s.searchEntries = storage.getAll();
            });
        }
    };

    // =====================================================================
    // Computed Getters
    // =====================================================================

    get searchStorage() {
        return searchHistoryManager.forSession(this.model.state.get());
    }

    get detectedSearch() {
        const { urlInput } = this.state.get();
        return detectSearchEngine(urlInput);
    }

    get isBlankPage() {
        const { urlInput } = this.state.get();
        return !urlInput || urlInput === "about:blank";
    }

    get showSearchEngineSelector() {
        if (this.isBlankPage || this.detectedSearch) return true;
        const { urlInput } = this.state.get();
        if (!urlInput) return false;
        const trimmed = urlInput.trim();
        // Hide for URLs with a protocol scheme
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return false;
        // Show for anything else (search queries, partial text)
        return true;
    }

    get currentEngineName() {
        const detected = this.detectedSearch;
        if (detected) return detected.engine.label;
        const { searchEngineId } = this.model.state.get();
        return SEARCH_ENGINES.find((e) => e.id === searchEngineId)?.label || "Google";
    }

    get suggestionsMode(): "navigation" | "search" {
        const { userHasTyped, urlInput } = this.state.get();
        return (!userHasTyped && urlInput)
            ? "navigation"
            : "search";
    }

    get suggestionsItems(): string[] {
        const s = this.state.get();
        if (!s.suggestionsOpen) return [];
        const mode = this.suggestionsMode;
        if (mode === "navigation") {
            const activeTab = this.model.activeTab;
            return activeTab?.navHistory ?? [];
        }
        const text = s.urlInput.trim();
        if (!text) return s.searchEntries;
        const words = text.toLowerCase().split(/\s+/).filter((w) => w);
        if (!words.length) return s.searchEntries;
        return s.searchEntries.filter((entry) => {
            const lower = entry.toLowerCase();
            return words.every((w) => lower.includes(w));
        });
    }

    get searchEngineMenuItems(): MenuItem[] {
        const detected = this.detectedSearch;
        return SEARCH_ENGINES.map((engine) => ({
            id: engine.id,
            label: engine.label,
            onClick: () => {
                if (detected) {
                    this.model.navigation.switchSearchEngine(engine.id);
                } else {
                    this.model.navigation.setSearchEngine(engine.id);
                }
            },
        }));
    }

    // =====================================================================
    // Event Handlers
    // =====================================================================

    handleUrlKeyDown = (e: KeyboardEvent) => {
        const s = this.state.get();
        const items = this.suggestionsItems;

        if (s.suggestionsOpen && items.length > 0) {
            switch (e.key) {
                case "ArrowDown":
                    e.preventDefault();
                    this.state.update((st) => {
                        st.hoveredIndex = Math.min(st.hoveredIndex + 1, items.length - 1);
                    });
                    return;
                case "ArrowUp":
                    e.preventDefault();
                    this.state.update((st) => {
                        st.hoveredIndex = Math.max(st.hoveredIndex - 1, -1);
                    });
                    return;
                case "Enter":
                    if (s.hoveredIndex >= 0 && s.hoveredIndex < items.length) {
                        e.preventDefault();
                        const value = items[s.hoveredIndex];
                        this.state.update((st) => {
                            st.urlInput = value;
                            st.suggestionsOpen = false;
                        });
                        this.model.navigation.navigate(value);
                        this.urlInputRef?.blur();
                        return;
                    }
                    break;
                case "Escape":
                    e.preventDefault();
                    this.state.update((st) => {
                        st.suggestionsOpen = false;
                    });
                    return;
            }
        }
        if (e.key === "Enter") {
            e.preventDefault();
            this.state.update((st) => {
                st.suggestionsOpen = false;
            });
            this.model.navigation.navigate(s.urlInput);
            this.urlInputRef?.blur();
        } else if (e.key === "Escape") {
            const currentUrl = stripUrlUserinfo(this.model.currentUrl || "");
            this.state.update((st) => {
                st.suggestionsOpen = false;
                st.urlInput = currentUrl;
            });
            this.urlInputRef?.blur();
        }
    };

    handleNavigate = () => {
        this.state.update((s) => {
            s.suggestionsOpen = false;
        });
        const { urlInput } = this.state.get();
        this.model.navigation.navigate(urlInput);
        this.urlInputRef?.blur();
    };

    handleUrlContextMenu = (e: MouseEvent) => {
        const ctxEvent = ContextMenuEvent.fromNativeEvent(e, "browser-url-bar");
        ctxEvent.items.push({
            id: "paste-and-go",
            label: t("browser.toolbarPasteAndGo"),
            startGroup: true,
            onClick: async () => {
                const text = await navigator.clipboard.readText();
                if (text) {
                    this.state.update((s) => {
                        s.urlInput = text;
                    });
                    this.model.navigation.navigate(text);
                }
            },
        });
    };

    handleUrlFocus = () => {
        this.focusScheduler?.(true);
        // Focus given back by a closing menu is not a request for suggestions.
        const restored = isRestoringFocus();
        this.state.update((s) => {
            if (!restored) s.suggestionsOpen = true;
            s.userHasTyped = false;
            s.hoveredIndex = -1;
        });
        this.loadSearchEntries();
    };

    handleUrlBlur = () => {
        // Clear any lingering DOM selection from the URL input so it doesn't
        // leak into global context menus as phantom "selected text".
        window.getSelection()?.removeAllRanges();
        this.state.update((s) => {
            s.suggestionsOpen = false;
        });
    };

    handleUrlChange = (value: string) => {
        this.state.update((s) => {
            s.urlInput = value;
            s.userHasTyped = true;
            s.hoveredIndex = -1;
        });
    };

    handleSuggestionSelect = (value: string) => {
        this.state.update((s) => {
            s.urlInput = value;
            s.suggestionsOpen = false;
        });
        this.model.navigation.navigate(value);
        this.urlInputRef?.blur();
    };

    handleClearVisible = () => {
        const storage = this.searchStorage;
        if (!storage) return;
        storage.removeMany(this.suggestionsItems);
        this.state.update((s) => {
            s.searchEntries = storage.getAll();
        });
    };
}
