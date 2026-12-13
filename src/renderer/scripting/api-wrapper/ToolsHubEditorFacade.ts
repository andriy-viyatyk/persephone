import { EditorFacadeBase } from "./EditorFacadeBase";
import type { HubTab, IToolsHubEditor, SearchHubTab } from "../../api/types/tools-hub-editor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { ToolsHubEditor } from "../../editors/tools-hub/ToolsHubEditor";

const VALID_HUB_TABS: readonly HubTab[] = ["editors", "search", "tools", "site-extensions", "repositories"];
const VALID_SEARCH_HUB_TABS: readonly SearchHubTab[] = ["boards", "tools", "site-extensions"];

const TOOLS_HUB_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "tools-hub-tabs", purpose: "Editors / Search / Tools / Site extensions / Repositories tabs.", where: "top of the hub" },
    { name: "tools-hub-tab-repositories", purpose: "Manage catalog repositories.", where: "hub tab control" },
    { name: "repositories-add-open", purpose: "Open the inline add repository form.", where: "Repositories tab header or Search no-kind action" },
    { name: "repositories-add-cancel", purpose: "Close the inline add repository form.", where: "Repositories tab add form" },
    { name: "board-catalog-url", purpose: "Repository URL field.", where: "Repositories tab add form" },
    { name: "board-catalog-branch", purpose: "Repository branch field.", where: "Repositories tab add form" },
    { name: "board-catalog-name", purpose: "Optional repository display name field.", where: "Repositories tab add form" },
    { name: "board-catalog-add", purpose: "Confirm adding a repository after its trust prompt.", where: "Repositories tab add form" },
    { name: "repositories-source-{key}", purpose: "Repository row and its counts, timestamp and errors.", where: "Repositories tab" },
    { name: "repositories-source-{key}-retry", purpose: "Retry refreshing this repository.", where: "Repository row error" },
    { name: "repositories-source-{key}-error", purpose: "Repository refresh error detail.", where: "Repository row" },
    { name: "catalog-search-{kind}-{sourceKey}-retry", purpose: "Retry loading this catalog kind across enabled sources.", where: "Search source error" },
    { name: "tools-hub-search-tabs", purpose: "Boards / Tools / Site extensions search sub-tabs.", where: "Search tab, top" },
    { name: "tools-hub-search-tab-boards", purpose: "Show board search.", where: "Search tab, sub-tab control" },
    { name: "tools-hub-search-tab-tools", purpose: "Show toolset search.", where: "Search tab, sub-tab control" },
    { name: "tools-hub-search-tab-site-extensions", purpose: "Show site extension search.", where: "Search tab, sub-tab control" },
    { name: "search-boards-filter", purpose: "Board search query.", where: "Search tab, top" },
    { name: "search-boards-refresh", purpose: "Refresh the board catalog.", where: "Search tab, beside the query" },
    { name: "site-extensions-filter", purpose: "Filter by name, id or host.", where: "Site extensions tab, top" },
    { name: "site-extensions-refresh", purpose: "Refresh the list.", where: "Site extensions tab, beside the filter" },
    { name: "catalog-search-refresh-toolset", purpose: "Refresh the toolset catalog.", where: "Search / Tools, beside the filter" },
    { name: "catalog-search-refresh-site-extension", purpose: "Refresh the site extension catalog.", where: "Search / Site extensions, beside the filter" },
    { name: "catalog-search-toolset-{id}", purpose: "Install or update this toolset catalog item.", where: "Search / Tools, on its result card" },
    { name: "catalog-search-siteExtension-{id}", purpose: "Install or update this site extension catalog item.", where: "Search / Site extensions, on its result card" },
    { name: "catalog-toolset-update-{id}", purpose: "Update an installed toolset from its owning source.", where: "Tools tab, catalog item" },
    { name: "catalog-toolset-remove-{id}", purpose: "Remove an installed catalog toolset.", where: "Tools tab, catalog item" },
    { name: "catalog-siteExtension-update-{id}", purpose: "Update an installed site extension from its owning source.", where: "Site extensions tab, catalog item" },
    { name: "catalog-siteExtension-remove-{id}", purpose: "Remove an installed catalog site extension.", where: "Site extensions tab, catalog item" },
];

const TOOLS_HUB_MEMBERS: readonly IAiMember[] = [
    { name: "activeTab", kind: "property", summary: "\"editors\" | \"search\" | \"tools\" | \"site-extensions\" | \"repositories\", or undefined." },
    { name: "setTab", kind: "method", signature: "setTab(tab: \"editors\" | \"search\" | \"tools\" | \"site-extensions\" | \"repositories\")", summary: "Switch the tab." },
    { name: "activeSearchTab", kind: "property", summary: "\"boards\" | \"tools\" | \"site-extensions\", or undefined." },
    { name: "setSearchTab", kind: "method", signature: "setSearchTab(tab: \"boards\" | \"tools\" | \"site-extensions\")", summary: "Switch the Search sub-tab." },
];

const TOOLS_HUB_HELP = `Data behind the tabs: toolsets are tools.toolsets[...]; list rows are not elements (use text locators).
A site extension is trusted in the browser page's consent bar (pages[i].editor.trustSiteExtension()), not here.`;

export class ToolsHubEditorFacade extends EditorFacadeBase<ToolsHubEditor> implements IAiVisible, IToolsHubEditor {
    constructor(
        private readonly editor: ToolsHubEditor,
        readonly id: "tools-hub-view",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "ToolsHubEditor",
            summary: "Tools & Editors hub: editors, tools, site extensions, searchable catalogs, and repository management.",
            members: TOOLS_HUB_MEMBERS,
            identitySummaries: { id: "Editor id: tools-hub-view.", name: "Editor display name." },
            identityIndex: 0,
            help: TOOLS_HUB_HELP,
            elements: TOOLS_HUB_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => ({
                kind: "ToolsHubEditor",
                id: this.id,
                name: this.name,
                ...(this.activeTab !== undefined ? { activeTab: this.activeTab } : {}),
                ...(this.activeSearchTab !== undefined ? { activeSearchTab: this.activeSearchTab } : {}),
            }),
        });
    }

    get activeTab(): HubTab | undefined {
        const tab = (this.editor.state.get() as { tab?: unknown }).tab;
        return isHubTab(tab) ? tab : undefined;
    }

    setTab(tab: HubTab): void {
        if (!isHubTab(tab)) {
            throw new Error(`Unknown Tools hub tab ${JSON.stringify(tab)}. Valid tabs: ${VALID_HUB_TABS.join(", ")}.`);
        }
        this.editor.setTab(tab);
    }

    get activeSearchTab(): SearchHubTab | undefined {
        const tab = (this.editor.state.get() as { searchTab?: unknown }).searchTab;
        return isSearchHubTab(tab) ? tab : undefined;
    }

    setSearchTab(tab: SearchHubTab): void {
        if (!isSearchHubTab(tab)) {
            throw new Error(`Unknown Tools hub search tab ${JSON.stringify(tab)}. Valid tabs: ${VALID_SEARCH_HUB_TABS.join(", ")}.`);
        }
        this.editor.setSearchTab(tab);
    }
}

function isHubTab(value: unknown): value is HubTab {
    return typeof value === "string" && VALID_HUB_TABS.includes(value as HubTab);
}

function isSearchHubTab(value: unknown): value is SearchHubTab {
    return typeof value === "string" && VALID_SEARCH_HUB_TABS.includes(value as SearchHubTab);
}
