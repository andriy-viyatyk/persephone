import fs from "node:fs/promises";
import path from "node:path";
import type { BoardFileAccessGrants, DisabledBundledBoard } from "../../ipc/board-snapshot-channels";
import { KeyedSerialQueue, SerialQueue } from "../../shared/serial-queue";
import { boardTrustIdentity, sameBoardTrustIdentity } from "../../shared/board/board-stable-identity";
import type { BoardServiceUseDeclaration } from "../../shared/board/board-service-declarations";
import { BoardGrant } from "../../shared/board/board-grant";
import type { NormalizedBoardPermissions } from "../../shared/board/board-permissions";
import { BoardRoot } from "../../shared/board/board-root";
import { boardTrustStore, type TrustedBoardGrant } from "./board-trust-store";
import { LockedList } from "../storage/locked-list";
import { buildBoardTrustSnapshot, manifestPermissions, withFileAccess, type BoardSource, type BoardTrustSnapshot, type BoardTrustSnapshotListener } from "./board-trust-snapshot-builder";
import { append as appendBoardLog } from "./board-log";
import { comparePathKey } from "../core/utils";
import { readBoardManifest } from "./board-manifest-reader";
import { bundledBoardId, listBundledBoards } from "./bundled-boards";

type BoardAccessChangedListener = (boardRoot: string) => Promise<void>;

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** The stored paths that are also in `accepted`; nothing when there is no list. */
function selectStoredPaths(stored: readonly string[] | undefined, accepted: readonly string[] | undefined): string[] {
    const keys = new Set((accepted ?? []).map(comparePathKey));
    return (stored ?? []).filter((value) => keys.has(comparePathKey(value)));
}

class BoardTrustService {
    private initialization: Promise<void> | undefined;
    private readonly queue = new SerialQueue();
    /** The grants stay empty while the list is locked; nothing is saved until it was read. */
    private readonly list = new LockedList({
        queue: this.queue,
        read: () => this.readGrants(),
        published: async () => this.publish(await this.rebuild()),
        lockedMessage: "The trusted boards list is locked by another program, so nothing was changed. Close that program and try again.",
    });
    private disabledBundledBoards = new Set<string>();
    private paths: string[] = [];
    private grants: TrustedBoardGrant[] = [];
    /** Trusted roots whose manifest the last rebuild could not read; the snapshot gives them no permissions. */
    private unreadableRoots = new Set<string>();
    private readonly rechecks = new KeyedSerialQueue();
    private snapshot: BoardTrustSnapshot = { serviceSnapshot: { trustedPaths: [], boards: [] }, claims: [], entries: [], disabledBundled: [], replacements: {}, change: "rebuild" };
    private readonly snapshotListeners = new Set<BoardTrustSnapshotListener>();
    private readonly boardAccessChangedListeners = new Set<BoardAccessChangedListener>();

    init(): Promise<void> {
        if (!this.initialization) {
            this.initialization = this.queue.run(async () => {
                // A locked list still publishes: bundled boards work, and the list is read again later.
                await this.list.ensure();
                await this.publish(await this.rebuild());
            }).catch((error: unknown) => {
                this.initialization = undefined; // the next call reads again
                throw error;
            });
        }
        return this.initialization;
    }

    async ready(): Promise<void> {
        await this.init();
    }

    onBoardAccessChanged(listener: BoardAccessChangedListener): () => void {
        this.boardAccessChangedListeners.add(listener);
        return () => this.boardAccessChangedListeners.delete(listener);
    }

    /** A listener applies the snapshot before it returns; the promise it returns is only for stops of what the old one allowed. */
    onSnapshot(listener: BoardTrustSnapshotListener): () => void {
        this.snapshotListeners.add(listener);
        return () => this.snapshotListeners.delete(listener);
    }

    current(): BoardTrustSnapshot {
        return this.snapshot;
    }

    private publish(snapshot: BoardTrustSnapshot): Promise<void> {
        const pending: Promise<void>[] = [];
        for (const listener of [...this.snapshotListeners]) {
            try { pending.push(Promise.resolve(listener(snapshot))); }
            catch (error) { pending.push(Promise.reject(error)); }
        }
        return Promise.all(pending).then((): undefined => undefined);
    }

    private async notifyBoardAccessChanged(boardRoots: string[]): Promise<void> {
        const results = await Promise.allSettled(boardRoots.flatMap((boardRoot) =>
            [...this.boardAccessChangedListeners].map((listener) => listener(boardRoot))));
        for (const result of results) {
            if (result.status === "rejected") {
                console.error("[BoardTrustService] Board access-change listener failed", result.reason);
            }
        }
    }

    async refresh(): Promise<void> {
        await this.ready();
        await (await this.apply()).settled;
    }

    /** Rebuild and hand the snapshot to every consumer. The queue is free again once they hold it; `settled` is the stops. */
    private apply(before?: () => void): Promise<{ settled: Promise<void> }> {
        return this.queue.run(async () => {
            before?.();
            return { settled: this.publish(await this.rebuild()) };
        });
    }

    async getGrant(boardRoot: string): Promise<BoardGrant | undefined> {
        await this.ready();
        return this.getGrantFromSnapshot(boardRoot);
    }

    async getGrantedRootsFromSnapshot(): Promise<string[]> {
        await this.ready();
        return this.snapshot.serviceSnapshot.boards.map(({ boardRoot }) => boardRoot)
            .filter((root) => !this.disabledBundledBoards.has(bundledBoardId(BoardRoot.from(root)) ?? ""));
    }

    /** Read an already-built main-owned grant snapshot without awaiting initialization. */
    getGrantFromSnapshot(boardRoot: string): BoardGrant | undefined {
        const permissions = this.snapshot.serviceSnapshot.boards.find(({ boardRoot: root }) => BoardRoot.from(root).equals(boardRoot))?.permissions;
        return permissions ? BoardGrant.from(permissions) : undefined;
    }

    getGrantedUsesFromSnapshot(boardRoot: string): BoardServiceUseDeclaration[] {
        return [...(this.snapshot.serviceSnapshot.boards.find(({ boardRoot: root }) => BoardRoot.from(root).equals(boardRoot))?.uses ?? [])];
    }

    async getFileAccessGrants(boardRoot: string): Promise<{ folderGrants: string[]; fileGrants: string[] }> {
        await this.ready();
        const grant = this.grants.find((entry) => BoardRoot.from(entry.root).equals(boardRoot));
        return { folderGrants: [...(grant?.folderGrants ?? [])], fileGrants: [...(grant?.fileGrants ?? [])] };
    }

    async addFileAccessGrant(boardRoot: string, kind: "folder" | "file", canonicalPath: string): Promise<void> {
        await this.change(async () => {
            const nextGrants = this.grants.map((entry) => ({ ...entry, folderGrants: [...(entry.folderGrants ?? [])], fileGrants: [...(entry.fileGrants ?? [])] }));
            const grant = nextGrants.find((entry) => BoardRoot.from(entry.root).equals(boardRoot));
            if (!grant) throw new Error("This board is not trusted.");
            const property = kind === "folder" ? "folderGrants" : "fileGrants";
            const values = [...(grant[property] ?? [])];
            if (!values.some((value) => comparePathKey(value) === comparePathKey(canonicalPath))) values.push(path.resolve(canonicalPath));
            grant[property] = values;
            await this.saveGrants(nextGrants);
            this.grants = nextGrants;
            await this.publishFileAccessChange();
            await this.notifyBoardAccessChanged([boardRoot]);
        });
    }

    async revokeFileAccessGrant(boardRoot: string, kind: "folder" | "file", canonicalPath: string): Promise<void> {
        await this.change(async () => {
            const nextGrants = this.grants.map((entry) => ({ ...entry, folderGrants: [...(entry.folderGrants ?? [])], fileGrants: [...(entry.fileGrants ?? [])] }));
            const grant = nextGrants.find((entry) => BoardRoot.from(entry.root).equals(boardRoot));
            if (!grant) return;
            const property = kind === "folder" ? "folderGrants" : "fileGrants";
            grant[property] = (grant[property] ?? []).filter((value) => comparePathKey(value) !== comparePathKey(canonicalPath));
            await this.saveGrants(nextGrants);
            this.grants = nextGrants;
            await this.publishFileAccessChange();
            await this.notifyBoardAccessChanged([boardRoot]);
        });
    }

    async allows(boardRoot: string, flag: keyof import("../../shared/board/board-permissions").BoardPermissionFlags): Promise<boolean> {
        await this.ready();
        return (await this.getGrant(boardRoot))?.allows(flag) ?? false;
    }

    async setTrust(boardRoot: string, trusted: boolean, expectedPermissions?: NormalizedBoardPermissions, expectedUses?: BoardServiceUseDeclaration[], acceptedFileAccess?: BoardFileAccessGrants): Promise<string[]> {
        const { paths, settled } = await this.change(async () => {
            if (typeof boardRoot !== "string" || !path.isAbsolute(boardRoot)) {
                throw new Error("Board trust requires an absolute root path.");
            }
            if (acceptedFileAccess !== undefined && !(isStringArray(acceptedFileAccess?.folderGrants) && isStringArray(acceptedFileAccess.fileGrants))) {
                throw new Error("Accepted file access must list folder and file paths.");
            }
            const boardRootIdentity = BoardRoot.from(boardRoot);
            const nextGrants = [...this.grants];
            if (trusted) {
                const manifest = await readBoardManifest(boardRootIdentity);
                // A record without a board identity would fit whatever board appears there later.
                if (!manifest) throw new Error("The board manifest cannot be read, so the board cannot be trusted. Fix board-manifest.json and try again.");
                const identity = boardTrustIdentity(manifest);
                const permissions = manifestPermissions(manifest);
                const uses = manifest.uses ?? [];
                // Stored and shown as the resolved path (backslashes, original case); compare with the key.
                const stored = this.grants.find(({ root }) => BoardRoot.from(root).equals(boardRootIdentity));
                const sameBoard = !!stored && (stored.identity === undefined || sameBoardTrustIdentity(stored.identity, identity));
                if ((stored && !sameBoard && expectedPermissions)
                    || (expectedPermissions && !BoardGrant.same(permissions, expectedPermissions))
                    || (expectedUses && JSON.stringify(uses) !== JSON.stringify(expectedUses))) {
                    throw new Error("Board permissions changed while the trust dialog was open. Review the updated permissions and try again.");
                }
                const previous = sameBoard ? stored : undefined; // another board inherits no remembered paths
                // Only stored paths the user was shown survive. The argument selects among stored values and is
                // never copied into the record, so the renderer cannot add a grant.
                const grant: TrustedBoardGrant = {
                    root: boardRootIdentity.path, permissions, uses: expectedUses ?? uses, identity,
                    folderGrants: selectStoredPaths(previous?.folderGrants, acceptedFileAccess?.folderGrants),
                    fileGrants: selectStoredPaths(previous?.fileGrants, acceptedFileAccess?.fileGrants),
                };
                const others = nextGrants.filter(({ root }) => !BoardRoot.from(root).equals(boardRootIdentity));
                nextGrants.splice(0, nextGrants.length, ...others, grant);
            } else {
                nextGrants.splice(0, nextGrants.length, ...nextGrants.filter(({ root }) => !BoardRoot.from(root).equals(boardRootIdentity)));
            }
            await this.saveGrants(nextGrants);
            this.grants = nextGrants;
            this.paths = nextGrants.map(({ root }) => root);
            if (!trusted) this.dropFromSnapshot(boardRootIdentity);
            const applied = this.publish(await this.rebuild());
            applied.catch((): undefined => undefined);
            await this.notifyBoardAccessChanged([boardRoot]);
            return { paths: [...this.paths], settled: applied };
        });
        await settled; // outside the queue: a slow stop does not hold up other boards
        return paths;
    }

    /** Carry a renamed board's record to its new root. Reads no manifest and grants nothing. */
    async moveTrust(fromRoot: string, toRoot: string): Promise<string[]> {
        const { paths, settled } = await this.change(async () => {
            if (![fromRoot, toRoot].every((root) => typeof root === "string" && path.isAbsolute(root))) {
                throw new Error("Moving board trust requires absolute root paths.");
            }
            const from = BoardRoot.from(fromRoot);
            const to = BoardRoot.from(toRoot);
            const record = this.grants.find(({ root }) => BoardRoot.from(root).equals(from));
            const others = this.grants.filter(({ root }) => !BoardRoot.from(root).equals(from) && !BoardRoot.from(root).equals(to));
            if (!record && others.length === this.grants.length) return { paths: [...this.paths], settled: Promise.resolve() };
            // A record already stored for the target path belongs to a folder that is gone: replaced, never merged.
            const next = record ? [...others, { ...record, root: to.path }] : others;
            await this.saveGrants(next);
            this.grants = next;
            this.paths = next.map(({ root }) => root);
            if (!from.equals(to)) this.dropFromSnapshot(from);
            const applied = this.publish(await this.rebuild());
            applied.catch((): undefined => undefined);
            await this.notifyBoardAccessChanged([from.path, to.path]);
            return { paths: [...this.paths], settled: applied };
        });
        await settled;
        return paths;
    }

    /**
     * The check before code from a board folder is loaded or started: a folder replaced or a manifest broken
     * since the last rebuild must not get what the snapshot holds. Never call it inside the trust queue.
     * Serial per root, so that callers continue in the order they arrived.
     */
    recheckBoardAt(boardRoot: string): Promise<void> {
        const root = BoardRoot.from(boardRoot);
        return this.rechecks.run(root.key, async () => {
            await this.ready();
            // A rebuild that is running has changed the records already, but its consumers still hold the old snapshot.
            // The drain waits until they hold the new one, not for process stops.
            await this.queue.drain();
            const record = this.grants.find((entry) => BoardRoot.from(entry.root).equals(root));
            if (!record) return; // bundled or not trusted
            const manifest = await readBoardManifest(root);
            const readable = manifest !== null;
            if (readable !== this.unreadableRoots.has(root.key)
                && (!manifest || sameBoardTrustIdentity(record.identity, boardTrustIdentity(manifest)))) return;
            const { settled } = await this.apply();
            settled.catch((error: unknown) => console.error("[BoardTrustService] Failed to stop what the old trust allowed", error));
        });
    }

    async setDisabledBundledBoards(ids: string[]): Promise<void> {
        await this.ready();
        await (await this.apply(() => {
            this.disabledBundledBoards = new Set(ids.filter((id): id is string => typeof id === "string"));
        })).settled;
    }

    /** The one way into a change of the grants: in the queue, and only on a list that was read. */
    private async change<T>(task: () => Promise<T>): Promise<T> {
        await this.ready();
        return this.queue.run(async () => {
            await this.list.require();
            return task();
        });
    }

    private async readGrants(): Promise<boolean> {
        const grants = await boardTrustStore.load();
        if (!grants) return false;
        this.grants = grants;
        this.paths = grants.map(({ root }) => root);
        return true;
    }

    private async saveGrants(grants: TrustedBoardGrant[]): Promise<void> {
        if (!this.list.loaded) throw new Error("The trusted boards list was not read.");
        await boardTrustStore.save(grants);
    }

    /** Only `entries[].fileAccess` changed; the manifests are not re-read and the service consumers skip it. */
    private async publishFileAccessChange(): Promise<void> {
        this.snapshot = { ...this.snapshot, entries: withFileAccess(this.snapshot.entries, this.grants), change: "file-access" };
        await this.publish(this.snapshot);
    }

    private dropFromSnapshot(root: BoardRoot): void {
        const serviceSnapshot = this.snapshot.serviceSnapshot;
        this.snapshot = {
            ...this.snapshot,
            serviceSnapshot: {
                ...serviceSnapshot,
                boards: serviceSnapshot.boards.filter(({ boardRoot }) => !BoardRoot.from(boardRoot).equals(root)),
                trustedPaths: serviceSnapshot.trustedPaths.filter((trustedRoot) => !BoardRoot.from(trustedRoot).equals(root)),
            },
            entries: this.snapshot.entries.filter(({ root: entryRoot }) => !BoardRoot.from(entryRoot).equals(root)),
        };
    }

    private async rebuild(): Promise<BoardTrustSnapshot> {
        const trustedSources = await Promise.all(this.paths.map((root) => this.readTrustedSource(root)));
        const bundledSources = await this.readBundledSources();
        const build = buildBoardTrustSnapshot({
            grants: this.grants,
            trusted: trustedSources,
            bundled: bundledSources.enabled,
            disabledBundled: bundledSources.disabled,
        });
        if (build.identityChanged || build.reductions.length > 0) {
            // Memory first: a failed save must not leave the old snapshot in force. The next change saves the list.
            this.grants = build.grants;
            this.paths = build.grants.map(({ root }) => root);
            await this.saveGrants(build.grants).catch((error: unknown) => {
                console.error("[BoardTrustService] Failed to save the trusted boards list", error);
            });
            const logs = [
                ...build.ended.map((root) => appendBoardLog(root, "info",
                    "Another board is at this path now. Its trust was removed; the next open asks again.")),
                ...build.reductions.flatMap(({ root, permissionChanges }) => permissionChanges
                    ? [appendBoardLog(root, "info", `Board permissions reduced automatically: ${permissionChanges.join(", ")}.`)]
                    : []),
            ];
            await Promise.all(logs.map((entry) => entry.catch((error: unknown) => {
                console.error("[BoardTrustService] Failed to write a board-log entry", error);
            })));
        }
        // Publish the current snapshot before access notifications; `recheckBoardWatches` and `BoardBrowserSessions.recheck` read it synchronously.
        this.snapshot = build.snapshot;
        const unreadable = trustedSources.filter(({ manifest }) => !manifest)
            .map(({ root }) => ({ root, key: BoardRoot.from(root).key }));
        const newlyUnreadable = unreadable.filter(({ key }) => !this.unreadableRoots.has(key)).map(({ root }) => root);
        this.unreadableRoots = new Set(unreadable.map(({ key }) => key));
        // Watches and browser sessions of an ended or unreadable root close only when it is named here.
        const changed = build.reductions.length > 0 || build.ended.length > 0
            ? [...build.ended, ...this.grants.map(({ root }) => root)]
            : newlyUnreadable;
        if (changed.length) await this.notifyBoardAccessChanged(changed);
        return build.snapshot;
    }

    private async readTrustedSource(root: string): Promise<BoardSource> {
        const manifest = await readBoardManifest(BoardRoot.from(root));
        const unknownRecord = !manifest
            && this.grants.find((grant) => BoardRoot.from(grant.root).equals(root))?.identity === undefined;
        return { root, manifest, ...(unknownRecord && await this.folderGone(root) ? { folderGone: true } : {}) };
    }

    /** Gone while its drive is there. A drive or share that is away is unknown, not gone. */
    private async folderGone(root: string): Promise<boolean> {
        const missing = await fs.stat(root).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
        return missing && fs.stat(path.parse(root).root).then(() => true, () => false);
    }

    private async readBundledSources(): Promise<{ enabled: BoardSource[]; disabled: DisabledBundledBoard[] }> {
        const listed = await listBundledBoards();
        const disabled = listed.filter(({ id }) => this.disabledBundledBoards.has(id))
            .map(({ id, root }): DisabledBundledBoard => ({ bundledId: id, root: root.path }));
        const sources = await Promise.all(listed.filter(({ id }) => !this.disabledBundledBoards.has(id)).map(async ({ id, root }): Promise<BoardSource | null> => {
            const manifest = await readBoardManifest(root);
            return manifest ? { root: root.path, manifest, bundledId: id } : null;
        }));
        return { enabled: sources.filter((source): source is BoardSource => source !== null), disabled };
    }
}

export const boardTrustService = new BoardTrustService();
