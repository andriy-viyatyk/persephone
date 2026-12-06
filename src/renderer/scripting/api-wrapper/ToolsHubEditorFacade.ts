import { EditorFacadeBase } from "./EditorFacadeBase";
import type { HubTab, IToolsHubEditor } from "../../api/types/tools-hub-editor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { ToolsHubEditor } from "../../editors/tools-hub/ToolsHubEditor";

const VALID_HUB_TABS: readonly HubTab[] = ["editors", "search", "tools", "site-extensions"];

const TOOLS_HUB_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "tools-hub-tabs", purpose: "Editors / Search / Tools / Site extensions tabs.", where: "top of the hub" },
    { name: "search-boards-filter", purpose: "Board search query.", where: "Search tab, top" },
    { name: "search-boards-refresh", purpose: "Refresh the board catalog.", where: "Search tab, beside the query" },
    { name: "site-extensions-filter", purpose: "Filter by name, id or host.", where: "Site extensions tab, top" },
    { name: "site-extensions-refresh", purpose: "Refresh the list.", where: "Site extensions tab, beside the filter" },
];

const TOOLS_HUB_MEMBERS: readonly IAiMember[] = [
    { name: "activeTab", kind: "property", summary: "\"editors\" | \"search\" | \"tools\" | \"site-extensions\", or undefined." },
    { name: "setTab", kind: "method", signature: "setTab(tab: \"editors\" | \"search\" | \"tools\" | \"site-extensions\")", summary: "Switch the tab." },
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
            summary: "Tools & Editors hub: editors, board search, agent tools and site extensions.",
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
}

function isHubTab(value: unknown): value is HubTab {
    return typeof value === "string" && VALID_HUB_TABS.includes(value as HubTab);
}
