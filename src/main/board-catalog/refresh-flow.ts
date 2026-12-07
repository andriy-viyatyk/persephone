import { errMessage } from "../../shared/utils";
import { parseBoardManifest } from "../../shared/board/board-manifest-schema";
import { selectLatestCatalogReleases } from "../../shared/board/catalog-release";
import { compareVersions } from "../../shared/version-utils";
import type { CatalogBoardResult, CatalogRefreshResult, CatalogRefreshState, CatalogRelease } from "../../shared/board/catalog-result";
import type { CatalogSource } from "../../shared/board/catalog-source";
import { CatalogRepository, type CatalogRepositoryData } from "./catalog-repository";
import { CatalogResultStore } from "./result-store";
import { classifyCatalogError, redactCatalogErrorDetail, type CatalogErrorCode } from "../../shared/board/catalog-error";
import { CATALOG_FETCH_DEADLINE_MS } from "./catalog-git-runner";

function releaseError(data: CatalogRepositoryData, location: CatalogRepositoryData["manifestLocations"][number]): string | undefined {
    if (location.error) return location.error;
    if (!location.manifestBlobId) return "board-manifest.json blob was not found.";
    const blobError = data.manifestErrors.get(location.manifestBlobId);
    if (blobError) return blobError;
    const text = data.manifestTexts.get(location.manifestBlobId);
    if (text === undefined) return "board-manifest.json blob is unavailable locally.";
    let raw: unknown;
    try { raw = JSON.parse(text) as unknown; } catch { return "board-manifest.json does not contain valid JSON."; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "board-manifest.json must contain a JSON object.";
    const manifest = parseBoardManifest(raw);
    if (!manifest) return "board-manifest.json could not be normalized.";
    const rawVersion = (raw as Record<string, unknown>).version;
    if (typeof rawVersion !== "string" || rawVersion !== location.version) {
        return `Manifest version must exactly match tag version ${location.version}.`;
    }
    return undefined;
}

function createRelease(data: CatalogRepositoryData, location: CatalogRepositoryData["manifestLocations"][number], tagInfo: CatalogRepositoryData["tags"][number]): CatalogRelease {
    const error = releaseError(data, location);
    const manifestText = location.manifestBlobId ? data.manifestTexts.get(location.manifestBlobId) : undefined;
    let manifest: ReturnType<typeof parseBoardManifest> = null;
    if (!error && manifestText) {
        try { manifest = parseBoardManifest(JSON.parse(manifestText) as unknown); } catch { /* The release error already captures malformed JSON. */ }
    }
    return {
        id: location.id,
        version: location.version,
        tag: location.tag,
        commit: location.commit,
        ...(location.treeHash ? { treeHash: location.treeHash } : {}),
        ...(location.manifestBlobId ? { manifestBlobId: location.manifestBlobId } : {}),
        ...(tagInfo.date ? { date: tagInfo.date } : {}),
        ...(tagInfo.subject !== undefined ? { subject: tagInfo.subject } : {}),
        ...(tagInfo.body !== undefined ? { body: tagInfo.body } : {}),
        ...(error ? { error } : {}),
        ...(!error && manifest ? { manifest } : {}),
    };
}

export class CatalogRefreshFlow {
    constructor(
        private readonly repository: CatalogRepository,
        private readonly results: CatalogResultStore,
    ) {}

    async refresh(sourceKey: string, source: CatalogSource, options: { deadlineMs?: number } = {}): Promise<CatalogRefreshState> {
        const previous = await this.results.load(sourceKey);
        try {
            const data = await this.refreshRepository(sourceKey, source, options);
            const locationsByTag = new Map(data.manifestLocations.map((location) => [location.tag, location]));
            const releasesByBoard = new Map<string, CatalogRelease[]>();
            for (const tag of data.tags) {
                const location = locationsByTag.get(tag.tag);
                if (!location) continue;
                const release = createRelease(data, location, tag);
                const releases = releasesByBoard.get(release.id) ?? [];
                releases.push(release);
                releasesByBoard.set(release.id, releases);
            }

            const boards: CatalogBoardResult[] = data.catalog.boards.map((board) => {
                const releases = (releasesByBoard.get(board.id) ?? []).sort((left, right) => compareVersions(right.version, left.version));
                const validTags = releases.filter((release) => !release.error).map((release) => release.tag);
                const latest = selectLatestCatalogReleases(validTags, [board.id]).get(board.id);
                const newestStable = latest?.stable?.version;
                const newestPrerelease = latest?.prerelease?.version;
                for (const release of releases) {
                    const selected = release.version === newestStable || release.version === newestPrerelease;
                    if (selected) {
                        const text = release.manifestBlobId ? data.manifestTexts.get(release.manifestBlobId) : undefined;
                        if (text) {
                            const normalized = parseBoardManifest(JSON.parse(text) as unknown);
                            if (normalized) release.manifest = normalized;
                        }
                    } else {
                        delete release.manifest;
                    }
                }
                return {
                    id: board.id,
                    path: board.path,
                    releases,
                    ...(newestStable ? { newestStable } : {}),
                    ...(newestPrerelease ? { newestPrerelease } : {}),
                };
            });

            const oldTags = previous.result?.tagCommits;
            const movedTags = oldTags ? Object.keys(data.tagCommits)
                .filter((tag) => Object.hasOwn(oldTags, tag) && oldTags[tag] !== data.tagCommits[tag])
                .sort().map((tag) => ({ tag, previousCommit: oldTags[tag], commit: data.tagCommits[tag] })) : [];
            const deletedTags = oldTags ? Object.keys(oldTags).filter((tag) => data.tagCommits[tag] === undefined)
                .sort().map((tag) => ({ tag, previousCommit: oldTags[tag] })) : [];
            const result: CatalogRefreshResult = {
                sourceKey,
                source,
                refreshedAt: new Date().toISOString(),
                branchCommit: data.branchCommit,
                boards,
                tagCommits: data.tagCommits,
                movedTags,
                deletedTags,
            };
            await this.results.save(sourceKey, { result });
            return { result };
        } catch (error) {
            const message = redactCatalogErrorDetail(errMessage(error));
            const code: CatalogErrorCode = typeof error === "object" && error !== null && "catalogErrorCode" in error
                && error.catalogErrorCode === "invalid-catalog" ? "invalid-catalog" : classifyCatalogError(message);
            const failure = { at: new Date().toISOString(), message, code };
            const state: CatalogRefreshState = {
                ...(previous.result ? { result: previous.result } : {}),
                lastError: failure,
            };
            try {
                await this.results.save(sourceKey, state);
            } catch (saveError) {
                const saveMessage = redactCatalogErrorDetail(errMessage(saveError));
                throw new Error(`Catalog refresh failed (${failure.message}) and its error state could not be persisted: ${saveMessage}`, { cause: saveError });
            }
            return state;
        }
    }

    async getLastResult(sourceKey: string): Promise<CatalogRefreshState> {
        return this.results.load(sourceKey);
    }

    private async refreshRepository(sourceKey: string, source: CatalogSource, options: { deadlineMs?: number }): Promise<CatalogRepositoryData> {
        try {
            return await this.repository.refresh(sourceKey, source, { deadlineMs: options.deadlineMs ?? CATALOG_FETCH_DEADLINE_MS });
        } catch (error) {
            if (!(error instanceof Error) || error.name !== "CorruptCatalogRepositoryError") throw error;
            await this.repository.removeRepository(sourceKey);
            return this.repository.refresh(sourceKey, source, { deadlineMs: options.deadlineMs ?? CATALOG_FETCH_DEADLINE_MS });
        }
    }
}

export const catalogRefreshFlow = new CatalogRefreshFlow(new CatalogRepository(), new CatalogResultStore());
