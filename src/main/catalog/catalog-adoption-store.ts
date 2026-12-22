import { JsonFileStore } from "../json-file-store";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../shared/board/catalog-source";
import { isGitObjectId } from "../../shared/git-object-id";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import type { CatalogInstallRef } from "../../shared/catalog/catalog-checkout";
import type { CatalogKindId } from "../../shared/catalog/catalog-kind";
import path from "node:path";

export interface CatalogAdoptionRecord {
    kind: Exclude<CatalogKindId, "board">;
    sourceKey: string;
    id: string;
    root: string;
    path: string;
    version: string;
    ref: CatalogInstallRef;
    commit: string;
    treeHash: string;
}

const store = new JsonFileStore<CatalogAdoptionRecord[]>("catalog-adoptions.json", {
    defaultValue: () => [],
    notice: "main.dataResetCatalogAdoptions",
    validate(raw) {
        if (!Array.isArray(raw)) return null;
        return raw.filter(isCatalogAdoptionRecord);
    },
});

function isCatalogAdoptionRecord(value: unknown): value is CatalogAdoptionRecord {
    if (!value || typeof value !== "object") return false;
    const item = value as Record<string, unknown>;
    if ((item.kind !== "toolset" && item.kind !== "siteExtension") || typeof item.id !== "string"
        || typeof item.sourceKey !== "string" || !isCatalogSourceKey(item.sourceKey)
        || typeof item.root !== "string" || !path.isAbsolute(item.root) || typeof item.path !== "string"
        || typeof item.version !== "string" || typeof item.commit !== "string" || !isGitObjectId(item.commit)
        || typeof item.treeHash !== "string" || !isGitObjectId(item.treeHash)
        || !isCatalogInstallRef(item.ref)) return false;
    try { return validateCatalogEntryPath(item.id, item.path, item.kind === "toolset" ? "toolset" : "site extension") === item.path; }
    catch { return false; }
}

function isCatalogInstallRef(value: unknown): value is CatalogInstallRef {
    if (!value || typeof value !== "object") return false;
    const ref = value as Record<string, unknown>;
    return (ref.kind === "branch" && typeof ref.branch === "string" && isValidCatalogBranch(ref.branch))
        || (ref.kind === "release" && typeof ref.tag === "string" && !!ref.tag);
}

export class CatalogAdoptionStore {
    async list(): Promise<CatalogAdoptionRecord[]> { return (await store.load()).value; }

    async find(kind: CatalogAdoptionRecord["kind"], sourceKey: string, id: string, root: string): Promise<CatalogAdoptionRecord | undefined> {
        return (await this.list()).find((record) => record.kind === kind && record.sourceKey === sourceKey
            && record.id === id && record.root.toLowerCase() === root.toLowerCase());
    }

    async record(entry: CatalogAdoptionRecord): Promise<void> {
        if (!isCatalogAdoptionRecord(entry)) throw new TypeError("Invalid catalog adoption record.");
        const entries = await this.list();
        const next = entries.filter((current) => !(current.kind === entry.kind && current.sourceKey === entry.sourceKey
            && current.id === entry.id && current.root.toLowerCase() === entry.root.toLowerCase()));
        next.push(entry);
        await store.save(next);
    }

    async remove(kind: CatalogAdoptionRecord["kind"], sourceKey: string, id: string, root: string): Promise<void> {
        const entries = await this.list();
        await store.save(entries.filter((entry) => !(entry.kind === kind && entry.sourceKey === sourceKey
            && entry.id === id && entry.root.toLowerCase() === root.toLowerCase())));
    }
}

export const catalogAdoptionStore = new CatalogAdoptionStore();
