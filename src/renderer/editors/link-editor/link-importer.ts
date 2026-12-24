import { app } from "../../api/app";
import { fpIsAbsolute, fpJoin, fpNormalizeForCompare, isPlainLocalPath } from "../../core/utils/file-path";
import type { ILink } from "../../api/types/io.tree";
import { pointsToFolder } from "../../core/traits/linkTraits";
import type { LinkItem } from "./linkTypes";

function linkIdentity(href: string): string {
    return isPlainLocalPath(href) ? fpNormalizeForCompare(href) : href.toLowerCase();
}

/** A dragged item's category counts only when it is a collection category, not the folder or URL of a file tree. */
function collectionCategory(category: string | undefined): string | undefined {
    if (!category || fpIsAbsolute(category) || /^[a-z][a-z0-9+.-]+:\/\//i.test(category)) return undefined;
    return category;
}

interface ScanResult {
    links: Partial<LinkItem>[];
    /** Names of dropped folders that are not folders on disk or could not be listed. */
    unreadable: string[];
    limitReached: boolean;
}

export interface LinkImportResult extends ScanResult {
    /** Links that exist already and belong in the target category. Nothing has been moved yet. */
    moves: { id: string; category: string }[];
}

export class LinkImporter {
    async prepare(
        items: ILink[],
        existingLinks: LinkItem[],
        targetCategory?: string,
        limit = 100,
    ): Promise<LinkImportResult> {
        const existingHrefs = new Set(existingLinks.map((link) => linkIdentity(link.href)));
        const directLinks: Partial<LinkItem>[] = [];
        const foldersToScan: ILink[] = [];
        const moves: LinkImportResult["moves"] = [];

        for (const item of items) {
            if (item.isDirectory) {
                foldersToScan.push({ ...item, category: targetCategory ?? collectionCategory(item.category) });
            } else {
                if (existingHrefs.has(linkIdentity(item.href))) {
                    if (targetCategory !== undefined) {
                        const existing = existingLinks.find(
                            (link) => linkIdentity(link.href) === linkIdentity(item.href),
                        );
                        if (existing && existing.category !== targetCategory) {
                            moves.push({ id: existing.id, category: targetCategory });
                        }
                    }
                    continue;
                }
                existingHrefs.add(linkIdentity(item.href));
                directLinks.push({
                    title: item.title || undefined,
                    href: item.href,
                    category: targetCategory ?? collectionCategory(item.category),
                    tags: item.tags?.length ? item.tags : undefined,
                    imgSrc: item.imgSrc,
                    target: item.target,
                    isDirectory: pointsToFolder(item),
                });
            }
        }

        const scanned = foldersToScan.length
            ? await this.scanFolders(foldersToScan, existingHrefs, limit)
            : { links: [], unreadable: [], limitReached: false };
        return {
            ...scanned,
            links: [...directLinks, ...scanned.links],
            moves,
        };
    }

    private async scanFolders(
        folders: ILink[],
        existingHrefs: Set<string>,
        limit: number,
    ): Promise<ScanResult> {
        const links: Partial<LinkItem>[] = [];
        const unreadable: string[] = [];
        const queue = [...folders];

        while (queue.length > 0) {
            const folder = queue.shift();
            let entries: { name: string; isDirectory: boolean }[];
            // A category or a virtual folder is not a disk folder, and a relative path is never read.
            if (!fpIsAbsolute(folder.href)) {
                unreadable.push(folder.title || folder.href);
                continue;
            }
            try {
                entries = await app.fs.listDirWithTypes(folder.href);
            } catch {
                unreadable.push(folder.title || folder.href);
                continue;
            }

            for (const entry of entries) {
                const fullPath = fpJoin(folder.href, entry.name);
                if (entry.isDirectory) {
                    queue.push({
                        title: entry.name,
                        href: fullPath,
                        category: folder.category,
                        tags: [],
                        isDirectory: true,
                    });
                    continue;
                }
                if (existingHrefs.has(linkIdentity(fullPath))) continue;
                existingHrefs.add(linkIdentity(fullPath));
                links.push({
                    title: entry.name,
                    href: fullPath,
                    category: folder.category,
                });
                if (limit > 0 && links.length >= limit) {
                    return { links, unreadable, limitReached: true };
                }
            }
        }

        return { links, unreadable, limitReached: false };
    }
}
