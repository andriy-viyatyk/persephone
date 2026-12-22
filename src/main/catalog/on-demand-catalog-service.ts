import { compareVersions } from "../../shared/version-utils";
import { catalogErrorCodeOf, redactCatalogErrorDetail } from "../../shared/board/catalog-error";
import { annotateCatalogDuplicates } from "../../shared/catalog/catalog-result";
import type { OnDemandCatalogEntry, OnDemandCatalogKind, OnDemandCatalogRelease, OnDemandCatalogSourceResult } from "../../shared/catalog/catalog-result";
import { CATALOG_SOURCE_UNAVAILABLE } from "../../shared/catalog/catalog-install";
import { onDemandCatalogKinds } from "../../shared/catalog/catalog-kinds";
import { isCoded } from "../../shared/coded-error";
import type { RegisteredCatalogSource } from "../board-catalog/source-registry";
import { summarizeCatalogManifest } from "../../shared/catalog/catalog-summary";
import { selectLatestKindCatalogReleases } from "../../shared/catalog/catalog-release";
import { errMessage } from "../../shared/utils";
import { catalogOperationQueue } from "../board-catalog/catalog-operation-queue";
import { boardCatalogService } from "../board-catalog/catalog-service";
import { onDemandCatalogRepository } from "./on-demand-catalog-repository";
import type { CatalogRepositorySnapshot } from "./catalog-repository";

/**
 * Read-only on-demand catalog projection. It shares source serialization with board operations.
 * A disabled source is not loaded, so toolsets and site extensions are not installed or updated from it;
 * status, revert, uninstall, publish and release still work.
 */
export class OnDemandCatalogService {
    async load(kind: OnDemandCatalogKind): Promise<OnDemandCatalogSourceResult[]> {
        this.assertKind(kind);
        const [sources, sourceEntries] = await Promise.all([
            boardCatalogService.listSources(),
            boardCatalogService.listBoardCatalogSources(),
        ]);
        const displayNames = new Map(sourceEntries.map((source) => [source.key, source.displayName]));
        const enabledSources = sources.filter((source) => source.enabled);
        const loaded = await Promise.all(enabledSources.map(async (source): Promise<OnDemandCatalogSourceResult | undefined> => {
            const displayName = displayNames.get(source.key) ?? source.name ?? source.url;
            try {
                return await this.loadOne(kind, source, displayName);
            } catch (error) {
                if (isCoded(error) && error.code === CATALOG_SOURCE_UNAVAILABLE) return undefined;
                return this.sourceError(source.key, displayName, error);
            }
        }));
        return annotateCatalogDuplicates(loaded.filter((result): result is OnDemandCatalogSourceResult => result !== undefined));
    }

    /** One source only, so that no other repository is fetched. Throws when the source cannot be used. */
    async loadSource(kind: OnDemandCatalogKind, sourceKey: string): Promise<OnDemandCatalogSourceResult> {
        this.assertKind(kind);
        const source = await boardCatalogService.requireSource(sourceKey, { enabled: true });
        const entry = (await boardCatalogService.listBoardCatalogSources()).find((item) => item.key === sourceKey);
        return this.loadOne(kind, source, entry?.displayName ?? source.name ?? source.url);
    }

    private assertKind(kind: OnDemandCatalogKind): void {
        if (!Object.hasOwn(onDemandCatalogKinds, kind)) throw new TypeError("Invalid on-demand catalog kind.");
    }

    private loadOne(kind: OnDemandCatalogKind, source: RegisteredCatalogSource, displayName: string): Promise<OnDemandCatalogSourceResult> {
        return catalogOperationQueue.runSource(source.key, async () => {
            const current = await boardCatalogService.requireSource(source.key, { enabled: true });
            try {
                const snapshot = await onDemandCatalogRepository.refresh(kind, current.key, current);
                const entries = this.projectEntries(kind, snapshot);
                return {
                    sourceKey: current.key,
                    sourceName: displayName,
                    catalogPresent: snapshot.catalogPresent,
                    entries,
                    loadedAt: new Date().toISOString(),
                    error: null,
                };
            } catch (error) {
                return this.sourceError(current.key, displayName, error);
            }
        });
    }

    private sourceError(sourceKey: string, sourceName: string, error: unknown): OnDemandCatalogSourceResult {
        const message = redactCatalogErrorDetail(errMessage(error));
        return { sourceKey, sourceName, catalogPresent: null, loadedAt: new Date().toISOString(), entries: [], error: { code: catalogErrorCodeOf(error, message), message } };
    }

    private projectEntries(kind: OnDemandCatalogKind, snapshot: CatalogRepositorySnapshot): OnDemandCatalogEntry[] {
        const policy = onDemandCatalogKinds[kind];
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
