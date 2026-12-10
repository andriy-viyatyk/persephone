import { errMessage } from "../../shared/utils";
import { parseReleaseManifest } from "../../shared/board/board-checkout";
import type { NormalizedBoardManifest } from "../../shared/board/board-manifest-schema";
import { selectLatestCatalogReleases } from "../../shared/board/catalog-release";
import { compareVersions } from "../../shared/version-utils";
import type { CatalogBoardResult, CatalogRefreshResult, CatalogRefreshState, CatalogRelease } from "../../shared/board/catalog-result";
import type { CatalogSource } from "../../shared/board/catalog-source";
import { CatalogRepository, type CatalogRepositoryData } from "./catalog-repository";
import { CatalogResultStore } from "./result-store";
import { classifyCatalogError, redactCatalogErrorDetail, type CatalogErrorCode } from "../../shared/board/catalog-error";
import { GIT_FETCH_DEADLINE_MS } from "../git/git-runner";

function validateRelease(data: CatalogRepositoryData, location: CatalogRepositoryData["manifestLocations"][number]):
    { manifest: NormalizedBoardManifest } | { error: string } {
    if (location.error) return { error: location.error };
    if (!location.manifestBlobId) return { error: "board-manifest.json blob was not found." };
    const blobError = data.manifestErrors.get(location.manifestBlobId);
    if (blobError) return { error: blobError };
    const text = data.manifestTexts.get(location.manifestBlobId);
    if (text === undefined) return { error: "board-manifest.json blob is unavailable locally." };
    const parsed = parseReleaseManifest(text, location.version);
    return "error" in parsed ? { error: parsed.error } : { manifest: parsed.manifest };
}

function createRelease(data: CatalogRepositoryData, location: CatalogRepositoryData["manifestLocations"][number], tagInfo: CatalogRepositoryData["tags"][number]): CatalogRelease {
    const outcome = validateRelease(data, location);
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
        ...("error" in outcome ? { error: outcome.error } : { manifest: outcome.manifest }),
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
                    if (!selected) delete release.manifest;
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
            return await this.repository.refresh(sourceKey, source, { deadlineMs: options.deadlineMs ?? GIT_FETCH_DEADLINE_MS });
        } catch (error) {
            if (!(error instanceof Error) || error.name !== "CorruptCatalogRepositoryError") throw error;
            await this.repository.removeRepository(sourceKey);
            return this.repository.refresh(sourceKey, source, { deadlineMs: options.deadlineMs ?? GIT_FETCH_DEADLINE_MS });
        }
    }
}

export const catalogRefreshFlow = new CatalogRefreshFlow(new CatalogRepository(), new CatalogResultStore());
