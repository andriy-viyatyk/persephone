import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { fpDirname, fpNormalizeForCompare } from "../../core/utils/file-path";
import { treePathSemantics, treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { joinTreeChild } from "./tree-path";
import { sameHref } from "./href-utils";

/** Parent path for a navigable provider root. Non-local provider paths use `/`. */
export function treeParentPath(provider: ITreeProvider, path: string): string {
    return treePathSemantics(provider).parent(path);
}

/** Display name for a provider path's final segment. */
export function treePathBasename(provider: ITreeProvider, path: string): string {
    return treePathSemantics(provider).basename(path);
}

/** Directory path expected by provider.list() for a folder item. */
export function treeItemListPath(provider: ITreeProvider, item: ITreeProviderItem): string {
    if (sameHref(item.href, provider.rootPath)) return provider.rootPath;
    return joinTreeChild(item.category, item.title);
}

/** Child path of `folder`: the provider's own join when it has a transfer capability, the generic join otherwise. */
export function joinTreeItemPath(provider: ITreeProvider, folder: string, name: string): string {
    return treeTransferCapability(provider)?.joinChild(folder, name) ?? joinTreeChild(folder, name);
}

/** Resolve a provider path to the corresponding href for scripting navigation. */
export function treePathHref(provider: ITreeProvider, path: string): string {
    if (sameTreePath(provider, path, provider.rootPath)) return provider.rootPath;
    return provider.resolveLink(path);
}

/** Provider path equality; file paths keep their platform semantics. */
export function sameTreePath(provider: ITreeProvider, left: string, right: string): boolean {
    return treePathSemantics(provider).same(left, right);
}

/** Local absolute hrefs for the ancestor folders between an item and the tree root. */
export function localTreeAncestorPaths(rootPath: string, href: string): string[] {
    const ancestors: string[] = [];
    let current = href;
    let parent = fpDirname(current);
    while (parent !== current && fpNormalizeForCompare(parent) !== fpNormalizeForCompare(rootPath)) {
        ancestors.unshift(parent);
        current = parent;
        parent = fpDirname(current);
    }
    return [rootPath, ...ancestors];
}
