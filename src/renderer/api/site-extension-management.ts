import { fpDirname, fpIsInside, fpResolve } from "../core/utils/file-path";
import { fs } from "./fs";
import { siteExtensionStore, isValidSiteExtensionId, type SiteExtensionRecord } from "./site-extensions";
import { siteExtensionTrust } from "./site-extension-trust";
import type { SiteExtensionRemoveResult } from "./types/site-extensions";
import { DialogButton, dialogButton } from "./dialogs/dialog-buttons";
import { t } from "../../shared/i18n/t";
import { api } from "../../ipc/renderer/api";
import { getInstalledSiteExtensionCatalog, loadSiteExtensionCatalogInstalls, removeSiteExtensionCatalogInstall } from "./site-extension-catalog-install";
import { showConfirmationDialog } from "./dialogs/ConfirmationDialog";
import { removeCatalogItem } from "./catalog/catalog-removal-coordinator";

/** Resolve an extension folder while refusing ids that could escape the configured root. */
export async function siteExtensionFolder(id: string): Promise<string> {
    if (!isValidSiteExtensionId(id)) throw new Error("Invalid site extension id.");
    const root = await siteExtensionStore.getRoot();
    const folder = fpResolve(root, id);
    if (!fpIsInside(root, folder, { allowSame: false })) {
        throw new Error("Extension folder is outside the site extensions directory.");
    }
    return folder;
}

/**
 * Ask the user to trust an installed extension with the permissions it declares now, the same
 * disclosure the browser trust bar shows. Returns false when the user cancels.
 */
export async function confirmAndTrustSiteExtension(
    extension: Pick<SiteExtensionRecord, "id" | "name" | "hosts" | "fetchHosts" | "requestRules">,
): Promise<boolean> {
    const parts = [
        t("api.trustSiteExtensionConfirmation", { name: extension.name, hosts: extension.hosts.join(", ") }),
        extension.fetchHosts.length
            ? t("browser.siteExtensionFetchDisclosure", { hosts: extension.fetchHosts.join(", ") })
            : t("browser.siteExtensionNoFetchDisclosure"),
    ];
    if (extension.requestRules.length) parts.push(t("browser.siteExtensionRequestRulesDisclosure", {
        count: extension.requestRules.length,
        rules: extension.requestRules.map((rule) => rule.match).join(", "),
    }));
    const choice = await showConfirmationDialog({
        title: t("api.trustSiteExtensionTitle"),
        message: parts.join(" "),
        buttons: [dialogButton(DialogButton.yes), dialogButton(DialogButton.cancel)],
    });
    if (choice !== DialogButton.yes) return false;
    await siteExtensionTrust.trust(extension.id, extension.hosts, extension.fetchHosts, extension.requestRules);
    return true;
}

/** Confirm deletion, then remove the folder and revoke any existing user trust grant. */
export async function confirmAndRemoveSiteExtension(
    id: string,
    displayName?: string,
): Promise<SiteExtensionRemoveResult> {
    const folder = await siteExtensionFolder(id);
    const [stat, grant, listings] = await Promise.all([
        fs.stat(folder),
        Promise.resolve(siteExtensionTrust.get(id)),
        siteExtensionStore.list(),
    ]);
    if (!stat.exists && !grant) throw new Error(`Unknown site extension "${id}".`);

    const listing = listings.find((entry) => entry.id === id);
    const name = displayName?.trim()
        || (listing && listing.status !== "invalid" ? listing.name : undefined)
        || id;
    const choice = await showConfirmationDialog({
        title: t("api.removeSiteExtensionTitle"),
        message: t("api.removeSiteExtensionConfirmation", { name }),
        buttons: [dialogButton(DialogButton.delete), dialogButton(DialogButton.cancel)],
    });
    if (choice !== DialogButton.delete) return { removed: false, revokedTrust: false };

    await loadSiteExtensionCatalogInstalls();
    const catalogRecord = getInstalledSiteExtensionCatalog(id);
    if (catalogRecord) {
        const currentGrant = siteExtensionTrust.get(id);
        await removeCatalogItem({ record: catalogRecord,
            revoke: async () => { if (currentGrant) await siteExtensionTrust.revoke(id); },
            removeFolder: async () => { if (stat.exists) await fs.removeDir(folder, true); },
            dropIndex: () => api.dropCatalogItemIndex({ kind: catalogRecord.kind, sourceKey: catalogRecord.sourceKey,
                id, parent: fpDirname(catalogRecord.root), root: catalogRecord.root, path: catalogRecord.path }),
            removeRecord: async (expected) => !!(await removeSiteExtensionCatalogInstall(id, expected)),
        });
        siteExtensionStore.invalidate(id);
        await siteExtensionStore.list();
        return { removed: stat.exists, revokedTrust: !!currentGrant };
    }

    if (stat.exists) await fs.removeDir(folder, true);
    const revokedTrust = !!siteExtensionTrust.get(id);
    if (revokedTrust) await siteExtensionTrust.revoke(id);
    siteExtensionStore.invalidate(id);
    await siteExtensionStore.list();
    return { removed: stat.exists, revokedTrust };
}
