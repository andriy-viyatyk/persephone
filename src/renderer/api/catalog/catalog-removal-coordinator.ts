import { errMessage } from "../../../shared/utils";

export interface CatalogRemovalPolicy<R> {
    record: R;
    dropIndex(): Promise<void>;
    removeRecord(expected: R): Promise<boolean>;
    removeFolder(): Promise<void>;
    revoke?(): Promise<void>;
}

/** Apply the expected-record removal sequence and surface partial cleanup for retry. */
export async function removeCatalogItem<R>(policy: CatalogRemovalPolicy<R>): Promise<void> {
    const failures: string[] = [];
    if (policy.revoke) try { await policy.revoke(); } catch (error) { failures.push(`trust: ${errMessage(error)}`); }
    try { await policy.removeFolder(); } catch (error) { failures.push(`folder: ${errMessage(error)}`); }
    try { await policy.dropIndex(); } catch (error) { failures.push(`index: ${errMessage(error)}`); }
    if (!failures.length) {
        try { if (!(await policy.removeRecord(policy.record))) failures.push("record changed before removal"); }
        catch (error) { failures.push(`record: ${errMessage(error)}`); }
    }
    if (failures.length) throw new Error(`Catalog removal was incomplete: ${failures.join("; ")}`);
}

export const catalogInstallRemoval = removeCatalogItem;
