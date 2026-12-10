import type { ICategorySegment, ILink, ITreeProvider, ITreeStat } from "../../api/types/io.tree";
import { moduleService } from "../../api/module-service";
import { ui } from "../../api/ui";
import { fpExtname } from "../../core/utils/file-path";
import type {
    ProviderTreeItem,
    TreeProviderOperation,
} from "../../../ipc/module-service-channels";
import type { ProviderSuccess } from "../../../ipc/provider-wire";
import { BoardRoot } from "../../../shared/board/board-root";
import {
    boardTreePathContains, isCredentialFreeHref, isValidBoardTreePath, isValidTreeEntryName, joinBoardTreePath,
} from "../../../shared/board/board-tree-path";
import { t } from "../../../shared/i18n/t";
import { isOwnedBoardHref } from "../scheme-registry";
import {
    ProviderUnavailableError,
    providerDeclarationFor,
    type AcceptedBoardTreeProvider,
} from "../registry";
import { encodeCategoryLink } from "./tree-provider-link";
import { pipeFromLink } from "../rebuild-pipe";
import { boardTreeBackingStoreIdentity, boardTreeSourceIdentity } from "./tree-provider-identity";
import type { TransferEntry, TreeTransferCapability } from "./tree-provider-capabilities";
import { BoardTreeWatches } from "./board-tree-watches";
import { AcceptedTreeProviderTracker } from "./accepted-tree-provider-tracker";
import { DisposableStore } from "../../core/utils/DisposableStore";
import { providerRequest } from "../providers/provider-client";
import { invalidProviderResult, providerUnavailableError } from "../providers/proxy-provider-errors";

function validateRootPath(rootPath: string): void {
    if (!isValidBoardTreePath(rootPath) || !BoardRoot.tryFrom(rootPath)) {
        throw new TypeError("A board tree root must be an absolute path.");
    }
}

/** Tree view over a trusted board's accepted tree provider. */
export class ProxyTreeProvider implements ITreeProvider {
    readonly sourceUrl: string;
    readonly rootPath: string;
    readonly navigable = true;
    readonly hasTags = false;
    readonly hasHostnames = false;
    readonly pinnable = false;

    private readonly hrefToPath = new Map<string, string>();
    private readonly pathToHref = new Map<string, string>();
    private readonly truncatedPaths = new Set<string>();
    private readonly deleteModes = new Map<string, "recursive" | "empty-only">();
    private readonly requests = new Set<AbortController>();
    private readonly lifetime = new DisposableStore();
    private readonly tracker: AcceptedTreeProviderTracker;
    private readonly folderWatches: BoardTreeWatches;
    private rootListSequence = 0;
    private rootReadOnly = false;
    private disposed = false;
    private clipboardSourceFactory?: () => ITreeProvider;

    get transfer(): TreeTransferCapability {
        return {
            sourceKind: "board",
            sourceIdentity: this.sourceUrl,
            backingStoreKey: boardTreeBackingStoreIdentity({ type: this.type, config: this.config }),
            assertAvailable: async () => { await this.tracker.require(); },
            createClipboardSource: () => {
                if (!this.tracker.current) throw new ProviderUnavailableError(this.type);
                if (!this.clipboardSourceFactory) throw new Error(t("menus.treeClipboardSourceUnavailable"));
                return this.clipboardSourceFactory();
            },
            pathForLink: (link) => {
                const path = this.hrefToPath.get(link.href);
                if (!path) throw new Error(`The board item has not been listed by this provider: ${link.href}`);
                return path;
            },
            joinChild: (folderPath, name) => {
                this.validateTransferName(name);
                return joinBoardTreePath(folderPath, name);
            },
            validateName: (name) => this.validateTransferName(name),
            listChildren: (folderPath) => this.listTransferChildren(folderPath),
            stat: (path) => this.statTransferPath(path),
            resolveContentHref: (path) => this.resolveTransferHref(path),
            isInside: (parentPath, childPath) => boardTreePathContains(parentPath, childPath),
            deletionMode: (entry) => this.deletionModeFor(entry),
            deleteEntry: (entry) => this.deleteByHref(entry.link.href),
        };
    }

    constructor(
        readonly type: string,
        private readonly config: unknown,
        rootPath: string,
    ) {
        validateRootPath(rootPath);
        this.rootPath = rootPath;
        this.sourceUrl = boardTreeSourceIdentity({ type, config, rootPath });
        this.tracker = new AcceptedTreeProviderTracker(type);
        this.lifetime.add(this.tracker);
        this.lifetime.add(this.tracker.onOwnerChanged(() => this.abortInFlight()));
        this.folderWatches = new BoardTreeWatches(type, config as Record<string, unknown>, this.tracker);
        this.lifetime.add(this.folderWatches);
    }

    /** Installed by the factory so clipboard clones use the same accepted-provider boundary. */
    setClipboardSourceFactory(factory: () => ITreeProvider): void {
        this.clipboardSourceFactory = factory;
    }

    get displayName(): string {
        return this.tracker.current
            ? providerDeclarationFor(this.type)?.boardName ?? this.type
            : this.type;
    }

    get writable(): boolean {
        const accepted = this.tracker.current;
        if (!accepted) return false;
        if (this.rootReadOnly) return false;
        const capabilities = moduleService.providerTreeCapabilities(accepted.boardRoot, this.type);
        return moduleService.providerWritable(accepted.boardRoot, this.type) === true
            || capabilities?.mkdir === true || capabilities?.rename === true || capabilities?.delete === true;
    }

    /** New File: an empty write through the board's content provider at a href resolved by `treeStat`. */
    get addItem(): ITreeProvider["addItem"] {
        return this.writable ? (item) => this.createEmptyFile(item) : undefined;
    }

    get mkdir(): ITreeProvider["mkdir"] {
        return this.writable && this.hasCapability("mkdir") ? (path) => this.runWrite("treeMkdir", path) : undefined;
    }

    get rename(): ITreeProvider["rename"] {
        return this.writable && this.hasCapability("rename")
            ? (oldPath, newPath) => this.runWrite("treeRename", oldPath, newPath)
            : undefined;
    }

    get deleteItem(): ITreeProvider["deleteItem"] {
        return this.writable && this.hasCapability("delete") ? (href) => this.deleteByHref(href) : undefined;
    }

    async list(path: string): Promise<ILink[]> {
        const accepted = await this.tracker.require();
        const rootListSequence = this.beginRootList(path);
        const result = await this.request(accepted, "treeList", path);
        const items = result.items;
        this.recordListedItems(accepted, items);
        this.recordRootReadOnly(path, result.readOnly, rootListSequence);

        const folders: ILink[] = [];
        const files: ILink[] = [];
        for (const item of items) {
            const mapped: ILink = {
                title: item.name,
                href: item.href,
                category: path,
                tags: item.isDirectory ? [] : this.extensionTags(item.name),
                isDirectory: item.isDirectory,
                size: item.size,
                mtime: item.mtime,
            };
            (item.isDirectory ? folders : files).push(mapped);
        }
        folders.sort((a, b) => a.title.localeCompare(b.title));
        files.sort((a, b) => a.title.localeCompare(b.title));

        const pathKey = path;
        if (result.truncated) {
            if (!this.truncatedPaths.has(pathKey)) {
                ui.notify(t("api.proxyTreeTruncated", { path, count: items.length }), "warning");
                this.truncatedPaths.add(pathKey);
            }
        } else {
            this.truncatedPaths.delete(pathKey);
        }
        return [...folders, ...files];
    }

    async listIncremental(href: string): Promise<ILink[]> {
        const path = href === this.rootPath ? this.rootPath : this.hrefToPath.get(href);
        if (!path) throw new Error(`No listed board tree item is known for href "${href}".`);
        return this.list(path);
    }

    watchFolder(href: string, path: string, callback: (batch: import("./tree-provider-capabilities").ClassifiedTreeWatchBatch) => void): () => void {
        return this.folderWatches.watch(href, path, callback);
    }

    private validateTransferName(name: string): void {
        if (!isValidTreeEntryName(name)) throw new Error(`Invalid board target name: ${name}`);
    }

    private async listTransferChildren(path: string): Promise<TransferEntry[]> {
        const accepted = await this.tracker.require();
        const rootListSequence = this.beginRootList(path);
        const result = await this.request(accepted, "treeList", path);
        if (result.truncated) {
            throw new Error(`Board tree listing is incomplete at "${path}".`);
        }
        this.recordListedItems(accepted, result.items);
        this.recordRootReadOnly(path, result.readOnly, rootListSequence);
        return result.items.map((item) => ({
            link: {
                title: item.name, href: item.href, category: path, tags: item.isDirectory ? [] : this.extensionTags(item.name),
                isDirectory: item.isDirectory, size: item.size, mtime: item.mtime,
            },
            path: item.path, name: item.name,
            kind: item.isDirectory ? "directory" : "file",
            size: item.size,
        }));
    }

    private async statTransferPath(path: string): Promise<{ stat: ITreeStat; kind: TransferEntry["kind"] }> {
        const accepted = await this.tracker.require();
        const result = await this.request(accepted, "treeStat", path);
        this.deleteModes.delete(path);
        if (!result.stat.exists) {
            const oldHref = this.pathToHref.get(path);
            if (oldHref) this.hrefToPath.delete(oldHref);
            this.pathToHref.delete(path);
            return { stat: result.stat, kind: "file" };
        }
        if (!result.stat.linkKind) {
            throw new Error(`Board tree link metadata is missing for "${path}".`);
        }
        if (result.stat.href) this.assertOwnedHref(accepted, result.stat.href, "treeStat");
        if (result.stat.href) {
            this.hrefToPath.set(result.stat.href, path);
            this.pathToHref.set(path, result.stat.href);
        }
        if (result.stat.deleteMode) this.deleteModes.set(path, result.stat.deleteMode);
        return { stat: result.stat, kind: result.stat.linkKind };
    }

    private async resolveTransferHref(path: string): Promise<string> {
        const accepted = await this.tracker.require();
        const result = await this.request(accepted, "treeStat", path);
        if (!result.stat.href) {
            throw new Error(`Board tree provider cannot resolve a destination href for "${path}".`);
        }
        this.assertOwnedHref(accepted, result.stat.href, "treeStat");
        this.hrefToPath.set(result.stat.href, path);
        this.pathToHref.set(path, result.stat.href);
        return result.stat.href;
    }

    private deletionModeFor(entry: TransferEntry): "recursive" | "empty-only" | undefined {
        if (!this.hasCapability("delete")) return undefined;
        if (entry.kind === "file") return "empty-only";
        if (entry.kind === "file-symlink" || entry.kind === "directory-symlink") return undefined;
        return this.deleteModes.get(entry.path);
    }

    private assertOwnedHref(accepted: AcceptedBoardTreeProvider, href: string, operation: TreeProviderOperation): void {
        if (!isOwnedBoardHref(href, accepted.boardRoot, accepted.schemes) || !isCredentialFreeHref(href)) {
            throw invalidProviderResult(operation);
        }
    }

    /** Rejects the whole result when any item is not an owned, credential-free href; records nothing in that case. */
    private recordListedItems(accepted: AcceptedBoardTreeProvider, items: readonly ProviderTreeItem[]): void {
        this.tracker.assertCurrent(accepted);
        for (const item of items) this.assertOwnedHref(accepted, item.href, "treeList");
        for (const item of items) {
            this.hrefToPath.set(item.href, item.path);
            this.pathToHref.set(item.path, item.href);
        }
    }

    async stat(path: string): Promise<ITreeStat> {
        const accepted = await this.tracker.require();
        const result = await this.request(accepted, "treeStat", path);
        return result.stat;
    }

    resolveLink(path: string): string {
        const href = this.pathToHref.get(path);
        if (!href) throw new Error(`No listed board tree item is known at path "${path}".`);
        return href;
    }

    getNavigationUrl(item: ILink): string {
        if (!item.isDirectory) return item.href;
        const path = item.href === this.rootPath
            ? this.rootPath
            : joinBoardTreePath(item.category, item.title);
        if (path !== this.rootPath && this.pathToHref.get(path) !== item.href) {
            throw new Error(`No listed board tree item is known at path "${path}".`);
        }
        return encodeCategoryLink({ type: this.type, url: this.sourceUrl, category: path });
    }

    async getNavigationUrlByHref(href: string): Promise<string> {
        const path = href === this.rootPath ? this.rootPath : this.hrefToPath.get(href);
        if (!path) throw new Error(`No listed board tree item is known for href "${href}".`);
        const stat = await this.stat(path);
        return stat.isDirectory
            ? encodeCategoryLink({ type: this.type, url: this.sourceUrl, category: path })
            : this.pathToHref.get(path) ?? href;
    }

    getCategorySegments(category: string): ICategorySegment[] {
        if (category === this.rootPath) return [];
        const prefix = /[\\/]$/.test(this.rootPath) ? this.rootPath : `${this.rootPath}/`;
        if (!category.startsWith(prefix)) return [];
        const relative = category.slice(prefix.length);
        const parts = relative.split(/[\\/]/).filter(Boolean);
        return parts.map((label, index) => ({
            label,
            category: parts.slice(0, index + 1).reduce(
                (current, segment) => joinBoardTreePath(current, segment),
                this.rootPath,
            ),
        }));
    }

    describeRoot(): Pick<ILink, "icon" | "boardIconRoot"> {
        const accepted = this.tracker.current;
        return accepted ? { icon: "board", boardIconRoot: accepted.boardRoot } : {};
    }

    private extensionTags(name: string): string[] {
        const extension = fpExtname(name).toLowerCase();
        return extension ? [extension] : [];
    }

    private async request<Op extends TreeProviderOperation>(
        accepted: AcceptedBoardTreeProvider,
        operation: Op,
        path: string,
        newPath?: string,
    ): Promise<ProviderSuccess<Op>> {
        this.tracker.assertCurrent(accepted);
        const controller = operation === "treeList" || operation === "treeStat"
            ? new AbortController()
            : undefined;
        if (controller) this.requests.add(controller);
        const message = {
            kind: "provider" as const,
            operation,
            type: this.type,
            config: this.config as Record<string, unknown>,
            path,
            newPath,
        };
        try {
            const result = await providerRequest(accepted.boardRoot, message, controller?.signal);
            if (controller?.signal.aborted) {
                throw providerUnavailableError(this.type, new Error("Board tree request was cancelled."));
            }
            return result;
        } finally {
            if (controller) this.requests.delete(controller);
        }
    }

    private hasCapability(capability: "mkdir" | "rename" | "delete"): boolean {
        const accepted = this.tracker.current;
        return this.writable && accepted !== undefined
            && moduleService.providerTreeCapabilities(accepted.boardRoot, this.type)?.[capability] === true;
    }

    private beginRootList(path: string): number | undefined {
        if (path !== this.rootPath) return undefined;
        return ++this.rootListSequence;
    }

    private recordRootReadOnly(path: string, readOnly: boolean | undefined, sequence: number | undefined): void {
        if (path === this.rootPath && sequence === this.rootListSequence) {
            this.rootReadOnly = readOnly === true;
        }
    }

    private async runWrite(
        operation: "treeMkdir" | "treeRename",
        path: string,
        newPath?: string,
    ): Promise<void> {
        const capability = operation === "treeMkdir" ? "mkdir" : "rename";
        const accepted = await this.tracker.require();
        if (!this.writable || moduleService.providerTreeCapabilities(accepted.boardRoot, this.type)?.[capability] !== true) {
            throw new ProviderUnavailableError(this.type, providerDeclarationFor(this.type));
        }
        await this.request(accepted, operation, path, newPath);
    }

    private async createEmptyFile(item: Partial<ILink> & { href: string }): Promise<ILink> {
        const path = this.hrefToPath.get(item.href);
        if (!path) throw new Error(`Cannot create unknown board tree href "${item.href}".`);
        if (!this.writable) throw new ProviderUnavailableError(this.type, providerDeclarationFor(this.type));
        if ((await this.stat(path)).exists) throw new Error(t("editors.fileOrFolderAlreadyExists"));
        const pipe = await pipeFromLink(item.href);
        try {
            if (pipe.transformers.length || !pipe.provider.writeBinary) {
                throw new Error(t("dialogs.treeTransferWriteUnsupported"));
            }
            await pipe.writeBinary(Buffer.alloc(0));
        } finally {
            pipe.dispose();
        }
        const name = path.slice(path.lastIndexOf("/") + 1);
        return {
            href: item.href,
            title: name,
            category: path.slice(0, path.lastIndexOf("/")) || "/",
            tags: this.extensionTags(name),
            isDirectory: false,
        };
    }

    private async deleteByHref(href: string): Promise<void> {
        const path = this.hrefToPath.get(href);
        if (!path) throw new Error(`Cannot delete unknown board tree href "${href}".`);
        const accepted = await this.tracker.require();
        if (!this.writable || moduleService.providerTreeCapabilities(accepted.boardRoot, this.type)?.delete !== true) {
            throw new ProviderUnavailableError(this.type, providerDeclarationFor(this.type));
        }
        await this.request(accepted, "treeDelete", path);
    }

    private abortInFlight(): void {
        if (this.disposed) return;
        this.rootListSequence++;
        for (const request of this.requests) request.abort();
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.rootListSequence++;
        for (const request of this.requests) request.abort();
        this.requests.clear();
        this.hrefToPath.clear();
        this.pathToHref.clear();
        this.truncatedPaths.clear();
        this.deleteModes.clear();
        this.lifetime.dispose();
    }
}
