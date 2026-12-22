import type { CatalogCheckoutRef, CatalogInstallRef } from "./catalog-checkout";
import type { OnDemandCatalogKind } from "./catalog-result";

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

export function sameCatalogInstall(a?: CatalogInstallRecord, b?: CatalogInstallRecord): boolean {
    if (!a || !b) return a === b;
    return a.kind === b.kind && a.id === b.id && a.sourceKey === b.sourceKey && a.root === b.root
        && a.path === b.path && a.version === b.version && a.commit === b.commit && a.treeHash === b.treeHash
        && sameRef(a.ref, b.ref);
}

function sameRef(a: CatalogInstallRef, b: CatalogInstallRef): boolean {
    if (a.kind === "branch") return b.kind === "branch" && a.branch === b.branch;
    return b.kind === "release" && a.tag === b.tag;
}
