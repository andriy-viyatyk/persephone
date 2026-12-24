/**
 * FileSearchModel — standalone search state and IPC communication.
 *
 * Manages search query, include/exclude patterns, IPC with the main process
 * search service, and accumulated results as a flat array of SearchResultRow.
 *
 * Extracted from NavigationSearchModel for reuse outside NavigationPanel.
 */
import { TComponentState } from "../../core/state/state";
import { TModel } from "../../core/state/model";
import { debounce } from "../../../shared/utils";
import {
    SearchChannel,
    SearchRequest,
    SearchCancel,
    SearchResultBatch,
    SearchProgress,
    SearchComplete,
    SearchError,
} from "../../../ipc/search-ipc";
import { settings } from "../../api/settings/settings";
import { fpBasename } from "../../core/utils/file-path";

const { ipcRenderer } = require("electron");

// =============================================================================
// Types
// =============================================================================

export interface SearchResultFileRow {
    type: "file";
    filePath: string;
    fileName: string;
    matchedLinesCount: number;
}

export interface SearchResultLineRow {
    type: "line";
    filePath: string;
    lineNumber: number;
    lineText: string;
    matchStart: number;
    matchLength: number;
}

export type SearchResultRow = SearchResultFileRow | SearchResultLineRow;

export interface FileSearchState {
    query: string;
    includePattern: string;
    excludePattern: string;
    showFilters: boolean;
    /** Subfolder scope (from "Search in folder"). Empty = search from root. */
    searchFolder: string;
    /** Full flat result array (file + line rows). */
    results: SearchResultRow[];
    totalMatches: number;
    totalFiles: number;
    /** Files and folders the last search could not read. Absent in older saved state. */
    unreadableCount?: number;
}

/**
 * Reactive state. Note what is NOT here: the result rows themselves.
 *
 * `TOneState.update` runs immer `produce`, so keeping the accumulating array in state would
 * copy the whole array on every arriving batch — quadratic over a large search, on top of the
 * subscriber and view-update work each copy would trigger. The rows live in a plain field on the
 * model instead, and `resultsVersion` is the cheap signal the view watches.
 */
export interface FileSearchInternalState
    extends Omit<FileSearchState, "results"> {
    isSearching: boolean;
    /** Why the last search failed. Not saved: the saved state is the last completed search. */
    error: string | null;
    filesSearched: number;
    /** Bumped once per arriving batch — the view's cue to rebuild its filtered rows. */
    resultsVersion: number;
    /** First filtered row whose rendered result changed for the current resultsVersion. */
    firstChangedRow: number;
    /** True when the search stopped early at the result cap. */
    truncated: boolean;
}

export const defaultFileSearchState: FileSearchInternalState = {
    query: "",
    includePattern: "",
    excludePattern: "",
    showFilters: false,
    searchFolder: "",
    isSearching: false,
    error: null,
    totalMatches: 0,
    totalFiles: 0,
    unreadableCount: 0,
    filesSearched: 0,
    resultsVersion: 0,
    firstChangedRow: 0,
    truncated: false,
};

// =============================================================================
// Model
// =============================================================================

let searchIdCounter = 0;

export class FileSearchModel extends TModel<FileSearchInternalState> {
    /** Accumulated result rows — deliberately outside the immer-managed state (see above). */
    private allResults: SearchResultRow[] = [];

    /** Paths of collapsed files; kept by the owner, so it outlives this view. */
    private readonly collapsedFiles: Set<string>;

    private currentSearchId: string | null = null;
    private rootPath: string;
    private onStateChange?: (state: FileSearchState) => void;

    constructor(
        rootPath: string,
        collapsedFiles: Set<string>,
        savedState?: FileSearchState,
        onStateChange?: (state: FileSearchState) => void,
    ) {
        // The rows stay out of reactive state: immer would freeze them.
        const { results = [], ...saved } = savedState ?? {};
        // Restore from saved state or use defaults
        const initial: FileSearchInternalState = savedState
            ? {
                  ...(saved as Omit<FileSearchState, "results">),
                  isSearching: false,
                  error: null,
                  filesSearched: 0,
                  resultsVersion: 0,
                  firstChangedRow: 0,
                  truncated: false,
              }
            : { ...defaultFileSearchState };
        super(new TComponentState<FileSearchInternalState>(initial));

        this.rootPath = rootPath;
        this.collapsedFiles = collapsedFiles;
        this.onStateChange = onStateChange;
        this.allResults = results;
        this.subscribeToIpc();
    }

    // ── IPC ───────────────────────────────────────────────────────────

    private onIpc<T>(channel: string, callback: (data: T) => void) {
        const handler = (_event: unknown, data: T) => {
            if (this.isLive) callback(data);
        };
        ipcRenderer.on(channel, handler);
        this.disposables.add(() => ipcRenderer.removeListener(channel, handler));
    }

    private subscribeToIpc = () => {
        this.onIpc<SearchResultBatch>(SearchChannel.result, (data) => {
            if (data.searchId !== this.currentSearchId) return;

            const firstChangedRow = this.getFilteredResults().length;
            let batchMatches = 0;
            for (const file of data.files) {
                this.allResults.push({
                    type: "file",
                    filePath: file.filePath,
                    fileName: fpBasename(file.filePath),
                    matchedLinesCount: file.matches.length,
                });
                // Deduplicate lines by lineNumber (multiple matches on same line → show first)
                const seenLines = new Set<number>();
                for (const m of file.matches) {
                    if (!seenLines.has(m.lineNumber)) {
                        seenLines.add(m.lineNumber);
                        this.allResults.push({
                            type: "line",
                            filePath: file.filePath,
                            lineNumber: m.lineNumber,
                            lineText: m.lineText,
                            matchStart: m.matchStart,
                            matchLength: m.matchLength,
                        });
                    }
                }
                batchMatches += file.matches.length;
            }

            // One state write per batch, regardless of how many files it carried.
            this.state.update((s) => {
                s.totalMatches += batchMatches;
                s.totalFiles += data.files.length;
                s.filesSearched = data.filesSearched;
                s.firstChangedRow = firstChangedRow;
                s.resultsVersion += 1;
            });
        });

        this.onIpc<SearchProgress>(SearchChannel.progress, (data) => {
            if (data.searchId !== this.currentSearchId) return;
            this.state.update((s) => {
                s.filesSearched = data.filesSearched;
            });
        });

        this.onIpc<SearchComplete>(SearchChannel.complete, (data) => {
            if (data.searchId !== this.currentSearchId) return;
            this.state.update((s) => {
                s.isSearching = false;
                s.filesSearched = data.filesSearched;
                s.totalMatches = data.totalMatches;
                s.totalFiles = data.totalFiles;
                s.truncated = data.truncated;
                s.unreadableCount = data.unreadableCount;
            });
            this.emitStateChange();
        });

        this.onIpc<SearchError>(SearchChannel.error, (data) => {
            if (data.searchId !== this.currentSearchId) return;
            this.state.update((s) => {
                s.isSearching = false;
                s.error = data.message;
            });
            console.error("Search error:", data.message);
        });
    };

    // ── Search ────────────────────────────────────────────────────────

    private sendSearch = () => {
        if (!this.isLive) return;
        const { query, includePattern, excludePattern, searchFolder } = this.state.get();
        if (!query.trim()) {
            this.cancelSearch();
            return;
        }

        const searchId = `search-${++searchIdCounter}`;
        this.currentSearchId = searchId;

        this.clearRows();
        this.state.update((s) => {
            s.isSearching = true;
            s.error = null;
            s.totalMatches = 0;
            s.totalFiles = 0;
            s.unreadableCount = 0;
            s.filesSearched = 0;
            s.truncated = false;
            s.firstChangedRow = 0;
            s.resultsVersion += 1;
        });

        const request: SearchRequest = {
            searchId,
            rootPath: searchFolder || this.rootPath,
            query: query.trim(),
            includePattern,
            excludePattern,
            caseSensitive: false,
            maxFileSize: settings.get("search-max-file-size"),
            extensions: settings.get("search-extensions"),
            excludePatterns: settings.get("search-exclude"),
        };

        ipcRenderer.send(SearchChannel.start, request);
    };

    private sendSearchDebounced = debounce(this.sendSearch, 500);

    private cancelSearch = () => {
        if (!this.isLive) return;
        if (this.currentSearchId) {
            const cancel: SearchCancel = { searchId: this.currentSearchId };
            ipcRenderer.send(SearchChannel.cancel, cancel);
            this.currentSearchId = null;
            this.state.update((s) => {
                s.isSearching = false;
                s.error = null;
            });
        }
    };

    private emitStateChange = () => {
        if (!this.onStateChange) return;
        const { query, includePattern, excludePattern, showFilters, searchFolder, totalMatches, totalFiles, unreadableCount } = this.state.get();
        this.onStateChange({
            query,
            includePattern,
            excludePattern,
            showFilters,
            searchFolder,
            results: this.allResults,
            totalMatches,
            totalFiles,
            unreadableCount,
        });
    };

    // ── Public API ────────────────────────────────────────────────────

    setQuery = (query: string) => {
        this.state.update((s) => { s.query = query; });
        if (query.trim()) {
            this.sendSearchDebounced();
        } else {
            this.cancelSearch();
            this.clearRows();
            this.state.update((s) => {
                s.error = null;
                s.totalMatches = 0;
                s.totalFiles = 0;
                s.unreadableCount = 0;
                s.filesSearched = 0;
                s.truncated = false;
                s.firstChangedRow = 0;
                s.resultsVersion += 1;
            });
            this.emitStateChange();
        }
    };

    setIncludePattern = (pattern: string) => {
        this.state.update((s) => { s.includePattern = pattern; });
        if (this.state.get().query.trim()) {
            this.sendSearchDebounced();
        }
    };

    setExcludePattern = (pattern: string) => {
        this.state.update((s) => { s.excludePattern = pattern; });
        if (this.state.get().query.trim()) {
            this.sendSearchDebounced();
        }
    };

    /** Another folder was chosen: its results replace these at once. */
    setSearchFolder = (folder: string) => {
        this.state.update((s) => { s.searchFolder = folder; });
        this.triggerSearch();
    };

    toggleFilters = () => {
        this.state.update((s) => { s.showFilters = !s.showFilters; });
    };

    /** Trigger search immediately (Enter key or Refresh button). */
    triggerSearch = () => {
        this.sendSearchDebounced.cancel();
        if (this.state.get().query.trim()) {
            this.sendSearch();
        }
    };

    /** Toggle file row expand/collapse and rebuild filtered view. */
    toggleFileExpanded = (filePath: string) => {
        const filteredIndex = this.getFilteredResults()
            .findIndex((row) => row.type === "file" && row.filePath === filePath);
        if (filteredIndex < 0) return;
        if (!this.collapsedFiles.delete(filePath)) this.collapsedFiles.add(filePath);
        this.state.update((s) => {
            s.firstChangedRow = filteredIndex;
            s.resultsVersion += 1;
        });
    };

    isExpanded(filePath: string): boolean {
        return !this.collapsedFiles.has(filePath);
    }

    /** Drop the rows; the next run opens every file. */
    private clearRows(): void {
        this.allResults = [];
        this.collapsedFiles.clear();
    }

    /** Build filtered result array (collapsed files have their lines removed). */
    getFilteredResults(): SearchResultRow[] {
        const results = this.allResults;
        const filtered: SearchResultRow[] = [];
        let currentFileExpanded = true;

        for (const row of results) {
            if (row.type === "file") {
                filtered.push(row);
                currentFileExpanded = this.isExpanded(row.filePath);
            } else if (currentFileExpanded) {
                filtered.push(row);
            }
        }
        return filtered;
    }

    clearSearch = () => {
        this.cancelSearch();
        this.clearRows();
        this.state.update((s) => {
            s.query = "";
            s.includePattern = "";
            s.excludePattern = "";
            s.isSearching = false;
            s.error = null;
            s.totalMatches = 0;
            s.totalFiles = 0;
            s.unreadableCount = 0;
            s.filesSearched = 0;
            s.truncated = false;
            s.firstChangedRow = 0;
            s.resultsVersion += 1;
        });
        this.emitStateChange();
    };

    dispose = () => {
        if (!this.isLive) return;
        const searchId = this.currentSearchId;
        this.isLive = false;
        this.currentSearchId = null;
        // Cancel carries this view's own search id, so disposal can stop its worker
        // instead of letting it walk a tree nobody is watching. Safe even if another view has
        // since replaced this search: the main process compares ids and no-ops on a mismatch.
        // Sent directly rather than through cancelSearch(), which early-returns once disposed
        // and would touch state a disposed model must leave alone.
        if (searchId) {
            const cancel: SearchCancel = { searchId };
            ipcRenderer.send(SearchChannel.cancel, cancel);
        }
        super.dispose();
    };
}
