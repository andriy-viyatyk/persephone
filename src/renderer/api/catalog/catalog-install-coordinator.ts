import type { OnDemandCatalogEntry, OnDemandCatalogRelease, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { errMessage } from "../../../shared/utils";

export interface CatalogInstallSelection { source: OnDemandCatalogSourceResult; entry: OnDemandCatalogEntry; release: OnDemandCatalogRelease; }
export interface CatalogInstallOptions { sourceKey?: string; version?: string; }
export function sourceFor(sources: readonly OnDemandCatalogSourceResult[], sourceKey: string): OnDemandCatalogSourceResult | undefined {
    return sources.find((source) => source.sourceKey === sourceKey);
}
export function releaseFor(entry: OnDemandCatalogEntry, version?: string): OnDemandCatalogRelease | undefined {
    if (!version || version === "stable") return entry.stable;
    return entry.releases.find((release) => release.version === version);
}
export function selectCatalogInstall(
    sources: readonly OnDemandCatalogSourceResult[], id: string, options: CatalogInstallOptions = {},
): CatalogInstallSelection | undefined {
    const keys = options.sourceKey ? [options.sourceKey] : sources.map((source) => source.sourceKey);
    for (const key of keys) {
        const source = sourceFor(sources, key);
        if (!source || source.error) continue;
        const entry = source.entries.find((item) => item.id === id && (options.sourceKey !== undefined || item.primarySourceKey === key));
        const release = entry && releaseFor(entry, options.version);
        if (entry && release) return { source, entry, release };
    }
    return undefined;
}

/** Kind policies keep side effects local while sharing the install transaction boundary. */
export async function installCatalogItem<T>(policy: {
    install(): Promise<T>;
    validate(result: T): Promise<void>;
    record(result: T): Promise<void>;
    register(result: T): Promise<void>;
    refresh(): Promise<void>;
    rollback(result: T, error: unknown): Promise<void>;
}): Promise<T> {
    let result: T | undefined;
    try {
        result = await policy.install();
        await policy.validate(result);
        await policy.record(result);
        await policy.register(result);
        await policy.refresh();
        return result;
    } catch (error) {
        if (result !== undefined) {
            try { await policy.rollback(result, error); }
            catch (rollbackError) { throw new Error(`${errMessage(error)} Rollback failed: ${errMessage(rollbackError)}`, { cause: rollbackError }); }
        }
        throw error;
    }
}

export async function rollbackCatalogInstall(policy: {
    dropIndex(): Promise<void>;
    removeCreatedFolder(): Promise<void>;
    removeExpectedRecord(): Promise<void>;
    restorePolicy?(): Promise<void>;
}): Promise<void> {
    const failures: string[] = [];
    for (const [label, action] of [
        ["kind policy", policy.restorePolicy ?? (async () => undefined)], ["index", policy.dropIndex],
        ["folder", policy.removeCreatedFolder], ["record", policy.removeExpectedRecord],
    ] as const) {
        try { await action(); } catch (error) { failures.push(`${label}: ${errMessage(error)}`); }
    }
    if (failures.length) throw new Error(`Install rollback failed: ${failures.join("; ")}`);
}
