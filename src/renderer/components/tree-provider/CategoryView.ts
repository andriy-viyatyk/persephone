import { showAppPopupMenu } from "../../api/dialogs/showPopupMenu";
import { createComponentModelDriver, type ComponentModelDriver } from "../../core/state/model";
import { ButtonView } from "../../controls/ButtonView";
import type { GridModelCapability } from "../../view/pooled-row-host";
import { IconButtonView } from "../../controls/IconButtonView";
import { InputView } from "../../controls/InputView";
import { createIconElement } from "../../view/slots";
import { VanillaView } from "../../view/vanilla-view";
import { createPanelElement, createSpacerElement } from "../../controls/panel-style";
import { t } from "../../../shared/i18n/t";
import type { ITreeProviderItem } from "../../api/types/io.tree";
import type { IconName } from "../../theme/icon-registry";
import { hrefKey } from "./href-utils";
import {
    CategoryViewModel,
    type CategoryItemsViewHandle,
    type CategoryItemsViewProps,
    type CategoryViewMode,
    type CategoryViewProps,
    type CategoryViewState,
    defaultCategoryViewState,
} from "./CategoryViewModel";
import { createDepsGate, type DepsGate } from "../../view/deps-gate";
import "../../controls/Text.css";
import "./CategoryView.css";

const VIEW_MODE_LABELS: Record<CategoryViewMode, () => string> = {
    "list": () => t("menus.listView"),
    "tiles-landscape": () => t("menus.landscapeView"),
    "tiles-landscape-big": () => t("menus.landscapeLargeView"),
    "tiles-portrait": () => t("menus.portraitView"),
    "tiles-portrait-big": () => t("menus.portraitLargeView"),
};

const VIEW_MODE_ICONS: Record<CategoryViewMode, IconName> = {
    "list": "view-list",
    "tiles-landscape": "view-landscape",
    "tiles-landscape-big": "view-landscape-big",
    "tiles-portrait": "view-portrait",
    "tiles-portrait-big": "view-portrait-big",
};

const VIEW_MODE_ORDER: CategoryViewMode[] = [
    "list", "tiles-landscape", "tiles-landscape-big",
    "tiles-portrait", "tiles-portrait-big",
];

type Arm = "content" | "message";
type CategoryModelDriver = ComponentModelDriver<
    CategoryViewState,
    CategoryViewProps,
    CategoryViewModel
>;

interface StateSelection {
    filteredItems: ITreeProviderItem[];
    selectedHrefs: string[];
    dropTargetHref: string | null;
    searchText: string;
    loading: boolean;
    error: string | null;
    items: ITreeProviderItem[];
    parentRow: ITreeProviderItem | null;
    rows: ITreeProviderItem[];
    dropOverView: boolean;
}

/** Native shell for CategoryView and its caller-created list/tile item view. */
export class CategoryView extends VanillaView<CategoryViewProps> {
    private readonly driver: CategoryModelDriver;
    private readonly content = document.createElement("div");
    private footer!: HTMLDivElement;
    private readonly footerCount = document.createElement("span");
    private readonly itemsHost = document.createElement("div");
    private tileScope!: HTMLDivElement;
    private inputView: InputView | undefined;
    private clearButton: IconButtonView | undefined;
    private viewModeButton: IconButtonView | undefined;
    private retryButton: ButtonView | undefined;
    private activeItems: CategoryItemsViewHandle | undefined;
    private activeItemsArm: "list" | "tiles" | undefined;
    private gridModel: GridModelCapability | null = null;
    /** The currently attached caller-owned host for this view's toolbar controls. */
    private toolbarHost: HTMLElement | null = null;
    private searchField: HTMLInputElement | undefined;
    private arm: Arm | undefined;
    private itemsChainMounted = false;
    private itemProjectionGate: DepsGate = createDepsGate();
    private lastViewMode: CategoryViewMode | undefined;
    private inert = false;

    public constructor(props: CategoryViewProps) {
        super(props, document.createElement("div"));
        this.driver = createComponentModelDriver(
            props,
            CategoryViewModel,
            defaultCategoryViewState,
        );

        // The model driver is constructed here and owned by this view, so it is disposed even if
        // mounting fails or the view is disposed before mount completes.
        this.own(() => { this.inert = true; });
        this.own(() => this.driver.dispose());
    }

    public get model(): CategoryViewModel {
        return this.driver.model;
    }

    /** The items get the keyboard, also when they aren't loaded yet. */
    public focus(): void {
        if (!this.activeItems) this.root.focus({ preventScroll: true }); // it keeps the focus for them
        else if (this.activeItems.focus) this.activeItems.focus();
        else this.tileScope.focus({ preventScroll: true });
    }

    protected onMount(): void {
        this.buildStaticDom();
        this.installRootListeners();
        this.driver.mount();

        this.inputView = this.child(new InputView({
            value: "",
            placeholder: t("menus.searchPlaceholder"),
            onChange: this.model.setSearchText,
            onKeyDown: this.onSearchKeyDown,
        }));
        this.clearButton = this.child(new IconButtonView({
            size: "small",
            title: t("menus.clearSearch"),
            icon: "close",
            onClick: this.onSearchClose,
        }));
        this.viewModeButton = this.child(new IconButtonView({
            name: "folder-view-mode",
            size: "small",
            title: t("menus.viewMode"),
            icon: VIEW_MODE_ICONS.list,
            onClick: this.onViewModeMenu,
        }));

        this.inputView.mount();
        this.searchField = this.inputView.inputElement;
        this.clearButton.mount();
        this.viewModeButton.mount();
        this.footer.insertBefore(createSpacerElement(), this.footerCount);

        this.bind(
            this.model.state,
            (state) => ({
                filteredItems: state.filteredItems,
                selectedHrefs: state.selectedHrefs,
                dropTargetHref: state.dropTargetHref,
                searchText: state.searchText,
                loading: state.loading,
                error: state.error,
                items: state.items,
                parentRow: state.parentRow,
                rows: state.rows,
                dropOverView: state.dropOverView,
            }),
            (state) => this.applyState(state),
        );
        this.itemProjectionGate.prime(this.itemProjectionDeps(this.model.state.get()));
    }

    protected onUpdate(props: CategoryViewProps): void {
        this.driver.update(props);
        this.applyState(this.model.state.get());
    }

    protected onDispose(): void {
        this.detachToolbarNodes();
        this.disposeActiveItems();
    }

    private buildStaticDom(): void {
        this.root.className = "category-view-root";
        this.root.dataset.type = "category-view";
        this.root.tabIndex = -1;

        this.tileScope = createPanelElement({ name: "links-tiles-focus-scope", direction: "column" });
        this.tileScope.classList.add("cv-tile-focus-scope");
        this.tileScope.tabIndex = 0;

        this.content.className = "cv-content";
        this.itemsHost.className = "cv-items-bridge";
        this.itemsHost.style.display = "contents";
        this.footer = createPanelElement({
            name: "category-footer",
            direction: "row",
            align: "center",
            borderTop: true,
        });
        this.footer.classList.add("category-footer");
        this.footerCount.className = "cv-footer-count";
        this.footer.append(this.footerCount);

        this.root.append(this.content);
    }

    private installRootListeners(): void {
        this.listen(this.root, "contextmenu", (event) => {
            if (this.arm !== "content") return;
            this.model.onBackgroundContextMenu(event);
        });
        this.listen(this.root, "keydown", (event) => {
            if (this.arm !== "content") return;
            this.model.onKeyDown(event, this.activeItems?.markedItem);
        });
        this.listen(this.root, "dragenter", (event) => {
            if (this.arm === "content") this.model.onDragEnter(null, event);
        });
        this.listen(this.root, "dragover", (event) => {
            if (this.arm === "content") this.model.onDragOver(null, event);
        });
        this.listen(this.root, "dragleave", (event) => {
            if (this.arm === "content") this.model.onDragLeave(null, event);
        });
        this.listen(this.root, "drop", (event) => {
            if (this.arm === "content") this.model.onDrop(null, event);
        });
    }

    private applyState(state: StateSelection): void {
        const contentArm = !state.error && !(state.loading && state.items.length === 0 && !state.parentRow);
        this.arm = contentArm ? "content" : "message";
        this.root.toggleAttribute("data-drop-active", contentArm && state.dropOverView && !state.dropTargetHref);
        this.updateToolbar(contentArm);
        this.updateFooter(state);

        if (!contentArm) {
            this.disposeActiveItems();
            this.content.replaceChildren(this.createMessage(state.error ? "error" : "loading", state.error ?? t("common.loading")));
            if (state.error) this.content.append(this.getRetryButton().root);
            this.itemsChainMounted = false;
            this.footer.remove();
            return;
        }

        if (!this.footer.parentNode) this.root.append(this.footer);

        if (state.rows.length === 0) {
            this.disposeActiveItems();
            const empty = document.createElement("div");
            empty.className = "cv-empty";
            empty.textContent = state.searchText ? t("menus.noMatchingItems") : t("menus.emptyFolder");
            this.content.replaceChildren(empty);
            this.itemsChainMounted = false;
            return;
        }

        this.reconcileItemsArm(state);
    }

    private createMessage(kind: "error" | "loading", text: string): HTMLDivElement {
        const message = document.createElement("div");
        message.className = kind === "error" ? "cv-error" : "cv-loading";
        message.textContent = text;
        return message;
    }

    private getRetryButton(): ButtonView {
        const props = {
            name: "folder-view-retry",
            size: "small" as const,
            children: t("menus.retry"),
            onClick: this.model.retry,
        };
        if (!this.retryButton) {
            this.retryButton = this.child(new ButtonView(props));
            this.retryButton.mount();
        } else {
            this.retryButton.update(props);
        }
        return this.retryButton;
    }

    private updateFooter(state: CategoryViewState): void {
        const totalCount = state.items.length + (state.parentRow ? 1 : 0);
        const filteredCount = state.rows.length;
        // Counts what an action would take: a selected row that the search hides is left alone.
        const selected = this.model.selectionItems().length;
        if (selected > 1) {
            this.footerCount.textContent = t("menus.selectedCount", { count: selected });
        } else {
            this.footerCount.textContent = filteredCount === totalCount
                ? t("menus.itemsCount", { count: totalCount })
                : t("menus.visibleItemsCount", { shown: filteredCount, total: totalCount });
        }
    }

    private reconcileItemsArm(state: CategoryViewState): void {
        const viewMode = this.props.viewMode ?? "list";
        const projectionChanged = this.itemProjectionGate.changed(this.itemProjectionDeps(state));
        const previousViewMode = this.lastViewMode;
        this.lastViewMode = viewMode;
        const nextArm = viewMode === "list" ? "list" : "tiles";
        const chainWasMounted = this.itemsChainMounted;

        // Re-attaching a mounted host drops the keyboard focus, so move it only when its parent changes.
        const hostParent = nextArm === "tiles" ? this.tileScope : this.content;
        if (!chainWasMounted || this.itemsHost.parentNode !== hostParent) {
            if (nextArm === "tiles") {
                this.content.replaceChildren(this.tileScope);
                this.tileScope.replaceChildren(this.itemsHost);
            } else {
                this.content.replaceChildren(this.itemsHost);
            }
            this.itemsChainMounted = true;
        }

        if (projectionChanged || !this.activeItems || !chainWasMounted) {
            const projection = this.itemProjection(state, viewMode);
            if (this.activeItems && this.activeItemsArm !== nextArm) {
                this.disposeActiveItems(false);
            }
            if (!this.activeItems) {
                this.activeItems = this.child(this.props.itemsView(this.itemsHost, projection));
                this.activeItemsArm = nextArm;
                if (this.activeItems.root.parentNode !== this.itemsHost) {
                    this.itemsHost.append(this.activeItems.root);
                }
                this.activeItems.mount();
                if (document.activeElement === this.root) this.focus();
            } else {
                if (this.activeItems.root.parentNode !== this.itemsHost) {
                    this.itemsHost.append(this.activeItems.root);
                }
                this.activeItems.update(projection);
            }
            if (previousViewMode !== undefined && previousViewMode !== viewMode) {
                this.gridModel?.scrollToRow(0);
            }
            this.gridModel?.update({ all: true });
        }
    }

    private itemProjectionDeps(state: CategoryViewState): readonly unknown[] {
        return [
            state.rows,
            state.selectedHrefs,
            state.dropTargetHref,
            state.searchText,
            this.props.selectedHref,
            this.props.multiSelect,
            this.props.provider,
            this.props.itemsView,
            this.props.viewMode ?? "list",
        ];
    }

    private itemProjection(
        state: CategoryViewState,
        viewMode: CategoryViewMode,
    ): CategoryItemsViewProps {
        const provider = this.props.provider;
        const selectedIds = this.props.multiSelect
            ? new Set(state.selectedHrefs.map(hrefKey))
            : undefined;
        const acceptsDrops = this.model.acceptsDrops;
        const allowsDrag = this.model.allowsDrag;
        return {
            items: state.rows,
            parentRow: state.parentRow ?? undefined,
            viewMode,
            selectedId: this.props.selectedHref ? hrefKey(this.props.selectedHref) : undefined,
            selectedIds,
            searchText: state.searchText,
            onSelect: this.onItemClick,
            onMarkedChange: this.model.onMarkedChange,
            onDoubleClick: this.onItemDoubleClick,
            onEdit: provider.writable && provider.rename ? this.onEdit : undefined,
            onDelete: provider.writable && provider.deleteItem ? this.onDelete : undefined,
            onContextMenu: this.onItemContextMenu,
            onGridModel: this.onGridModel,
            onItemDragEnter: acceptsDrops ? this.onItemDragEnter : undefined,
            onItemDragOver: acceptsDrops ? this.onItemDragOver : undefined,
            onItemDragLeave: acceptsDrops ? this.onItemDragLeave : undefined,
            onItemDrop: acceptsDrops ? this.onItemDrop : undefined,
            dropTargetId: state.dropTargetHref ? hrefKey(state.dropTargetHref) : null,
            dragSourceId: allowsDrag ? provider.sourceUrl : undefined,
            onDragStartOverride: allowsDrag ? this.onDragStartOverride : undefined,
        };
    }

    private disposeActiveItems(resetProjection = true): void {
        const activeItems = this.activeItems;
        this.activeItems = undefined;
        this.activeItemsArm = undefined;
        if (activeItems) {
            if (!this.isDisposed && this.content.contains(document.activeElement)) this.root.focus({ preventScroll: true });
            this.releaseChild(activeItems);
            activeItems.root.remove();
        }
        this.itemsHost.replaceChildren();
        this.gridModel = null;
        if (resetProjection) this.itemProjectionGate = createDepsGate();
    }

    private readonly onGridModel = (model: GridModelCapability | null): void => {
        if (this.inert) return;
        this.gridModel = model;
    };

    private updateToolbar(contentArm: boolean): void {
        const desired = contentArm ? this.props.toolbarHost ?? null : null;
        if (desired !== this.toolbarHost) {
            this.detachToolbarNodes();
            this.toolbarHost = desired;
        }
        if (!desired || !this.inputView || !this.clearButton || !this.viewModeButton) return;

        if (this.inputView.root.parentNode !== desired) desired.append(this.inputView.root);
        if (this.props.onViewModeChange) {
            if (this.viewModeButton.root.parentNode !== desired) desired.append(this.viewModeButton.root);
        } else {
            this.viewModeButton.root.remove();
        }

        const state = this.model.state.get();
        this.inputView.update({
            value: state.searchText,
            placeholder: t("menus.searchPlaceholder"),
            onChange: this.model.setSearchText,
            onKeyDown: this.onSearchKeyDown,
            endSlot: state.searchText ? this.clearButton.root : undefined,
        });
        this.viewModeButton.update({
            name: "folder-view-mode",
            size: "small",
            title: t("menus.viewMode"),
            icon: VIEW_MODE_ICONS[this.props.viewMode ?? "list"],
            onClick: this.onViewModeMenu,
        });
    }

    private detachToolbarNodes(): void {
        this.inputView?.root.remove();
        this.viewModeButton?.root.remove();
        this.toolbarHost = null;
    }

    private readonly onSearchKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        this.model.setSearchText("");
    };

    private readonly onSearchClose = (): void => {
        this.model.setSearchText("");
        this.searchField?.blur();
    };

    private readonly onViewModeMenu = (event: MouseEvent): void => {
        const onViewModeChange = this.props.onViewModeChange;
        if (!onViewModeChange) return;
        if (!(event.currentTarget instanceof Element)) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const viewMode = this.props.viewMode ?? "list";
        void showAppPopupMenu(rect.left, rect.bottom + 2, VIEW_MODE_ORDER.map((mode) => ({
            id: mode,
            label: VIEW_MODE_LABELS[mode](),
            icon: createIconElement(VIEW_MODE_ICONS[mode]),
            selected: mode === viewMode,
            onClick: () => onViewModeChange(mode),
        })), { anchor: event.currentTarget });
    };

    private readonly onItemClick = (item: ITreeProviderItem, event?: MouseEvent): void => {
        this.model.onItemClick(item, event);
    };

    private readonly onItemDoubleClick = (item: ITreeProviderItem): void => {
        this.model.onItemDoubleClick(item);
    };

    private readonly onItemContextMenu = (event: MouseEvent, item: ITreeProviderItem): void => {
        this.model.onItemContextMenu(item, event);
    };

    private readonly onEdit = (item: ITreeProviderItem): void => {
        this.model.renameItem(item);
    };

    private readonly onDelete = (item: ITreeProviderItem, _skipConfirm: boolean): void => {
        void this.model.deleteItemAction(item);
    };

    private readonly onItemDragEnter = (item: ITreeProviderItem, event: DragEvent): void => {
        if (item.isDirectory) this.model.onDragEnter(item, event);
    };

    private readonly onItemDragOver = (item: ITreeProviderItem, event: DragEvent): void => {
        if (item.isDirectory) this.model.onDragOver(item, event);
    };

    private readonly onItemDragLeave = (item: ITreeProviderItem, event: DragEvent): void => {
        if (item.isDirectory) this.model.onDragLeave(item, event);
    };

    private readonly onItemDrop = (item: ITreeProviderItem, event: DragEvent): void => {
        if (item.isDirectory) this.model.onDrop(item, event);
    };

    private readonly onDragStartOverride = (item: ITreeProviderItem, event: DragEvent): boolean => {
        return this.model.handleOsDragStart(item, event);
    };
}
