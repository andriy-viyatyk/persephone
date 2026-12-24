import type {
    ITreeProvider,
    ILink,
    IFileLink,
    ITreeStat,
    ITreeTagInfo,
    ICategorySegment,
} from "../../api/types/io.tree";
import type { TreeLinkCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { isInCategory, linkAsItem } from "./link-collection";
import { encodeCategoryLink, relativeCategorySegments } from "../../content/tree-providers/tree-provider-link";
import { getHostname } from "../../components/icons/favicon-cache";
import { fpBasename } from "../../core/utils/file-path";
import { fs } from "../../api/fs";
import type { ILinkSource, LinkItem } from "./linkTypes";
import { untranslated } from "../../../shared/i18n/t";

export class LinkTreeProvider implements ITreeProvider {
    readonly type = "link";
    readonly displayName: string;
    readonly sourceUrl: string;
    readonly rootPath = "";

    readonly navigable = false;
    readonly writable = true;
    readonly hasTags = true;
    readonly hasHostnames = true;
    readonly pinnable = true;

    /** The items are links, not files: two can share an href, so these take the item. */
    readonly links: TreeLinkCapability = {
        deleteLink: async (item) => {
            if (item.id !== undefined) await this.source.deleteLink(item.id, true);
        },
        moveLinks: async (items, category) => {
            for (const item of items) {
                if (item.id !== undefined) this.source.moveLinkToCategory(item.id, category);
            }
        },
    };

    constructor(
        private readonly source: ILinkSource,
        sourceUrl: string,
    ) {
        this.sourceUrl = sourceUrl;
        this.displayName = sourceUrl ? fpBasename(sourceUrl) : untranslated("Links");
    }

    get dragSourceId(): string {
        return this.source.dragSourceId;
    }

    // =========================================================================
    // List
    // =========================================================================

    async list(categoryPath: string): Promise<ILink[]> {
        const links = this.source.state.get().data.links;
        const prefix = categoryPath ? categoryPath + "/" : "";
        const subCategories = new Map<string, number>();
        // Track which sub-categories have deeper sub-categories
        const hasSubCategories = new Set<string>();
        const items: ILink[] = [];

        for (const link of links) {
            const cat = link.category || "";
            if (cat === categoryPath) {
                // Direct child — leaf link item
                items.push(this.linkToItem(link));
            } else if (isInCategory(cat, categoryPath)) {
                // Sub-category — extract direct child name
                const rest = cat.slice(prefix.length);
                const childName = rest.split("/")[0];
                subCategories.set(childName, (subCategories.get(childName) || 0) + 1);
                // Check if there are deeper levels (grandchild categories)
                if (rest.includes("/")) {
                    hasSubCategories.add(childName);
                }
            }
        }

        // Build directory items for sub-categories (sorted alphabetically)
        const dirItems: ILink[] = [];
        for (const [name, count] of [...subCategories.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            const fullCategory = prefix + name;
            const hasDirectItems = links.some(l => l.category === fullCategory);
            dirItems.push({
                title: name,
                href: fullCategory,
                category: categoryPath,
                tags: [],
                isDirectory: true,
                size: count,
                hasSubDirectories: hasSubCategories.has(name),
                hasItems: hasDirectItems,
            });
        }

        return [...dirItems, ...items];
    }

    // =========================================================================
    // Stat / Resolve
    // =========================================================================

    async stat(path: string): Promise<ITreeStat> {
        const { categoriesSize, data } = this.source.state.get();
        if (path in categoriesSize) {
            return { exists: true, isDirectory: true };
        }
        const link = data.links.find(l => l.href === path);
        if (link) {
            return { exists: true, isDirectory: false };
        }
        return { exists: false, isDirectory: false };
    }

    resolveLink(path: string): string {
        return path;
    }

    getNavigationUrl(item: ILink): string {
        if (item.isDirectory) {
            return encodeCategoryLink({ type: this.type, url: this.sourceUrl, category: item.href });
        }
        return item.href;
    }

    async getNavigationUrlByHref(href: string): Promise<string> {
        const s = await this.stat(href);
        if (s.isDirectory) {
            return encodeCategoryLink({ type: this.type, url: this.sourceUrl, category: href });
        }
        return href;
    }

    getCategorySegments(category: string): ICategorySegment[] {
        return relativeCategorySegments(category);
    }

    // =========================================================================
    // Write operations
    // =========================================================================

    async addItem(item: Partial<ILink> & { href: string }): Promise<ILink> {
        const newLink = this.source.addLink({
            title: item.title,
            href: item.href,
            category: item.category,
            tags: item.tags,
            imgSrc: item.imgSrc,
        });
        return this.linkToItem(newLink);
    }

    async updateItem(href: string, changes: Partial<ILink>): Promise<ILink> {
        const link = this.source.state.get().data.links.find(l => l.href === href);
        if (!link) throw new Error(`Link not found: ${href}`);
        const { title, href: nextHref, category, tags } = changes;
        this.source.updateLink(link.id, {
            title,
            href: nextHref,
            category,
            tags,
            // A key that is present clears the field, so pass imgSrc only when the caller did.
            ...("imgSrc" in changes ? { imgSrc: changes.imgSrc } : {}),
        });
        const updated = this.source.getLinkById(link.id);
        return this.linkToItem(updated);
    }

    async deleteItem(href: string): Promise<void> {
        const link = this.source.state.get().data.links.find(l => l.href === href);
        if (link) {
            await this.source.deleteLink(link.id, true);
        }
    }

    async moveToCategory(hrefs: string[], targetCategory: string): Promise<void> {
        for (const href of hrefs) {
            const link = this.source.state.get().data.links.find(l => l.href === href);
            if (link) {
                this.source.moveLinkToCategory(link.id, targetCategory);
            }
        }
    }

    /**
     * Import dropped files/folders as links under `targetCategory`. Each file with a
     * local path becomes a link to that path; folders are scanned recursively by the
     * editor's `importLinks`. Items without a `filePath` (e.g. a Mneme node, which has
     * bytes but no local path) are skipped. Duplicate hrefs are moved into the target
     * category rather than duplicated.
     */
    async importFiles(items: IFileLink[], targetCategory: string): Promise<void> {
        const withPath = items.filter(i => i.filePath);
        if (!withPath.length) return;

        const links: ILink[] = [];
        for (const item of withPath) {
            let isDirectory = false;
            try {
                isDirectory = (await fs.stat(item.filePath)).isDirectory;
            } catch {
                // Unreadable path — treat as a plain file link.
            }
            links.push({
                title: item.name || fpBasename(item.filePath),
                href: item.filePath,
                category: targetCategory,
                tags: [],
                isDirectory,
            });
        }

        await this.source.importLinks(links, { moveExistingToCategory: targetCategory });
    }

    /**
     * Import links dragged from another collection (e.g. a Link editor in another
     * window) under `targetCategory`. Stores link metadata as-is by href (no byte
     * copy); folders are scanned recursively and duplicate hrefs are moved into the
     * target category rather than duplicated.
     */
    async importLinks(items: ILink[], targetCategory: string): Promise<void> {
        await this.source.importLinks(items, { moveExistingToCategory: targetCategory });
    }

    /**
     * Move an entire category sub-tree to a new parent.
     * All links whose category equals `sourcePath` or starts with `sourcePath/`
     * get their category prefix replaced.
     * Example: renameCategoryPath("A/B", "C") → "A/B"→"C/B", "A/B/D"→"C/B/D"
     */
    async renameCategoryPath(sourcePath: string, targetCategory: string): Promise<void> {
        await this.source.moveCategory(sourcePath, targetCategory);
    }

    // =========================================================================
    // Tags
    // =========================================================================

    getTags(): ITreeTagInfo[] {
        const { tags, tagsSize } = this.source.state.get();
        return tags.map(t => ({ name: t, count: tagsSize[t] || 0 }));
    }

    getTagItems(tag: string): ILink[] {
        const links = this.source.collection.linksWithTag(tag);

        // Empty tag = "All" — return all items (no filter)
        return links.map((link) => this.linkToItem(link));
    }

    // =========================================================================
    // Hostnames
    // =========================================================================

    getHostnames(): ITreeTagInfo[] {
        const { hostnames, hostnamesSize } = this.source.state.get();
        return hostnames.map(h => ({ name: h, count: hostnamesSize[h] || 0 }));
    }

    getHostnameItems(hostname: string): ILink[] {
        const links = this.source.state.get().data.links;
        return links
            .filter(l => getHostname(l.href) === hostname)
            .map(l => this.linkToItem(l));
    }

    // =========================================================================
    // Pinning
    // =========================================================================

    pin(href: string): void {
        const link = this.source.state.get().data.links.find(l => l.href === href);
        if (link) this.source.pinLink(link.id);
    }

    unpin(href: string): void {
        const link = this.source.state.get().data.links.find(l => l.href === href);
        if (link) this.source.unpinLink(link.id);
    }

    getPinnedItems(): ILink[] {
        return this.source.getPinnedLinks().map(l => this.linkToItem(l));
    }

    // =========================================================================
    // Watch
    // =========================================================================

    watch(callback: () => void): () => void {
        // Rebuild the tree ONLY when the structural input (`data.links`) changes —
        // add / edit / delete / move / import all replace the `links` reference
        // (immer copy-on-write). Transient UI state on the same editor
        // (selectedCategory / selectedTag / selectedHostname / searchText /
        // selectedLinkId / filteredLinks / derived category-tag-hostname lists)
        // must NOT trigger a rebuild: a full async `buildTree()` racing the Tree's
        // own expansion-toggle microtask is what made a category *label* click
        // (= toggle + setSelectedCategory) leave the chevron expanded while the
        // virtualized rows never refreshed. Selection highlight is driven
        // separately via the `selectedHref` prop, not by `watch`.
        const unsub = this.source.state.subscribe(
            () => callback(),
            (state) => state.data.links,
        );
        return unsub;
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    private linkToItem(link: LinkItem): ILink {
        return {
            ...linkAsItem(link),
            title: link.title || link.href,
            category: link.category || "",
            tags: link.tags || [],
            isDirectory: false,
        };
    }
}
