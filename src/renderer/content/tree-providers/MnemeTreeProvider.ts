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
import { mnemeDocumentPath, mnemeResourceAddress, toMnemeHref } from "../../../shared/mneme-link";
import { fpExtname, fpIsAbsolute, fpIsInside, fpResolve } from "../../core/utils/file-path";
import { assertLocalEntryName } from "./local-entry-name";
import { hrefCompareKey } from "../../../shared/path-containment";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { TraitTypeId } from "../../core/traits";
import type { TreeTrashCapability } from "./tree-provider-capabilities";
import "./mnemeLinkTraits"; // side-effect: registers the MnemeLink TraitSet (LINK + IFileLink)

/** A provider path (address) or an item href (link); only a link starts with `mneme://`. */
const addressOf = (pathOrHref: string) => mnemeDocumentPath(pathOrHref) ?? pathOrHref;
const hrefOf = (pathOrHref: string) => toMnemeHref(addressOf(pathOrHref));

/**
 * ITreeProvider for a single Mneme root.
 *
 * Lists one level per call via the `tree` MCP tool with `depth: 1` (the
 * sidecar then returns only the requested node + its immediate children — the
 * tree view loads deeper levels lazily on expand). File nodes open as
 * `mneme://{root}/{path}` documents through the existing open pipeline;
 * directories are expand-only (the provider is not navigable).
 *
 * Every node `href` this provider emits is the encoded `mneme://` link, so a
 * dragged node carries an openable URL into a Link editor / clipboard. The MCP
 * tools take the `{root}/{path}` *address* (`addressOf`). `category` stays an
 * address so the tree view's `category + "/" + title` child-path
 * reconstruction is unaffected. See `shared/mneme-link`.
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
        this.sourceUrl = toMnemeHref(rootName);
    }

    /** Deletes of the tree go here; `deleteItem` removes permanently and is the fallback after a second question. */
    readonly trash: TreeTrashCapability = {
        moveToTrash: async (href) => api.moveToTrash(await this.requireLocalPath(href)),
    };

    async list(path: string): Promise<ILink[]> {
        const address = addressOf(path);
        const tree = await mnemeClient.tree(this.requireClient(), address);
        // A tool error rejects the call; null is an answer that is not JSON.
        if (!tree) throw new Error(`Mneme could not list "${address}".`);
        const entries = tree.entries;

        // Immediate children of `address` have absolute depth === the parent's
        // segment count (a child adds exactly one segment / one slash).
        const childDepth = address.split("/").length;
        const folders: ILink[] = [];
        const files: ILink[] = [];
        for (const e of entries) {
            if (e.depth !== childDepth) continue;
            const href = toMnemeHref(mnemeResourceAddress(e.uri));
            if (e.isDir) {
                folders.push({ title: e.name, href, category: address, tags: [], isDirectory: true });
            } else {
                const ext = fpExtname(e.name).toLowerCase();
                files.push({ title: e.name, href, category: address, tags: ext ? [ext] : [], isDirectory: false });
            }
        }
        folders.sort((a, b) => a.title.localeCompare(b.title));
        files.sort((a, b) => a.title.localeCompare(b.title));
        return [...folders, ...files];
    }

    /** Strict: a failed lookup throws and is never read as "does not exist". The service resolves the
     *  address on the file system, so letter case counts as it does there. */
    async stat(path: string): Promise<ITreeStat> {
        const address = addressOf(path);
        if (!address.includes("/")) return { exists: true, isDirectory: true };
        const stat = await mnemeClient.stat(this.requireClient(), address);
        return { exists: stat.exists, isDirectory: stat.exists && stat.isDir, size: stat.size, mtime: stat.mtime };
    }

    /** The sidecar runs on this machine, so its names follow the local file system rules. */
    validateEntryName(name: string): void {
        assertLocalEntryName(name);
    }

    resolveLink(path: string): string {
        // Match list()'s canonical form so a freshly-created node's id (its href)
        // stays stable across the next tree refresh.
        return hrefOf(path);
    }

    getNavigationUrl(item: ILink): string {
        // Files open as mneme:// documents; directories expand in place (the
        // provider is not navigable), so they have no navigation URL. The href
        // is already the canonical qualified form.
        if (item.isDirectory) return "";
        return item.href;
    }

    async getNavigationUrlByHref(href: string): Promise<string> {
        return hrefOf(href);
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
     *  turned into the address for the `write` tool. */
    async addItem(item: Partial<ILink> & { href: string }): Promise<ILink> {
        const client = this.requireClient();
        await mnemeClient.write(client, addressOf(item.href), "");
        const name = item.title || addressOf(item.href).split("/").pop() || item.href;
        const ext = fpExtname(name).toLowerCase();
        return {
            title: name,
            href: hrefOf(item.href),
            category: item.category ?? "",
            tags: ext ? [ext] : [],
            isDirectory: false,
        };
    }

    /** Create an empty folder (≈ mkdir -p). */
    async mkdir(path: string): Promise<void> {
        const client = this.requireClient();
        await mnemeClient.mkdir(client, addressOf(path));
    }

    /** Rename or move a file or folder (also serves DnD move). The `oldPath` arrives as the
     *  canonical href from the move dispatch and `newPath` as a `category`-derived address;
     *  both are turned into the address the `rename` tool expects. */
    async rename(oldPath: string, newPath: string): Promise<void> {
        const client = this.requireClient();
        await mnemeClient.rename(client, addressOf(oldPath), addressOf(newPath));
    }

    /** Delete a file, or a folder and everything under it (the `delete` tool is recursive). */
    async deleteItem(href: string): Promise<void> {
        const client = this.requireClient();
        await mnemeClient.delete(client, addressOf(href));
    }

    /** Import dropped files directly into `targetCategory`, a list path (a script may pass an href). Always `upload`
     *  (binary-safe, no extension sniffing); the mneme watcher/reconcile indexes any `.md` shortly after. One item
     *  never stops the others, and no item replaces a document other than the one of its own name. */
    async importFiles(items: IFileLink[], targetCategory: string): Promise<void> {
        const client = this.requireClient();
        const folder = addressOf(targetCategory);
        const taken = new Set<string>();
        const messages: string[] = [];
        for (const item of items) {
            const { name } = item;
            try {
                // A separator would write another document than the one the overwrite question compared.
                try { this.validateEntryName(name); } catch { throw new Error(t("menus.invalidName", { name })); }
                const key = hrefCompareKey(name);
                if (taken.has(key)) {
                    messages.push(t("menus.copyDuplicateName", { path: item.filePath ?? name, name }));
                    continue;
                }
                taken.add(key);
                const bytes = Buffer.from(await item.getBytes());
                await mnemeClient.upload(client, `${folder}/${name}`, bytes.toString("base64"));
            } catch (error) {
                messages.push(`${name}: ${errMessage(error)}`);
            }
        }
        if (messages.length) throw new Error(messages.join("\n"));
    }

    /** Live-refresh: rebuild the tree on any `resources/list_changed` (create/rename/delete),
     *  whether triggered by our own mutations or an external/agent change. */
    watch(callback: () => void): () => void {
        return mnemeConnection.onListChanged(callback);
    }

    /** The local path of an item below this root; the only place that maps an address to the disk.
     *  Refuses the root itself, the index folder and anything outside the root folder. */
    private async requireLocalPath(href: string): Promise<string> {
        const [rootName, ...segments] = addressOf(href).split("/");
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
