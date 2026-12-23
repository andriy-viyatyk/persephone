import fs from "node:fs/promises";
import path from "node:path";
import { normalizeServiceUses, type BoardServiceUseDeclaration } from "../../shared/board/board-service-declarations";
import type { NormalizedBoardPermissions } from "../../shared/board/board-permissions";
import { restoreBrowserSessions } from "../../shared/board/board-browser-sessions";
import { BoardRoot } from "../../shared/board/board-root";
import type { BoardTrustIdentity } from "../../shared/board/board-stable-identity";
import { JsonFileStore } from "../storage/json-file-store";
import { readBoardManifest } from "./board-manifest-reader";
import { manifestPermissions } from "./board-trust-snapshot-builder";
import { comparePathKey, getDataFolder } from "../core/utils";

function parseTrustedPaths(data: string): string[] {
    const lines = data.split("\n").map((line) => line.trim()).filter(Boolean);
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const boardRoot of lines) {
        const root = BoardRoot.tryFrom(boardRoot);
        if (!root) return [];
        const key = root.key;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        paths.push(boardRoot);
    }
    return paths;
}

export interface TrustedBoardGrant {
    root: string;
    permissions: NormalizedBoardPermissions;
    folderGrants?: string[];
    fileGrants?: string[];
    manifestChanged?: boolean;
    uses?: BoardServiceUseDeclaration[];
    manifestUses?: BoardServiceUseDeclaration[];
    /** The board this record belongs to. Absent: an older record, the board there is adopted. `null`: matches none. */
    identity?: BoardTrustIdentity | null;
}

interface TrustedBoardsFile { version: 1; boards: TrustedBoardGrant[] }

/** A malformed identity fails closed (`null`): the record stays until a board is at the path, which is then asked about. */
function storedIdentity(value: unknown, root: unknown): BoardTrustIdentity | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const { author, name } = value as { author?: unknown; name?: unknown };
    if (typeof author === "string" && typeof name === "string") return { author, name };
    console.warn("[BoardTrustService] Malformed board identity; the next board at this path is asked about", { root });
    return null;
}

function validateTrustFile(value: unknown, ctx: { markDirty(): void }): TrustedBoardsFile | null {
    try {
        if (!value || typeof value !== "object" || !Array.isArray((value as { boards?: unknown }).boards)) return null;
        const boards = (value as { boards: unknown[] }).boards;
        const result: TrustedBoardGrant[] = [];
        let migrated = false;
        for (const [index, item] of boards.entries()) {
            let reason: string | undefined;
            if (!item || typeof item !== "object") reason = "record is not an object";
            if (reason) {
                console.warn("[BoardTrustService] Skipping malformed trusted board record", { index, root: undefined, reason });
                continue;
            }
            const record = item as { root?: unknown; permissions?: unknown; folderGrants?: unknown; fileGrants?: unknown; uses?: unknown; identity?: unknown };
            if (typeof record.root !== "string" || !BoardRoot.tryFrom(record.root)) reason = "root is not an absolute path";
            const permissions = record.permissions;
            if (!reason && (!permissions || typeof permissions !== "object")) reason = "permissions are not an object";
            const normalized = permissions as Partial<NormalizedBoardPermissions>;
            if (!reason && normalized.kind === "legacy") {
                if (typeof normalized.service !== "boolean") reason = "legacy service flag is invalid";
            } else if (!reason && normalized.kind === "flags") {
                const flags = (normalized as Extract<NormalizedBoardPermissions, { kind: "flags" }>).flags;
                if (!flags || typeof flags !== "object"
                    || typeof flags.execute !== "boolean" || typeof flags.service !== "boolean"
                    || !(flags.fileSystem === false || flags.fileSystem === "board" || flags.fileSystem === "full")
                    || typeof flags.openExternal !== "boolean" || typeof flags.appScripting !== "boolean"
                    || !(flags.network === false || flags.network === "internet" || flags.network === "full")
                    || typeof flags.clipboardRead !== "boolean" || typeof flags.camera !== "boolean"
                    || typeof flags.microphone !== "boolean" || typeof flags.geolocation !== "boolean"
                    || typeof flags.notifications !== "boolean"
                    || (flags.themes !== undefined && typeof flags.themes !== "boolean")
                    || (flags.computerAudio !== undefined && typeof flags.computerAudio !== "boolean")) reason = "permission flags are invalid";
                else {
                    if (flags.themes === undefined) {
                        (flags as { themes?: boolean }).themes = false;
                        migrated = true;
                    }
                    if (flags.computerAudio === undefined) {
                        (flags as { computerAudio?: boolean }).computerAudio = false;
                        migrated = true;
                    }
                    // A hand-edited or corrupted list shrinks to its valid subset (fail closed); a missing field stays missing.
                    const stored = normalized as Extract<NormalizedBoardPermissions, { kind: "flags" }>;
                    const restored = restoreBrowserSessions(stored.browserSessions);
                    if (restored.length) stored.browserSessions = restored;
                    else delete stored.browserSessions;
                }
            } else if (!reason) reason = "permission kind is invalid";
            if (reason) {
                console.warn("[BoardTrustService] Skipping malformed trusted board record", { index, root: record.root, reason });
                continue;
            }
            const validPaths = (input: unknown): string[] => {
                if (!Array.isArray(input)) return [];
                const result: string[] = [];
                const seen = new Set<string>();
                for (const candidate of input) {
                    if (typeof candidate !== "string" || !path.isAbsolute(candidate)) continue;
                    const canonical = path.resolve(candidate);
                    const key = comparePathKey(canonical);
                    if (!key || seen.has(key)) continue;
                    seen.add(key);
                    result.push(canonical);
                }
                return result;
            };
            result.push({ root: BoardRoot.from(record.root as string).path, permissions: permissions as NormalizedBoardPermissions,
                folderGrants: validPaths(record.folderGrants), fileGrants: validPaths(record.fileGrants), uses: normalizeServiceUses(record.uses),
                identity: storedIdentity(record.identity, record.root) });
        }
        if (migrated) ctx.markDirty();
        return { version: 1, boards: result };
    } catch { return null; }
}

const trustStore = new JsonFileStore<TrustedBoardsFile>("trustedBoards.json", {
    validate: validateTrustFile,
    defaultValue: () => ({ version: 1, boards: [] }),
    notice: "main.dataResetTrustedBoards",
});

export class BoardTrustStore {
    /** Persisted grants. Migrates the legacy trustedBoards.txt only when trustedBoards.json is missing (a first run),
     *  and rewrites a normalized file. `undefined` when a list is locked: nothing was read and nothing written. */
    async load(): Promise<TrustedBoardGrant[] | undefined> {
        const loaded = await trustStore.load();
        if (loaded.status === "ok") {
            if (loaded.dirty) await this.save(loaded.value.boards);
            return loaded.value.boards;
        }

        if (loaded.status === "locked") return undefined;
        if (loaded.status === "invalid") {
            // The next start must not find "missing" and import the old list: that would bring back removed trust.
            await this.save([]);
            return [];
        }

        const legacyFile = path.join(getDataFolder(), "trustedBoards.txt");
        let legacy = "";
        try {
            legacy = await fs.readFile(legacyFile, "utf8");
        } catch (error) {
            // ENOENT is a first run; an unread old list is read again later.
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
        }
        const oldPaths = parseTrustedPaths(legacy);
        const grants = await Promise.all(oldPaths.map(async (root) => ({
            root: BoardRoot.from(root).path,
            permissions: manifestPermissions(await readBoardManifest(BoardRoot.from(root))),
        })));
        await this.save(grants);
        return grants;
    }

    save(grants: TrustedBoardGrant[]): Promise<void> {
        return trustStore.save({ version: 1, boards: grants });
    }
}

export const boardTrustStore = new BoardTrustStore();
