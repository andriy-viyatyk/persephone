import { fpIsInside, fpResolve } from "../../core/utils/file-path";
import { fs } from "../fs";
import { siteExtensionStore, isValidSiteExtensionId, type SiteExtensionRecord } from "./site-extensions";
import { siteExtensionTrust } from "./site-extension-trust";
import type { SiteExtensionRemoveResult } from "../types/site-extensions";
import { DialogButton, dialogButton } from "../dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";
import { showConfirmationDialog } from "../dialogs/ConfirmationDialog";
import { catalogLifecycles } from "../catalog/catalog-lifecycles";
import { askSiteExtensionRemoval } from "../catalog/site-extension-catalog-item";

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

/** Confirm, then remove the extension and its trust grant; a folder published from this computer stays. */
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

    // A catalog item is removed by its lifecycle, which asks the question itself.
    const lifecycle = catalogLifecycles.siteExtension;
    if (await lifecycle.record(id)) {
        const result = await lifecycle.uninstall(id);
        if (result.removed !== true) return { removed: false, revokedTrust: false };
        return { removed: result.folderKept ? false : stat.exists, revokedTrust: result.revokedTrust,
            ...(result.folderKept ? { folderKept: true } : {}) };
    }

    const listing = listings.find((entry) => entry.id === id);
    const name = displayName?.trim()
        || (listing && listing.status !== "invalid" ? listing.name : undefined)
        || id;
    if (!(await askSiteExtensionRemoval(name, folder, "delete"))) return { removed: false, revokedTrust: false };

    if (stat.exists) await fs.removeDir(folder, true);
    const revokedTrust = !!siteExtensionTrust.get(id);
    if (revokedTrust) await siteExtensionTrust.revoke(id);
    siteExtensionStore.invalidate(id);
    await siteExtensionStore.list();
    return { removed: stat.exists, revokedTrust };
}
