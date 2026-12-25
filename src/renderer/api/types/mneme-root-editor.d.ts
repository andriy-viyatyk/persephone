import type { IElementHighlights } from "./element-highlights";
export type MnemeSearchMode = "text" | "vector" | "hybrid";

export interface IMnemeSearchHit {
    /** Encoded `mneme://` link; open it with `app.pages.openUrl`. The Mneme tools take the unencoded `{root}/{path}`. */
    readonly uri: string;
    readonly title: string;
    readonly tags: readonly string[];
    readonly snippet: string;
    readonly score: number;
}

export interface IMnemeRootEditor extends IElementHighlights {
    readonly id: "mneme-root";
    readonly name: string;
    readonly rootFolder?: string;
    readonly rootName?: string;
    readonly resolving: boolean;
    /** Root-resolution error, or why the root is not ready. */
    readonly error?: string;
    /** State of the resolved root. */
    readonly rootState: "ready" | "opening" | "noIndex" | "unavailable";
    readonly query: string;
    readonly mode: MnemeSearchMode;
    readonly filterTags: readonly string[];
    readonly filterExcludeTags: readonly string[];
    readonly dateFrom?: string;
    readonly dateTo?: string;
    readonly tagVocab?: readonly string[];
    readonly selectedDocumentHref?: string;
    readonly hasSearched: boolean;
    readonly searching: boolean;
    readonly results?: readonly IMnemeSearchHit[];
    readonly searchNote?: string;
    readonly searchError?: string;

    setQuery(query: string): void;
    setMode(mode: MnemeSearchMode): void;
    setFilterTags(tags: string[]): void;
    setExcludeTags(tags: string[]): void;
    setDateFrom(date: string): void;
    setDateTo(date: string): void;
    clearFilters(): void;
    runSearch(): Promise<void>;
}
