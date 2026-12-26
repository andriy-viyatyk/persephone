import path from "node:path";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../shared/catalog/catalog-source";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import type { CatalogInstallRef } from "../../shared/catalog/catalog-checkout";
import { CATALOG_INSTALLS_CHANGED, sameCatalogInstall, type CatalogInstallRecord, type CatalogInstallSnapshot } from "../../shared/catalog/catalog-install";
import { onDemandCatalogKinds } from "../../shared/catalog/catalog-kinds";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { codedError } from "../../shared/coded-error";
import { isGitObjectId } from "../../shared/git-object-id";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";
import { JsonFileStore } from "../storage/json-file-store";
import { LockedList } from "../storage/locked-list";
import { openWindows } from "../windows/open-windows";

const FILES: Record<OnDemandCatalogKind, string> = {
    toolset: "installedToolsets.json",
    siteExtension: "installedSiteExtensions.json",
};

const LOCKED_MESSAGE = "The list of installed catalog items is locked by another program, so nothing was changed. Close that program and try again.";

interface KindList {
    readonly kind: OnDemandCatalogKind;
    readonly file: JsonFileStore<unknown[]>;
    readonly list: LockedList;
    /** The file's array as it is: entries this version cannot read are written back unchanged. */
    entries: unknown[];
}

function isInstallRef(value: unknown): value is CatalogInstallRef {
    if (!value || typeof value !== "object") return false;
    const ref = value as Record<string, unknown>;
    return (ref.kind === "branch" && typeof ref.branch === "string" && isValidCatalogBranch(ref.branch))
        || (ref.kind === "release" && typeof ref.tag === "string" && !!ref.tag);
}

/** The record as it is in the file (extra fields stay), or undefined when it is not one. */
function parseRecord(kind: OnDemandCatalogKind, entry: unknown): CatalogInstallRecord | undefined {
    if (!entry || typeof entry !== "object") return undefined;
    const item = entry as Record<string, unknown>;
    const descriptor = onDemandCatalogKinds[kind];
    if (item.kind !== kind || typeof item.id !== "string" || !descriptor.isValidId(item.id)
        || typeof item.sourceKey !== "string" || !isCatalogSourceKey(item.sourceKey)
        || typeof item.root !== "string" || !path.isAbsolute(item.root) || typeof item.path !== "string"
        || typeof item.version !== "string" || !isInstallRef(item.ref)
        || typeof item.commit !== "string" || !isGitObjectId(item.commit)
        || typeof item.treeHash !== "string" || !isGitObjectId(item.treeHash)) return undefined;
    try { if (validateCatalogEntryPath(item.id, item.path, descriptor.label) !== item.path) return undefined; }
    catch { return undefined; }
    return entry as CatalogInstallRecord;
}

/** An older record names its release in `tag`, and has no `origin`. */
function upgradeRecord(kind: OnDemandCatalogKind, entry: unknown): unknown {
    const upgraded = upgradeTag(kind, entry);
    const record = parseRecord(kind, upgraded);
    // Only publishing in place writes a branch ref; a later release would erase that clue.
    return record && record.origin === undefined && record.ref.kind === "branch"
        ? { ...record, origin: "published" } : upgraded;
}

function upgradeTag(kind: OnDemandCatalogKind, entry: unknown): unknown {
    if (!entry || typeof entry !== "object") return entry;
    const { tag, ...rest } = entry as Record<string, unknown>;
    if (typeof tag !== "string") return entry;
    const upgraded = { ...rest, ref: { kind: "release", tag } };
    return parseRecord(kind, upgraded) ? upgraded : entry;
}

function entryId(entry: unknown): unknown {
    return entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined;
}

export function catalogItemKey(kind: OnDemandCatalogKind, id: string): string {
    return `${kind}\0${id}`;
}

/** Whether the record's folder is a direct child of `folder`. */
export function isCatalogItemInFolder(record: CatalogInstallRecord, folder: string): boolean {
    return resolvedPathCompareKey(path.dirname(path.resolve(record.root))) === resolvedPathCompareKey(path.resolve(folder));
}

export function catalogInstallsChanged(): Error {
    return codedError(CATALOG_INSTALLS_CHANGED, "The installed catalog items changed. Refresh and try again.");
}

/** The installed toolsets and site extensions: one record per kind and id, and the files that hold them. */
export class CatalogInstallStore {
    private readonly queue = new SerialQueue();
    private readonly lists: Record<OnDemandCatalogKind, KindList> = {
        toolset: this.createList("toolset"),
        siteExtension: this.createList("siteExtension"),
    };
    /** Items being installed: their record is written but not yet shown. */
    private readonly hidden = new Set<string>();
    private siteExtensionFolder: string | undefined;
    private revision = 0;

    assertWritable(kind: OnDemandCatalogKind): Promise<void> {
        return this.queue.run(() => this.lists[kind].list.require());
    }

    /** Any record of the item, shown or not. */
    get(kind: OnDemandCatalogKind, id: string): Promise<CatalogInstallRecord | undefined> {
        return this.queue.run(async () => {
            await this.lists[kind].list.readNow();
            return this.find(kind, id);
        });
    }

    /** Every record of both kinds, shown or not. */
    list(): Promise<CatalogInstallRecord[]> {
        return this.queue.run(async () => {
            await this.readAll();
            return [...this.records("toolset"), ...this.records("siteExtension")];
        });
    }

    isShown(record: CatalogInstallRecord): boolean {
        if (this.hidden.has(catalogItemKey(record.kind, record.id))) return false;
        if (record.kind !== "siteExtension" || this.siteExtensionFolder === undefined) return true;
        return isCatalogItemInFolder(record, this.siteExtensionFolder);
    }

    snapshot(): Promise<CatalogInstallSnapshot> {
        return this.queue.run(async () => {
            await this.readAll();
            return this.current();
        });
    }

    /** Compare-and-swap of one item's record; `undefined` means "no record". */
    replace(kind: OnDemandCatalogKind, id: string, expected: CatalogInstallRecord | undefined,
        next: CatalogInstallRecord | undefined): Promise<void> {
        return this.queue.run(async () => {
            const state = this.lists[kind];
            await state.list.require();
            if (!sameCatalogInstall(this.find(kind, id), expected)) throw catalogInstallsChanged();
            // A new record replaces every entry with its id; a removal takes only the entries this version reads.
            const entries = state.entries.filter((entry) => next ? entryId(entry) !== id : parseRecord(kind, entry)?.id !== id);
            if (next) entries.push(next);
            await this.write(state, entries);
        });
    }

    hide(kind: OnDemandCatalogKind, id: string): () => void {
        const key = catalogItemKey(kind, id);
        this.hidden.add(key);
        this.changed();
        return () => {
            this.hidden.delete(key);
            this.changed();
        };
    }

    setSiteExtensionFolder(folder: string | undefined): void {
        const key = (value: string | undefined) => value === undefined ? undefined : resolvedPathCompareKey(path.resolve(value));
        if (key(folder) === key(this.siteExtensionFolder)) return;
        this.siteExtensionFolder = folder;
        this.changed();
    }

    /** Forget the items of a repository that the user confirmed; no folder is touched. */
    detach(kind: OnDemandCatalogKind, sourceKey: string, ids: readonly string[]): Promise<void> {
        return this.queue.run(async () => {
            const state = this.lists[kind];
            await state.list.require();
            const records = this.records(kind).filter((record) => record.sourceKey === sourceKey && this.isShown(record));
            const currentIds = records.map((record) => record.id).sort();
            const confirmedIds = [...ids].sort();
            if (currentIds.length !== confirmedIds.length || currentIds.some((id, index) => id !== confirmedIds[index])) {
                throw catalogInstallsChanged();
            }
            if (!records.length) return;
            const removed = new Set<unknown>(records);
            await this.write(state, state.entries.filter((entry) => !removed.has(entry)));
        });
    }

    removeSource(sourceKey: string): Promise<void> {
        return this.queue.run(async () => {
            const states = Object.values(this.lists);
            for (const state of states) await state.list.require();
            for (const state of states) {
                const entries = state.entries.filter((entry) => parseRecord(state.kind, entry)?.sourceKey !== sourceKey);
                if (entries.length !== state.entries.length) await this.write(state, entries);
            }
        });
    }

    private createList(kind: OnDemandCatalogKind): KindList {
        const file = new JsonFileStore<unknown[]>(FILES[kind], {
            defaultValue: () => [],
            notice: "main.dataResetCatalogInstalls",
            validate: (raw) => Array.isArray(raw) ? raw : null,
        });
        const state: KindList = {
            kind,
            file,
            entries: [],
            list: new LockedList({
                queue: this.queue,
                read: () => this.read(state),
                published: async () => this.changed(),
                lockedMessage: LOCKED_MESSAGE,
            }),
        };
        return state;
    }

    private async read(state: KindList): Promise<boolean> {
        const { status, value } = await state.file.load();
        if (status === "locked") return false;
        const entries = value.map((entry) => upgradeRecord(state.kind, entry));
        if (status !== "ok" || entries.some((entry, index) => entry !== value[index])) {
            await state.file.save(entries).catch((error: unknown) => {
                console.warn(`Could not save ${state.file.fileName}: ${errMessage(error)}`);
            });
        }
        state.entries = entries;
        return true;
    }

    private async readAll(): Promise<void> {
        for (const state of Object.values(this.lists)) await state.list.readNow();
    }

    private async write(state: KindList, entries: unknown[]): Promise<void> {
        await state.file.save(entries);
        state.entries = entries;
        this.changed();
    }

    private records(kind: OnDemandCatalogKind): CatalogInstallRecord[] {
        return this.lists[kind].entries.flatMap((entry): CatalogInstallRecord | CatalogInstallRecord[] => parseRecord(kind, entry) ?? []);
    }

    private find(kind: OnDemandCatalogKind, id: string): CatalogInstallRecord | undefined {
        return this.records(kind).find((record) => record.id === id);
    }

    private current(): CatalogInstallSnapshot {
        const records = [...this.records("toolset"), ...this.records("siteExtension")];
        return { revision: this.revision, records: records.filter((record) => this.isShown(record)) };
    }

    private changed(): void {
        this.revision++;
        openWindows.send("eCatalogInstallsChanged", this.current());
    }
}

export const catalogInstallStore = new CatalogInstallStore();
