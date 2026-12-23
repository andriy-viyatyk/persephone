import { TComponentModel } from "../../core/state/model";
import { exceedsMaxDepth, getPathSuggestions, PathSuggestion } from "./suggestions";
import { nextActiveIndex } from "../shared/list-navigation";
import type { PathInputProps } from "./PathInputProps";

const PATH_INPUT_NAVIGATION_OPTIONS = { wrap: true, page: 1, pageStart: "before-first", pageFallback: "none" } as const;

// =============================================================================
// State
// =============================================================================

export interface PathInputState {
    open: boolean;
    activeIndex: number | null;
}

export const defaultPathInputState: PathInputState = {
    open: false,
    activeIndex: null,
};

// =============================================================================
// Model
// =============================================================================

export class PathInputModel extends TComponentModel<PathInputState, PathInputProps> {
    // --- refs (DOM) ---
    inputRef: HTMLInputElement | null = null;
    private readonly rowRefs = new Map<string, HTMLDivElement>();

    setInputRef = (el: HTMLInputElement | null) => {
        this.inputRef = el;
    };

    setRowRef = (path: string, el: HTMLDivElement | null) => {
        if (el) this.rowRefs.set(path, el);
        else this.rowRefs.delete(path);
    };

    getRowRef = (path: string): HTMLDivElement | undefined => this.rowRefs.get(path);

    // --- internal flags (not state — flipping them must not re-render) ---
    private selectionMade = false;
    private escapeCancelled = false;

    // --- derived ---

    suggestions: PathSuggestion[] = [];
    private suggestionsDeps: [string, string[], string | undefined, number | undefined] | undefined;

    private suggestionsChanged = (props: PathInputProps): boolean => {
        const nextDeps: [string, string[], string | undefined, number | undefined] = [
            props.value,
            props.paths,
            props.separator,
            props.maxDepth,
        ];
        const previous = this.suggestionsDeps;
        this.suggestionsDeps = nextDeps;
        return !previous || nextDeps.some((value, index) => !Object.is(value, previous[index]));
    };

    private applySuggestions = (next: PathSuggestion[]): void => {
        this.suggestions = next;
        const validPaths = new Set(next.map((suggestion) => suggestion.path));
        for (const path of this.rowRefs.keys()) {
            if (!validPaths.has(path)) this.rowRefs.delete(path);
        }
        this.state.update((state) => {
            state.activeIndex = null;
        });
    };

    setProps = (props: PathInputProps): void => {
        if (!this.suggestionsChanged(props)) return;

        const { value, paths, separator = "/", maxDepth } = props;
        this.applySuggestions(
            exceedsMaxDepth(value, separator, maxDepth)
                ? []
                : getPathSuggestions(value, paths, separator),
        );
    };

    // --- handlers ---

    selectSuggestion = (s: PathSuggestion) => {
        const sep = this.props.separator ?? "/";
        if (s.isFolder) {
            this.props.onChange(s.path + sep);
            this.inputRef?.focus();
        } else {
            this.selectionMade = true;
            this.props.onChange(s.path);
            this.state.update((st) => {
                st.open = false;
            });
            this.props.onBlur?.(s.path);
        }
    };

    onInputChange = (v: string) => {
        // A keystroke starts a fresh edit session, so the previous session's leaf selection must
        // not keep suppressing the blur commit -- `onInputBlur` bails out while this flag is set,
        // which would silently drop a value typed after a selection.
        this.selectionMade = false;
        this.props.onChange(v);
        if (!this.props.disabled && !this.props.readOnly && !this.state.get().open) {
            this.state.update((s) => {
                s.open = true;
            });
        }
    };

    onInputClick = () => {
        // Selecting a leaf closes the popover but leaves the input focused, so a second click
        // produces no `focus` event and nothing else would reopen it -- adding several tags in a
        // row meant clicking away and back between every one. A click is an explicit gesture at
        // the field, so treat it as a request to see the suggestions.
        if (this.props.disabled || this.props.readOnly) return;
        if (this.state.get().open) return;
        this.state.update((s) => {
            s.open = true;
        });
    };

    onInputFocus = () => {
        if (!this.props.disabled && !this.props.readOnly) {
            this.state.update((s) => {
                s.open = true;
            });
        }
    };

    onInputBlur = () => {
        // Commit at once: a press on Save blurs the field and clicks before any timer could run.
        // The window losing focus also fires `blur`, but the field stays the active element.
        if (this.inputRef === document.activeElement) return;
        if (this.selectionMade || this.escapeCancelled) {
            this.selectionMade = false;
            this.escapeCancelled = false;
            return;
        }
        this.state.update((s) => {
            s.open = false;
        });
        this.props.onBlur?.(this.props.value);
    };

    onListMouseDown = (e: MouseEvent) => {
        // A press on the list keeps the focus in the input.
        e.preventDefault();
    };

    onRowClick = (s: PathSuggestion) => {
        this.selectSuggestion(s);
    };

    setActiveIndex = (i: number | null): void => {
        this.state.update((s) => {
            s.activeIndex = i;
        });
    };

    onRowMouseEnter = (i: number) => {
        this.setActiveIndex(i);
    };

    onInputKeyDown = (e: KeyboardEvent) => {
        const { open, activeIndex } = this.state.get();
        const { disabled, readOnly, value } = this.props;
        const sep = this.props.separator ?? "/";

        // Ctrl+Enter submits the host form: commit the typed text first and let the event bubble.
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && (!open || activeIndex == null)) {
            if (!disabled && !readOnly && value !== "") {
                this.selectionMade = true;
                this.state.update((s) => {
                    s.open = false;
                });
                this.props.onBlur?.(value);
            }
            return;
        }

        if (!open) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (!disabled && !readOnly) {
                    this.state.update((s) => {
                        s.open = true;
                    });
                }
            } else if (e.key === "Escape") {
                e.preventDefault();
                this.escapeCancelled = true;
                this.inputRef?.blur();
                this.props.onBlur?.(undefined);
            }
            return;
        }

        const suggestions = this.suggestions;
        const n = suggestions.length;
        switch (e.key) {
            case "ArrowDown": {
                e.preventDefault();
                if (n === 0) break;
                const next = nextActiveIndex("ArrowDown", activeIndex, n, PATH_INPUT_NAVIGATION_OPTIONS);
                if (next !== undefined) this.setActiveIndex(next);
                break;
            }
            case "ArrowUp": {
                e.preventDefault();
                if (n === 0) break;
                const next = nextActiveIndex("ArrowUp", activeIndex, n, PATH_INPUT_NAVIGATION_OPTIONS);
                if (next !== undefined) this.setActiveIndex(next);
                break;
            }
            case "Enter": {
                e.preventDefault();
                if (activeIndex != null && activeIndex >= 0 && suggestions[activeIndex]) {
                    this.selectSuggestion(suggestions[activeIndex]);
                } else if (value !== "" && !value.endsWith(sep)) {
                    this.selectionMade = true;
                    this.state.update((s) => {
                        s.open = false;
                    });
                    this.props.onBlur?.(value);
                }
                break;
            }
            case "Tab": {
                if (activeIndex != null && activeIndex >= 0 && suggestions[activeIndex]) {
                    e.preventDefault();
                    this.selectSuggestion(suggestions[activeIndex]);
                }
                break;
            }
            case "Escape": {
                e.preventDefault();
                this.state.update((s) => {
                    s.open = false;
                });
                break;
            }
        }
    };

    onPopoverClose = () => {
        this.state.update((s) => {
            s.open = false;
        });
    };

    // --- lifecycle ---

    init() {
        // The vanilla view performs the input-ref completion after the nested view
        // bridge commits, so there are no lifecycle effects for the model driver to run.
    }

    dispose = (): void => {
        this.rowRefs.clear();
        this.inputRef = null;
    }
}
