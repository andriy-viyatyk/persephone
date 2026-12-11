import { EditorId } from "../../../shared/editor-ids";
import type {
    ITreeProvider,
    ITreeProviderItem,
    ITreeStat,
    ICategorySegment,
    IFileLink,
} from "../../api/types/io.tree";
import { copyPathsInto } from "../../api/copy-files";
import { encodeCategoryLink } from "./tree-provider-link";
import { folderEditorLinkFor } from "../folder-editor-link";
import { editorRegistry } from "../../editors/base/editorRegistry";
import { editorCatalog } from "../../editors/base/editor-catalog";
import type { PathWatchBatch } from "../../../ipc/api-types";
import { subscribe } from "../../api/path-watch";
import { fs } from "../../api/fs";
import { fpBasename, fpDirname, fpIsInside, fpJoin, fpNormalizeForCompare, isArchivePath, isAsarPath } from "../../core/utils/file-path";
import { isKeyInside } from "../../../shared/path-containment";
import { isWindows } from "../../../shared/platform";
import { isValidTreeEntryName } from "../../../shared/board/board-tree-path";
import { LOCAL_PATH_SEMANTICS } from "./tree-path-semantics";
import type { ClassifiedTreeWatchBatch, TransferEntry, TransferNodeKind, TreeTransferCapability } from "./tree-provider-capabilities";

// Direct Node.js imports — FileTreeProvider is a low-level filesystem provider
// that intentionally bypasses app.fs archive transparency. Listed in
// coding-style.md exceptions alongside FileProvider and CacheFileProvider.
const nodefs = require("fs") as typeof import("fs");
const path = require("path") as typeof import("path");

const IMAGE_EXTENSIONS = new Set([
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svg",
]);

const parentRow = Symbol("FileTreeProvider.parentRow");
type ParentRowItem = ITreeProviderItem & { [parentRow]: true };

function isParentRow(item: ITreeProviderItem, rootPath: string): item is ParentRowItem {
    if ((item as ParentRowItem)[parentRow] === true) return true;
    // Folder View can pass rows through a script facade that copies only public link
    // fields, dropping the provider-private symbol. The synthetic parent is the only
    // row whose href is the parent of its listed category.
    return item.isDirectory
        && fpNormalizeForCompare(item.category) !== fpNormalizeForCompare(rootPath)
        && fpNormalizeForCompare(fpDirname(item.category)) === fpNormalizeForCompare(item.href);
}

/** The editor a folder opens in: a claiming editor, else the category view. The one spelling of this rule. */
function folderTarget(folderPath: string): string {
    return editorCatalog.resolveFolder(folderPath) ?? EditorId.categoryView;
}

/** The folder editor a folder opens in, and the icon that editor gives it (a claiming
 *  board's glyph, or an editor's folder icon such as Git). Shared by child rows and the
 *  root row so both show the same icon for the same folder. */
function folderPresentation(folderPath: string): Pick<ITreeProviderItem, "target" | "icon" | "boardIconRoot"> {
    const target = folderTarget(folderPath);
    const board = editorCatalog.describe(target);
    return {
        target,
        icon: board?.boardRoot ? "board" : editorRegistry.getById(target)?.folderIcon,
        boardIconRoot: board?.boardRoot,
    };
}

/**
 * ITreeProvider for local filesystem directories.
 *
 * Uses Node.js fs/path directly — no archive-aware wrappers.
 * Archive browsing is handled by the separate ArchiveTreeProvider.
 */
export class FileTreeProvider implements ITreeProvider {
    readonly type = "file";
    readonly displayName: string;
    readonly navigable = true;
    readonly writable = true;
    readonly pinnable = false;
    readonly hasTags = false;
    readonly hasHostnames = false;

    readonly rootPath: string;

    /** Hrefs are absolute OS paths. */
    readonly pathSemantics = LOCAL_PATH_SEMANTICS;

    readonly transfer: TreeTransferCapability = {
        sourceKind: "local",
        sourceIdentity: "local-filesystem",
        backingStoreKey: "local-filesystem",
        assertAvailable: async () => undefined,
        pathForLink: (item) => {
            if (!item.href || !path.isAbsolute(item.href)
                || fpBasename(item.href) !== item.title
                || fpNormalizeForCompare(fpDirname(item.href)) !== fpNormalizeForCompare(item.category)
                || !fpIsInside(this.rootPath, item.href, { allowSame: false })) {
                throw new Error("The selected item is not a local filesystem link.");
            }
            return item.href;
        },
        joinChild: (folderPath, name) => {
            this.validateTransferName(name);
            return fpJoin(folderPath, name);
        },
        validateName: (name) => this.validateTransferName(name),
        listChildren: async (folderPath) => this.listTransferChildren(folderPath),
        stat: async (itemPath) => this.statTransferPath(itemPath),
        resolveContentHref: async (itemPath) => itemPath,
        isInside: (parentPath, childPath) => fpIsInside(parentPath, childPath),
        deletionMode: () => "recursive",
        deleteEntry: async (entry) => this.deleteItem(entry.path),
    };

    constructor(public readonly sourceUrl: string) {
        this.displayName = path.basename(sourceUrl);
        this.rootPath = sourceUrl;
    }

    describeRoot(): Pick<ITreeProviderItem, "icon" | "boardIconRoot"> {
        const { icon, boardIconRoot } = folderPresentation(this.rootPath);
        return { icon, boardIconRoot };
    }

    async list(dirPath: string): Promise<ITreeProviderItem[]> {
        try {
            return this.listStrict(dirPath);
        } catch {
            return [];
        }
    }

    async listIncremental(dirPath: string): Promise<ITreeProviderItem[]> {
        return this.listStrict(dirPath);
    }

    private listStrict(dirPath: string): ITreeProviderItem[] {
        const entries = nodefs.readdirSync(dirPath, { withFileTypes: true });

        const folders: ITreeProviderItem[] = [];
        const files: ITreeProviderItem[] = [];

        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            const isDir = entry.isDirectory();

            if (isDir) {
                folders.push({
                    title: entry.name,
                    href: fullPath,
                    category: dirPath,
                    tags: [],
                    isDirectory: true,
                    ...folderPresentation(fullPath),
                });
            } else {
                const ext = path.extname(entry.name).toLowerCase();
                files.push({
                    title: entry.name,
                    href: fullPath,
                    category: dirPath,
                    tags: ext ? [ext] : [],
                    isDirectory: false,
                    imgSrc: IMAGE_EXTENSIONS.has(ext) ? fullPath : undefined,
                });
            }
        }

        // Folders first (alphabetical), then files by extension then name
        folders.sort((a, b) => a.title.localeCompare(b.title));
        files.sort((a, b) => {
            const extA = a.tags[0] ?? "";
            const extB = b.tags[0] ?? "";
            const extCmp = extA.localeCompare(extB);
            if (extCmp !== 0) return extCmp;
            return a.title.localeCompare(b.title);
        });

        // Add ".." entry to navigate to parent (unless at root)
        const result: ITreeProviderItem[] = [];
        const normalized = isWindows ? dirPath.replace(/\\/g, "/") : dirPath;
        const rootNormalized = isWindows ? this.sourceUrl.replace(/\\/g, "/") : this.sourceUrl;
        if (normalized !== rootNormalized) {
            const parentItem: ParentRowItem = {
                title: "..",
                href: path.dirname(dirPath),
                category: dirPath,
                tags: [],
                isDirectory: true,
                [parentRow]: true,
            };
            result.push(parentItem);
        }

        return [...result, ...folders, ...files];
    }

    async stat(filePath: string): Promise<ITreeStat> {
        try {
            const s = nodefs.statSync(filePath);
            return {
                exists: true,
                isDirectory: s.isDirectory(),
                size: s.size,
                mtime: s.mtime.toISOString(),
            };
        } catch {
            return { exists: false, isDirectory: false };
        }
    }

    private validateTransferName(name: string): void {
        if (!isValidTreeEntryName(name)) {
            throw new Error(`Invalid target name: ${name}`);
        }
        // eslint-disable-next-line no-control-regex -- Windows forbids ASCII control characters in file names.
        if (isWindows && (/[:<>"|?*\x00-\x1f]/.test(name) || /[ .]$/.test(name)
            || /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))) {
            throw new Error(`Invalid Windows target name: ${name}`);
        }
    }

    private async listTransferChildren(folderPath: string): Promise<TransferEntry[]> {
        const links = this.listStrict(folderPath).filter((item) => !isParentRow(item, this.rootPath));
        const entries: TransferEntry[] = [];
        for (const link of links) {
            const itemPath = this.transfer.pathForLink(link);
            const { stat, kind } = await this.statTransferPath(itemPath);
            if (!stat.exists) throw new Error(`Listed local item disappeared: ${itemPath}`);
            entries.push({ link, path: itemPath, name: link.title, kind, size: stat.size });
        }
        return entries;
    }

    private async statTransferPath(itemPath: string): Promise<{ stat: ITreeStat; kind: TransferNodeKind }> {
        let linkStat: import("fs").Stats;
        try {
            linkStat = await nodefs.promises.lstat(itemPath);
        } catch (error: unknown) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                return { stat: { exists: false, isDirectory: false }, kind: "file" };
            }
            throw error;
        }
        const isSymlink = linkStat.isSymbolicLink();
        const followed = isSymlink ? await nodefs.promises.stat(itemPath) : linkStat;
        const isDirectory = followed.isDirectory();
        return {
            stat: { exists: true, isDirectory, size: followed.size, mtime: followed.mtime.toISOString() },
            kind: isSymlink ? (isDirectory ? "directory-symlink" : "file-symlink") : (isDirectory ? "directory" : "file"),
        };
    }

    resolveLink(filePath: string): string {
        return filePath;
    }

    getNavigationUrl(item: ITreeProviderItem): string {
        if (!item.isDirectory) return item.href;
        return isParentRow(item, this.rootPath)
            ? folderEditorLinkFor(EditorId.categoryView, item.href, this.sourceUrl)
            : this.getFolderNavigationUrl(item.href);
    }

    /** Build the same link used when an Explorer folder row is opened directly. */
    getFolderNavigationUrl(folderPath: string): string {
        return folderEditorLinkFor(folderTarget(folderPath), folderPath, this.sourceUrl);
    }

    /**
     * The link that opens a folder as a NEW page (what `pages.openFolder` opens). A claimed folder (Git Tree, Mneme,
     * a board) opens in its own editor through the Explorer row link. A plain folder returns the bare path: the category
     * view only works beside an Explorer panel, and the bare path makes the link resolver give the folder an Explorer page.
     */
    getFolderOpenUrl(folderPath: string): string {
        return folderTarget(folderPath) === EditorId.categoryView ? folderPath : this.getFolderNavigationUrl(folderPath);
    }

    async getNavigationUrlByHref(href: string): Promise<string> {
        const s = await this.stat(href);
        if (s.isDirectory) {
            return encodeCategoryLink({ type: this.type, url: this.sourceUrl, category: href });
        }
        return href;
    }

    getCategorySegments(category: string): ICategorySegment[] {
        const root = (isWindows ? this.rootPath.replace(/\\/g, "/") : this.rootPath).replace(/\/+$/, "");
        const cur = (isWindows ? category.replace(/\\/g, "/") : category).replace(/\/+$/, "");
        if (!cur || cur === root) return [];
        const rel = cur.startsWith(root + "/") ? cur.slice(root.length + 1) : cur;
        const parts = rel.split("/").filter(Boolean);
        return parts.map((label, i) => ({
            label,
            // Absolute path of this ancestor. readdirSync accepts "/" on Windows,
            // so a "/"-joined absolute path is a valid navigation category.
            category: root + "/" + parts.slice(0, i + 1).join("/"),
        }));
    }

    async addItem(item: Partial<ITreeProviderItem> & { href: string }): Promise<ITreeProviderItem> {
        nodefs.writeFileSync(item.href, "");
        const title = item.title || path.basename(item.href);
        return { href: item.href, title, category: item.category ?? "", tags: [], isDirectory: false };
    }

    async mkdir(dirPath: string): Promise<void> {
        nodefs.mkdirSync(dirPath, { recursive: true });
    }

    /**
     * Import dropped file-like items into `targetCategory` (a directory path).
     * Items with an OS `filePath` are copied recursively (files + folders) via the
     * shared `copyPathsInto` helper — same behavior as clipboard paste; overwrite
     * confirmation is the caller's responsibility (TreeProviderViewModel prompts).
     * Byte-only producers (no `filePath`) are written directly. Enables OS-file /
     * cross-tree drag-drop onto Explorer folders.
     */
    async importFiles(items: IFileLink[], targetCategory: string): Promise<void> {
        const paths = items.map((i) => i.filePath).filter((p): p is string => !!p);
        if (paths.length) {
            const result = await copyPathsInto(paths, targetCategory, { move: false });
            if (result.errors.length) throw new Error(result.errors.join("\n"));
        }
        for (const item of items) {
            if (item.filePath) continue;
            const bytes = await item.getBytes();
            nodefs.writeFileSync(path.join(targetCategory, item.name), Buffer.from(bytes));
        }
    }

    async rename(oldPath: string, newPath: string): Promise<void> {
        await fs.rename(oldPath, newPath);
    }

    async deleteItem(href: string): Promise<void> {
        const s = nodefs.lstatSync(href);
        if (s.isDirectory() && !s.isSymbolicLink()) {
            nodefs.rmSync(href, { recursive: true });
        } else {
            nodefs.unlinkSync(href);
        }
    }

    /** Turn a raw path-watch batch into the tree's relist targets, or a full rebuild. */
    private classifyWatchBatch(batch: PathWatchBatch): ClassifiedTreeWatchBatch {
        if (batch.rescan || batch.ended || batch.changes.length > 100) return { rebuild: true };

        const normalize = fpNormalizeForCompare;
        const root = normalize(this.rootPath);
        const relist = new Map<string, { href: string; changedPaths?: string[] }>();
        const addTarget = (href: string, changedPath?: string) => {
            const key = normalize(href);
            const existing = relist.get(key);
            if (changedPath === undefined) {
                if (existing) delete existing.changedPaths;
                else relist.set(key, { href });
            } else if (existing) {
                existing.changedPaths?.push(changedPath);
            } else {
                relist.set(key, { href, changedPaths: [changedPath] });
            }
        };

        for (const change of batch.changes) {
            const paths = change.type === "moved" ? [change.path, change.to] : [change.path];
            for (const path of paths) {
                const key = normalize(path);
                if (!isKeyInside(root, key, { allowSame: false })) return { rebuild: true };

                const parent = fpDirname(path);
                addTarget(parent, change.type === "changed" ? path : undefined);
                const marker = key.endsWith("/.git/head") || key.endsWith("/.git/objects");
                if (marker && change.type !== "changed") {
                    addTarget(fpDirname(fpDirname(parent)));
                }
            }
        }

        return { relist: [...relist.values()] };
    }

    /**
     * Watch the root directory recursively for changes.
     * Uses the shared main-process watcher with a 500ms per-subscriber batch delay.
     * Returns a disposer to stop watching.
     */
    watch(callback: (batch?: ClassifiedTreeWatchBatch) => void): () => void {
        if (isArchivePath(this.sourceUrl) || isAsarPath(this.sourceUrl)) return () => {};

        let hasReceivedBatch = false;
        let isEnded = false;
        return subscribe(this.sourceUrl, (batch: PathWatchBatch) => {
            if (isEnded) return;
            if (batch.ended && batch.ended !== "removed") {
                isEnded = true;
                if (hasReceivedBatch) callback(this.classifyWatchBatch(batch));
                return;
            }
            hasReceivedBatch = true;
            if (batch.changes.length || batch.rescan || batch.ended) callback(this.classifyWatchBatch(batch));
        }, {
            recursive: true,
            recoverRemoved: true,
            debounceMs: 500,
            // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Diagnostic label, not user-facing text.
            label: "Explorer",
        });
    }
}
