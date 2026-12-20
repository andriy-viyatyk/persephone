import { ToolsHubEditor, type HubTab } from "./ToolsHubEditor";
import { SiteExtensionsTabView } from "./SiteExtensionsTab";
import { EditorsTreeView } from "./EditorsTreeView";
import { EditorCategoriesView } from "./EditorCategoriesView";
import { TrustedToolsListView } from "./TrustedToolsListView";
import { SearchRepositoriesLayoutView } from "./SearchRepositoriesLayoutView";
import { SplitterView } from "../../uikit/Splitter/SplitterView";
import { InputView } from "../../uikit/Input/InputView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { SegmentedControlView } from "../../uikit/SegmentedControl/SegmentedControlView";
import { VanillaView, type IOwnedView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import { ToolsHubStatus } from "./tools-hub-status";
import { ToolsHubStatusFooterView } from "./ToolsHubStatusFooterView";
import type { ToolsHubToolbarBody } from "./tools-hub-toolbar";
import "../../uikit/Panel/Panel.css";
import "../../uikit/SegmentedControl/SegmentedControl.css";
import "./ToolsHubView.css";


export class ToolsHubEditorView extends VanillaView<{ model: ToolsHubEditor }> {
    private model: ToolsHubEditor;
    private readonly status = new ToolsHubStatus();
    private tabs: SegmentedControlView | undefined;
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
        super(props, root);
        this.model = props.model;
    }

    protected onMount(): void {
        const tabsHost = createPanelElement({
            // Same look as the page toolbars (EditorToolbarView): dark background, compact height.
            direction: "row",
            align: "center",
            gap: "sm",
            background: "dark",
            paddingX: "sm",
            paddingY: "xs",
            shrink: false,
        });
        this.body = createPanelElement({ direction: "column", flex: 1, minHeight: 0 });
        this.body.dataset.part = "body";
        this.tabs = this.child(new SegmentedControlView(this.tabProps()));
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
        this.root.append(tabsHost, this.body, footer.root);
        footer.mount();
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
            size: "sm",
            value: this.filters[tab],
            placeholder,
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
            ],
        };
    }

    private applyTab(tab: HubTab): void {
        this.tabs?.update({ ...this.tabProps(), value: tab });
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
            this.toolbarBody = tree;
            // Tree left, Categories right; `side: "after"` makes the splitter size the pane after it.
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
