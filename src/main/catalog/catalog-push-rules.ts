import { CATALOG_ENTRY_GONE } from "../../shared/catalog/catalog-publish";
import { codedError } from "../../shared/coded-error";
import { errMessage } from "../../shared/utils";

export type CatalogPushAction = "Publish" | "Push" | "Release";

/** The repository has the change; `step` links this folder to it. Its failure is worded here and nowhere else. */
export async function finishAfterPush<T>(action: CatalogPushAction, step: () => Promise<T>): Promise<T> {
    try { return await step(); }
    catch (error) {
        throw new Error(`The change is in the repository, but this folder could not be linked: ${errMessage(error)} `
            + `Press ${action} again to finish; nothing is sent twice.`, { cause: error });
    }
}

/** Nothing is pushed for an item that the catalog at the branch tip does not list. */
export function requireListedEntry<T>(entry: T | undefined): T {
    if (entry === undefined) throw codedError(CATALOG_ENTRY_GONE, "The repository's catalog no longer lists this item. Nothing was pushed.");
    return entry;
}

/** A step after a pushed pull-request branch. Its failure is returned, not thrown: a retry would push a second branch. */
export async function pullRequestWarning(step: () => Promise<void>): Promise<string | undefined> {
    try { await step(); return undefined; }
    catch (error) { return errMessage(error); }
}
