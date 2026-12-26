/**
 * The mark of a page or inner-tab slot that is drawn behind the visible one (US-2657). The page managers set it; the
 * renderer asks `isDrawnBehind` (`core/utils/offstage.ts`), and main reads it in page code.
 */
export const OFFSTAGE_ATTRIBUTE = "data-offstage";
export const OFFSTAGE_SELECTOR = `[${OFFSTAGE_ATTRIBUTE}]`;
