import type { ITreeProviderItem } from "../../api/types/io.tree";
import { sameHref } from "./href-utils";

export interface TreeProviderNode {
    data: ITreeProviderItem;
    /** undefined = not loaded (lazy), [] = empty directory */
    items?: TreeProviderNode[];
}

export function toNode(item: ITreeProviderItem): TreeProviderNode {
    return {
        data: item,
        // directories: items = undefined (lazy), files: no items needed
    };
}

export function findNode(
    tree: TreeProviderNode | null | undefined,
    href: string,
    equals: (left: string, right: string) => boolean = sameHref,
): TreeProviderNode | null {
    if (!tree) return null;
    if (equals(tree.data.href, href)) return tree;
    if (tree.items) {
        for (const child of tree.items) {
            const found = findNode(child, href, equals);
            if (found) return found;
        }
    }
    return null;
}

/** Every node with this href, in tree order. */
export function findNodes(tree: TreeProviderNode | null | undefined, href: string): TreeProviderNode[] {
    if (!tree) return [];
    const own = sameHref(tree.data.href, href) ? [tree] : [];
    return own.concat(...(tree.items ?? []).map((child) => findNodes(child, href)));
}

export function findParent(tree: TreeProviderNode | null, href: string): TreeProviderNode | null {
    if (!tree || !tree.items) return null;
    for (const child of tree.items) {
        if (sameHref(child.data.href, href)) return tree;
        const found = findParent(child, href);
        if (found) return found;
    }
    return null;
}

/** Only the folder and those around it are other nodes afterwards; the others stay the same objects, and so do their rows. */
export function updateNodeChildren(
    node: TreeProviderNode,
    href: string,
    children: TreeProviderNode[],
): TreeProviderNode {
    if (sameHref(node.data.href, href)) {
        return { ...node, items: children };
    }
    if (!node.items) return node;
    const items = node.items.map(child => updateNodeChildren(child, href, children));
    return items.every((child, index) => child === node.items?.[index]) ? node : { ...node, items };
}
