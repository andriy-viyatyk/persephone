import { SerialQueue } from "../../../shared/serial-queue";
import { TGlobalState } from "../../core/state/state";
import { readJsonData } from "../data-file-report";
import { fs } from "../fs";

export interface CatalogInstallRegistryOptions<T> {
    fileName: string;
    isValidRecord(value: unknown): value is T;
    migrateRecord?(value: unknown): T | undefined;
    kindOf(record: T): string;
    idOf(record: T): string;
    sourceKeyOf(record: T): string | undefined;
    isLive(record: T): Promise<boolean>;
    sameRecord(left: T | undefined, right: T): boolean;
    onStale?(record: T): Promise<void>;
}

interface RegistryState<T> { entries: T[]; loaded: boolean; }

/** Shared renderer persistence and optimistic rechecks for per-kind catalog installs. */
export class CatalogInstallRegistry<T> {
    private readonly state = new TGlobalState<RegistryState<T>>({ entries: [], loaded: false });

    /** Changes read the file, then write it. */
    private readonly changes = new SerialQueue();

    constructor(private readonly options: CatalogInstallRegistryOptions<T>) {}

    async load(): Promise<void> {
        await fs.prepareDataFile(this.options.fileName, "[]");
        const value = await readJsonData(await fs.dataFileName(this.options.fileName), (content): unknown[] => {
            if (!Array.isArray(content)) throw new Error("Not a list of installed items.");
            return content;
        }) ?? [];
        let migratedAny = false;
        const parsed = value.flatMap((entry): T[] => {
            const migrated = this.options.migrateRecord?.(entry);
            if (migrated) { migratedAny = true; return [migrated]; }
            return this.options.isValidRecord(entry) ? [entry] : [];
        });
        const alive: T[] = [];
        for (const entry of parsed) {
            if (await this.options.isLive(entry)) alive.push(entry);
            else await this.options.onStale?.(entry);
        }
        const current = this.state.get();
        if (!current.loaded || JSON.stringify(current.entries) !== JSON.stringify(alive)) {
            this.state.update((state) => { state.entries = alive; state.loaded = true; });
        }
        if (migratedAny || alive.length !== parsed.length) await this.persist(alive);
    }

    private async persist(entries: readonly T[]): Promise<void> {
        await fs.saveDataFile(this.options.fileName, JSON.stringify(entries, null, 2));
    }

    record(entry: T): Promise<void> {
        return this.changes.run(async () => {
            await this.load();
            const entries = this.state.get().entries;
            if (entries.some((current) => this.options.kindOf(current) === this.options.kindOf(entry)
                && this.options.idOf(current) === this.options.idOf(entry))) {
                throw new Error(`Catalog item is already installed: ${this.options.idOf(entry)}`);
            }
            const next = [...entries, entry];
            await this.persist(next);
            this.state.update((state) => { state.entries = next; });
        });
    }

    recordUpdate(entry: T, expected: T): Promise<void> {
        return this.changes.run(async () => {
            await this.load();
            const entries = this.state.get().entries;
            const kind = this.options.kindOf(expected);
            const id = this.options.idOf(expected);
            const current = entries.find((candidate) => this.options.kindOf(candidate) === kind && this.options.idOf(candidate) === id);
            if (!this.options.sameRecord(current, expected)) throw new Error(`Installed catalog item changed before update: ${id}`);
            if (this.options.kindOf(entry) !== kind || this.options.idOf(entry) !== id
                || this.options.sourceKeyOf(entry) !== this.options.sourceKeyOf(expected)) {
                throw new Error(`Installed catalog identity changed during update: ${id}`);
            }
            const next = entries.map((candidate) => this.options.kindOf(candidate) === kind && this.options.idOf(candidate) === id ? entry : candidate);
            await this.persist(next);
            this.state.update((state) => { state.entries = next; });
        });
    }

    remove(kind: string, id: string, expected?: T): Promise<void> {
        return this.changes.run(async () => {
            await this.load();
            const entries = this.state.get().entries;
            const current = entries.find((entry) => this.options.kindOf(entry) === kind && this.options.idOf(entry) === id);
            if (expected && !this.options.sameRecord(current, expected)) throw new Error(`Installed catalog item changed before removal: ${id}`);
            const next = entries.filter((entry) => this.options.kindOf(entry) !== kind || this.options.idOf(entry) !== id);
            await this.persist(next);
            this.state.update((state) => { state.entries = next; });
        });
    }

    removeBySource(kind: string, sourceKey: string, expectedIds: readonly string[]): Promise<T[]> {
        return this.changes.run(async () => {
            await this.load();
            const current = this.state.get().entries.filter((entry) => this.options.kindOf(entry) === kind && this.options.sourceKeyOf(entry) === sourceKey);
            const currentIds = current.map((entry) => this.options.idOf(entry)).sort();
            const confirmedIds = [...expectedIds].sort();
            if (currentIds.length !== confirmedIds.length || currentIds.some((id, index) => id !== confirmedIds[index])) {
                throw new CatalogInstallRegistryChangedError(kind, currentIds);
            }
            const next = this.state.get().entries.filter((entry) => this.options.kindOf(entry) !== kind || this.options.sourceKeyOf(entry) !== sourceKey);
            await this.persist(next);
            this.state.update((state) => { state.entries = next; });
            return current;
        });
    }

    getById(kind: string, id: string): T | undefined {
        return this.state.get().entries.find((entry) => this.options.kindOf(entry) === kind && this.options.idOf(entry) === id);
    }

    list(kind?: string): T[] {
        const entries = this.state.get().entries;
        return kind ? entries.filter((entry) => this.options.kindOf(entry) === kind) : entries;
    }

    subscribe(listener: () => void): () => void {
        return this.state.subscribe(listener, (state) => state.entries);
    }
}

export class CatalogInstallRegistryChangedError extends Error {
    constructor(public readonly kind: string, public readonly currentIds: string[]) {
        super(`Installed ${kind} catalog items changed while confirming source removal.`);
        this.name = "CatalogInstallRegistryChangedError";
    }
}
