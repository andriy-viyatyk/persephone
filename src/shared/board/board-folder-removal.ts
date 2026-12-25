import { originFolderRemoval, type CatalogFolderRemoval, type CatalogInstallOrigin } from "../catalog/catalog-install";

/**
 * What Uninstall does with a board folder. Only publishing and Git write `source`, so a record without one and
 * without `origin` is a ZIP install. A Git record without `origin` proves nothing: a published board gets a
 * release tag, and an installed one can be on a branch or a commit.
 */
export function boardFolderRemoval(record: { origin?: CatalogInstallOrigin; source?: string }): CatalogFolderRemoval {
    return originFolderRemoval(record.origin) ?? (record.source === undefined ? "delete" : "keep-unknown");
}
