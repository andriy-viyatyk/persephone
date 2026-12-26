import fs from "node:fs/promises";
import path from "node:path";
import { CATALOG_ITEM_LINKED, type CatalogInstallRecord } from "../../shared/catalog/catalog-install";
import { codedError } from "../../shared/coded-error";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { getDataFolder, isPathInside } from "../core/utils";
import type { MappedCatalogCheckout } from "./catalog-checkout";
import { catalogIndexLocation, isNotFound } from "./catalog-index-store";
import { catalogRepositoryDirectory } from "./catalog-repository";

const NOT_ITEM_FOLDER = "Expected the real local item folder named by its catalog id.";

/** The checkout of a known item. Reads no file, so it works for a folder that is gone. */
export function locate(record: Pick<CatalogInstallRecord, "kind" | "id" | "sourceKey" | "root" | "path">): MappedCatalogCheckout {
    const repo = catalogRepositoryDirectory(record.sourceKey);
    const root = path.resolve(record.root);
    const { index, pin } = catalogIndexLocation(repo, record.kind, { path: root });
    return { repo, root, index, pin, sourceKey: record.sourceKey, itemId: record.id, itemPath: record.path,
        catalogKind: record.kind, rootKey: resolvedPathCompareKey(root) };
}

/** Whether an item folder may be written or deleted; throws for a folder that must not be touched. */
export async function assertSafeItemRoot(root: string, id: string): Promise<"present" | "missing"> {
    const info = await fs.lstat(root).catch((error: unknown): undefined => {
        if (isNotFound(error)) return undefined;
        throw error;
    });
    if (!info) return "missing";
    const resolved = path.resolve(root);
    if (info.isSymbolicLink()) throw codedError(CATALOG_ITEM_LINKED, resolved);
    if (!info.isDirectory()) throw new TypeError(NOT_ITEM_FOLDER);
    // Real paths are compared, so that a junction, a mapped drive or `subst` above the item stays allowed.
    const [real, realParent, realData] = await Promise.all(
        [resolved, path.dirname(resolved), getDataFolder()].map((value) => fs.realpath(value)));
    if (path.basename(resolved) !== id
        || resolvedPathCompareKey(real) !== resolvedPathCompareKey(path.join(realParent, id))
        || resolved === path.parse(resolved).root || real === path.parse(real).root
        || isPathInside(resolved, getDataFolder()) || isPathInside(real, realData)) throw new TypeError(NOT_ITEM_FOLDER);
    return "present";
}
