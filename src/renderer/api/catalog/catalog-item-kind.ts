import type { CatalogFolderRemoval, CatalogInstallRecord } from "../../../shared/catalog/catalog-install";
import type { OnDemandCatalogKindDescription } from "../../../shared/catalog/catalog-kind";
import type { OnDemandCatalogEntry, OnDemandCatalogKind, OnDemandCatalogRelease } from "../../../shared/catalog/catalog-result";
import type { MessageKey } from "../../../shared/i18n/en";

export type CatalogInstallResult = { installed: true; id: string; version: string } | { installed: false; reason: "cancelled" };
export type CatalogRemoveResult = { removed: true; id: string; revokedTrust: boolean; folderKept: boolean } | { removed: false; reason: "cancelled" };
export interface CatalogUpdateCandidate { record: CatalogInstallRecord; release: OnDemandCatalogRelease; sourceName: string; }

/** What differs between the on-demand catalog kinds; `CatalogItemLifecycle` owns the flows. */
export interface CatalogItemKind<Checked = unknown> {
    readonly kind: OnDemandCatalogKind;
    readonly descriptor: OnDemandCatalogKindDescription;
    readonly messages: {
        invalidId: string;
        noRelease: string;
        idConflict: "tools.toolsetCatalogIdConflict" | "tools.siteExtensionCatalogIdConflict";
        sourceDetach: MessageKey;
    };
    /** State the flows read; runs before the install records are read. */
    prepare(): Promise<void>;
    /** The folder the user confirms. */
    targetRoot(id: string): Promise<string>;
    assertInstallable(name: string, root: string): Promise<void>;
    confirmInstall(entry: OnDemandCatalogEntry, sourceName: string, release: OnDemandCatalogRelease): Promise<boolean>;
    /** Returns "put the trust of this item back as it is now". */
    captureTrust(id: string, root: string): () => Promise<void>;
    checkInstalled(record: CatalogInstallRecord, release: OnDemandCatalogRelease, action: "install" | "update"): Promise<Checked>;
    grantTrust(record: CatalogInstallRecord, checked: Checked): Promise<void>;
    confirmUpdate(candidate: CatalogUpdateCandidate): Promise<boolean>;
    /** Asks and re-checks; false means cancelled. */
    confirmRemove(record: CatalogInstallRecord, removal: CatalogFolderRemoval): Promise<boolean>;
    /** True when a grant was removed. Only for a kind whose permission main does not end with the folder. */
    revokeTrust?(record: CatalogInstallRecord): Promise<boolean>;
    /** True when the kind's own list cannot show this installed item, so that Search has to offer Remove. */
    isUnlisted?(record: CatalogInstallRecord): boolean;
    /** Calls `listener` when what `isUnlisted` reads changes. */
    subscribeListing?(listener: () => void): () => void;
    /** The kind's own list. */
    refresh(id?: string): Promise<void>;
    /** The local item to publish or review. */
    findLocal(id: string): Promise<{ id: string; root: string }>;
    registerPublished(record: CatalogInstallRecord): Promise<void>;
}
