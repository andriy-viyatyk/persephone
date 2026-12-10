import type { ILink, ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { t } from "../../../shared/i18n/t";
import {
    treeActionPolicy, treeTransferCapability, type TreeTransferCapability,
} from "../../content/tree-providers/tree-provider-capabilities";

/** An owned, page-independent source plus its transfer capability. */
export interface OwnedTreeSource {
    source: ITreeProvider;
    capability: TreeTransferCapability;
}

/** Message keys a caller may choose for "no usable owned source" (each entry point keeps its own wording). */
export type LiveSourceUnavailableKey =
    | "menus.treeClipboardSourceUnavailable"
    | "dialogs.treeTransferLiveSourceUnavailable";

export function toTreeLink(item: ITreeProviderItem): ILink {
    return {
        title: item.title,
        href: item.href,
        category: item.category,
        tags: [...item.tags],
        isDirectory: item.isDirectory,
        size: item.size,
        mtime: item.mtime,
    };
}

/** Create the owned clipboard source of `provider`, check it is a snapshot-capable source and assert it is
 *  available. A source that fails any step is disposed here; after success the caller owns disposal. */
export async function openOwnedTreeSource(
    provider: ITreeProvider,
    unavailableKey: LiveSourceUnavailableKey,
): Promise<OwnedTreeSource> {
    const owned = treeTransferCapability(provider)?.createClipboardSource?.();
    if (!owned) throw new Error(t(unavailableKey));
    const capability = treeTransferCapability(owned);
    if (!capability || treeActionPolicy(owned).clipboard !== "snapshot") {
        owned.dispose?.();
        throw new Error(t(unavailableKey));
    }
    try {
        await capability.assertAvailable();
    } catch (error: unknown) {
        owned.dispose?.();
        throw error;
    }
    return { source: owned, capability };
}

export interface LiveSelectionOptions {
    cut: boolean;
    /** Error text for an item that is gone or changed (each entry point keeps its own wording). */
    missingMessage: (name: string) => string;
}

/** Re-list the parents of `items` on `provider` and return the fresh link of each item; with `cut`, also check
 *  every item exists and has a deletion mode. Throws on the first failure. Never disposes `provider`. */
export async function verifyLiveSelection(
    provider: ITreeProvider,
    items: ILink[],
    options: LiveSelectionOptions,
): Promise<ILink[]> {
    const capability = treeTransferCapability(provider);
    if (!capability || treeActionPolicy(provider).clipboard !== "snapshot") {
        throw new Error(t("menus.treeClipboardSourceUnavailable"));
    }
    const parents = [...new Set(items.map((item) => item.category))];
    const listed = new Map<string, ILink>();
    for (const parent of parents) {
        for (const item of await provider.list(parent)) listed.set(item.href, item);
    }
    const verified = items.map((item) => {
        const fresh = listed.get(item.href);
        if (!fresh || fresh.title !== item.title || fresh.category !== item.category
            || fresh.isDirectory !== item.isDirectory) {
            throw new Error(options.missingMessage(item.title));
        }
        return fresh;
    });
    if (options.cut) {
        await capability.assertAvailable();
        for (const item of verified) {
            const path = capability.pathForLink(item);
            const { stat, kind } = await capability.stat(path);
            if (!stat.exists || !capability.deletionMode({ link: item, path, name: item.title, kind })) {
                throw new Error(t("menus.treeClipboardCutUnavailable"));
            }
        }
    }
    return verified;
}
