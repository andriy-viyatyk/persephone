import type { CatalogFolderRemoval, CatalogInstallRecord } from "../../../shared/catalog/catalog-install";
import { siteExtensionCatalogKind } from "../../../shared/catalog/catalog-kinds";
import type { OnDemandCatalogEntry, OnDemandCatalogRelease } from "../../../shared/catalog/catalog-result";
import { t } from "../../../shared/i18n/t";
import { resolvedPathCompareKey } from "../../../shared/path-containment";
import { sameSiteExtensionRequestRules } from "../../../shared/site-extension-request-rules";
import { fpBasename, fpDirname } from "../../core/utils/file-path";
import { showConfirmationDialog } from "../dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../dialogs/dialog-buttons";
import { sameSiteExtensionHostSet, siteExtensionTrust } from "../site-extensions/site-extension-trust";
import { siteExtensionStore, type SiteExtensionRecord } from "../site-extensions/site-extensions";
import type { CatalogItemKind, CatalogUpdateCandidate } from "./catalog-item-kind";

/** The removal question of a site extension, with or without a catalog record. */
export async function askSiteExtensionRemoval(name: string, folder: string, removal: CatalogFolderRemoval): Promise<boolean> {
    const messageKey = removal === "delete" ? "api.removeSiteExtensionConfirmation"
        : removal === "keep-published" ? "tools.catalogRemoveKeepPublished" : "tools.catalogRemoveKeepUnknown";
    const confirm = removal === "delete" ? DialogButton.delete : DialogButton.remove;
    const choice = await showConfirmationDialog({
        title: t("api.removeSiteExtensionTitle"),
        message: t(messageKey, { name, path: folder }),
        buttons: [dialogButton(confirm), dialogButton(DialogButton.cancel)],
    });
    return choice === confirm;
}

function permissionSetsMatch(record: SiteExtensionRecord, release: OnDemandCatalogRelease): boolean {
    return release.summary.kind === "siteExtension"
        && sameSiteExtensionHostSet(record.hosts, release.summary.hosts)
        && sameSiteExtensionHostSet(record.fetchHosts, release.summary.fetchHosts)
        && sameSiteExtensionRequestRules(record.requestRules, release.summary.requestRules);
}

async function targetRoot(id: string): Promise<string> {
    return siteExtensionStore.folderFor(id, await siteExtensionStore.getRoot());
}

/** Reading the folder again also binds it in main, should the setting have changed during the question. */
async function assertInstallable(_name: string, root: string): Promise<void> {
    if (resolvedPathCompareKey(await targetRoot(fpBasename(root))) !== resolvedPathCompareKey(root)) {
        throw new Error("The site extensions folder changed while confirming the installation.");
    }
}

async function confirmInstall(entry: OnDemandCatalogEntry, sourceName: string, release: OnDemandCatalogRelease): Promise<boolean> {
    if (release.summary.kind !== "siteExtension") throw new Error("The selected release is not a site extension.");
    const hosts = `${t("tools.hosts")} ${release.summary.hosts.join(", ")}`;
    const fetchHosts = `${t("tools.fetchHosts")} ${release.summary.fetchHosts.join(", ") || t("tools.noFetchHosts")}`;
    const requestRules = `${t("tools.requestRules")} ${release.summary.requestRules.map((rule) => `${rule.action}: ${rule.match}`).join("; ") || t("tools.noRequestRules")}`;
    const choice = await showConfirmationDialog({
        title: t("tools.siteExtensionCatalogInstallTitle"),
        message: `${t("tools.siteExtensionCatalogInstallConfirmation", { name: entry.name, version: release.version, source: sourceName })}\n${t("tools.catalogSource", { source: sourceName })}\n${hosts}\n${fetchHosts}\n${requestRules}`,
        buttons: [dialogButton(t("tools.install")), dialogButton(DialogButton.cancel)],
    });
    return choice === t("tools.install");
}

function captureTrust(id: string, root: string): () => Promise<void> {
    const prior = siteExtensionTrust.get(id);
    return async () => {
        // Grants belong to the bound folder: leave them alone when it is no longer the item's.
        if (resolvedPathCompareKey(await siteExtensionStore.getRoot()) !== resolvedPathCompareKey(fpDirname(root))) return;
        if (prior) {
            await siteExtensionTrust.trust(id, prior.hosts, prior.fetchHosts, prior.requestRules);
            if (!prior.enabled) await siteExtensionTrust.setEnabled(id, false);
        } else await siteExtensionTrust.revoke(id);
        siteExtensionStore.invalidate(id);
    };
}

async function checkInstalled(record: CatalogInstallRecord, release: OnDemandCatalogRelease, action: "install" | "update"): Promise<SiteExtensionRecord> {
    const installed = await siteExtensionStore.validateInstalled(record.id);
    if (installed.version !== release.version || record.version !== release.version
        || record.commit.toLowerCase() !== release.commit.toLowerCase()
        // Not on update: changed permissions stay untrusted and the browser asks again.
        || (action === "install" && !permissionSetsMatch(installed, release))) throw new Error(t("tools.catalogTargetChanged"));
    return installed;
}

async function confirmUpdate({ record, release, sourceName }: CatalogUpdateCandidate): Promise<boolean> {
    const choice = await showConfirmationDialog({
        title: t("tools.siteExtensionCatalogUpdateTitle"),
        message: `${t("tools.siteExtensionCatalogUpdateConfirmation", {
            name: release.summary.name,
            installedVersion: record.version,
            version: release.version,
        })}\n${t("tools.catalogSource", { source: sourceName })}`,
        buttons: [dialogButton(t("tools.update")), dialogButton(DialogButton.cancel)],
    });
    return choice === t("tools.update");
}

export const siteExtensionCatalogItem: CatalogItemKind<SiteExtensionRecord> = {
    kind: "siteExtension",
    descriptor: siteExtensionCatalogKind,
    messages: {
        invalidId: "Invalid site extension catalog id.",
        noRelease: "The selected site-extension release is not available in a successful catalog source.",
        idConflict: "tools.siteExtensionCatalogIdConflict",
        sourceDetach: "tools.siteExtensionCatalogSourceDetach",
    },
    // Main must know the bound folder before it lists the records.
    prepare: async () => {
        await siteExtensionStore.getRoot();
        await siteExtensionTrust.load();
    },
    targetRoot,
    assertInstallable,
    confirmInstall,
    captureTrust,
    checkInstalled,
    grantTrust: (record, installed) => siteExtensionTrust.trust(record.id, installed.hosts, installed.fetchHosts, installed.requestRules),
    confirmUpdate,
    confirmRemove: async (record, removal) => {
        const listing = (await siteExtensionStore.list()).find((entry) => entry.id === record.id);
        const name = listing && listing.status !== "invalid" ? listing.name : record.id;
        return askSiteExtensionRemoval(name, record.root, removal);
    },
    revokeTrust: async (record) => {
        await siteExtensionTrust.load();
        if (!siteExtensionTrust.get(record.id)) return false;
        await siteExtensionTrust.revoke(record.id);
        return true;
    },
    refresh: async (id) => {
        if (id) siteExtensionStore.invalidate(id);
        await siteExtensionStore.list();
    },
    findLocal: async (id) => {
        const listing = (await siteExtensionStore.list()).find((entry) => entry.id === id);
        if (!listing || listing.status !== "valid") throw new Error(`A valid site extension named "${id}" was not found.`);
        return { id, root: await targetRoot(id) };
    },
    // Publishing adopts the folder in place: its trust grant, or its absence, stays as the user left it.
    registerPublished: async () => undefined,
};
