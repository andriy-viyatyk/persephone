import type {
    ITreeProvider,
    ILink,
    ITreeStat,
    ICategorySegment,
} from "../../api/types/io.tree";
import type { IFileLink } from "../../core/traits/fileLinkTraits";
import { mnemeConnection } from "../../api/mneme/mneme-connection";
import { mnemeClient } from "../../api/mneme/mneme-client";
import { mnemeRootServesFiles, mnemeRootState, mnemeRootStateText } from "../../api/mneme/mneme-types";
import { api } from "../../../ipc/renderer/api";
import { toMnemeAddress, toMnemeHref } from "../mneme-link";
import { fpExtname, fpIsAbsolute, fpIsInside, fpNormalizeForCompare, fpResolve } from "../../core/utils/file-path";
import { assertLocalEntryName } from "./local-entry-name";
import { TraitTypeId } from "../../core/traits";
import type { TreeTrashCapability } from "./tree-provider-capabilities";
import "./mnemeLinkTraits"; // side-effect: registers the MnemeLink TraitSet (LINK + IFileLink)

/**
 * ITreeProvider for a single Mneme root.
 *
 * Lists one level per call via the `tree` MCP tool with `depth: 1` (the
 * sidecar then returns only the requested node + its immediate children — the
 * tree view loads deeper levels lazily on expand). File nodes open as
 * `mneme://{root}/{path}` documents through the existing open pipeline;
 * directories are expand-only (the provider is not navigable).
 *
 * Every node `href` this provider emits is the canonical qualified
 * `mneme://{root}/{path}` link, so a dragged node carries an openable URL into
 * a Link editor / clipboard. This provider is the single translation boundary:
 * it strips the scheme to the plain `{root}/{path}` *address* (`toMnemeAddress`)
 * at every MCP tool call, since the tools speak addresses. `category` stays
 * scheme-less so the tree view's `category + "/" + title` child-path
 * reconstruction is unaffected.
 *
 * Writable: `addItem`/`mkdir`/`rename`/`deleteItem` map onto the Mneme
 * MCP tools (`write`/`mkdir`/`rename`/`delete`) over the shared connection — the
 * generic tree view supplies the New File / New Folder / Rename / Delete / DnD-move
 * UX once `writable` is set. Delete goes to the Recycle Bin (Trash) through `trash`. `watch` rides the connection's `resources/list_changed`
 * so the tree live-refreshes after any create/rename/delete (ours or an agent's).
 */
export class MnemeTreeProvider implements ITreeProvider {
    readonly type = "mneme";
    readonly displayName: string;
    readonly sourceUrl: string;
    readonly rootPath: string;

    readonly navigable = false;
    readonly writable = true;
    // Drag as MnemeLink (LINK + IFileLink) so a dragged node can move within the root and
    // copy across roots / windows. See mnemeLinkTraits.ts.
    readonly dragTraitTypeId = TraitTypeId.MnemeLink;
    readonly hasTags = false;
    readonly hasHostnames = false;
    readonly pinnable = false;

    constructor(public readonly rootName: string) {
        this.displayName = rootName;
        this.rootPath = rootName;
        this.sourceUrl = `mneme://${rootName}`;
    }

    /** Deletes of the tree go here; `deleteItem` removes permanently and is the fallback after a second question. */
    readonly trash: TreeTrashCapability = {
        moveToTrash: async (href) => api.moveToTrash(await this.requireLocalPath(href)),
    };

    async list(path: string): Promise<ILink[]> {
        const tree = await mnemeClient.tree(this.requireClient(), path);
        // A tool error comes back as text, which parses to null.
        if (!tree) throw new Error(`Mneme could not list "${path}".`);
        const entries = tree.entries;

        // Immediate children of `path` have absolute depth === the parent's
        // segment count (a child adds exactly one segment / one slash).
        const childDepth = path.split("/").length;
        const folders: ILink[] = [];
        const files: ILink[] = [];
        for (const e of entries) {
            if (e.depth !== childDepth) continue;
            const href = toMnemeHref(e.uri);
            if (e.isDir) {
                folders.push({ title: e.name, href, category: path, tags: [], isDirectory: true });
            } else {
                const ext = fpExtname(e.name).toLowerCase();
                files.push({ title: e.name, href, category: path, tags: ext ? [ext] : [], isDirectory: false });
            }
        }
        folders.sort((a, b) => a.title.localeCompare(b.title));
        files.sort((a, b) => a.title.localeCompare(b.title));
        return [...folders, ...files];
    }

    /** Looks the address up segment by segment, so a folder spelled with other case is still found.
     *  Strict: a failed lookup throws and is never read as "does not exist". */
    async stat(path: string): Promise<ITreeStat> {
        const [root, ...segments] = toMnemeAddress(path).split("/");
        let current = root;
        let isDirectory = true;
        for (const segment of segments) {
            if (!isDirectory) return { exists: false, isDirectory: false };
            const tree = await mnemeClient.tree(this.requireClient(), current);
            if (!tree) throw new Error(`Mneme could not list "${current}".`);
            const depth = current.split("/").length;
            const match = tree.entries.find((entry) => entry.depth === depth
                && fpNormalizeForCompare(entry.name) === fpNormalizeForCompare(segment));
            if (!match) return { exists: false, isDirectory: false };
            current = `${current}/${match.name}`;
            isDirectory = match.isDir;
        }
        return { exists: true, isDirectory };
    }

    /** The sidecar runs on this machine, so its names follow the local file system rules. */
    validateEntryName(name: string): void {
        assertLocalEntryName(name);
    }

    resolveLink(path: string): string {
        // Match list()'s canonical form so a freshly-created node's id (its href)
        // stays stable across the next tree refresh.
        return toMnemeHref(path);
    }

    getNavigationUrl(item: ILink): string {
        // Files open as mneme:// documents; directories expand in place (the
        // provider is not navigable), so they have no navigation URL. The href
        // is already the canonical qualified form.
        if (item.isDirectory) return "";
        return item.href;
    }

    async getNavigationUrlByHref(href: string): Promise<string> {
        return toMnemeHref(href);
    }

    getCategorySegments(category: string): ICategorySegment[] {
        const root = this.rootPath;
        if (!category || category === root) return [];
        const rel = category.startsWith(root + "/") ? category.slice(root.length + 1) : category;
        const parts = rel.split("/").filter(Boolean);
        return parts.map((label, i) => ({
            label,
            category: root + "/" + parts.slice(0, i + 1).join("/"),
        }));
    }

    // --- Write surface — maps onto the Mneme MCP tools ----------------

    /** Create a new (empty) document. `item.href` is the canonical `mneme://{root}/{path}`
     *  the tree view built from `category + "/" + name` via `resolveLink`; the scheme is
     *  stripped for the `write` tool. */
    async addItem(item: Partial<ILink> & { href: string }): Promise<ILink> {
        const client = this.requireClient();
        await mnemeClient.write(client, toMnemeAddress(item.href), "");
        const name = item.title || item.href.split("/").pop() || item.href;
        const ext = fpExtname(name).toLowerCase();
        return {
            title: name,
            href: toMnemeHref(item.href),
            category: item.category ?? "",
            tags: ext ? [ext] : [],
            isDirectory: false,
        };
    }

    /** Create an empty folder (≈ mkdir -p). */
    async mkdir(path: string): Promise<void> {
        const client = this.requireClient();
        await mnemeClient.mkdir(client, toMnemeAddress(path));
    }

    /** Rename or move a file or folder (also serves DnD move). The `oldPath` arrives as the
     *  canonical href from the move dispatch and `newPath` as a `category`-derived address;
     *  both are normalized to the scheme-less form the `rename` tool expects. */
    async rename(oldPath: string, newPath: string): Promise<void> {
        const client = this.requireClient();
        await mnemeClient.rename(client, toMnemeAddress(oldPath), toMnemeAddress(newPath));
    }

    /** Delete a file, or a folder and everything under it (the `delete` tool is recursive). */
    async deleteItem(href: string): Promise<void> {
        const client = this.requireClient();
        await mnemeClient.delete(client, toMnemeAddress(href));
    }

    /** Import dropped files into `targetCategory`. Always `upload` (binary-safe, no
     *  extension sniffing); the mneme watcher/reconcile indexes any `.md` shortly after.
     *  `targetCategory` may arrive scheme-less (root) or qualified (a folder node's href),
     *  so it is normalized before building the upload path. */
    async importFiles(items: IFileLink[], targetCategory: string): Promise<void> {
        const client = this.requireClient();
        const cat = toMnemeAddress(targetCategory);
        for (const item of items) {
            const path = `${cat}/${item.name}`;
            const bytes = Buffer.from(await item.getBytes());
            await mnemeClient.upload(client, path, bytes.toString("base64"));
        }
    }

    /** Live-refresh: rebuild the tree on any `resources/list_changed` (create/rename/delete),
     *  whether triggered by our own mutations or an external/agent change. */
    watch(callback: () => void): () => void {
        return mnemeConnection.onListChanged(callback);
    }

    /** The local path of an item below this root; the only place that maps an address to the disk.
     *  Refuses the root itself, the index folder and anything outside the root folder. */
    private async requireLocalPath(href: string): Promise<string> {
        const [rootName, ...segments] = toMnemeAddress(href).split("/");
        const refused = () => new Error(`Refused: "${href}" is not an item inside the Mneme root "${this.rootName}".`);
        if (rootName !== this.rootName || !segments.length
            || segments.some((s) => !s || s === "." || s === ".." || s.toLowerCase() === ".mneme")) throw refused();
        const root = (await mnemeClient.listRoots(this.requireClient()))?.roots.find((r) => r.name === rootName);
        if (!root) throw refused();
        const state = mnemeRootState(root);
        if (!mnemeRootServesFiles(state)) throw new Error(mnemeRootStateText(state, root.error));
        // A relative folder would resolve against Persephone's working folder.
        if (!fpIsAbsolute(root.folder)) throw refused();
        const target = fpResolve(root.folder, ...segments);
        if (!fpIsInside(root.folder, target, { allowSame: false })) throw refused();
        return target;
    }

    private requireClient() {
        const client = mnemeConnection.getClient();
        if (!client) throw new Error("Mneme is not connected");
        return client;
    }

    dispose(): void {
        // The MCP connection is shared (mnemeConnection) — never disconnect it here.
    }
}
