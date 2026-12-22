import type { ILink, ITreeProvider } from "../../api/types/io.tree";
import { treePathSemantics } from "./tree-provider-capabilities";

/**
 * The ".." row a folder page shows above the items of a folder below the root. `href` is the parent's
 * list path. No provider lists it: it can be opened and dropped on, never selected or changed.
 */
export function parentRowFor(provider: ITreeProvider, category: string): ILink | undefined {
    const href = treePathSemantics(provider).parentWithin(provider.rootPath, category);
    return href === undefined ? undefined : { title: "..", href, category, tags: [], isDirectory: true };
}

/** True for that row, also for a copy of it (facade `items` -> `openItem`). */
export function isParentRowOf(provider: ITreeProvider, category: string, item: ILink): boolean {
    const row = parentRowFor(provider, category);
    return !!row && item.isDirectory && item.title === row.title && treePathSemantics(provider).same(row.href, item.href);
}
