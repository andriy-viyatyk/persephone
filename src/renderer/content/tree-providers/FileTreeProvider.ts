import { EditorId } from "../../../shared/editor-ids";
import type {
    ITreeProvider,
    ITreeProviderItem,
    ITreeStat,
    ICategorySegment,
    IFileLink,
} from "../../api/types/io.tree";
import { planCopy, runCopy } from "../../api/copy-files";
import { encodeCategoryLink } from "./tree-provider-link";
import { folderEditorLinkFor } from "../folder-editor-link";
import { editorRegistry } from "../../editors/base/editorRegistry";
import { editorCatalog } from "../../editors/base/editor-catalog";
import type { PathWatchBatch } from "../../../ipc/api-types";
import { subscribe } from "../../api/path-watch";
import { api } from "../../../ipc/renderer/api";
import { fs } from "../../api/fs";
import { originalFs } from "../../core/utils/original-fs";
import { withTimeout } from "../../core/utils/utils";
import { fpBasename, fpDirname, fpIsInside, fpJoin, fpNormalizeForCompare, isArchivePath, isAsarPath } from "../../core/utils/file-path";
import { isKeyInside } from "../../../shared/path-containment";
import { toForwardSlashPath } from "../../../shared/platform";
import { t } from "../../../shared/i18n/t";
import { assertLocalEntryName } from "./local-entry-name";
import { LOCAL_PATH_SEMANTICS } from "./tree-path-semantics";
import type { ClassifiedTreeWatchBatch, TransferEntry, TransferNodeKind, TreeTransferCapability, TreeTrashCapability } from "./tree-provider-capabilities";

// Direct Node.js imports — FileTreeProvider is a low-level filesystem provider
// that intentionally bypasses app.fs archive transparency. Listed in
// coding-style.md exceptions alongside FileProvider.
const nodefs = require("fs") as typeof import("fs");
const path = require("path") as typeof import("path");

/** A link whose target does not answer in this time is shown as a file. */
const LINK_STAT_TIMEOUT_MS = 2000;

const IMAGE_EXTENSIONS = new Set([
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svg",
]);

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
            assertLocalEntryName(name);
            return fpJoin(folderPath, name);
        },
        validateName: (name) => assertLocalEntryName(name),
        listChildren: async (folderPath) => this.listTransferChildren(folderPath),
        stat: async (itemPath) => this.statTransferPath(itemPath),
        resolveContentHref: async (itemPath) => itemPath,
        isInside: (parentPath, childPath) => fpIsInside(parentPath, childPath),
        deletionMode: () => "recursive",
        deleteEntry: async (entry) => this.deleteItem(entry.path),
    };

    /** Deletes of the Explorer go here; `deleteItem` removes now and is what a transfer uses. */
    readonly trash: TreeTrashCapability = {
        moveToTrash: async (href) => api.moveToTrash(this.requireInsideRoot(href)),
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
        return this.listStrict(dirPath);
    }

    async listIncremental(dirPath: string): Promise<ITreeProviderItem[]> {
        return this.listStrict(dirPath);
    }

    /**
     * A link (symbolic link or junction) to a folder is a folder: `Dirent` says neither, so the links are asked
     * for their target, all at once and never synchronously (a target on a dead share would block the window).
     */
    private async listStrict(dirPath: string): Promise<ITreeProviderItem[]> {
        const entries = nodefs.readdirSync(dirPath, { withFileTypes: true });
        const linkFolders = new Set<string>();
        await Promise.all(entries.filter((entry) => entry.isSymbolicLink()).map(async (entry) => {
            // Unpatched: Electron reports an .asar file as a folder.
            const target = originalFs.promises.stat(path.join(dirPath, entry.name)).then((s) => s.isDirectory());
            if (await withTimeout(target, LINK_STAT_TIMEOUT_MS, false)) linkFolders.add(entry.name);
        }));

        const folders: ITreeProviderItem[] = [];
        const files: ITreeProviderItem[] = [];

        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            const isLink = entry.isSymbolicLink();
            const isDir = entry.isDirectory() || linkFolders.has(entry.name);

            if (isDir) {
                folders.push({
                    title: entry.name,
                    href: fullPath,
                    category: dirPath,
                    tags: [],
                    isDirectory: true,
                    ...(isLink ? { isLink: true } : {}),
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
                    ...(isLink ? { isLink: true } : {}),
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

        return [...folders, ...files];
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

    private async listTransferChildren(folderPath: string): Promise<TransferEntry[]> {
        const links = await this.listStrict(folderPath);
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
        return item.isDirectory ? this.getFolderNavigationUrl(item.href) : item.href;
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
        const root = toForwardSlashPath(this.rootPath).replace(/\/+$/, "");
        const cur = toForwardSlashPath(category).replace(/\/+$/, "");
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
        try {
            // "wx": an existing file is never emptied, even if it appeared after the name check.
            nodefs.writeFileSync(item.href, "", { flag: "wx" });
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            throw new Error(t("menus.nameAlreadyExists", { name: path.basename(item.href) }), { cause: error });
        }
        const title = item.title || path.basename(item.href);
        return { href: item.href, title, category: item.category ?? "", tags: [], isDirectory: false };
    }

    async mkdir(dirPath: string): Promise<void> {
        nodefs.mkdirSync(dirPath, { recursive: true });
    }

    /**
     * Import dropped file-like items into `targetCategory` (a directory path).
     * Items with an OS `filePath` are copied recursively (files + folders) via the
     * shared `planCopy` / `runCopy` — same behavior as clipboard paste; overwrite
     * confirmation is the caller's responsibility (TreeProviderViewModel prompts).
     * Byte-only producers (no `filePath`) are written directly. Enables OS-file /
     * cross-tree drag-drop onto Explorer folders.
     */
    async importFiles(items: IFileLink[], targetCategory: string): Promise<void> {
        const paths = items.map((i) => i.filePath).filter((p): p is string => !!p);
        const messages: string[] = [];
        const taken = new Set<string>();
        if (paths.length) {
            const plan = await planCopy(paths, targetCategory);
            const intoItself = plan.items.find((item) => item.status === "into-itself");
            if (intoItself) {
                throw new Error(t("menus.cannotPasteFolderIntoItself", { name: fpBasename(intoItself.source) }));
            }
            for (const item of plan.items) {
                if (item.status === "ready") taken.add(fpNormalizeForCompare(item.target));
            }
            const results = await runCopy(plan, { move: false });
            messages.push(...results.flatMap((result) => result.messages));
        }
        for (const item of items) {
            if (item.filePath) continue;
            const key = fpNormalizeForCompare(fpJoin(targetCategory, item.name));
            if (taken.has(key)) {
                messages.push(t("menus.copyDuplicateName", { path: item.name, name: item.name }));
                continue;
            }
            taken.add(key);
            const bytes = await item.getBytes();
            nodefs.writeFileSync(path.join(targetCategory, item.name), Buffer.from(bytes));
        }
        if (messages.length) throw new Error(messages.join("\n"));
    }

    /** The resolved path of an item strictly inside the tree root; throws for the root and anything outside it. */
    private requireInsideRoot(itemPath: string): string {
        const resolved = path.resolve(itemPath);
        if (!path.isAbsolute(itemPath) || !fpIsInside(this.rootPath, resolved, { allowSame: false })) {
            throw new Error(`Refused: "${itemPath}" is not inside the folder "${this.rootPath}".`);
        }
        return resolved;
    }

    async rename(oldPath: string, newPath: string): Promise<void> {
        this.requireInsideRoot(oldPath);
        this.requireInsideRoot(newPath);
        await fs.rename(oldPath, newPath, { noReplace: true });
    }

    async deleteItem(href: string): Promise<void> {
        // The resolved path has no trailing separator, so `lstat` never follows a directory link.
        const target = this.requireInsideRoot(href);
        const s = nodefs.lstatSync(target);
        if (s.isDirectory() && !s.isSymbolicLink()) {
            await fs.removeDir(target, true);
        } else {
            nodefs.unlinkSync(target);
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
