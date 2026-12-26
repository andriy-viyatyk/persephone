import type { IElementHighlights } from "./element-highlights";
export type HubTab = "editors" | "search" | "tools" | "site-extensions";
/** The repositories input is deprecated; use search. */
export type HubTabInput = HubTab | "repositories";
export type SearchHubTab = "boards" | "tools" | "site-extensions";

/** The model-backed facade for the Tools & Editors hub page. */
export interface IToolsHubEditor extends IElementHighlights {
    readonly id: "tools-hub-view";
    readonly name: string;
    readonly activeTab: HubTab | undefined;
    setTab(tab: HubTabInput): void;
    readonly activeSearchTab: SearchHubTab | undefined;
    setSearchTab(tab: SearchHubTab): void;
}
