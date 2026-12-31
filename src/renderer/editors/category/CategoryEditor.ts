import { t } from "../../../shared/i18n/t";
import type { IPageHost } from "../../api/pages/IPageHost";
import type {
    ITreeProvider,
    ITreeProviderItem,
} from "../../api/types/io.tree";
import { PageToolbarView, type PageToolbarViewProps } from "../base/PageToolbarView";
import { Breadcrumb } from "@persephone-ui/core";
import { nameElement } from "../../view/name-element";
import { createPanelElement } from "../../controls/panel-style";
import { createTextElement } from "../../controls/text-style";
import { VanillaView } from "../../view/vanilla-view";
import { isPageAutoFocusBlocked } from "../../api/dialogs/dialogs-state";
import { hrefKey } from "../../components/tree-provider/href-utils";
import { treeActionPolicy } from "../../content/tree-providers/tree-provider-capabilities";
import { CategoryView } from "../../components/tree-provider/CategoryView";
import {
    type CategoryItemsViewFactory,
    type CategoryItemsViewHandle,
    type CategoryItemsViewProps,
    type CategoryViewMode,
    type CategoryViewProps,
} from "../../components/tree-provider/CategoryViewModel";
import { createLinksItemsView } from "../link-editor/LinksItemsView";
import { LinksListView } from "../link-editor/LinksListView";
import type { LinksListProps } from "../link-editor/LinksList";
import { LinksTilesView } from "../link-editor/LinksTilesView";
import type { LinksTilesProps } from "../link-editor/LinksTiles";
import { CategoryEditorModel, type CategoryTreeProviderHostPair } from "./CategoryEditorModel";
import { pageImageRoute } from "../link-editor/routed-src";


export class CategoryEditorView extends VanillaView<{ model: CategoryEditorModel }> {
    private model: CategoryEditorModel;
    private pageToolbar!: PageToolbarView;
    private breadcrumb: Breadcrumb | undefined;
    private categoryView: CategoryView | undefined;
    private messagePanel: HTMLDivElement | undefined;
    private searchHost: HTMLDivElement | undefined;
    private host: CategoryTreeProviderHostPair | null = null;
    private selectedHref: string | null = null;
    private observedPage: IPageHost | null = null;
    private pageStateUnsub: (() => void) | undefined;
    private hostSelectionUnsub: (() => void) | undefined;

    public constructor(props: { model: CategoryEditorModel }) {
        super(props, createPanelElement({
            name: "category-editor-root",
            direction: "column",
            flex: 1,
            overflow: "hidden",
            background: "default",
        }));
        this.model = props.model;
    }

    protected onMount(): void {
        this.pageToolbar = this.child(new PageToolbarView(this.pageToolbarProps()));
        this.root.append(this.pageToolbar.root);
        this.pageToolbar.mount();

        this.own(() => {
            this.pageStateUnsub?.();
            this.pageStateUnsub = undefined;
            this.observedPage = null;
        });
        this.own(() => {
            this.hostSelectionUnsub?.();
            this.hostSelectionUnsub = undefined;
        });

        this.own(this.model.queue.register(() => this.categoryView?.model.loadItems()));
        this.rebindPageState();
        this.bind(
            this.model.state,
            (state) => state.filePath,
            () => this.syncSurface(),
        );
        this.ownSubscription(this.model.viewModeState.subscribe(this.handleViewModeStateChange));
        // Every folder has a page editor of its own, so without this the keyboard is lost when one goes into a folder.
        if (!isPageAutoFocusBlocked()) this.categoryView?.focus();
    }

    protected onUpdate(props: { model: CategoryEditorModel }): void {
        this.model = props.model;
        this.rebindPageState();
        this.syncSurface();
    }

    private rebindPageState(): void {
        const page = this.model.page;
        if (page === this.observedPage) {
            this.syncSurface();
            return;
        }

        this.pageStateUnsub?.();
        this.pageStateUnsub = undefined;
        this.observedPage = page;
        if (page) {
            this.pageStateUnsub = this.ownSubscription(page.state.subscribe(
                () => this.syncSurface(),
                (state) => state.version,
            ));
        }
        this.syncSurface();
    }

    private syncSurface(): void {
        const host = this.model.providerHost;
        if (host !== this.host) {
            this.host = host;
            this.rebindHostSelection(host);
        }

        const provider = host?.host.provider ?? null;
        if (!provider) {
            this.releaseCategorySurface();
            this.releaseBreadcrumb();
            this.searchHost?.remove();
            this.searchHost = undefined;
            this.ensureMessageSurface();
            this.pageToolbar.update(this.pageToolbarProps());
            return;
        }

        this.releaseMessageSurface();
        this.ensureBreadcrumb(provider);
        if (!this.searchHost) {
            this.searchHost = createPanelElement({
                name: "category-search-host",
                direction: "row",
                align: "center",
                gap: "xs",
            });
        }
        this.ensureCategorySurface(provider);
        this.pageToolbar.update(this.pageToolbarProps());
    }

    private readonly handleViewModeStateChange = (): void => {
        const provider = this.host?.host.provider;
        if (provider) this.categoryView?.update(this.categoryViewProps(provider));
    };

    private ensureBreadcrumb(provider: ITreeProvider): void {
        const props = {
            rootLabel: provider.displayName,
            value: this.breadcrumbValue(provider),
            onChange: (value: string) => { void this.model.openCategory(value); },
            separator: "/",
            size: "small" as const,
        };
        if (!this.breadcrumb) {
            this.breadcrumb = nameElement(this.child(new Breadcrumb(props)), "breadcrumb", "category-breadcrumb");
            this.breadcrumb.mount();
        } else {
            this.breadcrumb.update(props);
        }
    }

    private ensureCategorySurface(provider: ITreeProvider): void {
        const props = this.categoryViewProps(provider);
        if (!this.categoryView) {
            this.categoryView = this.child(new CategoryView(props));
            this.root.append(this.categoryView.root);
            this.categoryView.mount();
        } else {
            this.categoryView.update(props);
        }
    }

    private releaseBreadcrumb(): void {
        if (!this.breadcrumb) return;
        this.releaseChild(this.breadcrumb);
        this.breadcrumb = undefined;
    }

    private releaseCategorySurface(): void {
        if (!this.categoryView) return;
        this.releaseChild(this.categoryView);
        this.categoryView = undefined;
    }

    private ensureMessageSurface(): void {
        if (this.messagePanel) return;
        this.messagePanel = createPanelElement({ padding: "xl" });
        this.messagePanel.append(
            createTextElement(t("shell.pleaseSelectACategoryInTheNavigationPanel"), { color: "light" }),
        );
        this.root.append(this.messagePanel);
    }

    private releaseMessageSurface(): void {
        this.messagePanel?.remove();
        this.messagePanel = undefined;
    }

    private pageToolbarProps(): PageToolbarViewProps {
        return {
            name: "category-toolbar",
            model: this.model,
            borderBottom: true,
            children: this.breadcrumb?.root,
            rightContributions: this.searchHost,
        };
    }

    private categoryViewProps(provider: ITreeProvider): CategoryViewProps {
        return {
            provider,
            category: this.model.categoryPath ?? "",
            viewMode: this.model.viewMode,
            onViewModeChange: this.handleViewModeChange,
            selectedHref: this.selectedHref ?? undefined,
            multiSelect: treeActionPolicy(provider).multiSelect,
            onItemClick: this.handleSelect,
            onItemDoubleClick: this.handleNavigate,
            onFolderClick: this.handleNavigate,
            itemsView: this.createItemsView,
            toolbarHost: this.searchHost,
        };
    }

    private breadcrumbValue(provider: ITreeProvider): string {
        return provider.getCategorySegments(this.model.categoryPath ?? "")
            .map((segment) => segment.label)
            .join("/");
    }

    private rebindHostSelection(host: CategoryTreeProviderHostPair | null): void {
        this.hostSelectionUnsub?.();
        this.hostSelectionUnsub = undefined;
        if (!host) {
            this.applySelectedHref(null);
            return;
        }
        this.hostSelectionUnsub = this.ownSubscription(host.host.selectionState.subscribe(
            (href: string | null) => this.applySelectedHref(href),
            (state) => state.selectedHref,
        ));
        this.applySelectedHref(host.host.selectionState.get().selectedHref);
    }

    private applySelectedHref(selectedHref: string | null): void {
        this.selectedHref = selectedHref;
        const provider = this.host?.host.provider;
        if (provider) this.categoryView?.update(this.categoryViewProps(provider));
    }

    private readonly handleViewModeChange = (mode: CategoryViewMode): void => {
        this.model.setViewMode(mode);
    };

    private readonly handleSelect = (item: ITreeProviderItem): void => {
        this.model.selectItem(item);
    };

    private readonly handleNavigate = (item: ITreeProviderItem): void => {
        void this.model.openItem(item);
    };

    private readonly getItemId = (item: ITreeProviderItem): string => hrefKey(item.href);

    private readonly createItemsView: CategoryItemsViewFactory = (host, initialProps) => {
        if (initialProps.viewMode === "list") {
            const view = createLinksItemsView("list", this.listProps(initialProps));
            return this.listHandle(host, view);
        }
        const view = createLinksItemsView(initialProps.viewMode, this.tilesProps(initialProps));
        return this.tilesHandle(host, view);
    };

    private listProps(itemProps: CategoryItemsViewProps): LinksListProps {
        return {
            ...this.categoryItemsViewProps(itemProps),
            searchText: itemProps.searchText,
            onMarkedChange: itemProps.onMarkedChange,
        };
    }

    private tilesProps(itemProps: CategoryItemsViewProps): LinksTilesProps {
        if (itemProps.viewMode === "list") {
            throw new Error("Category tile view received list props.");
        }
        return {
            ...this.categoryItemsViewProps(itemProps),
            viewMode: itemProps.viewMode,
            // Tiles draw an image, not the item icon that carries the link mark.
            getAdditionalIcon: (link) => link.isLink ? "open-link" : undefined,
        };
    }

    private categoryItemsViewProps(itemProps: CategoryItemsViewProps) {
        return {
            links: itemProps.items,
            parentRow: itemProps.parentRow,
            selectedId: itemProps.selectedId,
            selectedIds: itemProps.selectedIds,
            getId: this.getItemId,
            onSelect: itemProps.onSelect,
            onDoubleClick: itemProps.onDoubleClick,
            onEdit: itemProps.onEdit,
            onDelete: itemProps.onDelete,
            onContextMenu: itemProps.onContextMenu,
            onGridModel: itemProps.onGridModel,
            onItemDragEnter: itemProps.onItemDragEnter,
            onItemDragOver: itemProps.onItemDragOver,
            onItemDragLeave: itemProps.onItemDragLeave,
            onItemDrop: itemProps.onItemDrop,
            dropTargetId: itemProps.dropTargetId,
            dragSourceId: itemProps.dragSourceId,
            onDragStartOverride: itemProps.onDragStartOverride,
            imageProxy: pageImageRoute(this.model.page),
        };
    }

    private listHandle(host: HTMLElement, concrete: LinksListView): CategoryItemsViewHandle {
        host.append(concrete.root);
        return {
            root: concrete.root,
            get markedItem() { return concrete.markedLink; },
            focus: () => concrete.focus(),
            mount: () => concrete.mount(),
            update: (nextProps) => concrete.update(this.listProps(nextProps)),
            dispose: () => concrete.dispose(),
        };
    }

    private tilesHandle(host: HTMLElement, concrete: LinksTilesView): CategoryItemsViewHandle {
        host.append(concrete.root);
        return {
            root: concrete.root,
            mount: () => concrete.mount(),
            update: (nextProps) => concrete.update(this.tilesProps(nextProps)),
            dispose: () => concrete.dispose(),
        };
    }
}

export { CategoryEditorModel };
