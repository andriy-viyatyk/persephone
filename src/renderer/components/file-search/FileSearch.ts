import type { FileSearchState } from "./FileSearchModel";

export type { FileSearchState } from "./FileSearchModel";

export interface FileSearchProps {
    /** Root folder to search in. */
    folder: string;
    /** Paths of collapsed files, owned by the caller so they outlive the view. */
    collapsedFiles: Set<string>;
    /** Restored state (query, results, filters). */
    state?: FileSearchState;
    /** Called when state changes (for persistence). */
    onStateChange?: (state: FileSearchState) => void;
    /** Called when user clicks a search result. */
    onResultClick?: (filePath: string, lineNumber?: number) => void;
}
