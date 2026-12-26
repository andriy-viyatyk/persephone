import type { IElementHighlights } from "./element-highlights";

/** One active compare-mode pair with explicit left and right page identity. */
export interface IComparePair {
    readonly leftPageId: string;
    readonly rightPageId: string;
    readonly leftTitle: string;
    readonly rightTitle: string;
    readonly leftFilePath?: string;
    readonly rightFilePath?: string;
}

/** Compare mode exposed from the pages collection. */
export interface ICompareMode extends IElementHighlights {
    readonly pairs: readonly IComparePair[];
    enter(pageId: string): void;
    exit(pageId: string): void;
}
