import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { treeActionPolicy } from "../../content/tree-providers/tree-provider-capabilities";
import { ProviderItemController } from "./provider-item-controller";
import { resolveDropTarget } from "./tree-drop-actions";
import { sameHref } from "./href-utils";

export interface TreeClipboardKeyDownOptions {
    event: KeyboardEvent;
    provider: ITreeProvider;
    selected: ITreeProviderItem[];
    primary?: ITreeProviderItem;
    copyItems: (items: ITreeProviderItem[], cut: boolean) => Promise<void>;
    paste: (directory: string) => Promise<void>;
    /** Overrides the paste target (the folder page pastes into its open folder). */
    pasteDirectory?: string;
    /** Default true; the folder page keeps its old preventDefault-only consume. */
    stopPropagation?: boolean;
}

export function handleTreeClipboardKeyDown(options: TreeClipboardKeyDownOptions): boolean {
    const { event, provider, selected, primary, copyItems, paste, pasteDirectory, stopPropagation = true } = options;
    if (ProviderItemController.isEditableTarget(event)
        || !event.ctrlKey || event.altKey || event.shiftKey) return false;
    const key = event.key.toLowerCase();
    if (key !== "c" && key !== "x" && key !== "v") return false;
    const policy = treeActionPolicy(provider);
    if (!policy.canCopy) return false;
    const consume = () => {
        event.preventDefault();
        if (stopPropagation) event.stopPropagation();
        return true;
    };

    if (key === "v") {
        if (!policy.canPaste) return false;
        void paste(pasteDirectory ?? (primary ? resolveDropTarget(provider, primary).path : provider.rootPath));
        return consume();
    }
    if (!selected.length) return false;
    const hasRoot = selected.some((item) => sameHref(item.href, provider.rootPath));
    if (hasRoot && key === "c" && !policy.canCopyRoot) return false;
    if (hasRoot && key === "x") return false;
    if (key === "x" && !policy.canCut) return false;
    void copyItems(selected, key === "x");
    return consume();
}
