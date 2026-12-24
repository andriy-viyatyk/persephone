/**
 * Working-copy reads of history: the commit log, file content at a revision, one commit's message and files.
 * No function throws.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { GitCommit, GitCommitFilesResult, GitFileChange, GitLogOptions, GitLogResult, GitRef } from "../../ipc/git-ipc";
import { isGitObjectId } from "../../shared/git-object-id";
import { errMessage } from "../../shared/utils";
import { requireNulList } from "./git-output";
import { acceptExit, runWorkingCopy, withPaths } from "./git-runner";

const read = (dir: string, args: string[]): Promise<string> => runWorkingCopy(dir, args, { mutating: false });

/**
 * Parse decoration refs (`%D` under `--decorate=full`), classifying each by kind
 * so the renderer can color it. Full ref paths are used so a local branch
 * whose name contains a slash (e.g. "feature/api") is NOT mistaken for a remote —
 * the namespace prefix is authoritative; checking whether the name contains a slash is not enough.
 *
 * Examples (full form): "HEAD -> refs/heads/main", "refs/heads/feature/api",
 * "refs/remotes/origin/main", "tag: refs/tags/v1.0". The returned `name` is the
 * short form (prefix stripped): "main", "feature/api", "origin/main", "v1.0".
 */
function parseDecorations(raw: string): GitRef[] {
    const out: GitRef[] = [];
    for (const part of raw.split(",")) {
        const ref = part.trim();
        if (!ref) continue;
        if (ref.startsWith("tag: ")) {
            // "tag: refs/tags/v1.0" → "v1.0"
            out.push({ name: stripRefPrefix(ref.slice(5), "refs/tags/"), kind: "tag" });
        } else if (ref === "HEAD") {
            out.push({ name: "HEAD", kind: "head" }); // detached HEAD
        } else if (ref.startsWith("HEAD -> ")) {
            // "HEAD -> refs/heads/main" → the checked-out branch "main"
            out.push({ name: stripRefPrefix(ref.slice(8), "refs/heads/"), kind: "head" });
        } else if (ref.startsWith("refs/heads/")) {
            out.push({ name: ref.slice("refs/heads/".length), kind: "branch" });
        } else if (ref.startsWith("refs/remotes/")) {
            out.push({ name: ref.slice("refs/remotes/".length), kind: "remote" });
        } else if (ref.startsWith("refs/tags/")) {
            out.push({ name: ref.slice("refs/tags/".length), kind: "tag" });
        } else {
            // Unexpected short/bare form — default to branch (no slash heuristic).
            out.push({ name: ref, kind: "branch" });
        }
    }
    return out;
}

/** Strip a known ref namespace prefix when present (leaves the value otherwise). */
function stripRefPrefix(ref: string, prefix: string): string {
    return ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
}

/** Hash, parents, subject, author name, author email, author time, decorations: one NUL element each. */
const LOG_FORMAT = "%H%x00%P%x00%s%x00%an%x00%ae%x00%at%x00%D";
const LOG_FIELDS = 7;

function parseLog(output: string): GitCommit[] {
    const values = requireNulList(output);
    if (values.length % LOG_FIELDS !== 0) throw new Error("Git returned a malformed log.");
    const out: GitCommit[] = [];
    for (let index = 0; index < values.length; index += LOG_FIELDS) {
        const [hash, parents, subject, authorName, authorEmail, at, decorations] = values.slice(index, index + LOG_FIELDS);
        // Anything Git printed around the format lands here.
        if (!isGitObjectId(hash)) throw new Error("Git returned a malformed log.");
        out.push({
            hash,
            shortHash: hash.slice(0, 7),
            parents: parents ? parents.split(" ") : [],
            subject,
            authorName,
            authorEmail,
            authorDate: Number(at) * 1000 || 0,
            refs: parseDecorations(decorations),
        });
    }
    return out;
}

/** The content of the shallow file; "" for a complete clone. */
async function readShallow(dir: string): Promise<string> {
    const file = (await read(dir, ["rev-parse", "--git-path", "shallow"])).trim();
    try {
        return await readFile(path.resolve(dir, file), "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
    }
}

/**
 * Hash of everything `log --all` starts from: all refs, the HEAD of every worktree, and the border of a
 * shallow clone (deepening changes the history without moving a ref).
 */
async function readRefsKey(dir: string): Promise<string> {
    const parts = await Promise.all([
        read(dir, ["for-each-ref", "--format=%(objectname) %(refname) %(symref)"]),
        read(dir, ["worktree", "list", "--porcelain"]),
        readShallow(dir),
    ]);
    return createHash("sha1").update(parts.join("\0")).digest("hex");
}

/** No commit yet. `log --follow` fails there, while `log --all` returns nothing. */
async function isUnborn(dir: string): Promise<boolean> {
    return await acceptExit(1, read(dir, ["rev-parse", "--verify", "-q", "HEAD"])) === undefined;
}

/**
 * Commit history, newest first and topo-ordered (a parent never precedes its children, which the swimlane
 * layout needs). `all` walks every ref; `file` follows one file's history.
 */
export async function log(dir: string, opts: GitLogOptions = {}): Promise<GitLogResult> {
    const max = opts.maxCount ?? 500;
    // Full ref paths so `%D` distinguishes local branches from remote-tracking ones.
    let args = ["log", "--topo-order", "--decorate=full", "-z", `--pretty=tformat:${LOG_FORMAT}`];
    if (opts.all) args.push("--all");
    // max <= 0 means "no limit" — load all commits.
    if (max > 0) args.push(`--max-count=${max}`);
    try {
        if (opts.file) args = withPaths([...args, "--follow"], [opts.file]);
        // The key is read before the log: a change in between only causes one more reload.
        const refsKey = opts.all ? await readRefsKey(dir) : undefined;
        if (refsKey && opts.knownRefsKey === refsKey) return { commits: [], refsKey, unchanged: true };
        if (opts.file && await isUnborn(dir)) return { commits: [] };
        return { commits: parseLog(await read(dir, args)), refsKey };
    } catch (e) {
        return { commits: [], error: errMessage(e) };
    }
}

/**
 * Blob content of a file at a revision. `rev` may be:
 *   - ""      → the index (`:path`) — the staged blob if staged, else HEAD,
 *   - "HEAD"  → the last commit,
 *   - a hash  → that commit.
 * `path` is repo-relative (forward slashes). "" when the path does not exist at that revision.
 */
export async function show(dir: string, rev: string, filePath: string): Promise<string> {
    try {
        return await read(dir, ["show", `${rev}:${filePath}`]);
    } catch {
        return "";
    }
}

/** Full message (subject and body) of one commit; "" when it cannot be read. */
export async function commitMessage(dir: string, hash: string): Promise<string> {
    try {
        return (await read(dir, ["show", "-s", "--format=%B", hash])).trimEnd();
    } catch {
        return "";
    }
}

/** Parse `diff-tree -z --name-status`: status and path, or status, old path and path for a rename or copy. */
function parseNameStatus(output: string): GitFileChange[] {
    const values = requireNulList(output);
    const files: GitFileChange[] = [];
    let index = 0;
    const next = (): string => {
        const value = values[index++];
        if (value === undefined) throw new Error("Git returned a malformed file list.");
        return value;
    };
    while (index < values.length) {
        const status = next()[0];
        const oldPath = status === "R" || status === "C" ? next() : undefined;
        files.push({ path: next(), status, ...(oldPath === undefined ? {} : { oldPath }) });
    }
    return files;
}

/** Files changed by one commit against its first parent; all files for a commit without parents. */
export async function commitFiles(dir: string, hash: string): Promise<GitCommitFilesResult> {
    try {
        // rev-list, unlike cat-file, names no parents beyond the border of a shallow clone.
        const [, parent] = (await read(dir, ["rev-list", "--parents", "-n", "1", hash])).trim().split(" ");
        const diff = ["diff-tree", "-r", "-z", "-M", "--name-status"];
        const output = await read(dir, parent
            ? [...diff, parent, hash]
            : [...diff, "--no-commit-id", "--root", hash]);
        return { files: parseNameStatus(output) };
    } catch (e) {
        return { files: [], error: errMessage(e) };
    }
}
