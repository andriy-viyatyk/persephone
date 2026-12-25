import { resolvedPathCompareKey } from "../path-containment";
import type { CatalogCheckoutRef, CatalogInstallRef } from "./catalog-checkout";
import type { OnDemandCatalogKind } from "./catalog-result";

/** Who made the folder of an item: a catalog install, or the author who published it in place. */
export type CatalogInstallOrigin = "installed" | "published";

/** One installed on-demand catalog item, in the format of the installed-items files. */
export interface CatalogInstallRecord {
    kind: OnDemandCatalogKind;
    id: string;
    sourceKey: string;
    root: string;
    path: string;
    version: string;
    ref: CatalogInstallRef;
    commit: string;
    treeHash: string;
    /** Absent in a record written by an older version. */
    origin?: CatalogInstallOrigin;
}

export type CatalogFolderRemoval = "delete" | "keep-published" | "keep-unknown";

/** What a known origin says; undefined for a record written before the field existed. */
export function originFolderRemoval(origin: CatalogInstallOrigin | undefined): CatalogFolderRemoval | undefined {
    if (origin === "installed") return "delete";
    if (origin === "published") return "keep-published";
    return origin === undefined ? undefined : "keep-unknown";
}

/** What removing an item does with its folder. `toolsFolder` is where toolset installs go. */
export function catalogFolderRemoval(record: CatalogInstallRecord, toolsFolder: string): CatalogFolderRemoval {
    const root = resolvedPathCompareKey(record.root);
    const inTools = root.slice(0, root.lastIndexOf("/")) === resolvedPathCompareKey(toolsFolder);
    // A toolset is installed into the tools folder only: a record that says otherwise proves nothing.
    const known = originFolderRemoval(record.origin);
    if (known) return known === "delete" && record.kind === "toolset" && !inTools ? "keep-unknown" : known;
    // Only publishing in place writes a branch ref.
    if (record.ref.kind === "branch") return "keep-published";
    if (record.kind !== "toolset") return "keep-unknown";
    return inTools ? "delete" : "keep-published";
}

export interface CatalogInstallSnapshot {
    revision: number;
    records: CatalogInstallRecord[];
}

/** The release the caller saw and confirmed. */
export type CatalogReleaseRef = Extract<CatalogCheckoutRef, { kind: "release" }>;

export interface CatalogItemKey {
    kind: OnDemandCatalogKind;
    id: string;
}

export const CATALOG_TARGET_CHANGED = "CATALOG_TARGET_CHANGED";
export const CATALOG_LOCAL_CHANGES = "CATALOG_LOCAL_CHANGES";
export const CATALOG_INSTALLS_CHANGED = "CATALOG_INSTALLS_CHANGED";
export const CATALOG_FOLDER_EXISTS = "CATALOG_FOLDER_EXISTS";
export const CATALOG_ID_IN_USE = "CATALOG_ID_IN_USE";
export const CATALOG_SOURCE_UNAVAILABLE = "CATALOG_SOURCE_UNAVAILABLE";
export const CATALOG_ITEM_LINKED = "CATALOG_ITEM_LINKED";
export const CATALOG_LINKED_PATH = "CATALOG_LINKED_PATH";
export const CATALOG_ITEM_MOVED = "CATALOG_ITEM_MOVED";

export function sameCatalogInstall(a?: CatalogInstallRecord, b?: CatalogInstallRecord): boolean {
    if (!a || !b) return a === b;
    return a.kind === b.kind && a.id === b.id && a.sourceKey === b.sourceKey && a.root === b.root
        && a.path === b.path && a.version === b.version && a.commit === b.commit && a.treeHash === b.treeHash
        && a.origin === b.origin && sameRef(a.ref, b.ref);
}

function sameRef(a: CatalogInstallRef, b: CatalogInstallRef): boolean {
    if (a.kind === "branch") return b.kind === "branch" && a.branch === b.branch;
    return b.kind === "release" && a.tag === b.tag;
}
