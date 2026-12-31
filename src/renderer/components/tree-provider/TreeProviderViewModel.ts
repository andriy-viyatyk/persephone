import type { TooltipContent } from "@persephone-ui/core";
import { TComponentModel } from "../../core/state/model";
import { LatestRequest } from "../../core/utils/latest-request";
import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import type { ContextMenuEvent } from "../../api/events/events";
import type { TraitDragPayload } from "../../core/traits";
import { resolveDropTarget } from "./tree-drop-actions";
import type { TreeDropTarget } from "./drop-dispatch";
import { ProviderItemController } from "./provider-item-controller";
import { hrefKey, sameHref, sameHrefs, treeItemKey } from "./href-utils";
import { findNode, findNodes, updateNodeChildren, type TreeProviderNode } from "./tree-provider-node";
import { treeActionPolicy, treeLinkCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { ProviderTreeExpansion } from "./provider-tree-expansion";
import { ProviderTreeStore } from "./provider-tree-store";
import { ProviderTreeWatchController } from "./provider-tree-watch-controller";
import { localTreeAncestorPaths, treeItemListPath, treePathHref } from "./tree-provider-path";
import { ProviderTreeLoading } from "./provider-tree-loading";
import { ProviderTreeFolderWatches } from "./provider-tree-folder-watches";
import { handleTreeClipboardKeyDown } from "./tree-keyboard-actions";
import { keyTargets } from "./key-targets";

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
    /** Optional per-row trailing content (right-aligned action slot). Receives the row's
     *  ITreeProviderItem; return null for rows without an action. */
    renderTrailing?: (item: ITreeProviderItem) => Element | null | undefined;
    /** Optional per-row tooltip content. Falls back to the item's href. */
    getTooltip?: (item: ITreeProviderItem) => TooltipContent;
    /** Stands paler beside the name of the root, such as its path. */
    rootNote?: () => Node;
    /** Override root node label. When omitted, uses provider.displayName. */
    rootLabel?: string;
    /** Allow Ctrl/Shift-click multi-selection and plural actions.
     *  Explorer-only for now — every other tree stays single-select. */
    multiSelect?: boolean;
}

export interface TreeProviderViewState {
    tree: TreeProviderNode | null;
    searchVisible: boolean;
    /** The open folders; another array whenever one was opened or closed. */
    expandedPaths: readonly string[];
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
    searchVisible: false,
    expandedPaths: [],
    error: null,
    loading: false,
    loadingHrefs: [],
    loadErrors: {},
    selectedValues: [],
};

/** Which selected rows a publish keeps: all of them, those whose item still exists, or those in
 *  open folders (also those that a search hides). */
type SelectionRule = "all" | "existing" | "open";

/** What the model needs of the tree that draws it. */
export interface TreeProviderRows {
    reveal(href: string): void;
    /** The items that have a row now: while searching, only those that are found. */
    shownItems(): ReadonlySet<ITreeProviderItem>;
    /** The row where the keyboard is, while that is shown. */
    markedNode(): TreeProviderNode | undefined;
    /** While searching the tree has its own open folders. These open and close them, and leave alone those from before the search. */
    expand(href: string): void;
    collapse(href: string): void;
    collapseAll(): void;
}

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
    private rows: TreeProviderRows | undefined;
    private isSearching = false;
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

    /** The build that was begun last. */
    private building = Promise.resolve();
    /** The items of the open folders, which come after the build. */
    private openFolders = Promise.resolve();
    private readonly reveals = new LatestRequest();

    /** The last good tree of a failed build, kept so selection and expansion survive until it recovers. */
    private failedBuild: { lastTree: TreeProviderNode | null } | undefined;

    setProps = () => {
        const props = this.props;
        const previousProvider = this.previousProvider;
        const previousSelectedHref = this.previousSelectedHref;
        const first = previousProvider === undefined;
        const providerChanged = !first && previousProvider !== props.provider;
        const selectedHrefChanged = props.selectedHref !== previousSelectedHref;

        this.previousProvider = props.provider;
        this.previousSelectedHref = props.selectedHref;

        if (first) {
            this.store.adoptProvider(props.provider);
            if (props.initialState?.expandedPaths?.length) {
                this.expansion.expand(props.initialState.expandedPaths);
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

    /** The selected rows that are rendered now — what a menu or a drag takes; for a key see `keyTargets`. A selected row that a
     *  filter or a closed folder hides stays selected, but is left alone. */
    get selectedNodes(): TreeProviderNode[] {
        const { tree, selectedValues } = this.state.get();
        if (!tree) return [];
        const shown = (this.isSearching && this.rows?.shownItems())
            || new Set(this.expansion.visibleNodes(tree).map((n) => n.data));
        return selectedValues
            .map((href) => this.selectedNode(tree, href))
            .filter((n): n is TreeProviderNode => !!n && shown.has(n.data));
    }

    /** The node a selected href stands for. A repeated href resolves only to the picked row, never to a guess. */
    private selectedNode(tree: TreeProviderNode, href: string): TreeProviderNode | null {
        if (!treeLinkCapability(this.props.provider)) return findNode(tree, href);
        const matches = findNodes(tree, href);
        if (matches.length < 2) return matches[0] ?? null;
        const { picked } = this;
        return matches.find((n) => !!picked && n.data.id === picked.id && n.data.isDirectory === picked.isDirectory) ?? null;
    }

    /** The user has selected other rows. */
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

    private keptSelection(tree: TreeProviderNode | null, rule: SelectionRule): string[] {
        const { selectedValues } = this.state.get();
        if (rule === "all") return selectedValues;
        if (rule === "open") {
            const open = new Set(this.expansion.visibleNodes(tree).map((node) => hrefKey(node.data.href)));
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
        const selectedValues = this.keptSelection(tree, selection);
        this.store.setSnapshot(tree);
        this.state.update((s) => {
            Object.assign(s, patch, { tree, selectedValues });
        });
        this.reconcileFolderWatches(tree);
    }

    private initializeTree = (): Promise<void> => this.reveals.run(() => this.loadFirst(), () => {
        // As after a restart: the open file is in view, but no folder that was closed is opened for it.
        const href = this.state.get().selectedValues.at(-1);
        if (href && this.expansion.visibleNodes(this.state.get().tree).some(({ data }) => sameHref(data.href, href))) this.rows?.reveal(href);
    });

    private async loadFirst(): Promise<void> {
        // buildTree seeds the canonical map before publishing the first display tree, so its
        // projection already keeps the root open and can include restored-but-unloaded entries.
        await this.buildTree();

        // Pre-load children for restored expanded paths.
        if (this.props.initialState?.expandedPaths?.length) {
            await this.loading.loadMany(this.props.initialState.expandedPaths);
        }
    }

    private reconcileFolderWatches = (tree = this.state.get().tree): void => {
        const { rootPath } = this.props.provider;
        // A search looks into closed folders too, as far as they are loaded.
        this.folderWatches.reconcile(this.props.provider, tree, ({ data, items }) =>
            sameHref(data.href, rootPath) || this.expansion.has(data.href) || (this.isSearching && items !== undefined));
    };

    private publishExpansionChange = (pruneSelection = false): void => {
        const selectedValues = this.keptSelection(this.state.get().tree, pruneSelection ? "open" : "all");
        this.state.update((state) => {
            state.expandedPaths = this.expansion.paths;
            state.selectedValues = selectedValues;
        });
        this.reconcileFolderWatches();
        this.props.onStateChange?.(this.getState());
    };

    setRows = (rows: TreeProviderRows | undefined): void => {
        this.rows = rows;
    };

    hasLoadedHref = (href: string): boolean => !!findNode(this.state.get().tree, href);

    /** What the user sees: while searching, the folders of the search. */
    collapseAll = () => {
        if (this.isSearching && this.rows) {
            this.rows.collapseAll();
            return;
        }
        this.invalidateFolderLoads();
        this.expansion.collapseAll(this.props.provider.rootPath);
        this.publishExpansionChange(true);
    };

    // ── Tree building ────────────────────────────────────────────────────

    buildTree = (): Promise<void> => (this.building = this.runBuild());

    private async runBuild(): Promise<void> {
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
            // Also restored paths whose nodes aren't loaded yet, and, for a search, the closed folders that are.
            const expandedPaths = this.pathsToLoad();
            let workingTree = listedTree;
            if (previousTree) {
                for (const path of [...expandedPaths].sort((left, right) => left.length - right.length)) {
                    const previousNode = findNode(previousTree, path);
                    if (previousNode?.items !== undefined && findNode(workingTree, path)?.data.isDirectory) {
                        workingTree = updateNodeChildren(workingTree, path, previousNode.items);
                    }
                }
            }
            this.expansion.expand([provider.rootPath]);

            this.loading.expireLoaded(workingTree);
            // At the start the open folders aren't loaded yet, and what was selected may be in one of them.
            this.publish(workingTree, { selection: previousTree ? "open" : "all", patch: { error: null, loading: false, expandedPaths: this.expansion.paths } });
            if (this.failedBuild) {
                this.failedBuild = undefined;
                // A watch of a folder that was missing when it subscribed is dead.
                this.treeWatch.subscribe(provider);
            }
            this.openFolders = this.loading.loadMany(this.pathsToLoad(), !!previousTree);
        } catch (err) {
            if (!operation.isCurrent()) return;
            this.failedBuild = { lastTree: previousTree };
            this.publish(null, { patch: { error: err, loading: false } });
        }
    }

    private pathsToLoad(): string[] {
        const paths = this.expansion.paths;
        if (!this.isSearching) return paths;
        const add = (node: TreeProviderNode): void => {
            if (node.items && !this.expansion.has(node.data.href)) paths.push(node.data.href);
            node.items?.forEach(add);
        };
        const { tree } = this.state.get();
        if (tree) add(tree);
        return paths;
    }

    private loadChildrenIfNeeded = async (href: string, force = false) => {
        if (this.state.get().loading) return;
        const key = hrefKey(href);
        if (this.state.get().loadingHrefs.some(value => hrefKey(value) === key)) return;
        await this.loading.load(href, force);
    };

    /** Without `force` only when the folder isn't loaded, or what is there may be old. */
    loadFolder = (href: string, force = false): void => {
        void this.loadChildrenIfNeeded(href, force);
    };

    private invalidateFolderLoads(): void {
        this.loading.invalidateAll();
    }

    // ── State persistence ────────────────────────────────────────────────

    getState = (): TreeProviderViewSavedState => {
        const expandedPaths = this.expansion.paths;
        const selectedValues = this.state.get().selectedValues;
        return {
            expandedPaths,
            selectedHref: selectedValues.length
                ? selectedValues[selectedValues.length - 1]
                : this.props.selectedHref,
            selectedHrefs: selectedValues,
        };
    };

    /** The user has opened and closed these folders. */
    changeExpanded = (opened: readonly string[], closed: readonly string[]): void => {
        for (const href of closed) {
            this.expansion.collapse(href, this.state.get().tree);
            this.loading.invalidate(href);
        }
        this.expansion.expand(opened);
        for (const href of opened) this.loadFolder(href);
        this.publishExpansionChange(closed.length > 0);
    };

    // ── Search ───────────────────────────────────────────────────────────

    showSearch = () => {
        this.state.update((s) => { s.searchVisible = true; });
    };

    hideSearch = () => {
        this.setSearching(false);
        this.state.update((s) => { s.searchVisible = false; });
    };

    /** The tree searches itself. It finds what is loaded, so that has to be up to date. */
    setSearching = (isSearching: boolean): void => {
        if (this.isSearching === isSearching) return;
        this.isSearching = isSearching;
        if (isSearching) void this.loading.loadExpired();
        this.reconcileFolderWatches();
    };

    // ── Reveal item ───────────────────────────────────────────────────────

    /**
     * Expand ancestors, load children if needed, and scroll to make an item visible.
     * Uses provider.rootPath and path-based ancestor computation (works for FileTreeProvider).
     * Of a provider that isn't local, only what is loaded can be revealed; for anything else nothing happens.
     */
    revealItem = (href: string): Promise<void> =>
        // Loading takes its time, and the user may have gone to another item meanwhile.
        this.reveals.run(() => this.loadAround(href), () => this.rows?.reveal(href));

    /** Loads and opens the folders around an item. */
    private async loadAround(href: string): Promise<void> {
        let building: Promise<void>;
        let paths: string[] = [];
        do {
            building = this.building;
            await building;
            const { provider } = this.props;
            if (!this.state.get().tree) continue;
            if (treeActionPolicy(provider).reveal === "loaded-only") {
                if (!this.hasLoadedHref(href)) await this.openFolders; // it may be in one that is just being loaded
                continue;
            }
            // Compute ancestor directory paths from href to rootPath.
            paths = localTreeAncestorPaths(provider.rootPath, href);
            await this.loading.loadMany(paths);
            // A build that has begun meanwhile has dropped what was being loaded.
        } while (building !== this.building);

        if (!this.disposed && this.expansion.expand(paths)) this.publishExpansionChange();
    }

    /** Tree items are keyed by the provider's href, so an agent's "C:/a/b" must become "C:\a\b". */
    private toItemHref = (path: string): string =>
        treeActionPolicy(this.props.provider).pathSemantics.inputToHref(path)
        ?? treePathHref(this.props.provider, path);

    /** `revealItem` for a script, which is told when there is no such item. */
    private async revealPath(path: string): Promise<string> {
        const href = this.toItemHref(path);
        await this.revealItem(href);
        if (treeActionPolicy(this.props.provider).reveal === "loaded-only" && this.state.get().tree && !this.hasLoadedHref(href)) {
            throw new Error(`Explorer item is not loaded: ${href}`);
        }
        return href;
    }

    expandPath = async (path: string): Promise<void> => {
        const href = await this.revealPath(path);
        // revealItem loads the ancestors' children only; the folder's own children load here.
        await this.loading.loadMany([href]);
        if (this.expansion.expand([href])) this.publishExpansionChange();
        if (this.isSearching) this.rows?.expand(href);
    };

    collapsePath = async (path: string): Promise<void> => {
        const href = await this.revealPath(path);
        if (this.expansion.collapse(href, this.state.get().tree)) {
            this.loading.invalidate(href);
            this.publishExpansionChange(true);
        }
        if (this.isSearching) this.rows?.collapse(href);
    };

    // ── Click handlers ───────────────────────────────────────────────────

    onItemClick = (node: TreeProviderNode) => {
        this.picked = node.data;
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
     * (confirm dialog), and F2 (rename dialog) on the rows of `keyTargets`. Returns true
     * when the key was consumed. Wired from TreeProviderView's wrapper onKeyDown,
     * which sees keys bubbled from the Tree.
     */
    onTreeKeyDown = (e: KeyboardEvent): boolean => {
        // The search input (or any editable element) keeps native key behavior.
        if (ProviderItemController.isEditableTarget(e)) return false;

        const { provider } = this.props;
        const policy = treeActionPolicy(provider);
        const nodes = keyTargets(this.selectedNodes, this.rows?.markedNode());
        // Where Ctrl+V pastes. The tree gives a selection in the order of its rows, so with several it is the lowest one.
        const node = nodes.at(-1);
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
