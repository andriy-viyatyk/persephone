import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { hrefKey } from "./href-utils";
import { findNode, updateNodeChildren, type TreeProviderNode } from "./tree-provider-node";
import { ProviderTreeStore } from "./provider-tree-store";

/** What is being loaded, and why loading has failed. Another array or object only when it says something else. */
export interface ProviderTreeStatus {
    readonly loadingHrefs: readonly string[];
    /** By key. While a folder is being loaded again, that of the last time stays. */
    readonly loadErrors: Readonly<Record<string, string>>;
}

export interface ProviderTreeLoadingCallbacks {
    getTree(): TreeProviderNode | null;
    canLoad(): boolean;
    onStatusChange(status: ProviderTreeStatus): void;
    /** Tree and status belong together: the folder isn't being loaded any more, and has its items. */
    onLoaded(tree: TreeProviderNode, status: ProviderTreeStatus): void;
    onStale(href: string): void;
}

/** Owns per-folder lazy-load requests and rejects results from collapsed or replaced folders. */
export class ProviderTreeLoading {
    private readonly versions = new Map<string, number>();
    /** By key. Whoever wants a folder that is being loaded waits for that load. */
    private readonly pending = new Map<string, Promise<void>>();
    private status: ProviderTreeStatus = { loadingHrefs: [], loadErrors: {} };
    /** Loaded folders that were not listed since the last full rebuild, by key. See `expireLoaded`. */
    private readonly expired = new Map<string, string>();
    private batchVersion = 0;

    constructor(
        private readonly store: ProviderTreeStore,
        private readonly callbacks: ProviderTreeLoadingCallbacks,
    ) {}

    /**
     * A full rebuild lists the open folders again. A collapsed one keeps its old children, so the next load
     * (when it is opened, revealed or searched) must read it again instead of trusting them.
     */
    expireLoaded(tree: TreeProviderNode): void {
        this.expired.clear();
        const walk = (node: TreeProviderNode): void => {
            for (const child of node.items ?? []) {
                if (child.items === undefined) continue;
                this.expired.set(hrefKey(child.data.href), child.data.href);
                walk(child);
            }
        };
        walk(tree);
    }

    loadExpired(): Promise<void> {
        return this.loadMany([...this.expired.values()]);
    }

    /** Resolves when the folder is loaded, also when another caller has asked for it. */
    load(href: string, force = false): Promise<void> {
        if (!this.callbacks.canLoad()) return Promise.resolve();
        const key = hrefKey(href);
        force ||= this.expired.has(key);
        const tree = this.callbacks.getTree();
        const node = findNode(tree, href);
        if (!tree || !node || !node.data.isDirectory || (node.items !== undefined && !force)) return Promise.resolve();
        const running = this.pending.get(key);
        if (running) return running;
        const load = this.loadFolder(tree, href, force).finally(() => {
            if (this.pending.get(key) === load) this.pending.delete(key);
        });
        this.pending.set(key, load);
        this.markLoading(href); // tells the view, which may ask for the folder again at once
        return load;
    }

    private async loadFolder(tree: TreeProviderNode, href: string, force: boolean): Promise<void> {
        const key = hrefKey(href);
        const version = (this.versions.get(key) ?? 0) + 1;
        this.versions.set(key, version);
        const operation = this.store.currentOperation();
        try {
            const loaded = await this.store.loadChildren(
                tree,
                [href],
                "load-unloaded",
                () => operation.isCurrent() && this.versions.get(key) === version,
                force,
            );
            if (!loaded) {
                if (this.versions.get(key) === version && this.store.isProviderActive(operation.provider)
                    && !this.store.isGenerationCurrent(operation.generation)) this.markStale(href);
                return;
            }
            const loadedNode = findNode(loaded, href);
            const latest = this.callbacks.getTree();
            if (!loadedNode || !latest || this.versions.get(key) !== version) {
                if (this.versions.get(key) === version) this.markStale(href);
                return;
            }
            this.expired.delete(key);
            this.status = { loadingHrefs: this.loadingWithout(key), loadErrors: this.errorsWithout(key) };
            this.callbacks.onLoaded(updateNodeChildren(latest, href, loadedNode.items ?? []), this.status);
        } catch (error) {
            if (operation.isCurrent() && this.versions.get(key) === version) {
                this.markError(href, errMessage(error, t("menus.failedToLoadItems")));
            } else if (this.versions.get(key) === version) {
                this.markStale(href);
            }
        }
    }

    async loadMany(hrefs: string[], force = false): Promise<void> {
        const batchVersion = this.batchVersion;
        for (const href of [...hrefs].sort((left, right) => left.length - right.length)) {
            if (batchVersion !== this.batchVersion) return;
            await this.load(href, force);
        }
    }

    invalidate(href: string): void {
        const key = hrefKey(href);
        this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
        this.pending.delete(key);
        this.setStatus({ loadingHrefs: this.loadingWithout(key) });
    }

    invalidateAll(): void {
        this.batchVersion++;
        this.pending.clear();
        for (const key of this.versions.keys()) {
            this.versions.set(key, (this.versions.get(key) ?? 0) + 1);
        }
        const { loadingHrefs, loadErrors } = this.status;
        this.setStatus({
            loadingHrefs: loadingHrefs.length > 0 ? [] : loadingHrefs,
            loadErrors: Object.keys(loadErrors).length > 0 ? {} : loadErrors,
        });
    }

    private markLoading(href: string): void {
        this.setStatus({ loadingHrefs: [...this.loadingWithout(hrefKey(href)), href] });
    }

    private markError(href: string, message: string): void {
        const key = hrefKey(href);
        this.setStatus({ loadingHrefs: this.loadingWithout(key), loadErrors: { ...this.status.loadErrors, [key]: message } });
    }

    private markStale(href: string): void {
        this.setStatus({ loadingHrefs: this.loadingWithout(hrefKey(href)) });
        this.callbacks.onStale(href);
    }

    private loadingWithout(key: string): readonly string[] {
        const { loadingHrefs } = this.status;
        const others = loadingHrefs.filter((href) => hrefKey(href) !== key);
        return others.length < loadingHrefs.length ? others : loadingHrefs;
    }

    private errorsWithout(key: string): Readonly<Record<string, string>> {
        const { loadErrors } = this.status;
        return key in loadErrors ? Object.fromEntries(Object.entries(loadErrors).filter(([other]) => other !== key)) : loadErrors;
    }

    private setStatus(changes: Partial<ProviderTreeStatus>): void {
        const { status } = this;
        const next = { ...status, ...changes };
        if (next.loadingHrefs === status.loadingHrefs && next.loadErrors === status.loadErrors) return;
        this.status = next;
        this.callbacks.onStatusChange(next);
    }
}
