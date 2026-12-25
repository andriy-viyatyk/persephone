import type { IElementHighlights } from "./element-highlights";

/** The presentation state and curated controls of one page's tab-strip entry. */
export interface IPageTab extends IElementHighlights {
    /** The real page title, even when a pinned tab hides its title text. */
    readonly title: string;
    readonly modified: boolean;
    /** Whether this page's tab is pinned on the left; right pins are false. */
    readonly pinned: boolean;
    /** The tab's pin side, or undefined when unpinned. */
    readonly pinSide: "left" | "right" | undefined;
    /** True for the active page and its grouped partner. */
    readonly active: boolean;
    /** Whether the tab's conditional sound/mute control is present. */
    readonly soundIndicator: boolean;
}
