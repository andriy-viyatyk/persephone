import { ToolsHubEditor, type HubTab, type SearchHubTab } from "./ToolsHubEditor";
import { SiteExtensionsTabView } from "./SiteExtensionsTab";
import { EditorsTreeView } from "./EditorsTreeView";
import { EditorCategoriesView } from "./EditorCategoriesView";
import { TrustedToolsListView } from "./TrustedToolsListView";
import { SearchHubView } from "./SearchHubView";
import { RepositoriesView } from "./RepositoriesView";
import { SplitterView } from "../../uikit/Splitter/SplitterView";
import { InputView } from "../../uikit/Input/InputView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { SegmentedControlView } from "../../uikit/SegmentedControl/SegmentedControlView";
import { VanillaView, type IOwnedView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import "../../uikit/Panel/Panel.css";
import "../../uikit/SegmentedControl/SegmentedControl.css";
import "./ToolsHubView.css";


export class ToolsHubEditorView extends VanillaView<{ model: ToolsHubEditor }> {
    private model: ToolsHubEditor;
    private tabs: SegmentedControlView | undefined;
    private body: HTMLDivElement | undefined;
    private activeViews: IOwnedView[] = [];
    private activeTab: HubTab | undefined;
    private filterView: InputView | undefined;
    private filterText = "";
    private editorsTree: EditorsTreeView | undefined;
    private searchHub: SearchHubView | undefined;
    private repositoryFormRequested = false;
    private modelSubscription: (() => void) | undefined;

    public constructor(props: { model: ToolsHubEditor }) {
        const root = createPanelElement({ name: "tools-hub", direction: "column", width: "100%", height: "100%", minHeight: 0 });
        root.dataset.type = "tools-hub";
        super(props, root);
        this.model = props.model;
    }

    protected onMount(): void {
        const tabsHost = createPanelElement({ direction: "row", paddingX: "lg", paddingY: "md", shrink: false });
        this.body = createPanelElement({ direction: "column", flex: 1, minHeight: 0 });
        this.body.dataset.part = "body";
        this.tabs = this.child(new SegmentedControlView(this.tabProps()));
        tabsHost.dataset.part = "tabs-row";
        const filterView = this.child(new InputView(this.filterProps()));
        this.filterView = filterView;
        filterView.mount();
        filterView.root.dataset.part = "editors-filter";
        tabsHost.append(this.tabs.root, filterView.root);
        this.root.append(tabsHost, this.body);
        this.tabs.mount();
        this.mountBody(this.model.state.get().tab);
        this.modelSubscription = this.model.state.subscribe<HubTab>((tab) => this.applyTab(tab), (state) => state.tab);
        this.own(() => { this.modelSubscription?.(); this.modelSubscription = undefined; });
    }

    protected onUpdate(props: { model: ToolsHubEditor }): void {
        const model = props.model;
        if (model !== this.model) {
            this.modelSubscription?.();
            this.model = model;
            this.modelSubscription = this.model.state.subscribe<HubTab>((tab) => this.applyTab(tab), (state) => state.tab);
        }
        this.applyTab(this.model.state.get().tab);
    }

    protected onDispose(): void { this.clearBody(); }

    private readonly onFilterChange = (value: string): void => {
        this.filterText = value;
        this.filterView?.update(this.filterProps());
        this.editorsTree?.setFilter(value);
        this.searchHub?.update(this.searchHubProps());
    };

    private filterProps(): ConstructorParameters<typeof InputView>[0] {
        return {
            name: "editors-tree-filter",
            size: "sm",
            value: this.filterText,
            placeholder: t("shell.editorCategoryFilterPlaceholder"),
            onChange: this.onFilterChange,
        };
    }

    private tabProps() {
        return {
            name: "tools-hub-tabs",
            value: this.model.state.get().tab,
            onChange: (value: string) => this.model.setTab(value as HubTab),
            items: [
                { value: "editors", name: "tools-hub-tab-editors", label: t("shell.editorCategoryEditorsTab") },
                { value: "tools", name: "tools-hub-tab-tools", label: t("tools.hubTools") },
                { value: "site-extensions", name: "tools-hub-tab-site-extensions", label: t("tools.hubSiteExtensions") },
                { value: "search", name: "tools-hub-tab-search", label: t("tools.hubSearch") },
                { value: "repositories", name: "tools-hub-tab-repositories", label: t("tools.repositories") },
            ],
        };
    }

    private applyTab(tab: HubTab): void {
        this.tabs?.update({ ...this.tabProps(), value: tab });
        if (tab !== this.activeTab) this.mountBody(tab);
        else this.updateFilterVisibility();
    }

    private clearBody(): void {
        this.editorsTree = undefined;
        this.searchHub = undefined;
        for (const view of this.activeViews) this.releaseChild(view);
        this.activeViews = [];
        this.body?.replaceChildren();
    }

    private mountBody(tab: HubTab): void {
        this.clearBody();
        if (!this.body) return;
        if (tab === "editors") {
            this.body.dataset.layout = "editors";
            const categories = this.child(new EditorCategoriesView({}));
            // The splitter works in pixels; the Categories width is kept within 30-70% of the body.
            const body = this.body;
            const clampWidth = (px: number): number => {
                const total = body.clientWidth;
                return total > 0 ? Math.min(Math.max(px, total * 0.3), total * 0.7) : px;
            };
            const splitterProps = {
                name: "editor-categories-splitter",
                orientation: "vertical" as const,
                side: "after" as const,
                value: 0,
                onChange: (value: number) => {
                    const width = clampWidth(value);
                    body.style.setProperty("--categories-width", `${width}px`);
                    splitterProps.value = width;
                    splitter.update({ ...splitterProps });
                },
            };
            const splitter = this.child(new SplitterView(splitterProps));
            // Seed the drag origin from the rendered width (50% by default) on first press.
            splitter.root.addEventListener("pointerdown", () => {
                if (splitterProps.value === 0) {
                    splitterProps.value = categories.root.offsetWidth;
                    splitter.update({ ...splitterProps });
                }
            }, { capture: true });
            const tree = this.child(new EditorsTreeView({ onNewCategory: (categoryId) => categories.startRename(categoryId) }));
            this.editorsTree = tree;
            // Tree left, Categories right; `side: "after"` makes the splitter size the pane after it.
            this.activeViews = [tree, splitter, categories];
            this.body.append(tree.root, splitter.root, categories.root);
            categories.mount();
            splitter.mount();
            tree.mount();
            tree.setFilter(this.filterText);
        } else if (tab === "search") {
            this.body.dataset.layout = "single";
            const view = this.child(new SearchHubView(this.searchHubProps()));
            this.searchHub = view;
            this.activeViews = [view];
            this.body.append(view.root);
            view.mount();
        } else if (tab === "repositories") {
            this.body.dataset.layout = "single";
            const view = new RepositoriesView({ initiallyOpen: this.repositoryFormRequested });
            this.repositoryFormRequested = false;
            this.activeViews = [this.child(view)];
            this.body.append(view.root);
            view.mount();
        } else {
            this.body.dataset.layout = "single";
            const view = tab === "site-extensions" ? new SiteExtensionsTabView({}) : new TrustedToolsListView({});
            this.activeViews = [this.child(view)];
            this.body.append(view.root);
            view.mount();
        }
        // The shared filter sits on the tab row; its visible catalog tabs are routed by SearchHubView.
        this.updateFilterVisibility();
        this.activeTab = tab;
    }

    private searchHubProps() {
        return { model: this.model, filter: this.filterText, setFilter: this.onFilterChange, openRepositoryForm: () => {
            this.repositoryFormRequested = true;
            this.model.setTab("repositories");
        }, onSearchTabChange: (tab: SearchHubTab) => {
            if (this.activeTab === "search" && this.filterView) this.filterView.root.hidden = tab === "boards";
        } };
    }

    private updateFilterVisibility(): void {
        if (!this.filterView) return;
        const visible = this.model.state.get().tab === "editors"
            || (this.model.state.get().tab === "search" && this.model.state.get().searchTab !== "boards");
        this.filterView.root.hidden = !visible;
    }
}
