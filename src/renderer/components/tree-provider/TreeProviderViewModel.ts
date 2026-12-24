import type { SlotContent } from "../../uikit/shared/fill-slot";
import { TComponentModel } from "../../core/state/model";
import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import type { ContextMenuEvent } from "../../api/events/events";
import type { TraitDragPayload } from "../../core/traits";
import { resolveDropTarget } from "./tree-drop-actions";
import type { TreeDropTarget } from "./drop-dispatch";
import { ProviderItemController } from "./provider-item-controller";
import { hrefKey, sameHref, sameHrefs, treeItemKey } from "./href-utils";
import type { SlotText } from "../../uikit/shared/slots";
import { findNode, findNodes, updateNodeChildren, type TreeProviderNode } from "./tree-provider-node";
import { computeDisplayTree, getExpandedPaths } from "./tree-search-filter";
import { treeActionPolicy, treeLinkCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { ProviderTreeExpansion } from "./provider-tree-expansion";
import { ProviderTreeStore } from "./provider-tree-store";
import { ProviderTreeWatchController } from "./provider-tree-watch-controller";
import { localTreeAncestorPaths, treeItemListPath, treePathHref } from "./tree-provider-path";
import { ProviderTreeLoading } from "./provider-tree-loading";
import { ProviderTreeFolderWatches } from "./provider-tree-folder-watches";
import { handleTreeClipboardKeyDown } from "./tree-keyboard-actions";

// =============================================================================
// Types
// =============================================================================

export interface TreeProviderViewSavedState {
    expandedPaths: string[];
    /** Last-clicked row (the primary selection). Kept for single-select consumers
     *  and for state persisted before multi-select existed. */
    selectedHref?: string;
    /** Full selection in flat visible order. Preferred over `selectedHref` on restore. */
    selectedHrefs?: string[];
}

export interface TreeProviderViewProps {
    provider: ITreeProvider;
    /** Show leaf items in tree (true) or directories only (false). Default: true */
    showLinks?: boolean;
    onItemClick?: (item: ITreeProviderItem) => void;
    onItemDoubleClick?: (item: ITreeProviderItem) => void;
    onFolderDoubleClick?: (item: ITreeProviderItem) => void;
    /** Called after generic + event channel menu items are added. Parent can add/modify items.
     *  `selection` is the pruned set the menu acts on — `[event.target]` for a single row, N items
     *  for a multi-selection containing the right-clicked row. Handlers that add singular actions
     *  (rename-like, navigate-like) should bail out when `selection.length > 1`. */
    onContextMenu?: (
        event: ContextMenuEvent<ITreeProviderItem>,
        selection: ITreeProviderItem[],
    ) => void;
    selectedHref?: string;
    initialState?: TreeProviderViewSavedState;
    onStateChange?: (state: TreeProviderViewSavedState) => void;
    refreshKey?: string | number;
    /** Optional per-row trailing content (right-aligned action slot). Receives the row's
     *  ITreeProviderItem; return null for rows without an action. */
    renderTrailing?: (item: ITreeProviderItem) => SlotContent;
    /** Optional per-row tooltip content. Falls back to the item's href. */
    getTooltip?: (item: ITreeProviderItem) => SlotText;
    /** Optional secondary content rendered beside the primary label. */
    getSecondaryLabel?: (item: ITreeProviderItem, level: number) => SlotContent;
    /** Override root node label. When omitted, uses provider.displayName. */
    rootLabel?: string;
    /** Allow Ctrl/Shift-click multi-selection and plural actions.
     *  Explorer-only for now — every other tree stays single-select. */
    multiSelect?: boolean;
}

export interface TreeProviderViewState {
    tree: TreeProviderNode | null;
    displayTree: TreeProviderNode | null;
    searchText: string;
    searchVisible: boolean;
    /** Controlled expansion for the current display-tree projection. */
    expandedValues: Readonly<Record<string | number, boolean>>;
    error: unknown | null;
    loading: boolean;
    loadingHrefs: string[];
    loadErrors: Record<string, string>;
    /**
     * The tree's own selection (hrefs of the selected rows — files OR folders), in flat
     * visible order; the LAST entry is the primary (last-clicked) row. Single-select trees
     * simply never hold more than one. Synced FROM `props.selectedHref` when it changes to
     * a non-null value (main-editor navigation), but never cleared by a null — selection is
     * sticky, VS Code style. (`props.selectedHref` goes null right after a folder click
     * because the folder view carries no `filePath`; adopting that null was why folders
     * lost highlight.)
     */
    selectedValues: string[];
}

export const defaultTreeProviderViewState: TreeProviderViewState = {
    tree: null,
    displayTree: null,
    searchText: "",
    searchVisible: false,
    expandedValues: {},
    error: null,
    loading: false,
    loadingHrefs: [],
    loadErrors: {},
    selectedValues: [],
};

/** Which selected rows a publish keeps: all of them, those whose item still exists, or those in
 *  open folders (the search filter is ignored, so filtered-out rows stay selected). */
type SelectionRule = "all" | "existing" | "open";

interface PublishOptions {
    selection?: SelectionRule;
    patch?: Partial<TreeProviderViewState>;
}

// =============================================================================
// Model
// =============================================================================

export class TreeProviderViewModel extends TComponentModel<
    TreeProviderViewState,
    TreeProviderViewProps
> {
    private readonly expansion = new ProviderTreeExpansion();
    // Props are assigned after construction (`TComponentModel.setPropsInternal`), so the store
    // receives its provider in the first `setProps`, not here.
    private readonly store = new ProviderTreeStore(
        (node, provider) => treeItemListPath(provider, node.data),
    );
    private readonly treeWatch = new ProviderTreeWatchController(this.store, {
        getProvider: () => this.props.provider,
        rebuild: () => this.buildTree(),
        publish: (tree) => this.publish(tree, { selection: "existing" }),
    });
    private readonly folderWatches = new ProviderTreeFolderWatches((batch, isCurrent) => this.treeWatch.queue(batch, isCurrent));
    private revealRequest: ((href: string) => Promise<void>) | undefined;
    private readonly loading = new ProviderTreeLoading(this.store, {
        getTree: () => this.state.get().tree,
        canLoad: () => !this.state.get().loading,
        onStatusChange: (loadingHrefs, loadErrors) => {
            this.state.update(state => {
                state.loadingHrefs = loadingHrefs;
                state.loadErrors = loadErrors;
            });
        },
        onLoaded: tree => this.publish(tree),
        onStale: () => this.treeWatch.queue(),
    });
    private disposed = false;
    private previousProvider: ITreeProvider | undefined;
    private previousShowLinks: boolean | undefined;
    private previousSelectedHref: string | undefined;
    /** The row the user last clicked or right-clicked. Only a link tree can have two rows with one href. */
    private picked: Pick<ITreeProviderItem, "id" | "isDirectory"> | undefined;
    private readonly itemController = new ProviderItemController({
        provider: () => this.props.provider,
        getItemPath: (item) => treeItemListPath(this.props.provider, item),
        refresh: () => this.buildTree(),
        getSelectedItems: () => this.selectedNodes.map((node) => node.data),
        isMultiSelect: () => !!this.props.multiSelect,
        setOutsideRightClickSelection: (item) => {
            if (!this.props.multiSelect) this.setSelection([item.href]);
        },
        clearSelection: () => this.setSelection([]),
        resolvePasteTarget: (item) => !item
            ? this.props.provider.rootPath
            : item.isDirectory
                ? treeItemListPath(this.props.provider, item)
                : item.category || this.props.provider.rootPath,
        resolveFileDirectory: (item) => item.category || this.props.provider.rootPath,
        resolveFolderDirectory: (item) => treeItemListPath(this.props.provider, item),
        isRoot: (item) => sameHref(item.href, this.props.provider.rootPath),
        canStartOsDrag: (item) => !!item.href && !sameHref(item.href, this.props.provider.rootPath),
        excludeRootFromDrag: true,
        allowLinkImport: true,
        resolveDropTarget: (item) => this.resolveDropTarget(item),
        onContextMenu: (event, selection) => this.props.onContextMenu?.(event, selection),
    });

    /** The last good tree of a failed build, kept so selection and expansion survive until it recovers. */
    private failedBuild: { lastTree: TreeProviderNode | null } | undefined;

    setProps = () => {
        const props = this.props;
        const previousProvider = this.previousProvider;
        const previousShowLinks = this.previousShowLinks;
        const previousSelectedHref = this.previousSelectedHref;
        const first = previousProvider === undefined;
        const providerChanged = !first && previousProvider !== props.provider;
        const showLinksChanged = previousShowLinks !== props.showLinks;
        const selectedHrefChanged = props.selectedHref !== previousSelectedHref;

        this.previousProvider = props.provider;
        this.previousShowLinks = props.showLinks;
        this.previousSelectedHref = props.selectedHref;

        if (first) {
            this.store.adoptProvider(props.provider);
            if (props.initialState?.expandedPaths?.length) {
                this.expansion.adoptExpandedPaths(props.initialState.expandedPaths);
            }
            // Restore the persisted plural selection when it is consistent with the incoming
            // `selectedHref` (the Explorer seeds that from its own navigation state, which on
            // restart is normally the primary row of the very same set). When navigation points
            // somewhere the restored set doesn't contain, navigation wins — it reflects what the
            // main editor is actually showing. Pre-epic state carries only `selectedHref` and so
            // restores as a one-item selection.
            const restored = props.initialState?.selectedHrefs;
            const seed = props.selectedHref ?? props.initialState?.selectedHref;
            if (restored?.length && (!seed || restored.some((h) => sameHref(h, seed)))) {
                this.adoptSelection(restored);
            } else if (seed) {
                this.adoptSelection([seed]);
            }
            this.initializeTree();
            this.treeWatch.subscribe(props.provider);
            this.reconcileFolderWatches(null);
        } else if (providerChanged) {
            this.invalidateFolderLoads();
            this.failedBuild = undefined;
            this.store.adoptProvider(props.provider);
            this.treeWatch.subscribe(props.provider);
            this.reconcileFolderWatches(null);
            this.buildTree();
        } else if (showLinksChanged) {
            this.publish(this.state.get().tree);
        }

        // Adopt an external selection change (main-editor navigation). A null
        // selectedHref never clears — see TreeProviderViewState.selectedValues.
        if (
            !first &&
            props.selectedHref &&
            selectedHrefChanged
        ) {
            this.adoptSelection([props.selectedHref]);
        }
    };

    /** External navigation always collapses the selection to the navigated item. */
    private adoptSelection = (hrefs: string[]) => {
        if (sameHrefs(this.state.get().selectedValues, hrefs)) return;
        this.state.update((s) => { s.selectedValues = hrefs; });
    };

    // ── Selection ────────────────────────────────────────────────────────

    /** The selected rows that are rendered now — what every action takes. A selected row that a
     *  filter or a closed folder hides stays selected, but is left alone. */
    get selectedNodes(): TreeProviderNode[] {
        const { tree, displayTree, searchText, selectedValues } = this.state.get();
        if (!tree) return [];
        // The filter copies nodes but keeps `data`, which therefore identifies the row, not the href.
        const shown = new Set(this.expansion.visibleNodes(displayTree, searchText).map((n) => n.data));
        return selectedValues
            .map((href) => this.selectedNode(tree, href))
            .filter((n): n is TreeProviderNode => !!n && shown.has(n.data));
    }

    /** The primary row — what paste targeting operates on when several rows are selected.
     *  The Tree emits selections in flat visible order, so with a multi-selection
     *  this is the bottom-most selected row rather than literally the last-clicked one.
     *  Exact for a single selection, which is the case that matters for Ctrl+V. */
    private primaryNode = (): TreeProviderNode | null => this.selectedNodes.at(-1) ?? null;

    /** The node a selected href stands for. A repeated href resolves only to the picked row, never to a guess. */
    private selectedNode(tree: TreeProviderNode, href: string): TreeProviderNode | null {
        if (!treeLinkCapability(this.props.provider)) return findNode(tree, href);
        const matches = findNodes(tree, href);
        if (matches.length < 2) return matches[0] ?? null;
        const { picked } = this;
        return matches.find((n) => !!picked && n.data.id === picked.id && n.data.isDirectory === picked.isDirectory) ?? null;
    }

    /** Sink for the UIKit Tree's `onSelectionChange` (multiSelect mode). */
    setSelection = (hrefs: string[]) => {
        if (sameHrefs(this.state.get().selectedValues, hrefs)) return;
        this.state.update((s) => { s.selectedValues = hrefs; });
        this.props.onStateChange?.(this.getState());
    };

    dispose = () => {
        this.disposed = true;
        this.invalidateFolderLoads();
        this.store.dispose();
        this.treeWatch.dispose();
        this.folderWatches.dispose();
        // Release watch resources when the owner disposes this model.
    };

    /** The tree as drawn: filtered by `showLinks` and the search, with the matching expansion. */
    private project(tree: TreeProviderNode | null, searchText: string) {
        const displayTree = computeDisplayTree(
            tree,
            searchText,
            this.props.showLinks !== false,
            getExpandedPaths(this.expansion.normalExpansionRecord()),
        );
        return { displayTree, expandedValues: this.expansion.getDisplayExpansion(displayTree, searchText) };
    }

    private keptSelection(tree: TreeProviderNode | null, searchText: string, rule: SelectionRule): string[] {
        const { selectedValues } = this.state.get();
        if (rule === "all") return selectedValues;
        if (rule === "open") {
            const open = this.expansion.visibleHrefs(tree, searchText);
            return selectedValues.filter((href) => open.has(hrefKey(href)));
        }
        const { provider } = this.props;
        return selectedValues.filter((href) => !!findNode(
            tree,
            treeItemKey(provider, href),
            (nodeHref, target) => treeItemKey(provider, nodeHref) === target,
        ));
    }

    /** The one way a tree, or a new view of it, reaches the store, the state and the folder watches. */
    private publish(tree: TreeProviderNode | null, { selection = "all", patch }: PublishOptions = {}): void {
        const searchText = patch?.searchText ?? this.state.get().searchText;
        const { displayTree, expandedValues } = this.project(tree, searchText);
        const selectedValues = this.keptSelection(tree, searchText, selection);
        this.store.setSnapshot(tree);
        this.state.update((s) => {
            Object.assign(s, patch, { tree, displayTree, expandedValues, selectedValues });
        });
        this.reconcileFolderWatches(tree);
    }

    private initializeTree = async () => {
        // buildTree seeds the canonical map before publishing the first display tree, so its
        // projection already keeps the root open and can include restored-but-unloaded entries.
        await this.buildTree();

        // Pre-load children for restored expanded paths.
        if (this.props.initialState?.expandedPaths?.length) {
            await this.loading.loadMany(this.props.initialState.expandedPaths);
        }
    };

    private reconcileFolderWatches = (tree = this.state.get().tree): void => {
        const { displayTree, searchText } = this.state.get();
        this.folderWatches.reconcile(this.props.provider, tree, displayTree, searchText, this.expansion);
    };

    private publishExpansionChange = (pruneSelection = false): void => {
        this.expansion.invalidateProjection();
        const { displayTree, searchText } = this.state.get();
        const expandedValues = this.expansion.getDisplayExpansion(displayTree, searchText);
        const selectedValues = this.keptSelection(this.state.get().tree, searchText, pruneSelection ? "open" : "all");
        this.state.update((state) => {
            state.expandedValues = expandedValues;
            state.selectedValues = selectedValues;
        });
        this.reconcileFolderWatches();
        this.props.onStateChange?.(this.getState());
    };

    setRevealRequest = (request: ((href: string) => Promise<void>) | undefined): void => {
        this.revealRequest = request;
    };

    hasLoadedHref = (href: string): boolean => !!findNode(this.state.get().tree, href);

    collapseAll = () => {
        this.invalidateFolderLoads();
        const { displayTree, searchText } = this.state.get();
        this.expansion.collapseAll(this.props.provider.rootPath, displayTree, searchText);
        this.publishExpansionChange(true);
    };

    // ── Tree building ────────────────────────────────────────────────────

    buildTree = async () => {
        // A drop that outlives the Explorer re-lists through here; a disposed model must not.
        if (this.disposed) return;
        this.invalidateFolderLoads();
        const operation = this.store.beginBuild();
        const { provider } = operation;
        this.state.update(state => { state.loading = true; state.error = null; });

        const previousTree = this.state.get().tree ?? this.failedBuild?.lastTree ?? null;

        try {
            const listedTree = await this.store.buildTree(this.props.rootLabel, operation);
            if (!listedTree) return;
            // Read after the await: the user may have typed in the search box meanwhile.
            const { displayTree: shownTree, searchText } = this.state.get();
            // The canonical map, including restored paths whose nodes are not loaded yet. The
            // loaded Tree projection cannot represent those entries, but refresh must still reload
            // their descendants before publishing the rebuilt tree.
            const expandedPaths = this.expansion.expandedPaths(shownTree, searchText);
            let workingTree = listedTree;
            if (previousTree) {
                for (const path of [...expandedPaths].sort((left, right) => left.length - right.length)) {
                    const previousNode = findNode(previousTree, path);
                    if (previousNode?.items !== undefined && findNode(workingTree, path)?.data.isDirectory) {
                        workingTree = updateNodeChildren(workingTree, path, previousNode.items);
                    }
                }
            }
            this.expansion.seedTree(workingTree, provider.rootPath);

            this.loading.expireLoaded(workingTree);
            this.publish(workingTree, { selection: "open", patch: { error: null, loading: false } });
            if (this.failedBuild) {
                this.failedBuild = undefined;
                // A watch of a folder that was missing when it subscribed is dead.
                this.treeWatch.subscribe(provider);
            }
            const { displayTree } = this.state.get();
            void this.loading.loadMany(this.expansion.expandedPaths(displayTree, searchText), !!previousTree);
        } catch (err) {
            if (!operation.isCurrent()) return;
            this.failedBuild = { lastTree: previousTree };
            this.publish(null, { patch: { error: err, loading: false } });
        }
    };

    private loadChildrenIfNeeded = async (href: string, force = false) => {
        if (this.state.get().loading) return;
        const key = hrefKey(href);
        if (this.state.get().loadingHrefs.some(value => hrefKey(value) === key)) return;
        await this.loading.load(href, force);
    };

    retryLoad = (href: string): void => {
        void this.loadChildrenIfNeeded(href, true);
    };

    private invalidateFolderLoad(href: string): void {
        this.loading.invalidate(href);
    }

    private invalidateFolderLoads(): void {
        this.loading.invalidateAll();
    }

    // ── State persistence ────────────────────────────────────────────────

    getState = (): TreeProviderViewSavedState => {
        const expandedPaths = this.expansion.getSavedExpandedPaths();
        const selectedValues = this.state.get().selectedValues;
        return {
            expandedPaths,
            selectedHref: selectedValues.length
                ? selectedValues[selectedValues.length - 1]
                : this.props.selectedHref,
            selectedHrefs: selectedValues,
        };
    };

    onExpandedChange = (proposed: Readonly<Record<string | number, boolean>>): void => {
        const searchText = this.state.get().searchText;
        const currentProjection = this.expansion.getDisplayExpansion(
            this.state.get().displayTree,
            searchText,
        );
        const result = this.expansion.applyProposal(proposed, currentProjection, searchText);
        if (!result.changed) return;
        for (const [href, expanded] of Object.entries(proposed)) {
            if (!expanded && currentProjection[href]) this.invalidateFolderLoad(href);
        }
        for (const href of result.expandedHrefs) this.loadChildrenIfNeeded(href);
        this.publishExpansionChange(result.collapsed);
    };

    // ── Search ───────────────────────────────────────────────────────────

    showSearch = () => {
        this.state.update((s) => { s.searchVisible = true; });
    };

    hideSearch = () => {
        const wasDeep = this.state.get().searchText.length >= 3;
        if (wasDeep) this.expansion.enterSearchBoundary(false);
        this.publish(this.state.get().tree, { patch: { searchText: "", searchVisible: false } });
        if (wasDeep) this.props.onStateChange?.(this.getState());
    };

    setSearchText = (text: string) => {
        const { searchText: prevText, tree } = this.state.get();
        const wasDeep = prevText.length >= 3;
        const isDeep = text.length >= 3;

        if (wasDeep !== isDeep) this.expansion.enterSearchBoundary(isDeep);

        this.publish(tree, { patch: { searchText: text } });
        // Deep search also shows what collapsed folders hold.
        if (isDeep && !wasDeep) void this.loading.loadExpired();
        if (wasDeep && !isDeep) this.props.onStateChange?.(this.getState());
    };

    // ── Reveal item ───────────────────────────────────────────────────────

    /**
     * Expand ancestors, load children if needed, and scroll to make an item visible.
     * Uses provider.rootPath and path-based ancestor computation (works for FileTreeProvider).
     */
    revealItem = async (href: string) => {
        const { provider } = this.props;
        const { tree } = this.state.get();
        if (!tree) return;

        if (treeActionPolicy(provider).reveal === "loaded-only") {
            if (!findNode(tree, href)) throw new Error(`Explorer item is not loaded: ${href}`);
            await this.revealRequest?.(href);
            return;
        }

        // Compute ancestor directory paths from href to rootPath.
        const allPaths = localTreeAncestorPaths(provider.rootPath, href);
        await this.loading.loadMany(allPaths);

        const changed = this.expansion.openPaths(allPaths);
        if (changed) {
            this.publishExpansionChange();
        }
        // The controlled map is published synchronously before this one-way request so Tree's
        // reveal fast path sees the newly visible ancestors and only needs to scroll.
        await this.revealRequest?.(href);
    };

    /** Tree items are keyed by the provider's href, so an agent's "C:/a/b" must become "C:\a\b". */
    private toItemHref = (path: string): string =>
        treeActionPolicy(this.props.provider).pathSemantics.inputToHref(path)
        ?? treePathHref(this.props.provider, path);

    expandPath = async (path: string): Promise<void> => {
        const href = this.toItemHref(path);
        await this.revealItem(href);
        // revealItem loads the ancestors' children only; the folder's own children load here.
        await this.loading.loadMany([href]);
        if (this.expansion.expandPath(href, this.state.get().searchText.length >= 3)) {
            this.publishExpansionChange();
        }
    };

    collapsePath = async (path: string): Promise<void> => {
        const href = this.toItemHref(path);
        await this.revealItem(href);
        const deep = this.state.get().searchText.length >= 3;
        if (this.expansion.collapsePath(href, this.state.get().tree, deep)) {
            this.invalidateFolderLoad(href);
            this.publishExpansionChange(true);
        }
    };

    // ── Click handlers ───────────────────────────────────────────────────

    onItemClick = (node: TreeProviderNode) => {
        this.picked = node.data;
        // In multiSelect mode the Tree's gesture path already published the new selection
        // through `setSelection` — writing it again here would fight the plural emit.
        if (!this.props.multiSelect) {
            this.setSelection([node.data.href]);
        }
        // Expansion is handled by the Tree's chevron and ArrowRight/ArrowLeft callbacks —
        // clicking the label selects + navigates without toggling.
        // Fire onItemClick for all items (files and folders).
        // Parent decides whether to navigate based on selection state.
        this.props.onItemClick?.(node.data);
    };

    onItemDoubleClick = (node: TreeProviderNode) => {
        if (node.data.isDirectory) {
            this.props.onFolderDoubleClick?.(node.data);
        } else {
            this.props.onItemDoubleClick?.(node.data);
        }
    };

    // ── Keyboard actions ─────────────────────────────────────────────────

    /**
     * Ctrl+C / Ctrl+X / Ctrl+V (OS file clipboard, file provider only), Delete
     * (confirm dialog), and F2 (rename dialog) on the selected row. Returns true
     * when the key was consumed. Wired from TreeProviderView's wrapper onKeyDown,
     * which sees keys bubbled from the Tree.
     */
    onTreeKeyDown = (e: KeyboardEvent): boolean => {
        // The search input (or any editable element) keeps native key behavior.
        if (ProviderItemController.isEditableTarget(e)) return false;

        const { provider } = this.props;
        const policy = treeActionPolicy(provider);
        const nodes = this.selectedNodes;
        const node = this.primaryNode();
        const hasRoot = nodes.some((n) => sameHref(n.data.href, provider.rootPath));
        const consume = () => {
            e.preventDefault();
            e.stopPropagation();
            return true;
        };

        // Delete → confirm dialog over the whole (pruned) selection; F2 → rename dialog, which
        // stays singular. Same gating as the context-menu items: writable provider capability,
        // never on the root.
        if (!e.ctrlKey && !e.altKey && !e.shiftKey && nodes.length && !hasRoot) {
            if (e.key === "Delete" && nodes.every((n) => policy.canDeleteItem(n.data))) {
                void this.itemController.deleteItems(nodes.map((selectedNode) => selectedNode.data));
                return consume();
            }
            if (
                e.key === "F2"
                && nodes.length === 1
                && node
                && policy.canRename
            ) {
                void this.itemController.renameItem(node.data);
                return consume();
            }
        }

        return handleTreeClipboardKeyDown({
            event: e,
            provider,
            selected: nodes.map((selectedNode) => selectedNode.data),
            primary: node?.data,
            copyItems: (items, cut) => this.itemController.copyItemsToClipboard(items, cut),
            paste: (directory) => this.itemController.paste(directory),
        });
    };

    // ── Context menus ────────────────────────────────────────────────────

    onItemContextMenu = (node: TreeProviderNode, e: MouseEvent) => {
        this.picked = node.data;
        this.itemController.onItemContextMenu(node.data, e);
    };

    onBackgroundContextMenu = (e: MouseEvent) =>
        this.itemController.onBackgroundContextMenu(e);

    // ── Drag-drop ────────────────────────────────────────────────────────

    dragItemsFor = (node: TreeProviderNode): ITreeProviderItem[] => this.itemController.dragItemsFor(node.data);

    handleOsDragStart = (node: TreeProviderNode, event: DragEvent): boolean =>
        this.itemController.handleOsDragStart(node.data, event);

    canDrop = (node: TreeProviderNode, payload: TraitDragPayload): boolean =>
        this.itemController.canDrop(node.data, payload);

    drop = (node: TreeProviderNode, payload: TraitDragPayload, event: DragEvent): Promise<void> =>
        this.itemController.drop(node.data, payload, event);

    /** The tree's drop target rule: the provider list path; a file row lands in its own category. */
    private resolveDropTarget = (item: ITreeProviderItem | null): TreeDropTarget => {
        const { provider } = this.props;
        if (!item) return { guardHref: provider.rootPath, target: { path: provider.rootPath, title: provider.displayName } };
        return { guardHref: item.href, target: resolveDropTarget(provider, item) };
    };
}
