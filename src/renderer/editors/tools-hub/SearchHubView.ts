import { createPanelElement } from "../../uikit/Panel/panel-style";
import { t } from "../../../shared/i18n/t";
import type { ToolsHubStatus } from "./tools-hub-status";
import type { SearchHubTab, ToolsHubEditor } from "./ToolsHubEditor";
import { SegmentedControlView } from "../../uikit/SegmentedControl/SegmentedControlView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/SegmentedControl/SegmentedControl.css";
import "./SearchHubView.css";
import { SearchBoardsTabView } from "./SearchBoardsTab";
import { catalogLifecycles } from "../../api/catalog/catalog-lifecycles";
import { CatalogSearchView } from "./CatalogSearchView";

export interface SearchHubViewProps {
    model: ToolsHubEditor;
    status: ToolsHubStatus;
    openRepositoryForm: () => void;
    onToolbarChanged: () => void;
}

export class SearchHubView extends VanillaView<SearchHubViewProps> {
    private filter = "";
    private tabs: SegmentedControlView | undefined;
    private body: HTMLDivElement | undefined;
    private activeTab: SearchHubTab | undefined;
    private activeChild: SearchBoardsTabView | CatalogSearchView | undefined;

    public constructor(props: SearchHubViewProps) {
        super(props);
        this.root.dataset.type = "search-hub-view";
    }

    protected onMount(): void {
        this.body = document.createElement("div");
        this.body.dataset.part = "search-body";
        this.tabs = this.child(new SegmentedControlView(this.tabProps()));
        // Dark header row like the hub's own tab row (page-toolbar look).
        const header = createPanelElement({
            direction: "row",
            align: "center",
            background: "dark",
            paddingX: "sm",
            paddingY: "xs",
            shrink: false,
        });
        header.dataset.part = "search-tabs-row";
        header.append(this.tabs.root);
        this.root.append(header, this.body);
        this.tabs.mount();
        this.mountTab(this.props.model.state.get().searchTab);
        this.own(this.props.model.state.subscribe<SearchHubTab>((tab) => this.applyTab(tab), (state) => state.searchTab));
    }

    protected onUpdate(): void {
        this.updateActiveChild();
    }

    protected onDispose(): void {
        this.releaseActiveChild();
    }

    setFilter(value: string): void {
        this.filter = value;
        this.updateActiveChild();
    }

    toolbarActions(): HTMLElement[] {
        return this.activeChild?.toolbarActions() ?? [];
    }

    private tabProps() {
        return {
            name: "tools-hub-search-tabs",
            value: this.props.model.state.get().searchTab,
            onChange: (value: string) => this.props.model.setSearchTab(value as SearchHubTab),
            items: [
                {
                    value: "boards",
                    name: "tools-hub-search-tab-boards",
                    label: t("shell.boards"),
                },
                {
                    value: "tools",
                    name: "tools-hub-search-tab-tools",
                    label: t("tools.hubTools"),
                },
                {
                    value: "site-extensions",
                    name: "tools-hub-search-tab-site-extensions",
                    label: t("tools.hubSiteExtensions"),
                },
            ],
        };
    }

    private applyTab(tab: SearchHubTab): void {
        this.tabs?.update({
            ...this.tabProps(),
            value: tab,
        });
        if (tab !== this.activeTab) this.mountTab(tab);
        else this.updateActiveChild();
        this.props.onToolbarChanged();
    }

    private updateActiveChild(): void {
        const sourceKey = this.props.model.state.get().selectedSourceKey;
        if (this.activeChild instanceof SearchBoardsTabView) {
            this.activeChild.update({ sourceKey });
            this.activeChild.setFilter(this.filter);
        } else if (this.activeChild instanceof CatalogSearchView) {
            const tab = this.props.model.state.get().searchTab;
            this.activeChild.update({
                sourceKey,
                status: this.props.status,
                lifecycle: catalogLifecycles[tab === "tools" ? "toolset" : "siteExtension"],
                filter: this.filter,
                openRepositoryForm: this.props.openRepositoryForm,
            });
        }
    }

    private releaseActiveChild(): void {
        if (this.activeChild) this.releaseChild(this.activeChild);
        this.activeChild = undefined;
        this.body?.replaceChildren();
    }

    private mountTab(tab: SearchHubTab): void {
        this.releaseActiveChild();
        if (!this.body) return;
        const sourceKey = this.props.model.state.get().selectedSourceKey;
        const view = tab === "boards" ? new SearchBoardsTabView({ sourceKey }) : new CatalogSearchView({
            sourceKey,
            status: this.props.status,
            lifecycle: catalogLifecycles[tab === "tools" ? "toolset" : "siteExtension"],
            filter: this.filter,
            openRepositoryForm: this.props.openRepositoryForm,
        });
        this.activeChild = this.child(view);
        this.body.append(view.root);
        view.mount();
        this.activeTab = tab;
        if (view instanceof SearchBoardsTabView) view.setFilter(this.filter);
    }
}
