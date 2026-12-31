import type { TooltipContent } from "@persephone-ui/core";
import { createComponentModelDriver, type ComponentModelDriver } from "../../core/state/model";
import { getTraitDragDataFromEvent, hasTraitDragData, isFileDrag, isTraitTypeId, setTraitDragData, TraitTypeId } from "../../core/traits";
import { treeActionPolicy, treeDragSourceId, treeFileDetailsCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { isProviderResolutionError, ProviderUnavailableError } from "../../content/registry";
import { ButtonView } from "../../controls/ButtonView";
import { IconButtonView } from "../../controls/IconButtonView";
import { InputView } from "../../controls/InputView";
import { createPanelElement } from "../../controls/panel-style";
import { createTextElement } from "../../controls/text-style";
import { nameElement } from "../../view/name-element";
import { VanillaView } from "../../view/vanilla-view";
import { errMessage } from "../../../shared/utils";
import { isPlainCtrlShortcut, letterShortcuts } from "../../../shared/shortcut-keys";
import { t } from "../../../shared/i18n/t";
import { itemLocationText, subscribeFileIconElements } from "../icons/icon-elements";
import { loadFileDetailsTooltip } from "./file-details-tooltip";
import { hrefKey, sameHref } from "./href-utils";
import { ProviderTree, type ProviderTreeOwner } from "./ProviderTree";
import { clearTreeDragSource, registerTreeDragSource } from "./tree-drag-source";
import { treeDropMode } from "./tree-drop-mode";
import type { TreeProviderNode } from "./tree-provider-node";
import {
    TreeProviderViewModel,
    type TreeProviderViewProps,
    type TreeProviderViewState,
    defaultTreeProviderViewState,
} from "./TreeProviderViewModel";
import "./TreeProviderView.css";

export class TreeProviderView extends VanillaView<TreeProviderViewProps> {
    private readonly driver: ComponentModelDriver<TreeProviderViewState, TreeProviderViewProps, TreeProviderViewModel>;
    private readonly treeHost = document.createElement("div");

    private tree: ProviderTree | undefined;
    /** What the tree shows now. */
    private shown: TreeProviderViewState | undefined;
    /** Folders that the tree waits for. */
    private readonly waiting = new Map<string, (error: Error) => void>();
    private readonly retryButtons = new Map<string, ButtonView>();
    private rootNote: Node | undefined;
    private dragToken: string | undefined;

    private searchPanel: HTMLDivElement | undefined;
    private searchInput: InputView | undefined;
    private searchClose: IconButtonView | undefined;

    private messagePanel: HTMLDivElement | undefined;
    private retryButton: ButtonView | undefined;

    public constructor(props: TreeProviderViewProps) {
        super(props, document.createElement("div"));
        this.root.dataset.type = "tree-provider-view";
        this.treeHost.dataset.part = "tree-host";
        this.treeHost.style.display = "contents";
        this.root.append(this.treeHost);
        this.driver = createComponentModelDriver(props, TreeProviderViewModel, defaultTreeProviderViewState);
        // The children end first: they let go of the model before it ends.
        this.own(() => clearTreeDragSource(this.dragToken));
        this.own(() => this.model.setRows(undefined));
        this.own(() => this.driver.dispose());
    }

    public get model(): TreeProviderViewModel {
        return this.driver.model;
    }

    protected onMount(): void {
        this.listen(this.root, "keydown", this.onKeyDown);
        this.listen(this.treeHost, "contextmenu", (event) => {
            const node = this.tree?.itemOf(event)?.node;
            if (node) this.model.onItemContextMenu(node, event);
            else if (this.tree) this.model.onBackgroundContextMenu(event);
        });
        this.driver.mount();
        this.own(subscribeFileIconElements(() => {
            if (!this.isDisposed) this.tree?.refreshIcons();
        }));
        this.bind(this.model.state, (state) => state, this.applyState);
    }

    protected onUpdate(props: TreeProviderViewProps): void {
        this.driver.update(props);
        this.applyState(this.model.state.get());
    }

    private readonly applyState = (state: TreeProviderViewState): void => {
        if (state.error) {
            this.closeTree();
            const { error } = state;
            const isMissing = isProviderResolutionError(error) && !(error instanceof ProviderUnavailableError && error.cause !== undefined);
            this.showMessage(
                "error",
                isMissing ? t("explorer.providerMissing") : errMessage(error, t("menus.failedToLoadItems")),
                isMissing ? errMessage(error) : undefined,
                this.model.buildTree,
            );
            return;
        }
        if (!state.tree) {
            this.closeTree();
            this.showMessage("empty", state.loading ? t("menus.loading") : t("mneme.noContent"));
            return;
        }
        this.removeMessage();
        const before = this.shown;
        this.shown = state;
        this.settleWaiting(state);
        const tree = this.tree ?? this.openTree();
        if (state.tree !== before?.tree || state.loadErrors !== before.loadErrors) tree.show(state.tree, state.expandedPaths, state.selectedValues);
        else if (state.expandedPaths !== before.expandedPaths) tree.showExpanded(state.expandedPaths, state.selectedValues);
        else if (state.selectedValues !== before.selectedValues) tree.showSelected(state.selectedValues);
        this.showSearch(state.searchVisible);
    };

    // The tree

    private openTree(): ProviderTree {
        const tree = nameElement(this.child(new ProviderTree(this.createOwner())), "tree", "tree-provider");
        this.tree = tree;
        this.treeHost.append(tree.mount());
        this.model.setRows({
            reveal: (href) => tree.reveal(href),
            shownItems: () => new Set(tree.shownNodes.map(({ data }) => data)),
            markedNode: () => tree.markedNode,
            expand: (href) => tree.expandFolder(href),
            collapse: (href) => tree.collapseFolder(href),
            collapseAll: () => tree.collapseAll(),
        });
        return tree;
    }

    private closeTree(): void {
        this.removeSearch();
        this.shown = undefined;
        this.waiting.clear();
        if (!this.tree) return;
        this.model.setRows(undefined);
        this.releaseChild(this.tree);
        this.tree = undefined;
    }

    private createOwner(): ProviderTreeOwner {
        return {
            rootPath: () => this.props.provider.rootPath,
            isMulti: () => this.props.multiSelect ?? false,
            isFolder,
            click: (node) => this.model.onItemClick(node),
            doubleClick: (node) => {
                if (node.data.isDirectory && !this.props.onFolderDoubleClick) return false;
                this.model.onItemDoubleClick(node);
                return true;
            },
            changeSelected: this.model.setSelection,
            changeExpanded: this.model.changeExpanded,
            load: ({ data: { href } }) => new Promise((_, reject) => {
                this.waiting.set(hrefKey(href), reject);
                this.model.loadFolder(href);
            }),
            tooltip: (node) => this.tooltipOf(node),
            trailing: (node) => this.trailingOf(node),
            errorOf: (node) => this.errorOf(node),
            rootNote: () => (this.rootNote ??= this.props.rootNote?.()),
            canDrag: ({ data }) => {
                const { provider } = this.props;
                return !sameHref(data.href, provider.rootPath) && (provider.writable || treeActionPolicy(provider).osDrag);
            },
            startDrag: (node, event) => this.startDrag(node, event),
            acceptsDrag: (event, isOwn) => this.acceptsDrag(event, isOwn),
            drop: (node, event) => {
                const payload = getTraitDragDataFromEvent(event);
                if (payload && this.model.canDrop(node, payload)) void this.model.drop(node, payload, event);
            },
        };
    }

    /** The tree shows by itself that a folder is loaded. It has to be told only that it can't be. */
    private settleWaiting({ loadErrors }: TreeProviderViewState): void {
        for (const [key, reject] of this.waiting) {
            if (!loadErrors[key]) continue;
            this.waiting.delete(key);
            reject(new Error(loadErrors[key]));
        }
    }

    /** Only for a folder whose old items are still shown; for another one the tree says it. */
    private errorOf({ data, items }: TreeProviderNode): string | undefined {
        return items && data.isDirectory ? this.shown?.loadErrors[hrefKey(data.href)] : undefined;
    }

    private trailingOf(node: TreeProviderNode): Element | null | undefined {
        const error = this.errorOf(node);
        if (!error) return this.props.renderTrailing?.(node.data);
        const { href } = node.data;
        const props = {
            name: "tree-provider-folder-retry",
            size: "small" as const,
            title: error,
            children: t("menus.retry"),
            onClick: () => this.model.loadFolder(href, true),
        };
        let button = this.retryButtons.get(hrefKey(href));
        if (button) button.update(props);
        else {
            this.retryButtons.set(hrefKey(href), (button = this.child(new ButtonView(props))));
            button.mount();
        }
        return button.root;
    }

    private tooltipOf({ data }: TreeProviderNode): TooltipContent | Promise<TooltipContent> {
        const { getTooltip, provider } = this.props;
        const own = getTooltip?.(data) ?? itemLocationText(data);
        const details = getTooltip ? undefined : treeFileDetailsCapability(provider);
        return (details && loadFileDetailsTooltip(data, details)?.then((text) => text ?? own, () => own)) ?? own;
    }

    // Dragging

    private startDrag(node: TreeProviderNode, event: DragEvent): void {
        const { provider } = this.props;
        const { dataTransfer } = event;
        event.stopPropagation();
        if (event.defaultPrevented || (treeActionPolicy(provider).osDrag && this.model.handleOsDragStart(node, event))) return;
        const items = provider.writable && dataTransfer ? this.model.dragItemsFor(node) : [];
        if (!dataTransfer || items.length === 0) {
            event.preventDefault();
            return;
        }
        clearTreeDragSource(this.dragToken);
        this.dragToken = registerTreeDragSource(provider);
        const type = provider.dragTraitTypeId;
        setTraitDragData(
            dataTransfer,
            type && isTraitTypeId(type) ? type : TraitTypeId.ILink,
            { items, sourceId: treeDragSourceId(provider), treeDragToken: this.dragToken },
            "copyMove",
        );
    }

    private acceptsDrag(event: DragEvent, isOwn: boolean): boolean {
        const { dataTransfer } = event;
        const { provider } = this.props;
        if (!dataTransfer || !provider.writable) return false;
        const isFiles = isFileDrag(dataTransfer);
        if (!hasTraitDragData(dataTransfer) && !(isFiles && treeActionPolicy(provider).acceptsFileDrop)) return false;
        dataTransfer.dropEffect = isFiles ? "copy" : treeDropMode(isOwn, event);
        return true;
    }

    // Instead of the tree

    private showMessage(kind: "error" | "empty", text: string, detail?: string, retry?: () => void): void {
        this.removeMessage();
        const name = `tree-provider-${kind}`;
        this.messagePanel = createPanelElement({ name, direction: "column" }, [
            createTextElement(text, { size: "sm", color: kind === "error" ? "error" : "light" }),
            ...(detail ? [createTextElement(detail, { size: "sm", color: "light" })] : []),
        ]);
        this.messagePanel.classList.add(name);
        this.root.append(this.messagePanel);
        if (!retry) return;
        this.retryButton = this.child(new ButtonView({ name: "tree-provider-retry", size: "small", children: t("menus.retry"), onClick: retry }));
        this.retryButton.mount();
        this.messagePanel.append(this.retryButton.root);
    }

    private removeMessage(): void {
        this.messagePanel?.remove();
        this.messagePanel = undefined;
        if (this.retryButton) this.releaseChild(this.retryButton);
        this.retryButton = undefined;
    }

    // Search

    private showSearch(isVisible: boolean): void {
        if (!isVisible) this.removeSearch();
        else if (!this.searchInput) this.addSearch();
    }

    private addSearch(): void {
        this.searchPanel = createPanelElement({ name: "tree-provider-search", direction: "row", borderTop: true });
        this.searchPanel.classList.add("tree-provider-search");
        this.searchClose = this.child(new IconButtonView({
            name: "tree-provider-search-close",
            size: "small",
            title: t("menus.closeSearch"),
            icon: "close",
            onClick: this.endSearch,
        }));
        this.searchClose.mount();
        this.searchInput = this.child(new InputView(this.searchProps()));
        this.searchInput.mount();
        this.searchPanel.append(this.searchInput.root);
        this.root.append(this.searchPanel);
        this.tree?.update({ search: this.searchInput.inputElement });
    }

    private searchProps(value = ""): ConstructorParameters<typeof InputView>[0] {
        return {
            name: "tree-provider-search-input",
            size: "small",
            value,
            placeholder: t("menus.searchPlaceholder"),
            clearable: false,
            onChange: (text) => {
                this.searchInput?.update(this.searchProps(text));
                this.model.setSearching(text.trim() !== "");
            },
            onBlur: () => {
                if (!this.searchInput?.inputElement.value) this.model.hideSearch();
            },
            endSlot: value ? this.searchClose?.root : undefined,
        };
    }

    private removeSearch(): void {
        if (!this.searchInput) return;
        this.tree?.update({ search: undefined });
        this.searchPanel?.remove();
        this.releaseChild(this.searchInput);
        if (this.searchClose) this.releaseChild(this.searchClose);
        this.searchPanel = undefined;
        this.searchInput = undefined;
        this.searchClose = undefined;
    }

    private readonly endSearch = (): void => {
        this.model.hideSearch();
        this.tree?.focus();
    };

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        if (!this.tree || this.model.onTreeKeyDown(event)) return;
        const isFind = isPlainCtrlShortcut(event, letterShortcuts.find);
        if (!isFind && !(event.key === "Escape" && this.searchInput)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!isFind) {
            this.endSearch();
            return;
        }
        this.model.showSearch();
        this.searchInput?.inputElement.focus();
    };
}

/** Whether it can be opened, also when it isn't loaded yet. */
function isFolder({ data: { isDirectory, hasSubDirectories, hasItems } }: TreeProviderNode): boolean {
    if (!isDirectory) return false;
    return (hasSubDirectories === undefined && hasItems === undefined) || Boolean(hasSubDirectories || hasItems);
}
