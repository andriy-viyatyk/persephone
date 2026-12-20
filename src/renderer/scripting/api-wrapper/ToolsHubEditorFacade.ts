import { EditorFacadeBase } from "./EditorFacadeBase";
import type { HubTab, HubTabInput, IToolsHubEditor, SearchHubTab } from "../../api/types/tools-hub-editor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { ToolsHubEditor } from "../../editors/tools-hub/ToolsHubEditor";

const VALID_HUB_TABS: readonly HubTabInput[] = ["editors", "search", "tools", "site-extensions", "repositories"];
const VALID_SEARCH_HUB_TABS: readonly SearchHubTab[] = ["boards", "tools", "site-extensions"];

const TOOLS_HUB_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "tools-hub-tabs", purpose: "Editors / Search / Tools / Site extensions tabs.", where: "top of the hub" },
    { name: "repositories-all", purpose: "Search all enabled repositories.", where: "Search repository panel" },
    { name: "repositories-splitter", purpose: "Resize the repository panel.", where: "Search repository panel" },
    { name: "add-repository-dialog", purpose: "Add a catalog repository.", where: "dialog" },
    { name: "tools-hub-footer", purpose: "Hub status footer.", where: "bottom of the hub" },
    { name: "tools-hub-status", purpose: "Current hub status messages, ordered by severity.", where: "hub footer" },
    { name: "repositories-status", purpose: "Repository operation and load status.", where: "hub footer while Search is active" },
    { name: "repositories-retry", purpose: "Retry loading repositories.", where: "hub footer after a load error" },
    { name: "site-extension-reload-notice", purpose: "Warn that existing pages need to reload after trust changes.", where: "hub footer on Site extensions" },
    { name: "repositories-add-open", purpose: "Open the add repository dialog.", where: "Search repository panel header or no-kind action" },
    { name: "repositories-add-cancel", purpose: "Close the add repository dialog.", where: "add repository dialog" },
    { name: "board-catalog-url", purpose: "Repository URL field.", where: "add repository dialog" },
    { name: "board-catalog-branch", purpose: "Repository branch field.", where: "add repository dialog" },
    { name: "board-catalog-name", purpose: "Optional repository display name field.", where: "add repository dialog" },
    { name: "board-catalog-add", purpose: "Confirm adding a repository after its trust prompt.", where: "add repository dialog" },
    { name: "repositories-source-{key}", purpose: "Selectable repository item; open its context menu for actions.", where: "Search repository panel" },
    { name: "repositories-source-{key}-retry", purpose: "Retry refreshing this repository.", where: "Selected repository details" },
    { name: "repositories-source-{key}-error", purpose: "Repository refresh error detail.", where: "Selected repository details" },
    { name: "catalog-search-{kind}-{sourceKey}-retry", purpose: "Retry loading this catalog kind across enabled sources.", where: "hub footer on Search source error" },
    { name: "tools-hub-search-tabs", purpose: "Boards / Tools / Site extensions search sub-tabs.", where: "Search tab, top" },
    { name: "tools-hub-search-tab-boards", purpose: "Show board search.", where: "Search tab, sub-tab control" },
    { name: "tools-hub-search-tab-tools", purpose: "Show toolset search.", where: "Search tab, sub-tab control" },
    { name: "tools-hub-search-tab-site-extensions", purpose: "Show site extension search.", where: "Search tab, sub-tab control" },
    { name: "tools-hub-filter", purpose: "Filter the active hub tab or search catalog.", where: "hub tab row" },
    { name: "search-boards-refresh", purpose: "Refresh the board catalog.", where: "Search tab, beside the query" },
    { name: "site-extensions-refresh", purpose: "Refresh the list.", where: "Site extensions tab, beside the filter" },
    { name: "site-extensions-open-root", purpose: "Open the site extensions folder.", where: "hub tab row" },
    { name: "tools-hub-search-refresh", purpose: "Refresh the active toolset or site extension catalog.", where: "hub tab row" },
    { name: "catalog-search-toolset-{id}", purpose: "Install or update this toolset catalog item.", where: "Search / Tools, on its result card" },
    { name: "catalog-search-siteExtension-{id}", purpose: "Install or update this site extension catalog item.", where: "Search / Site extensions, on its result card" },
    { name: "catalog-toolset-update-{id}", purpose: "Update an installed toolset from its owning source.", where: "Tools tab, catalog item" },
    { name: "catalog-toolset-remove-{id}", purpose: "Remove an installed catalog toolset.", where: "Tools tab, catalog item" },
    { name: "catalog-siteExtension-update-{id}", purpose: "Update an installed site extension from its owning source.", where: "Site extensions tab, catalog item" },
    { name: "site-extension-remove-{id}", purpose: "Remove a site extension, catalog-installed or local.", where: "Site extensions tab, × in the item's top-right corner" },
];

const TOOLS_HUB_MEMBERS: readonly IAiMember[] = [
    { name: "activeTab", kind: "property", summary: "\"editors\" | \"search\" | \"tools\" | \"site-extensions\", or undefined." },
    { name: "setTab", kind: "method", signature: "setTab(tab: \"editors\" | \"search\" | \"tools\" | \"site-extensions\" | \"repositories\")", summary: "Switch the tab. The deprecated repositories alias opens search." },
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

    setTab(tab: HubTabInput): void {
        if (!VALID_HUB_TABS.includes(tab)) {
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
    return typeof value === "string" && value !== "repositories" && VALID_HUB_TABS.includes(value as HubTab);
}

function isSearchHubTab(value: unknown): value is SearchHubTab {
    return typeof value === "string" && VALID_SEARCH_HUB_TABS.includes(value as SearchHubTab);
}
