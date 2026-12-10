/**
 * Install registry for catalog-downloaded boards. Tracks WHAT was
 * downloaded from the published catalog (id → install root + version) in
 * `installedBoards.json`, so update checks and the "already installed" filter have data.
 *
 * This is INDEPENDENT of trust (`board-registry.ts`): a downloaded-but-unregistered board
 * has a registry entry here but is not trusted and does not run. Registration (trust) is
 * a separate consent step.
 *
 * Mirrors `board-registry.ts`: a reactive `TGlobalState` + lazy `load()` + the `fs`
 * data-file helpers. One entry per catalog id — re-downloading to a different dir moves
 * the entry. Entries whose root no longer holds a board manifest (folder deleted
 * manually) are pruned on `load()`.
 */
import { BoardRoot } from "../../../shared/board/board-root";
import { t } from "../../../shared/i18n/t";
import { TGlobalState } from "../../core/state/state";
import { tryParseJson } from "../../core/utils/parse-utils";
import { fs } from "../fs";
import { isBoardFolder } from "./board-manifest-io";
import { api } from "../../../ipc/renderer/api";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../../shared/board/catalog-source";
import { isGitObjectId } from "../../../shared/git-object-id";
import { isMatchingBoardRelease } from "../../../shared/board/board-checkout";

const INSTALLED_BOARDS_FILE = "installedBoards.json";

/** One catalog-installed board. */
export interface InstalledBoardEntry {
    /** Catalog board id (folder name under the repo's boards/). Unique per entry. */
    id: string;
    /** Absolute install root (the board folder), original case. */
    root: string;
    /** Installed version (semver), for update comparison. */
    version: string;
    /** Epoch ms of install/last update. */
    installedAt: number;
    /** Reserved for: last version we toasted an update for (per-entry, renderer-side). */
    lastNotifiedVersion?: string;
    /** Git catalog identity; absent on ZIP installs. */
    source?: string;
    tag?: string;
    branch?: string;
    commit?: string;
    treeHash?: string;
}

export class BoardInstallRegistryChangedError extends Error {
    public constructor(public readonly currentIds: string[]) {
        super("Installed boards changed while confirming catalog removal.");
        this.name = "BoardInstallRegistryChangedError";
    }
}

interface RegistryState {
    entries: InstalledBoardEntry[];
    loaded: boolean;
}

function isValidEntry(value: unknown): value is InstalledBoardEntry {
    if (!value || typeof value !== "object") return false;
    const entry = value as Record<string, unknown>;
    if (typeof entry.id !== "string" || typeof entry.root !== "string" || typeof entry.version !== "string"
        || typeof entry.installedAt !== "number" || !BoardRoot.tryFrom(entry.root)) return false;
    const gitFields = [entry.source, entry.tag, entry.branch, entry.commit, entry.treeHash];
    if (gitFields.every((field) => field === undefined)) return true;
    if (typeof entry.source !== "string" || !isCatalogSourceKey(entry.source)
        || typeof entry.commit !== "string" || !isGitObjectId(entry.commit)
        || typeof entry.treeHash !== "string" || !isGitObjectId(entry.treeHash)) return false;
    if (typeof entry.tag === "string" && entry.branch === undefined) {
        return isMatchingBoardRelease(entry.tag, entry.id, entry.version);
    }
    // An untagged commit checkout carries neither a tag nor a branch.
    if (entry.tag === undefined && entry.branch === undefined) return true;
    return typeof entry.branch === "string" && entry.tag === undefined && isValidCatalogBranch(entry.branch);
}

function parseInstalledEntries(raw: string | undefined): InstalledBoardEntry[] {
    if (!raw) return [];
    const data = tryParseJson<unknown>(raw, null);
    if (!Array.isArray(data)) return [];
    return data.filter((entry): entry is InstalledBoardEntry => {
        const valid = isValidEntry(entry);
        if (!valid && entry && typeof entry === "object"
            && ["source", "tag", "branch", "commit", "treeHash"].some((field) => field in entry)) {
            console.warn("Dropping malformed Git board install registry entry.");
        }
        return valid;
    });
}

class BoardInstallRegistry {
    private readonly state = new TGlobalState<RegistryState>({ entries: [], loaded: false });

    /** Load from disk + prune entries whose root no longer holds a board manifest
     *  (folder deleted manually — the BoardNotFoundView stale-path precedent). */
    async load(): Promise<void> {
        await fs.prepareDataFile(INSTALLED_BOARDS_FILE, "[]");
        const raw = await fs.getDataFile(INSTALLED_BOARDS_FILE);
        const parsed = parseInstalledEntries(raw);

        // Stale-entry reconciliation.
        const alive = await this.liveEntries(parsed);
        const changed = alive.length !== parsed.length;

        // Notify only on a real change: listeners reload the registry, so an unconditional update loops.
        const current = this.state.get();
        if (!current.loaded || JSON.stringify(current.entries) !== JSON.stringify(alive)) {
            this.state.update((s) => {
                s.entries = alive;
                s.loaded = true;
            });
        }
        if (changed) await this.persist(alive);
    }

    private async liveEntries(entries: InstalledBoardEntry[]): Promise<InstalledBoardEntry[]> {
        const alive: InstalledBoardEntry[] = [];
        for (const entry of entries) {
            if (await isBoardFolder(entry.root)) alive.push(entry);
            else if (entry.source) {
                try { await api.dropGitBoardIndex({ sourceKey: entry.source, boardId: entry.id, root: entry.root }); }
                catch (error) { console.warn("Failed to drop stale Git board index", error); }
            }
        }
        return alive;
    }

    private async persist(entries: InstalledBoardEntry[]): Promise<void> {
        await fs.saveDataFile(INSTALLED_BOARDS_FILE, JSON.stringify(entries, null, 2));
    }

    /** Record (insert or replace-by-id). One entry per id — re-installing to a new dir moves it. */
    async record(entry: InstalledBoardEntry): Promise<void> {
        await this.load();
        const entries = this.state.get().entries;
        if (entries.some((current) => current.id === entry.id)) {
            throw new Error(`Board id is already installed: ${entry.id}`);
        }
        const next = [...entries, entry];
        this.state.update((s) => {
            s.entries = next;
        });
        await this.persist(next);
    }

    /** Update an entry only when it still matches the entry the caller inspected. */
    async recordUpdate(entry: InstalledBoardEntry, expected: InstalledBoardEntry): Promise<void> {
        await this.load();
        const entries = this.state.get().entries;
        const current = entries.find((candidate) => candidate.id === expected.id);
        if (!sameInstalledBoardEntry(current, expected)) {
            throw new Error(`Installed board changed before update: ${expected.id}`);
        }
        if (entry.id !== expected.id || entry.source !== expected.source) {
            throw new Error(`Installed board identity changed during update: ${expected.id}`);
        }
        const next = entries.map((candidate) => candidate.id === entry.id ? entry : candidate);
        this.state.update((state) => { state.entries = next; });
        await this.persist(next);
    }

    /** Record the version we last toasted an update for (toast deduplication — once per
     *  board+version). No-op if the id is not installed. */
    async setLastNotified(id: string, version: string): Promise<void> {
        await this.load();
        const entries = this.state.get().entries.map((e) =>
            e.id === id ? { ...e, lastNotifiedVersion: version } : e,
        );
        this.state.update((s) => {
            s.entries = entries;
        });
        await this.persist(entries);
    }

    /** Remove by catalog id (idempotent). */
    async remove(id: string): Promise<void> {
        await this.load();
        const entries = this.state.get().entries.filter((e) => e.id !== id);
        this.state.update((s) => {
            s.entries = entries;
        });
        await this.persist(entries);
    }

    /** Drop catalog ownership for one source without touching the board folders or data. */
    async removeBySource(sourceKey: string, expectedIds: readonly string[]): Promise<InstalledBoardEntry[]> {
        await this.load();
        const current = this.state.get().entries.filter((entry) => entry.source === sourceKey);
        const currentIds = current.map((entry) => entry.id).sort();
        const confirmedIds = [...expectedIds].sort();
        if (currentIds.length !== confirmedIds.length || currentIds.some((id, index) => id !== confirmedIds[index])) {
            throw new BoardInstallRegistryChangedError(currentIds);
        }

        const entries = this.state.get().entries.filter((entry) => entry.source !== sourceKey);
        // This renderer-owned file has no cross-window read-modify-write transaction. Re-reading
        // immediately before persistence narrows the race; callers re-confirm if the set changed.
        await this.persist(entries);
        this.state.update((state) => { state.entries = entries; });
        return current;
    }

    getById(id: string): InstalledBoardEntry | undefined {
        return this.state.get().entries.find((e) => e.id === id);
    }

    getByRoot(root: string): InstalledBoardEntry | undefined {
        const key = BoardRoot.from(root).key;
        return this.state.get().entries.find((e) => BoardRoot.from(e.root).key === key);
    }

    listInstalled(): InstalledBoardEntry[] {
        return this.selectInstalledEntries(this.state.get());
    }

    /** True after the persisted install registry has been loaded at least once. */
    isLoaded(): boolean {
        return this.state.get().loaded;
    }

    subscribeInstalled(listener: () => void): () => void {
        return this.state.subscribe(listener, this.selectInstalledEntries);
    }

    private selectInstalledEntries(state: RegistryState): InstalledBoardEntry[] {
        return state.entries;
    }
}

export const boardInstallRegistry = new BoardInstallRegistry();

export interface SameInstalledEntryOptions {
    /** Skip `installedAt` (compare "the same install", not "the same write"). */
    ignoreInstalledAt?: boolean;
    /** Skip `tag` (publish records a branch checkout, never a tag). */
    ignoreTag?: boolean;
}

/** Optimistic-concurrency check: is the registry entry still the one the caller read? No options = strict. */
export function sameInstalledBoardEntry(left: InstalledBoardEntry | undefined, right: InstalledBoardEntry,
    options: SameInstalledEntryOptions = {}): boolean {
    if (!left) return false;
    return left.id === right.id && BoardRoot.from(left.root).equals(right.root)
        && left.version === right.version
        && (options.ignoreInstalledAt || left.installedAt === right.installedAt)
        && left.source === right.source && (options.ignoreTag || left.tag === right.tag)
        && left.branch === right.branch && left.commit === right.commit && left.treeHash === right.treeHash;
}

export interface GitCheckoutFields { source: string; commit: string; treeHash: string }

/** The Git identity of an installed board; throws the translated "incomplete metadata" error when any is missing. */
export function requireGitCheckout(entry: InstalledBoardEntry | undefined): GitCheckoutFields {
    if (!entry?.source || !entry.commit || !entry.treeHash) throw new Error(t("board.gitMetadataInvalid"));
    return { source: entry.source, commit: entry.commit, treeHash: entry.treeHash };
}
