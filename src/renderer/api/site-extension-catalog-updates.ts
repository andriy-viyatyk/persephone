import { api } from "../../ipc/renderer/api";
import { catalogUpdateSurface, updateCandidate as sharedUpdateCandidate, sameRelease, updateCatalogItem } from "./catalog/catalog-update-coordinator";
import type { OnDemandCatalogRelease, OnDemandCatalogSourceResult } from "../../shared/catalog/catalog-result";
import { t } from "../../shared/i18n/t";
import { errMessage } from "../../shared/utils";
import { fpDirname } from "../core/utils/file-path";
import { showConfirmationDialog } from "./dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "./dialogs/dialog-buttons";
import { siteExtensionStore } from "./site-extensions";
import { siteExtensionOnDemandCatalog } from "./catalog/on-demand-catalog";
import { loadSiteExtensionCatalogInstalls, recordSiteExtensionCatalogUpdate, type CatalogInstallResult, type InstalledSiteExtensionCatalogRecord } from "./site-extension-catalog-install";
import type { CatalogCheckoutStatus } from "../../shared/catalog/catalog-checkout";

export interface SiteExtensionUpdateCandidate {
    record: InstalledSiteExtensionCatalogRecord;
    release: OnDemandCatalogRelease;
    sourceName: string;
}

export interface SiteExtensionCatalogSurface {
    records: InstalledSiteExtensionCatalogRecord[];
    updates: Map<string, SiteExtensionUpdateCandidate>;
    sourceNames: Map<string, string>;
}

function updateCandidate(record: InstalledSiteExtensionCatalogRecord, sources: readonly OnDemandCatalogSourceResult[]): SiteExtensionUpdateCandidate | undefined {
    return sharedUpdateCandidate(record, sources);
}

export async function findSiteExtensionCatalogUpdate(id: string): Promise<SiteExtensionUpdateCandidate | undefined> {
    await siteExtensionOnDemandCatalog.load();
    const record = (await loadSiteExtensionCatalogInstalls()).find((entry) => entry.id === id);
    return record ? updateCandidate(record, siteExtensionOnDemandCatalog.state.get().sources) : undefined;
}

/** Read installed catalog metadata and cached update offers when the tab opens. */
export async function loadSiteExtensionCatalogSurface(): Promise<SiteExtensionCatalogSurface> {
    const records = await loadSiteExtensionCatalogInstalls();
    try { await siteExtensionOnDemandCatalog.load(); }
    catch { return { records, updates: new Map(), sourceNames: new Map() }; }
    const sources = siteExtensionOnDemandCatalog.state.get().sources;
    const { updates, sourceNames } = catalogUpdateSurface(records, sources);
    return { records, updates, sourceNames };
}

async function showUpdateConfirmation(candidate: SiteExtensionUpdateCandidate, currentVersion: string): Promise<boolean> {
    const choice = await showConfirmationDialog({
        title: t("tools.siteExtensionCatalogUpdateTitle"),
        message: `${t("tools.siteExtensionCatalogUpdateConfirmation", {
            name: candidate.release.summary.name,
            installedVersion: currentVersion,
            version: candidate.release.version,
        })}\n${t("tools.catalogSource", { source: candidate.sourceName })}`,
        buttons: [dialogButton(t("tools.update")), dialogButton(DialogButton.cancel)],
    });
    return choice === t("tools.update");
}

async function statusFor(record: InstalledSiteExtensionCatalogRecord): Promise<CatalogCheckoutStatus> {
    return api.getCatalogItemStatus({ kind: record.kind, sourceKey: record.sourceKey, id: record.id,
        parent: fpDirname(record.root), root: record.root, path: record.path, commit: record.commit, treeHash: record.treeHash });
}

async function rollbackUpdate(record: InstalledSiteExtensionCatalogRecord): Promise<void> {
    await api.switchCatalogItem({ kind: record.kind, sourceKey: record.sourceKey, id: record.id,
        parent: fpDirname(record.root), root: record.root, path: record.path, commit: record.commit, treeHash: record.treeHash,
        ref: record.ref.kind === "branch" ? { kind: "branch" as const, branch: record.ref.branch, expectedCommit: record.commit }
            : { kind: "release" as const, tag: record.ref.tag, version: record.version, expectedCommit: record.commit } });
}

export async function updateSiteExtensionFromCatalog(id: string): Promise<CatalogInstallResult> {
    const candidate = await findSiteExtensionCatalogUpdate(id);
    if (!candidate) throw new Error("No newer stable release is available from the installed source.");
    const before = await statusFor(candidate.record);
    if (before.modified.length || before.deleted.length) throw new Error(t("tools.catalogLocalChanges"));
    if (!(await showUpdateConfirmation(candidate, candidate.record.version))) return { installed: false, reason: "cancelled" };

    const fresh = await siteExtensionOnDemandCatalog.refresh();
    const refreshed = updateCandidate(candidate.record, fresh);
    if (!refreshed || !sameRelease(candidate.release, refreshed.release)) throw new Error(t("tools.catalogTargetChanged"));
    const after = await statusFor(candidate.record);
    if (after.modified.length || after.deleted.length) throw new Error(t("tools.catalogLocalChanges"));
    const request = { kind: candidate.record.kind, sourceKey: candidate.record.sourceKey, id,
        parent: fpDirname(candidate.record.root), root: candidate.record.root, path: candidate.record.path,
        commit: candidate.record.commit, treeHash: candidate.record.treeHash,
        ref: { kind: "release" as const, tag: refreshed.release.tag, version: refreshed.release.version, expectedCommit: refreshed.release.commit } };
    let recordUpdated = false;
    let updatedRecord: InstalledSiteExtensionCatalogRecord | undefined;
    const result = await updateCatalogItem({
        switch: () => api.switchCatalogItem(request),
        validate: async (checkout) => {
            const listing = await siteExtensionStore.validateInstalled(id);
            if (listing.version !== refreshed.release.version || checkout.version !== refreshed.release.version
                || checkout.commit.toLowerCase() !== refreshed.release.commit.toLowerCase()) throw new Error(t("tools.catalogTargetChanged"));
        },
        record: async (checkout) => {
            updatedRecord = { ...candidate.record, version: checkout.version, ref: { kind: "release", tag: refreshed.release.tag }, commit: checkout.commit, treeHash: checkout.treeHash };
            await recordSiteExtensionCatalogUpdate(updatedRecord, candidate.record); recordUpdated = true;
        },
        refresh: async () => { siteExtensionStore.invalidate(id); await siteExtensionStore.list(); await loadSiteExtensionCatalogInstalls(); },
        rollback: async (_checkout, error) => {
        const failures: string[] = [];
        try { await rollbackUpdate(candidate.record); }
        catch (rollbackError) { failures.push(`checkout rollback: ${errMessage(rollbackError)}`); }
        if (recordUpdated && updatedRecord) {
            try { await recordSiteExtensionCatalogUpdate(candidate.record, updatedRecord); }
            catch (rollbackError) { failures.push(`record rollback: ${errMessage(rollbackError)}`); }
        }
        siteExtensionStore.invalidate(id);
        try { await siteExtensionStore.list(); } catch (rollbackError) { failures.push(`request-rule refresh: ${errMessage(rollbackError)}`); }
        if (failures.length) throw new Error(`Rollback failed: ${failures.join("; ")}`, { cause: error });
        },
    });
    return { installed: true, id, version: result.version };
}
