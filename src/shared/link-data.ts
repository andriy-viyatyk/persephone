import type { ILinkData, StoredLinkData } from "../renderer/api/types/io.link-data";
import type { ILink } from "../renderer/api/types/io.tree";

export type { ILinkAction, ILinkData, StoredLinkData } from "../renderer/api/types/io.link-data";

/**
 * Create an ILinkData from a raw link string.
 *
 * @example
 * createLinkData("C:\\file.txt")
 * createLinkData("https://example.com", { target: "browser", browserMode: "incognito" })
 */
export function createLinkData(
    href: string,
    options?: Partial<Omit<ILinkData, "href" | "handled" | "action">>,
): ILinkData {
    return { handled: false, href, ...options };
}

/**
 * Convert an ILink to ILinkData.
 * Spreads all ILink fields so they survive the entire pipeline.
 *
 * @example
 * const data = linkToLinkData(link); // title, category, tags, imgSrc all preserved
 * await app.events.openRawLink.sendAsync(data);
 */
export function linkToLinkData(link: ILink): ILinkData {
    const data: ILinkData = { handled: false, ...link };
    // A link file or a site-extension link list cannot say how the page it opens is kept.
    delete data.sourceSession;
    return data;
}

/**
 * Extract an ILink from ILinkData, filling required defaults for missing fields.
 * Used when storing a link back into a `.link.json` collection.
 */
export function linkDataToLink(data: ILinkData): Omit<ILink, "title" | "href"> & {
    title: string | undefined;
    href: string | undefined;
} {
    return {
        id: data.id,
        title: data.title ?? data.url ?? data.href,
        href: data.url ?? data.href,
        category: data.category ?? "",
        tags: data.tags ?? [],
        isDirectory: data.isDirectory ?? false,
        imgSrc: data.imgSrc,
        size: data.size,
        mtime: data.mtime,
        target: data.target,
    };
}

/**
 * Strip ephemeral fields for persistence as sourceLink on pages.
 * Returns a new object — does not mutate the input.
 */
export function cleanForStorage(data: ILinkData): StoredLinkData {
    const {
        handled,
        pipe,
        action,
        pageId,
        openedPageId,
        revealLine,
        highlightText,
        fragment,
        diffFrom,
        diffTo,
        envNamespace,
        browserMode,
        browserPageId,
        browserTabMode,
        fallbackTarget,
        folderPath,
        sessionHandle,
        sourceSession,
        scriptCaller,
        waitForPageReady,
        ...stored
    } = data;
    if (stored.pipeDescriptor?.provider?.config) {
        const providerConfig = { ...stored.pipeDescriptor.provider.config };
        // What stays is the fact that the source needs a session (see `HttpProvider`).
        if (providerConfig.sessionHandle !== undefined) providerConfig.viaSession = true;
        delete providerConfig.sessionHandle;
        stored.pipeDescriptor = {
            ...stored.pipeDescriptor,
            provider: {
                ...stored.pipeDescriptor.provider,
                config: providerConfig,
            },
        };
    }
    return Object.fromEntries(
        Object.entries(stored).filter(([, value]) => value !== undefined),
    ) as StoredLinkData;
}
