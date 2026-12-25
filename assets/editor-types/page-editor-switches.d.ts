import type { IElementHighlights } from "./element-highlights";
export interface IEditorSwitchOption {
    readonly id: string;
    readonly label: string;
    readonly title?: string;
}

export interface IPageEditorSwitches extends IElementHighlights {
    readonly current: string;
    readonly options: readonly IEditorSwitchOption[];
    /** A page with content from a Tor or proxied page refuses a board that the user installed with `routed-page`; the user switches it in the toolbar. */
    switchTo(id: string): Promise<void>;
}
