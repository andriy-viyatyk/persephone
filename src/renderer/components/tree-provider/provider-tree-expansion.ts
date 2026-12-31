import { hrefKey } from "./href-utils";
import { findNode, type TreeProviderNode } from "./tree-provider-node";

/** Which folders of a tree are open, also those that aren't loaded yet: they were open when the tree was saved. */
export class ProviderTreeExpansion {
    /** By key, with the href as the provider wrote it. */
    private readonly open = new Map<string, string>();

    get paths(): string[] {
        return [...this.open.values()];
    }

    has(href: string): boolean {
        return this.open.has(hrefKey(href));
    }

    /** Returns whether one of them was closed. */
    expand(hrefs: readonly string[]): boolean {
        const closed = hrefs.filter((href) => !this.has(href));
        for (const href of closed) this.open.set(hrefKey(href), href);
        return closed.length > 0;
    }

    /** Closes the folder and all in it, so that it shows its closed folders when it is opened again. */
    collapse(href: string, tree: TreeProviderNode | null): boolean {
        if (!this.open.delete(hrefKey(href))) return false;
        const closeIn = (node: TreeProviderNode): void => {
            for (const child of node.items ?? []) {
                this.open.delete(hrefKey(child.data.href));
                closeIn(child);
            }
        };
        const node = findNode(tree, href);
        if (node) closeIn(node);
        return true;
    }

    /** The root can't be closed. */
    collapseAll(rootPath: string): void {
        this.open.clear();
        this.expand([rootPath]);
    }

    /** The nodes in open folders, in the order of the rows. */
    visibleNodes(tree: TreeProviderNode | null): TreeProviderNode[] {
        const nodes: TreeProviderNode[] = [];
        const add = (node: TreeProviderNode): void => {
            nodes.push(node);
            if (node.data.isDirectory && this.has(node.data.href)) node.items?.forEach(add);
        };
        if (tree) add(tree);
        return nodes;
    }
}
