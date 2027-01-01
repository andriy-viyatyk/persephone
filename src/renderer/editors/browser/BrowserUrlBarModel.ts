import {
    detectSearchEngine,
    SEARCH_ENGINES,
} from "./search-engines";
import { searchHistoryManager } from "./browser-search-history";
import type { MenuItem } from "../../core/events/context-menu";
import { ContextMenuEvent } from "../../api/events/events";
import { t } from "../../../shared/i18n/t";
import type { BrowserEditor } from "./BrowserEditor";
import { TComponentState } from "../../core/state/state";
import { DEFAULT_URL, getDefaultBrowserUrlBarState, type BrowserUrlBarState } from "./browser-state";
import { stripUrlUserinfo } from "./url-display";
import { hasWords, isRestoringFocus, searchWords } from "@persephone-ui/core";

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
    private suggestions: { readonly isOpen: boolean; readonly isAtItem: boolean } | undefined;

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

    /** The list below the input, which has the arrow keys. Used in the view. */
    setSuggestions = (suggestions: { readonly isOpen: boolean; readonly isAtItem: boolean } | undefined): void => {
        this.suggestions = suggestions;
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

    /**
     * A blank tab asks the user for an address, unless one is on its way: `navigate` has it before Chromium reports it,
     * and a Tor page keeps it until Tor is connected.
     */
    get asksForAddress(): boolean {
        const tab = this.model.activeTab;
        if (tab?.url && tab.url !== DEFAULT_URL) return false;
        return !(tab && this.model.navigation.isAddressOnItsWay(tab.id)) && !this.model.tor.hasPendingUrl;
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
        const words = searchWords(s.urlInput);
        return s.searchEntries.filter((entry) => hasWords(entry, words));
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
        if (this.suggestions?.isOpen && e.key === "Escape") {
            e.preventDefault();
            this.closeSuggestions();
            return;
        }
        // The user has gone to one of the suggestions with the arrow keys: the list takes it.
        if (this.suggestions?.isAtItem && e.key === "Enter") return;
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

    closeSuggestions = () => {
        this.state.update((s) => {
            s.suggestionsOpen = false;
        });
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

    /**
     * Typing always asks for suggestions. The focus alone isn't enough: a new tab, a navigation and Escape close
     * them while the field keeps it. Without a match the view shows none.
     */
    handleUrlChange = (value: string) => {
        if (!this.state.get().suggestionsOpen) this.loadSearchEntries();
        this.state.update((s) => {
            s.urlInput = value;
            s.userHasTyped = true;
            s.suggestionsOpen = true;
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
