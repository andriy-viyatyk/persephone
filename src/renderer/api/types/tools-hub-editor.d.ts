export type HubTab = "editors" | "search" | "tools" | "site-extensions" | "repositories";
export type SearchHubTab = "boards" | "tools" | "site-extensions";

/** The model-backed facade for the Tools & Editors hub page. */
export interface IToolsHubEditor {
    readonly id: "tools-hub-view";
    readonly name: string;
    readonly activeTab: HubTab | undefined;
    setTab(tab: HubTab): void;
    readonly activeSearchTab: SearchHubTab | undefined;
    setSearchTab(tab: SearchHubTab): void;
}
