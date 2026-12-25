import { pointsToFolder } from "../../core/traits/linkTraits";
import type { IPageHost } from "../../api/pages/IPageHost";
import type { ITreeProvider, ILink } from "../../api/types/io.tree";
import { fpBasename, fpDirname } from "../../core/utils/file-path";
import type { ILinkData } from "../../../shared/link-data";
import type { BoardSourceContext } from "../../../shared/board-source-context";
import { createLinkData } from "../../../shared/link-data";
import { app } from "../../api/app";
import { afterPaint } from "../../core/utils/scheduling";
import { isBoardContextSourceId } from "../base/editor-ids";
import { treeActionPolicy } from "../../content/tree-providers/tree-provider-capabilities";
import { sameHref } from "../../components/tree-provider/href-utils";

const MAX_SOURCE_CONTEXT_ITEMS = 5_000;
const MAX_SOURCE_CONTEXT_BYTES = 1024 * 1024;
const MAX_SOURCE_CONTEXT_LABEL_LENGTH = 256;

export interface GetSiblingItemsOptions {
    page: Pick<IPageHost, "panelEditors">;
    sourceLink?: ILinkData;
    currentHref: string;
    include?: (item: ILink) => boolean;
    limit?: number;
}

/** Find the panel provider that supplied a navigation source id. */
export function findSourceProvider(page: Pick<IPageHost, "panelEditors">, sourceId?: string): ITreeProvider | null {
    if (!sourceId) return null;
    for (const editor of page.panelEditors) {
        if (!("treeProvider" in editor)) continue;
        const provider = (editor as { treeProvider?: ITreeProvider | null }).treeProvider;
        if (sourceId === "explorer" && provider && treeActionPolicy(provider).localFilesystem) return provider;
        if ((sourceId === "link-category" || sourceId === "link-tag") && provider?.type === "link") {
            return provider;
        }
    }
    return null;
}

/** Navigate to a sibling source item and keep its source panel selection in sync. */
export async function navigateToSourceItem(
    page: IPageHost,
    sourceLink: ILinkData,
    item: ILink,
): Promise<void> {
    const sourceId = sourceLink.sourceId;
    const provider = findSourceProvider(page, sourceId);
    if (!provider) return;

    if (sourceId === "explorer") {
        for (const editor of page.panelEditors) {
            if (!("treeProvider" in editor)) continue;
            const treeProvider = (editor as { treeProvider?: ITreeProvider | null }).treeProvider;
            if (treeProvider && treeActionPolicy(treeProvider).localFilesystem && "selectionState" in editor) {
                (editor as { selectionState: { set(value: { selectedHref: string }): void } })
                    .selectionState.set({ selectedHref: item.href });
            }
        }
    }

    const itemHref = item.href;
    await app.events.openRawLink.sendAsync(createLinkData(provider.getNavigationUrl(item), {
        pageId: page.id,
        sourceId,
        category: item.category,
        selectedTag: sourceId === "link-tag" ? sourceLink.selectedTag : undefined,
        target: item.target || undefined,
        title: item.title,
    }));

    // Update link panel selection AFTER navigation completes, so the navigation's own state changes
    // have reached the DOM before this second update lands.
    //
    // Owned by nobody on purpose. Navigation can REPLACE the editor that scheduled it, detaching
    // and disposing that editor before this callback runs. Editor-scoped scheduling is cancelled
    // by disposal, and a guard against the editor's page changing cannot pass. That is what stopped
    // Collections/Tags selection from following Video Player auto-advance. This callback
    // closes over the page and item, touches no editor state, and re-reads panelEditors after paint;
    // it remains safe to outlive the editor that scheduled it.
    afterPaint(() => {
        for (const editor of page.panelEditors) {
            if (!("treeProvider" in editor) || !("selectByHref" in editor)) continue;
            const treeProvider = (editor as { treeProvider?: ITreeProvider | null }).treeProvider;
            if ((sourceId === "link-category" || sourceId === "link-tag") && treeProvider?.type === "link") {
                (editor as { selectByHref(href: string): void }).selectByHref(itemHref);
            }
        }
    });
}

/** Enumerate siblings with the source selection rules of board source navigation, for `captureBoardSourceContext`. */
export async function getSiblingItems(
    options: GetSiblingItemsOptions,
): Promise<{ items: ILink[]; currentIndex: number } | null> {
    const { page, sourceLink, currentHref } = options;
    const provider = findSourceProvider(page, sourceLink?.sourceId);
    if (!provider) return null;

    let allItems: ILink[];
    if (sourceLink?.sourceId === "link-tag" && provider.getTagItems) {
        allItems = provider.getTagItems(sourceLink.selectedTag ?? "");
    } else {
        const localFilesystem = treeActionPolicy(provider).localFilesystem;
        const parentPath = localFilesystem
            ? fpDirname(currentHref || sourceLink?.href || "")
            : sourceLink?.category ?? provider.rootPath;
        if (!parentPath && localFilesystem) return null;
        allItems = await provider.list(parentPath);
    }

    const items = allItems.filter((item) => !pointsToFolder(item) && (options.include?.(item) ?? true));
    if (items.length === 0) return null;
    const current = currentHref || sourceLink?.href || "";
    return {
        items,
        currentIndex: items.findIndex((item) => sameHref(item.href, current)),
    };
}

function serializeSourceContext(context: BoardSourceContext): string {
    return JSON.stringify(context);
}

function contextBytes(context: BoardSourceContext): number {
    return new TextEncoder().encode(serializeSourceContext(context)).byteLength;
}

function limitDisplayText(value: string): string {
    return Array.from(value).slice(0, MAX_SOURCE_CONTEXT_LABEL_LENGTH).join("");
}

function buildContext(
    provider: ITreeProvider,
    sourceLink: ILinkData,
    currentHref: string,
    items: ILink[],
    start: number,
    end: number,
): BoardSourceContext {
    const sourceId = sourceLink.sourceId;
    const kind = sourceId === "explorer" ? "folder" : sourceId as "link-category" | "link-tag";
    const sourcePath = kind === "folder"
        ? fpDirname(currentHref || sourceLink.href || "")
        : provider.sourceUrl;
    const category = sourceId === "link-category" ? sourceLink.category ?? provider.rootPath : undefined;
    const tag = sourceId === "link-tag" ? sourceLink.selectedTag ?? "" : undefined;
    const label = kind === "folder"
        ? fpBasename(sourcePath)
        : kind === "link-tag"
            ? (tag || "All")
            : (category ? fpBasename(category) : provider.displayName);
    const boundedItems = items.slice(start, end).map((item) => ({
        href: item.href,
        title: limitDisplayText(item.title || item.href),
        ...(provider.type === "link" ? {
            ...(item.id !== undefined ? { id: item.id } : {}),
            category: item.category,
            tags: item.tags,
        } : {}),
        ...(item.target !== undefined ? { target: item.target } : {}),
    }));
    const currentIndex = items.findIndex((item) => sameHref(item.href, currentHref));
    const index = currentIndex >= start && currentIndex < end ? currentIndex - start : -1;
    return {
        kind,
        sourcePath,
        ...(category !== undefined ? { category } : {}),
        ...(tag !== undefined ? { tag } : {}),
        label: limitDisplayText(label),
        items: boundedItems,
        index,
    };
}

/** Capture a bounded, serializable source-panel snapshot for a board open. */
export async function captureBoardSourceContext(
    options: GetSiblingItemsOptions & { sourceLink: ILinkData },
): Promise<BoardSourceContext | undefined> {
    const { page, sourceLink, currentHref } = options;
    if (!isBoardContextSourceId(sourceLink.sourceId)) {
        return undefined;
    }
    const provider = findSourceProvider(page, sourceLink.sourceId);
    if (!provider) return undefined;
    let result: Awaited<ReturnType<typeof getSiblingItems>>;
    try {
        result = await getSiblingItems({ ...options, page, sourceLink, currentHref });
    } catch (error: unknown) {
        // The context is optional: a folder that cannot be listed must not stop the open.
        console.warn("Board source context unavailable", error);
        return undefined;
    }
    if (!result) return undefined;

    const all = result.items;
    const maxItems = Math.min(MAX_SOURCE_CONTEXT_ITEMS, Math.max(1, options.limit ?? MAX_SOURCE_CONTEXT_ITEMS));
    const currentIndex = result.currentIndex;
    const preferredStart = all.length <= maxItems
        ? 0
        : currentIndex >= 0
            ? Math.max(0, Math.min(currentIndex - Math.floor(maxItems / 2), all.length - maxItems))
            : 0;
    const preferredEnd = Math.min(all.length, preferredStart + maxItems);
    const context = buildContext(provider, sourceLink, currentHref, all, preferredStart, preferredEnd);
    if (contextBytes(context) <= MAX_SOURCE_CONTEXT_BYTES) return context;

    // If the complete list exceeds the serialized bound, shrink a contiguous window around
    // the opened item. A one-item context is the minimum useful snapshot.
    let low = 1;
    let high = preferredEnd - preferredStart - 1;
    let best: BoardSourceContext | undefined;
    while (low <= high) {
        const count = Math.floor((low + high) / 2);
        const start = currentIndex >= 0
            ? Math.max(0, Math.min(currentIndex - Math.floor(count / 2), all.length - count))
            : Math.min(preferredStart, all.length - count);
        const candidate = buildContext(provider, sourceLink, currentHref, all, start, start + count);
        if (contextBytes(candidate) <= MAX_SOURCE_CONTEXT_BYTES) {
            best = candidate;
            low = count + 1;
        } else {
            high = count - 1;
        }
    }
    return best;
}
