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
 * data-file helpers. One entry per catalog id — recording an id that is already there is
 * refused. Entries whose root no longer holds a board manifest (folder deleted manually)
 * are pruned on `load()`, unless the parent folder is missing.
 */
import { BoardRoot } from "../../../shared/board/board-root";
import type { CatalogInstallOrigin } from "../../../shared/catalog/catalog-install";
import { t } from "../../../shared/i18n/t";
import { TGlobalState } from "../../core/state/state";
import { isBoardFolder } from "./board-manifest-io";
import { recoverCutOffSwap } from "./board-swap-recovery";
import { api } from "../../../ipc/renderer/api";
import { fpDirname } from "../../core/utils/file-path";
import { fs } from "../fs";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../../shared/catalog/catalog-source";
import { isGitObjectId } from "../../../shared/git-object-id";
import { isMatchingBoardRelease } from "../../../shared/board/board-checkout";
import { CatalogInstallRegistry, CatalogInstallRegistryChangedError as SharedRegistryChangedError } from "../catalog/catalog-install-registry";
import { registerCatalogInstallKind } from "../catalog/catalog-install-kinds";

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
    /** Catalog path of a Git install. Not validated here: main checks it, and a bad value must not drop the record. */
    path?: string;
    /** Who made the folder. Not validated: an unknown value keeps the folder on uninstall. */
    origin?: CatalogInstallOrigin;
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

const boardCatalogInstallRecords = new CatalogInstallRegistry<InstalledBoardEntry>({
    fileName: INSTALLED_BOARDS_FILE,
    isValidRecord: isValidEntry,
    kindOf: () => "board",
    idOf: (entry) => entry.id,
    sourceKeyOf: (entry) => entry.source,
    /** Dead only when the folder is gone and its parent is there (a drive that is not connected keeps its records). */
    isLive: async (entry) => {
        if (await isBoardFolder(entry.root) || !(await fs.exists(fpDirname(entry.root)))) return true;
        // Runs inside the record lock, as the swap does: a swap seen here was cut off.
        return await recoverCutOffSwap(entry.id, entry.root) !== "none";
    },
    sameRecord: sameInstalledBoardEntry,
    onStale: async (entry) => {
        // Not awaited: main queues this behind running Git operations, and the registry lock is held here.
        if (entry.source) {
            void api.dropGitBoardIndex({ sourceKey: entry.source, boardId: entry.id, root: entry.root })
                .catch((error: unknown) => console.warn("Failed to drop stale Git board index", error));
        }
    },
});

class BoardInstallRegistry {
    private readonly state = new TGlobalState<RegistryState>({ entries: [], loaded: false });

    /** Load from disk + prune entries whose root no longer holds a board manifest
     *  (folder deleted manually — the BoardNotFoundView stale-path precedent). */
    async load(): Promise<void> {
        await boardCatalogInstallRecords.load();
        const alive = boardCatalogInstallRecords.list("board");

        // Notify only on a real change: listeners reload the registry, so an unconditional update loops.
        const current = this.state.get();
        if (!current.loaded || JSON.stringify(current.entries) !== JSON.stringify(alive)) {
            this.state.update((s) => {
                s.entries = alive;
                s.loaded = true;
            });
        }
    }

    /** Record a new install. One entry per id — an id that is already recorded is refused. */
    async record(entry: InstalledBoardEntry): Promise<void> {
        await this.load();
        await boardCatalogInstallRecords.record(entry);
        this.syncState();
    }

    /** Update an entry only when it still matches the entry the caller inspected. */
    async recordUpdate(entry: InstalledBoardEntry, expected: InstalledBoardEntry): Promise<void> {
        await this.load();
        await boardCatalogInstallRecords.recordUpdate(entry, expected);
        this.syncState();
    }

    /** Change the files and the entry as one step (see `CatalogInstallRegistry.recordWithFiles`). No `load()` first. */
    async recordWithFiles(entry: InstalledBoardEntry, expected: InstalledBoardEntry,
        files: { apply(): Promise<void>; undo(): Promise<void> }): Promise<void> {
        await boardCatalogInstallRecords.recordWithFiles(entry, expected, files);
        this.syncState();
    }

    /** Record the version we last toasted an update for (toast deduplication — once per
     *  board+version). No-op if the id is not installed. */
    async setLastNotified(id: string, version: string): Promise<void> {
        await this.load();
        const current = boardCatalogInstallRecords.getById("board", id);
        if (!current) return;
        const entries = this.state.get().entries.map((e) =>
            e.id === id ? { ...e, lastNotifiedVersion: version } : e,
        );
        const next = entries.find((entry) => entry.id === id);
        if (next) await boardCatalogInstallRecords.recordUpdate(next, current);
        this.syncState();
    }

    /** Remove by catalog id (idempotent). */
    async remove(id: string): Promise<void> {
        await this.load();
        await boardCatalogInstallRecords.remove("board", id);
        this.syncState();
    }

    /** Drop catalog ownership for one source without touching the board folders or data. */
    async removeBySource(sourceKey: string, expectedIds: readonly string[]): Promise<InstalledBoardEntry[]> {
        await this.load();
        try {
            const current = await boardCatalogInstallRecords.removeBySource("board", sourceKey, expectedIds);
            this.syncState();
            return current;
        } catch (error) {
            if (error instanceof SharedRegistryChangedError) throw new BoardInstallRegistryChangedError(error.currentIds);
            throw error;
        }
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

    private syncState(): void {
        this.state.update((state) => { state.entries = boardCatalogInstallRecords.list("board"); state.loaded = true; });
    }
}

export const boardInstallRegistry = new BoardInstallRegistry();

registerCatalogInstallKind({
    kind: "board",
    sourceDetachMessageKey: "tools.catalogBoardSourceDetach",
    listBySource: async (sourceKey) => {
        await boardInstallRegistry.load();
        return boardInstallRegistry.listInstalled().filter((entry) => entry.source === sourceKey).map((entry) => entry.id);
    },
    detachBySource: async (sourceKey, ids) => { await boardInstallRegistry.removeBySource(sourceKey, ids); },
});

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
        && left.branch === right.branch && left.commit === right.commit && left.treeHash === right.treeHash
        && left.origin === right.origin;
}

export interface GitCheckoutFields { source: string; commit: string; treeHash: string }

/** The Git identity of an installed board; throws the translated "incomplete metadata" error when any is missing. */
export function requireGitCheckout(entry: InstalledBoardEntry | undefined): GitCheckoutFields {
    if (!entry?.source || !entry.commit || !entry.treeHash) throw new Error(t("board.gitMetadataInvalid"));
    return { source: entry.source, commit: entry.commit, treeHash: entry.treeHash };
}
