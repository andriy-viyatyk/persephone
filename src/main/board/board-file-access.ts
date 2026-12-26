import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codedError } from "../../shared/coded-error";
import { BoardGrant } from "../../shared/board/board-grant";
import { BoardRoot } from "../../shared/board/board-root";
import { namesAnotherComputer } from "../../shared/platform";
import { comparePathKey, isPathInside } from "../core/utils";
import { boardTrustService } from "./board-trust-service";

type FileIntent = "read" | "write" | "folder" | "list";
type GrantKind = "folder" | "file";

interface PickedPath {
    readonly path: string;
    readonly folder: boolean;
}

/** `spelled`: the requested spelling of a path on another computer, when it differs from the canonical `path`. */
export type RememberPlan = { kind: "covered" } | { kind: "declined" } | { kind: "ask"; path: string; spelled?: string };

/** What a path outside the file methods is used for: a link to open, or a folder to start from. */
export type ContactUse = "link" | "location";

/**
 * Grants belong to the root the caller passed (as the user registered or opened it, compared with `BoardRoot` keys).
 * Real paths are only used to compare files, so a board behind a junction never reads another record's grants.
 */
export class BoardFileAccessService {
    private readonly picks = new Map<string, PickedPath[]>();
    private readonly sourceReads = new Map<string, Set<string>>();
    private readonly deliveredSources = new Map<string, Set<string>>();
    private trustedKeys = new Set<string>();

    /** Resolve and authorize a path a board asked for. Looks up the board's grant; no grant denies. */
    async authorize(boardRoot: string, requestedPath: string, intent: FileIntent): Promise<string> {
        const grant = await boardTrustService.getGrant(boardRoot);
        if (!grant) throw BoardGrant.deny("fileSystem");
        return this.resolve(boardRoot, requestedPath, intent, grant);
    }

    /** Resolve a hosted document read by exact canonical identity, or use normal file authorization. */
    async authorizeHostedRead(boardRoot: string, requestedPath: string, hostedPath: string | null): Promise<string> {
        const grant = await boardTrustService.getGrant(boardRoot);
        if (!grant) throw BoardGrant.deny("fileSystem");
        if (hostedPath) {
            try {
                validateRequestedPath(requestedPath);
                validateRequestedPath(hostedPath);
                const root = await realpathNative(boardRoot);
                const hostedCanonical = await realpathNative(lexicalTarget(root, hostedPath));
                const target = lexicalTarget(root, requestedPath);
                // Another computer is looked at only when the spelling is the hosted document; else `authorize` decides.
                const remote = namesAnotherComputer(requestedPath) || namesAnotherComputer(target);
                if (!remote || sameSpelling(target, hostedPath) || sameSpelling(target, hostedCanonical)) {
                    const requestedCanonical = await realpathNative(target);
                    if (sameSpelling(requestedCanonical, hostedCanonical)) return requestedCanonical;
                }
            } catch {
                // Invalid or missing candidates cannot use the hosted-document exception.
            }
        }
        return this.authorize(boardRoot, requestedPath, "read");
    }

    /** Confine access to a resource root without requiring a board trust grant. */
    async authorizeInsideRoot(rootPath: string, requestedPath: string): Promise<string> {
        validateRequestedPath(requestedPath);
        const root = await realpathNative(rootPath);
        const target = lexicalTarget(root, requestedPath);
        if ((namesAnotherComputer(requestedPath) || namesAnotherComputer(target))
            && !isPathInside(root, target) && !isPathInside(rootPath, target)) throw BoardGrant.deny("fileSystem");
        const candidate = await resolveExistingOrNewTarget(target, "read");
        if (!isPathInside(root, candidate)) throw BoardGrant.deny("fileSystem");
        return candidate;
    }

    /**
     * False only for a spelling that names another computer outside what the board may use. Text and memory only: a local
     * path is not looked at. For callers outside this service; the file methods follow `fileSystem` alone.
     */
    async mayContact(boardRoot: string, spelling: string, use: ContactUse, hostedPath?: string | null): Promise<boolean> {
        if (!namesAnotherComputer(spelling)) return true;
        const grant = await boardTrustService.getGrant(boardRoot);
        if (!grant) return false;
        // Such a board already reaches any computer with its own programs.
        if (grant.canLaunchPrograms()) return true;
        let value = spelling.trim();
        if (/^file:/i.test(value)) {
            try { value = fileURLToPath(value); } catch { return false; }
        }
        const root = await realpathNative(boardRoot);
        const target = lexicalTarget(root, value);
        if (hostedPath && sameSpelling(target, hostedPath)) return true;
        const candidates = [target];
        if (use === "link") {
            // An entry of an archive that the board may read.
            for (let at = target.indexOf("!"); at >= 0; at = target.indexOf("!", at + 1)) candidates.push(target.slice(0, at));
        }
        for (const candidate of candidates) {
            if (await this.spellingInScope(boardRoot, root, candidate, grant, "read")) return true;
        }
        if (use !== "location") return false;
        // The user opened something from this share, so no new computer is contacted.
        const share = shareKey(target);
        if (!share) return false;
        const opened = [...(this.deliveredSources.get(BoardRoot.from(boardRoot).key) ?? [])];
        if (hostedPath) opened.push(comparePathKey(hostedPath));
        return opened.some((key) => shareKey(key) === share);
    }

    async planRemember(boardRoot: string, kind: GrantKind, requestedPath: string): Promise<RememberPlan> {
        let spelled: string | undefined;
        if (namesAnotherComputer(requestedPath)) {
            const grant = await boardTrustService.getGrant(boardRoot);
            const root = await realpathNative(boardRoot);
            spelled = lexicalTarget(root, requestedPath);
            if (!grant || !await this.spellingInScope(boardRoot, root, spelled, grant, "read")) {
                throw codedError("permission-denied", notRememberableMessage(kind));
            }
        }
        if (await this.isRemembered(boardRoot, kind, requestedPath)) return { kind: "covered" };
        const grant = await boardTrustService.getGrant(boardRoot);
        if (grant?.fileSystemMode() === "full") return { kind: "covered" };

        const picked = kind === "folder"
            ? await this.isDialogPickedPath(boardRoot, requestedPath, true)
            : await this.isDialogPickedPath(boardRoot, requestedPath, false)
                ?? await this.isDeliveredSourceFile(boardRoot, requestedPath);
        if (!picked) throw codedError("permission-denied", notRememberableMessage(kind));
        if (!grant) throw codedError("permission-denied", "This board is not trusted.");
        if (grant.fileSystemMode() !== "board") return { kind: "declined" };

        if (kind === "folder") {
            const folderStat = await fs.promises.stat(picked).catch((): undefined => undefined);
            if (!folderStat?.isDirectory()) throw codedError("not-directory", "The selected folder is no longer a folder.");
        } else {
            const selectedStat = await fs.promises.stat(picked).catch((): undefined => undefined);
            if (selectedStat && !selectedStat.isFile()) throw codedError("permission-denied", "Only regular files can be remembered.");
            if (!selectedStat) {
                const parentStat = await fs.promises.stat(path.dirname(picked));
                if (!parentStat.isDirectory()) throw codedError("not-directory", "The selected file's parent path is not a folder.");
            }
        }
        return { kind: "ask", path: picked, ...(spelled && !sameSpelling(spelled, picked) ? { spelled } : {}) };
    }

    async remember(boardRoot: string, kind: GrantKind, canonicalPath: string): Promise<void> {
        await boardTrustService.addFileAccessGrant(boardRoot, kind, canonicalPath);
    }

    async revoke(boardRoot: string, kind: GrantKind, canonicalPath: string): Promise<void> {
        await boardTrustService.revokeFileAccessGrant(boardRoot, kind, canonicalPath);
    }

    async grantSourceReads(boardRoot: string, sourceValues: string[], contextValues: string[] = []): Promise<void> {
        const grant = await boardTrustService.getGrant(boardRoot);
        if (!grant) throw new Error("This board is not trusted.");
        await this.recordSourceReads(boardRoot, sourceValues, grant.fileSystemMode() === "board" ? contextValues : []);
    }

    async requireDialogPermission(boardRoot: string): Promise<void> {
        const grant = await boardTrustService.getGrant(boardRoot);
        if (!grant || grant.fileSystemMode() === false) {
            throw codedError("permission-denied", BoardGrant.deny("fileSystem").message);
        }
    }

    async recordPickedPaths(boardRoot: string, values: string | string[] | undefined, folder: boolean): Promise<void> {
        await this.requireDialogPermission(boardRoot);
        if (values === undefined) return;
        // Taken before the first await: parallel calls add to one list, and a list removed meanwhile is read by nobody.
        const target = entryOf(this.picks, BoardRoot.from(boardRoot).key, (): PickedPath[] => []);
        const root = await realpathNative(boardRoot);
        const found: PickedPath[] = [];
        for (const value of Array.isArray(values) ? values : [values]) {
            const resolved = await this.resolveUserPicked(boardRoot, value, folder ? "folder" : "write");
            found.push({ path: resolved, folder });
            // A share can be named in two ways (the picked one and the canonical one); the board may use both.
            const spelled = lexicalTarget(root, value);
            if (namesAnotherComputer(spelled) && !sameSpelling(spelled, resolved)) found.push({ path: spelled, folder });
        }
        target.push(...found);
    }

    onTrustSnapshot(trustedRoots: readonly string[]): void {
        const next = new Set(trustedRoots.map((root) => BoardRoot.from(root).key));
        const removed = [...this.trustedKeys].filter((key) => !next.has(key));
        this.trustedKeys = next;
        for (const key of removed) this.forgetKey(key);
    }

    private async isDeliveredSourceFile(boardRoot: string, requestedPath: string): Promise<string | undefined> {
        const candidate = await realpathNative(requestedPath);
        const key = BoardRoot.from(boardRoot).key;
        if (!this.deliveredSources.get(key)?.has(comparePathKey(candidate))) return undefined;
        if (!(await fs.promises.stat(candidate)).isFile()) return undefined;
        return candidate;
    }
    private async isDialogPickedPath(boardRoot: string, requestedPath: string, folder: boolean): Promise<string | undefined> {
        const candidate = await resolveExistingOrNewTarget(requestedPath, folder ? "folder" : "write");
        const picks = this.picks.get(BoardRoot.from(boardRoot).key) ?? [];
        return picks.some((pick) => pick.folder === folder && comparePathKey(pick.path) === comparePathKey(candidate)) ? candidate : undefined;
    }
    private async resolve(boardRoot: string, requestedPath: string, intent: FileIntent, grant: BoardGrant): Promise<string> {
        validateRequestedPath(requestedPath);
        const root = await realpathNative(boardRoot);
        const target = lexicalTarget(root, requestedPath);
        await this.assertSpelling(boardRoot, root, requestedPath, target, grant, intent);
        const candidate = await resolveExistingOrNewTarget(target, intent);
        const grants = await boardTrustService.getFileAccessGrants(boardRoot);
        await this.verifyFileGrantIdentity(candidate, intent, grants.fileGrants);
        if (!this.allowedByScope(boardRoot, root, candidate, grant, intent, grants)) throw BoardGrant.deny("fileSystem");
        return candidate;
    }

    /** `allowedByScope` for a spelling; text and memory only. Both spellings of the board root are used. */
    private async spellingInScope(boardRoot: string, root: string, target: string, grant: BoardGrant,
        intent: FileIntent): Promise<boolean> {
        if (isPathInside(boardRoot, target) || isPathInside(root, target)) return true;
        const grants = await boardTrustService.getFileAccessGrants(boardRoot);
        return this.allowedByScope(boardRoot, root, target, grant, intent, grants);
    }

    /** Refuse a path on another computer by its spelling, before any file system call. */
    private async assertSpelling(boardRoot: string, root: string, requestedPath: string, target: string,
        grant: BoardGrant, intent: FileIntent): Promise<void> {
        if (!namesAnotherComputer(requestedPath) && !namesAnotherComputer(target)) return;
        if (!await this.spellingInScope(boardRoot, root, target, grant, intent)) throw BoardGrant.deny("fileSystem");
    }

    private async verifyFileGrantIdentity(candidate: string, intent: FileIntent, fileGrants: readonly string[]): Promise<void> {
        const fileGrant = fileGrants.find((file) => this.isGrantedFile([file], candidate));
        if (fileGrant && intent !== "folder" && intent !== "list") {
            try {
                const stat = await fs.promises.stat(candidate);
                if (!stat.isFile()) throw BoardGrant.deny("fileSystem");
                const real = await realpathNative(candidate);
                if (comparePathKey(real) !== comparePathKey(fileGrant)) throw BoardGrant.deny("fileSystem");
            } catch (error: unknown) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT" || intent !== "write") throw error;
                const parent = await realpathNative(path.dirname(candidate));
                if (comparePathKey(path.join(parent, path.basename(candidate))) !== comparePathKey(fileGrant)) throw BoardGrant.deny("fileSystem");
            }
        }
    }

    private async resolveUserPicked(boardRoot: string, requestedPath: string, intent: FileIntent): Promise<string> {
        validateRequestedPath(requestedPath);
        const root = await realpathNative(boardRoot);
        const candidate = await resolveExistingOrNewTarget(path.isAbsolute(requestedPath) ? requestedPath : path.resolve(root, requestedPath), intent);
        const grants = await boardTrustService.getFileAccessGrants(boardRoot);
        await this.verifyFileGrantIdentity(candidate, intent, grants.fileGrants);
        return candidate;
    }

    /** `boardRoot` selects the grants; `realRoot` only tells whether a file is inside the board folder. */
    private allowedByScope(boardRoot: string, realRoot: string, candidate: string, grant: BoardGrant, intent: FileIntent,
        grants: { folderGrants: string[]; fileGrants: string[] }): boolean {
        const mode = grant.fileSystemMode();
        if (mode === "full") return true;
        if (intent === "read") {
            const key = BoardRoot.from(boardRoot).key;
            const candidateKey = comparePathKey(candidate);
            if (this.sourceReads.get(key)?.has(candidateKey) || this.deliveredSources.get(key)?.has(candidateKey)) return true;
        }
        if (mode !== "board") return false;
        if (isPathInside(realRoot, candidate)) return true;
        const picks = this.picks.get(BoardRoot.from(boardRoot).key) ?? [];
        if (picks.some((pick) => pick.folder ? isPathInside(pick.path, candidate) : comparePathKey(pick.path) === comparePathKey(candidate))) return true;
        if ((intent === "read" || intent === "list" || intent === "folder") && this.coversFolder(grants.folderGrants, candidate)) return true;
        return (intent === "read" || intent === "write") && this.isGrantedFile(grants.fileGrants, candidate);
    }

    private coversFolder(folders: readonly string[], candidate: string): boolean {
        return folders.some((folder) => isPathInside(folder, candidate));
    }

    private isGrantedFile(files: readonly string[], candidate: string): boolean {
        return files.some((file) => comparePathKey(file) === comparePathKey(candidate));
    }

    private async isRemembered(boardRoot: string, kind: GrantKind, requestedPath: string): Promise<boolean> {
        if (!path.isAbsolute(requestedPath)) return false;
        const canonical = await realpathNative(requestedPath).catch((): undefined => undefined);
        if (!canonical) return false;
        const grants = await boardTrustService.getFileAccessGrants(boardRoot);
        return kind === "folder" ? this.coversFolder(grants.folderGrants, canonical) : this.isGrantedFile(grants.fileGrants, canonical);
    }

    private async recordSourceReads(boardRoot: string, sourceValues: string[], contextValues: string[]): Promise<void> {
        if (!Array.isArray(sourceValues) || !Array.isArray(contextValues) || sourceValues.length + contextValues.length > 5000) {
            throw new TypeError("At most 5,000 source paths may be delivered at once.");
        }
        // Taken before the first await: parallel calls add to one set, and a set removed meanwhile is read by nobody.
        const key = BoardRoot.from(boardRoot).key;
        const delivered = entryOf(this.deliveredSources, key, () => new Set<string>());
        const context = entryOf(this.sourceReads, key, () => new Set<string>());
        const root = await realpathNative(boardRoot);
        for (const [values, granted] of [[sourceValues, delivered], [contextValues, context]] as const) {
            for (const value of values) {
                if (typeof value !== "string" || !path.isAbsolute(value) || /^(https?|archive):/i.test(value)) continue;
                try {
                    validateRequestedPath(value);
                    const spelled = lexicalTarget(root, value);
                    const remote = namesAnotherComputer(value);
                    // A context item was not opened by the user: its computer is contacted only when the board asks for it.
                    if (remote && granted === context) {
                        granted.add(comparePathKey(spelled));
                        continue;
                    }
                    const canonical = await realpathNative(spelled);
                    if ((await fs.promises.stat(canonical)).isFile()) {
                        granted.add(comparePathKey(canonical));
                        if (remote) granted.add(comparePathKey(spelled));
                    }
                } catch { /* delivered URLs, archive paths, missing files, and special files are not grants */ }
            }
        }
    }

    private forgetKey(key: string): void {
        this.picks.delete(key);
        this.sourceReads.delete(key);
        this.deliveredSources.delete(key);
    }
}

function entryOf<V>(map: Map<string, V>, key: string, create: () => V): V {
    let value = map.get(key);
    if (value === undefined) {
        value = create();
        map.set(key, value);
    }
    return value;
}

function normalizeWindowsComponents(value: string): string {
    const normalized = value.replace(/\//g, "\\");
    const prefix = path.win32.parse(normalized).root;
    const rest = normalized.slice(prefix.length).split("\\").filter(Boolean)
        .map((component) => {
            const withoutTrailingSpaces = component.replace(/ +$/g, "");
            if (withoutTrailingSpaces === "." || withoutTrailingSpaces === "..") return withoutTrailingSpaces;
            return component.replace(/[ .]+$/g, "");
        });
    return prefix + rest.join("\\");
}

/** The path as the OS will open it, by text alone. */
function normalizeSpelling(value: string): string {
    return process.platform === "win32" ? normalizeWindowsComponents(value) : path.normalize(value);
}

/** The path as it will be opened: absolute against `root`, `.` and `..` resolved by text. */
function lexicalTarget(root: string, value: string): string {
    const absolute = path.isAbsolute(value) ? value : path.resolve(root, value);
    return path.resolve(normalizeSpelling(absolute));
}

function sameSpelling(left: string, right: string): boolean {
    return comparePathKey(left) === comparePathKey(right);
}

/** `//host/share` of a comparison key or a path on another computer. */
function shareKey(value: string): string | undefined {
    // `\\?\UNC\host\share` is the same share; any other device path is none.
    const key = comparePathKey(value).replace(/^\/\/[?.]\/unc\//i, "//");
    return /^\/\/[^/?.][^/]*\/[^/]+/.exec(key)?.[0];
}

function notRememberableMessage(kind: GrantKind): string {
    return kind === "folder"
        ? "Only a folder picked by this board can be remembered."
        : "Only a file picked or delivered as a source to this board can be remembered.";
}

function validateRequestedPath(value: unknown): asserts value is string {
    if (typeof value !== "string" || value.trim().length === 0) throw new Error("A file path is required");
    const slashNormalized = value.replace(/\//g, "\\");
    if (slashNormalized.startsWith("\\\\?\\") || slashNormalized.startsWith("\\\\.\\")) throw BoardGrant.deny("fileSystem");
    const driveDesignator = /^[A-Za-z]:/.test(slashNormalized) ? 2 : 0;
    if (driveDesignator && !path.win32.isAbsolute(slashNormalized)) throw BoardGrant.deny("fileSystem");
    if (slashNormalized.slice(driveDesignator).includes(":")) throw BoardGrant.deny("fileSystem");
}

async function realpathNative(value: string): Promise<string> {
    return path.normalize(await fs.promises.realpath(value));
}

async function resolveExistingOrNewTarget(value: string, intent: FileIntent): Promise<string> {
    const normalized = normalizeSpelling(value);
    if (intent !== "write") return realpathNative(normalized);
    try {
        return await realpathNative(normalized);
    } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const missing: string[] = [];
    let ancestor = normalized;
    for (;;) {
        try {
            const realAncestor = await realpathNative(ancestor);
            return path.resolve(realAncestor, ...missing.reverse());
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            const parent = path.dirname(ancestor);
            if (parent === ancestor) throw error;
            missing.push(path.basename(ancestor));
            ancestor = parent;
        }
    }
}

export const boardFileAccess = new BoardFileAccessService();

