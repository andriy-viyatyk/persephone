import { compareVersions } from "../../shared/version-utils";
import { catalogErrorCodeOf, redactCatalogErrorDetail } from "../../shared/board/catalog-error";
import { annotateCatalogDuplicates } from "../../shared/catalog/catalog-result";
import type { OnDemandCatalogEntry, OnDemandCatalogKind, OnDemandCatalogRelease, OnDemandCatalogSourceResult } from "../../shared/catalog/catalog-result";
import { siteExtensionCatalogKind, toolsetCatalogKind } from "../../shared/catalog/catalog-kinds";
import { summarizeCatalogManifest } from "../../shared/catalog/catalog-summary";
import { selectLatestKindCatalogReleases } from "../../shared/catalog/catalog-release";
import { errMessage } from "../../shared/utils";
import { catalogOperationQueue } from "../board-catalog/catalog-operation-queue";
import { boardCatalogService } from "../board-catalog/catalog-service";
import { onDemandCatalogRepository } from "./on-demand-catalog-repository";
import type { CatalogRepositorySnapshot } from "./catalog-repository";

const catalogKindPolicy = {
    toolset: toolsetCatalogKind,
    siteExtension: siteExtensionCatalogKind,
} as const;

/** Read-only on-demand catalog projection. It shares source serialization with board operations. */
export class OnDemandCatalogService {
    async load(kind: OnDemandCatalogKind): Promise<OnDemandCatalogSourceResult[]> {
        if (kind !== "toolset" && kind !== "siteExtension") throw new TypeError("Invalid on-demand catalog kind.");
        const [sources, sourceEntries] = await Promise.all([
            boardCatalogService.listSources(),
            boardCatalogService.listBoardCatalogSources(),
        ]);
        const displayNames = new Map(sourceEntries.map((source) => [source.key, source.displayName]));
        const enabledSources = sources.filter((source) => source.enabled);
        const loaded = await Promise.all(enabledSources.map(async (source): Promise<OnDemandCatalogSourceResult | undefined> => {
            try {
                return await catalogOperationQueue.runSource(source.key, async () => {
                    let current;
                    try { current = await boardCatalogService.requireSource(source.key, { enabled: true }); }
                    catch (error) {
                        const unavailable = `Catalog source ${source.key} is disabled, not registered, or is being removed.`;
                        if (errMessage(error) === unavailable) return undefined;
                        throw error;
                    }
                    try {
                        const snapshot = await onDemandCatalogRepository.refresh(kind, current.key, current);
                        const entries = this.projectEntries(kind, snapshot);
                        return {
                            sourceKey: current.key,
                            sourceName: displayNames.get(current.key) ?? current.name ?? current.url,
                            catalogPresent: snapshot.catalogPresent,
                            entries,
                            loadedAt: new Date().toISOString(),
                            error: null,
                        };
                    } catch (error) {
                        return this.sourceError(current.key, displayNames.get(current.key) ?? current.name ?? current.url, error);
                    }
                });
            } catch (error) {
                return this.sourceError(source.key, displayNames.get(source.key) ?? source.name ?? source.url, error);
            }
        }));
        return annotateCatalogDuplicates(loaded.filter((result): result is OnDemandCatalogSourceResult => result !== undefined));
    }

    private sourceError(sourceKey: string, sourceName: string, error: unknown): OnDemandCatalogSourceResult {
        const message = redactCatalogErrorDetail(errMessage(error));
        return { sourceKey, sourceName, catalogPresent: null, loadedAt: new Date().toISOString(), entries: [], error: { code: catalogErrorCodeOf(error, message), message } };
    }

    private projectEntries(kind: OnDemandCatalogKind, snapshot: CatalogRepositorySnapshot): OnDemandCatalogEntry[] {
        const policy = catalogKindPolicy[kind];
        const locations = new Map(snapshot.manifestLocations.map((location) => [location.tag, location]));
        const releasesById = new Map<string, OnDemandCatalogRelease[]>();
        const releaseErrorsById = new Map<string, { tag: string; version: string; error: string }[]>();
        for (const tag of snapshot.tags) {
            const location = locations.get(tag.tag);
            if (!location) continue;
            const error = location.error ?? (location.manifestBlobId ? snapshot.manifestErrors.get(location.manifestBlobId) : undefined);
            const manifestText = location.manifestBlobId ? snapshot.manifestTexts.get(location.manifestBlobId) : undefined;
            if (error || !manifestText || !location.treeHash) {
                this.addReleaseError(releaseErrorsById, tag.id, { tag: tag.tag, version: tag.version, error: error ?? `${policy.manifestFile} is unavailable.` });
                continue;
            }
            try {
                const summary = summarizeCatalogManifest(policy, manifestText, tag.id, tag.version);
                const release = { tag: tag.tag, version: tag.version, commit: tag.commit, treeHash: location.treeHash, summary };
                const releases = releasesById.get(tag.id) ?? [];
                releases.push(release);
                releasesById.set(tag.id, releases);
            } catch (releaseError) {
                this.addReleaseError(releaseErrorsById, tag.id, {
                    tag: tag.tag,
                    version: tag.version,
                    error: redactCatalogErrorDetail(errMessage(releaseError)),
                });
            }
        }

        return snapshot.catalog.entries.map((catalogEntry) => {
            const releases = (releasesById.get(catalogEntry.id) ?? []).sort((left, right) => compareVersions(left.version, right.version));
            const selected = selectLatestKindCatalogReleases(
                releases.map((release) => release.tag), [catalogEntry.id], policy.formatTag,
            ).get(catalogEntry.id);
            const stable = selected?.stable ? releases.find((release) => release.tag === selected.stable?.tag) : undefined;
            const prerelease = selected?.prerelease ? releases.find((release) => release.tag === selected.prerelease?.tag) : undefined;
            const representative = stable ?? prerelease;
            const tagCommits = Object.create(null) as Record<string, string>;
            for (const release of releases) tagCommits[release.tag] = release.commit;
            return {
                id: catalogEntry.id,
                path: catalogEntry.path,
                name: representative?.summary.name ?? catalogEntry.id,
                description: representative?.summary.description ?? "",
                primarySourceKey: "",
                sourceCount: 1,
                ...(stable ? { stable } : {}),
                ...(prerelease ? { prerelease } : {}),
                releases,
                releaseErrors: releaseErrorsById.get(catalogEntry.id) ?? [],
                tagCommits,
            };
        });
    }

    private addReleaseError(
        byId: Map<string, { tag: string; version: string; error: string }[]>,
        id: string,
        error: { tag: string; version: string; error: string },
    ): void {
        const errors = byId.get(id) ?? [];
        errors.push(error);
        byId.set(id, errors);
    }
}

export const onDemandCatalogService = new OnDemandCatalogService();
