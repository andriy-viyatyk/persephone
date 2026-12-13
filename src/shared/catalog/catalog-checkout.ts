export type CatalogCheckoutRef =
    | { kind: "branch"; branch: string; expectedCommit: string }
    | { kind: "release"; tag: string; version: string; expectedCommit: string };

export type CatalogInstallRef = { kind: "branch"; branch: string } | { kind: "release"; tag: string };

export interface CatalogCheckoutStatus {
    commit: string;
    treeHash: string;
    modified: string[];
    deleted: string[];
    untracked: string[];
}

export interface CatalogInstallRequest {
    kind: import("./catalog-kind").CatalogKindId;
    sourceKey: string;
    id: string;
    parent: string;
    root: string;
    path: string;
}

export interface CatalogRecordedCheckoutRequest extends CatalogInstallRequest {
    commit: string;
    treeHash: string;
}

export interface CatalogReleaseCheckoutRequest extends CatalogInstallRequest {
    ref: CatalogCheckoutRef;
}

/** Tracked edits block a version switch; untracked files are deliberately preserved. */
export function hasTrackedCatalogChanges(status: Pick<CatalogCheckoutStatus, "modified" | "deleted">): boolean {
    return status.modified.length > 0 || status.deleted.length > 0;
}
