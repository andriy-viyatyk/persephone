import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { fpDirname, fpNormalizeForCompare, isCaseOnlyNameChange } from "../../core/utils/file-path";
import { isIncremental, treePathSemantics, treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { toForwardSlashPath } from "../../../shared/platform";
import { t } from "../../../shared/i18n/t";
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

export interface NewChildOptions {
    /** The item being renamed; its own case-only change is not a clash. */
    renaming?: { name: string };
    /** `a/b` creates a chain; only the last segment must be free. */
    nested?: boolean;
}

/** The one rule for a new name in a folder: valid, and not taken. Returns the child's provider path. */
export async function resolveNewChild(
    provider: ITreeProvider, directory: string, name: string, options: NewChildOptions = {},
): Promise<string> {
    const transfer = treeTransferCapability(provider);
    const validate = transfer?.validateName
        ?? (provider as ITreeProvider & { validateEntryName?(entry: string): void }).validateEntryName?.bind(provider);
    const local = treePathSemantics(provider).kind === "local";
    // Without a validator (link collections) the items are not files and a name may be a URL.
    let segments = [name];
    if (validate) {
        if (options.nested) {
            segments = (local ? toForwardSlashPath(name) : name).replace(/\/+$/, "").split("/");
        }
        try {
            segments.forEach((segment) => validate(segment));
        } catch {
            throw new Error(t("menus.invalidName", { name }));
        }
    }
    const childPath = segments.reduce((folder, segment) => joinTreeItemPath(provider, folder, segment), directory);

    let taken: boolean;
    if (options.renaming && isCaseOnlyNameChange(options.renaming.name, name)) {
        const items = local && isIncremental(provider)
            ? await provider.listIncremental(directory)
            : await provider.list(directory);
        taken = items.some((item) => item.title === name);
    } else {
        taken = (transfer ? (await transfer.stat(childPath)).stat : await provider.stat(childPath)).exists;
    }
    if (taken) throw new Error(t("menus.nameAlreadyExists", { name }));
    return childPath;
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
