import path from "node:path";
import { CATALOG_TARGET_CHANGED } from "../../shared/catalog/catalog-install";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { codedError } from "../../shared/coded-error";
import { siteExtensionTrustService } from "../site-extensions/site-extension-trust-service";
import { getDataFolder } from "../core/utils";
import type { MappedCatalogCheckout } from "./catalog-checkout";
import { assertToolsetCheckoutTreesSafe } from "./toolset-checkout-policy";

interface CatalogInstallKind {
    /** The folder a new install of the item goes to. */
    itemRoot(id: string): Promise<string>;
    assertTreesSafe?(target: MappedCatalogCheckout, next: string, current?: string): Promise<void>;
}

export const catalogInstallKinds: Record<OnDemandCatalogKind, CatalogInstallKind> = {
    toolset: {
        itemRoot: async (id) => path.join(getDataFolder(), "tools", id),
        assertTreesSafe: assertToolsetCheckoutTreesSafe,
    },
    siteExtension: {
        itemRoot: async (id) => {
            const folder = await siteExtensionTrustService.getBoundFolder();
            if (folder === undefined) throw codedError(CATALOG_TARGET_CHANGED, "The site extensions folder is not known yet.");
            return path.join(folder, id);
        },
    },
};
