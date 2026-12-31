import { ToolsHubEditor, type HubTab } from "./ToolsHubEditor";
import { SiteExtensionsTabView } from "./SiteExtensionsTab";
import { EditorsTreeView } from "./EditorsTreeView";
import { EditorCategoriesView } from "./EditorCategoriesView";
import { TrustedToolsListView } from "./TrustedToolsListView";
import { SearchRepositoriesLayoutView } from "./SearchRepositoriesLayoutView";
import { EditorToolbarView } from "../base/EditorToolbarView";
import { InputView } from "../../uikit/Input/InputView";
import { createContentsElement } from "../../uikit/shared/create-contents-element";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { SegmentedControl, Splitter } from "@persephone-ui/core";
import { nameElement, nameSegments } from "../../uikit/shared/name-element";
import { VanillaView, type IOwnedView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import { ToolsHubStatus } from "./tools-hub-status";
import { ToolsHubStatusFooterView } from "./ToolsHubStatusFooterView";
import type { ToolsHubToolbarBody } from "./tools-hub-toolbar";
import "../../uikit/Panel/Panel.css";
import "./ToolsHubView.css";


export class ToolsHubEditorView extends VanillaView<{ model: ToolsHubEditor }> {
    private model: ToolsHubEditor;
    private readonly status = new ToolsHubStatus();
    private tabs: SegmentedControl<HubTab> | undefined;
    private body: HTMLDivElement | undefined;
    private activeViews: IOwnedView[] = [];
    private activeTab: HubTab | undefined;
    private filterView: InputView | undefined;
    private readonly filters: Record<HubTab, string> = { editors: "", tools: "", "site-extensions": "", search: "" };
    private toolbarBody?: ToolsHubToolbarBody;
    private actions?: HTMLDivElement;
    private modelSubscription: (() => void) | undefined;

    public constructor(props: { model: ToolsHubEditor }) {
        const root = createPanelElement({ name: "tools-hub", direction: "column", width: "100%", height: "100%", minHeight: 0 });
        root.dataset.type = "tools-hub";
        root.dataset.pageGround = "";
        super(props, root);
        this.model = props.model;
    }

    protected onMount(): void {
        const tabsHost = createContentsElement();
        this.body = createPanelElement({ direction: "column", flex: 1, minHeight: 0 });
        this.body.dataset.part = "body";
        this.tabs = nameElement(this.child(new SegmentedControl<HubTab>({
            value: this.model.state.get().tab,
            onChange: (tab) => this.model.setTab(tab),
            items: [
                { value: "editors", label: t("shell.editorCategoryEditorsTab") },
                { value: "tools", label: t("tools.hubTools") },
                { value: "site-extensions", label: t("tools.hubSiteExtensions") },
                { value: "search", label: t("tools.hubSearch") },
            ],
        })), "segmented-control", "tools-hub-tabs");
        tabsHost.dataset.part = "tabs-row";
        const filterView = this.child(new InputView(this.filterProps()));
        this.filterView = filterView;
        filterView.mount();
        filterView.root.dataset.part = "hub-filter";
        const spacer = createPanelElement({ flex: 1 });
        this.actions = createPanelElement({ direction: "row", align: "center", gap: "xs" });
        this.actions.dataset.part = "toolbar-actions";
        tabsHost.append(this.tabs.root, spacer, this.actions, filterView.root);
        const footer = this.child(new ToolsHubStatusFooterView({ status: this.status }));
        const toolbar = this.child(new EditorToolbarView({ name: "tools-hub-toolbar", children: tabsHost }));
        this.root.append(
            createPanelElement({ surface: true, direction: "column", shrink: false }, [toolbar.root]),
            this.body,
            createPanelElement({ name: "tools-hub-footer-panel", surface: true, direction: "column", shrink: false }, [footer.root]),
        );
        toolbar.mount();
        footer.mount();
        this.tabs.mount();
        nameSegments(this.tabs, "tools-hub-tab-");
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
        const tab = this.model.state.get().tab;
        this.filters[tab] = value;
        this.filterView?.update(this.filterProps());
        this.toolbarBody?.setFilter(value);
    };

    private filterProps(): ConstructorParameters<typeof InputView>[0] {
        const tab = this.model.state.get().tab;
        const searchTab = this.model.state.get().searchTab;
        const placeholder = tab === "editors" ? t("shell.editorCategoryFilterPlaceholder")
            : tab === "tools" ? t("tools.filterToolsPlaceholder")
                : tab === "site-extensions" ? t("tools.filterExtensions")
                    : t(searchTab === "boards" ? "tools.searchBoardsPlaceholder" : searchTab === "tools" ? "tools.searchToolsPlaceholder" : "tools.searchSiteExtensionsPlaceholder");
        return {
            name: "tools-hub-filter",
            size: "small",
            value: this.filters[tab],
            placeholder,
            onChange: this.onFilterChange,
        };
    }

    private applyTab(tab: HubTab): void {
        this.tabs?.update({ value: tab });
        if (tab !== this.activeTab) this.mountBody(tab);
        else this.updateToolbar();
    }

    private clearBody(): void {
        this.toolbarBody = undefined;
        this.actions?.replaceChildren();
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
            const splitter = nameElement(this.child(new Splitter({ size: "50%", resizes: "after", min: 240, minOther: 240 })), "splitter", "editor-categories-splitter");
            const tree = this.child(new EditorsTreeView({ onNewCategory: (categoryId) => categories.startRename(categoryId) }));
            this.toolbarBody = tree;
            tree.root.classList.add("pk-panel");
            categories.root.classList.add("pk-panel");
            this.activeViews = [tree, splitter, categories];
            this.body.append(tree.root, splitter.root, categories.root);
            categories.mount();
            splitter.mount();
            tree.mount();

        } else if (tab === "search") {
            this.body.dataset.layout = "single";
            const view = this.child(new SearchRepositoriesLayoutView({ model: this.model, status: this.status, onToolbarChanged: this.updateToolbar }));
            this.toolbarBody = view;
            this.activeViews = [view];
            this.body.append(view.root);
            view.mount();
        } else {
            this.body.dataset.layout = "single";
            const view = tab === "site-extensions" ? new SiteExtensionsTabView({ status: this.status }) : new TrustedToolsListView({});
            this.toolbarBody = view;
            this.activeViews = [this.child(view)];
            view.root.classList.add("pk-panel");
            this.body.append(view.root);
            view.mount();
        }
        this.activeTab = tab;
        this.toolbarBody?.setFilter(this.filters[tab]);
        this.updateToolbar();
    }

    private readonly updateToolbar = (): void => {
        this.filterView?.update(this.filterProps());
        this.actions?.replaceChildren(...(this.toolbarBody?.toolbarActions?.() ?? []));
    };
}
