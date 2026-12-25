import type { IElementHighlights } from "./element-highlights";

/**
 * IMarkdownEditor — script interface for the markdown preview.
 *
 * Obtained via `page.editor`. Only for text pages with markdown content.
 *
 * @example
 * const md = page.editor;
 * if (md.viewMounted) {
 *     console.log(md.html); // rendered HTML from the preview
 * }
 */
export interface IMarkdownEditor extends IElementHighlights {
    readonly id: "md-view";
    readonly name: string;
    /** True if the markdown preview container is mounted in the DOM. */
    readonly viewMounted: boolean;

    /** The rendered HTML content, or undefined when the rendered view is not mounted. */
    readonly html?: string;

    readonly compactMode: boolean;
    readonly searchVisible: boolean;
    readonly searchText: string;
    readonly currentMatchIndex: number;
    readonly totalMatches: number;

    revealFragment(fragment: string): void;
    /** Compatibility alias for this page's Back history; discards the result. Prefer page.history.back(). */
    navigateBack(): Promise<void>;
    toggleCompact(): void;
    openSearch(): void;
    closeSearch(): void;
    setSearchText(text: string): void;
    nextMatch(): void;
    prevMatch(): void;
}
