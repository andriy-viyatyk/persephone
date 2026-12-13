import { t } from "../../../shared/i18n/t";
import type { SearchHubTab, ToolsHubEditor } from "./ToolsHubEditor";
import { SegmentedControlView } from "../../uikit/SegmentedControl/SegmentedControlView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/SegmentedControl/SegmentedControl.css";
import "./SearchHubView.css";
import { SearchBoardsTabView } from "./SearchBoardsTab";
import { CatalogSearchView, catalogSearchAdapter } from "./CatalogSearchView";

export interface SearchHubViewProps { model: ToolsHubEditor; filter: string; setFilter: (value: string) => void; openRepositoryForm: () => void; onSearchTabChange: (tab: SearchHubTab) => void; }

export class SearchHubView extends VanillaView<SearchHubViewProps> {
    private tabs: SegmentedControlView | undefined;
    private body: HTMLDivElement | undefined;
    private activeTab: SearchHubTab | undefined;
    private activeChild: SearchBoardsTabView | CatalogSearchView | undefined;
    private unsubscribe: (() => void) | undefined;

    public constructor(props: SearchHubViewProps) {
        super(props);
        this.root.dataset.type = "search-hub-view";
    }

    protected onMount(): void {
        this.body = document.createElement("div");
        this.body.dataset.part = "search-body";
        this.tabs = this.child(new SegmentedControlView(this.tabProps()));
        this.root.append(this.tabs.root, this.body);
        this.tabs.mount();
        this.mountTab(this.props.model.state.get().searchTab);
        this.unsubscribe = this.props.model.state.subscribe<SearchHubTab>((tab) => this.applyTab(tab), (state) => state.searchTab);
        this.own(() => { this.unsubscribe?.(); this.unsubscribe = undefined; });
    }

    protected onUpdate(props: SearchHubViewProps): void {
        if (props.model !== this.props.model) {
            this.unsubscribe?.();
            this.unsubscribe = props.model.state.subscribe<SearchHubTab>((tab) => this.applyTab(tab), (state) => state.searchTab);
        }
        if (this.activeChild instanceof CatalogSearchView) this.activeChild.update(this.childProps() as Parameters<CatalogSearchView["update"]>[0]);
    }

    protected onDispose(): void { this.releaseActiveChild(); }

    private tabProps() {
        return { name: "tools-hub-search-tabs", value: this.props.model.state.get().searchTab,
            onChange: (value: string) => this.props.model.setSearchTab(value as SearchHubTab),
            items: [
                { value: "boards", name: "tools-hub-search-tab-boards", label: t("shell.boards") },
                { value: "tools", name: "tools-hub-search-tab-tools", label: t("tools.hubTools") },
                { value: "site-extensions", name: "tools-hub-search-tab-site-extensions", label: t("tools.hubSiteExtensions") },
            ] };
    }

    private childProps() {
        const tab = this.props.model.state.get().searchTab;
        return tab === "boards" ? {} : { adapter: catalogSearchAdapter(tab === "tools" ? "toolset" : "siteExtension"), filter: this.props.filter, setFilter: this.props.setFilter, openRepositoryForm: this.props.openRepositoryForm };
    }

    private applyTab(tab: SearchHubTab): void {
        this.tabs?.update({ ...this.tabProps(), value: tab });
        this.props.onSearchTabChange(tab);
        if (tab !== this.activeTab) this.mountTab(tab);
        else if (this.activeChild instanceof CatalogSearchView) this.activeChild.update(this.childProps() as Parameters<CatalogSearchView["update"]>[0]);
    }

    private releaseActiveChild(): void {
        if (this.activeChild) this.releaseChild(this.activeChild);
        this.activeChild = undefined;
        this.body?.replaceChildren();
    }

    private mountTab(tab: SearchHubTab): void {
        this.releaseActiveChild();
        if (!this.body) return;
        const view = tab === "boards" ? new SearchBoardsTabView({}) : new CatalogSearchView({
            adapter: catalogSearchAdapter(tab === "tools" ? "toolset" : "siteExtension"), filter: this.props.filter, setFilter: this.props.setFilter, openRepositoryForm: this.props.openRepositoryForm,
        });
        this.activeChild = this.child(view);
        this.body.append(view.root);
        view.mount();
        this.activeTab = tab;
    }
}
