/**
 * Working-copy reads of the current state: repository, status, refs, upstream and config values.
 * History and commit content are in `working-copy-log.ts`, changes in `working-copy-mutations.ts`.
 * No function throws.
 */
import path from "node:path";
import type { GitAheadBehind, GitFileChange, GitIdentity, GitRefs, GitRepoInfo, GitStatusResult } from "../../ipc/git-ipc";
import { errMessage } from "../../shared/utils";
import { requireNulList } from "./git-output";
import { acceptExit, runWorkingCopy } from "./git-runner";

const read = (dir: string, args: string[]): Promise<string> => runWorkingCopy(dir, args, { mutating: false });

/** The short name of HEAD's branch (or the full one); undefined when detached. */
async function headRef(dir: string, short: boolean): Promise<string | undefined> {
    const args = ["symbolic-ref", "-q", ...(short ? ["--short"] : []), "HEAD"];
    return (await acceptExit(1, read(dir, args)))?.trim() || undefined;
}

/** The repo root and branch ("HEAD" when detached) of a directory; null when it is in no repository. */
export async function detectRepo(dir: string): Promise<GitRepoInfo | null> {
    try {
        const [root, commonDir] = (await read(dir, ["rev-parse", "--show-toplevel", "--git-common-dir"]))
            .split("\n").map((line) => line.trim());
        if (!root || !commonDir) return null;
        // Relative to `dir` when Git is run from a subfolder.
        return { root, branch: await headRef(dir, true) ?? "HEAD", commonDir: path.resolve(dir, commonDir) };
    } catch {
        return null; // There is no error channel: callers treat every failure as "no repository".
    }
}

/** `count` space-separated fields, then the rest of the record: the path, which may hold spaces. */
function splitRecord(record: string, count: number): { fields: string[]; path: string } {
    const fields: string[] = [];
    let start = 0;
    while (fields.length < count) {
        const end = record.indexOf(" ", start);
        if (end < 0) throw new Error("Git returned a malformed status record.");
        fields.push(record.slice(start, end));
        start = end + 1;
    }
    return { fields, path: record.slice(start) };
}

/** Parse `status --porcelain=v2 --branch -z`. */
function parseStatus(output: string): GitStatusResult {
    const staged: GitFileChange[] = [];
    const unstaged: GitFileChange[] = [];
    let branch: string | undefined;
    const add = (list: GitFileChange[], path: string, status: string): void => {
        if (status !== ".") list.push({ path, status });
    };
    const records = requireNulList(output);
    for (let index = 0; index < records.length; index++) {
        const record = records[index];
        const type = record[0];
        if (type === "#") {
            const header = "# branch.head ";
            if (record.startsWith(header)) {
                const name = record.slice(header.length);
                branch = name === "(detached)" ? undefined : name;
            }
        } else if (type === "1") {
            const { fields, path } = splitRecord(record, 8);
            add(staged, path, fields[1][0]);
            add(unstaged, path, fields[1][1]);
        } else if (type === "2") {
            const { fields, path } = splitRecord(record, 9);
            const [x, y] = fields[1];
            const oldPath = records[++index];
            if (oldPath === undefined) throw new Error("Git returned a rename without its old path.");
            if (x === "R" || x === "C") {
                staged.push({ path, status: x, oldPath });
                add(unstaged, path, y);
                continue;
            }
            add(staged, path, x);
            // A rename or copy in the working tree only: the changes list shows its two halves.
            if (y === "R") unstaged.push({ path: oldPath, status: "D" }, { path, status: "A" });
            else if (y === "C") unstaged.push({ path, status: "A" });
            else add(unstaged, path, y);
        } else if (type === "u") {
            const { path } = splitRecord(record, 10);
            add(staged, path, "U");
            add(unstaged, path, "U");
        } else if (type === "?") {
            add(unstaged, splitRecord(record, 1).path, "?");
        } else if (type !== "!") {
            throw new Error("Git returned an unknown status record.");
        }
    }
    return { staged, unstaged, branch };
}

/** Staged and unstaged changes (untracked ones included) and the current branch. */
export async function status(dir: string): Promise<GitStatusResult> {
    try {
        return parseStatus(await read(dir, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]));
    } catch (e) {
        return { staged: [], unstaged: [], error: errMessage(e) };
    }
}

/** Short ref names of one namespace; a symbolic ref such as `<remote>/HEAD` is no branch. */
async function listRefs(dir: string, namespace: string, sortKey: string): Promise<string[]> {
    const output = await read(dir, ["for-each-ref", `--sort=${sortKey}`, "--format=%(refname:short)%00%(symref)", namespace]);
    return output.split("\n").flatMap((line) => {
        const [name, symref] = line.split("\0");
        return name && !symref ? [name] : [];
    });
}

/** Local branches, remotes, remote branches and tags, newest first, and the current branch. */
export async function refs(dir: string): Promise<GitRefs> {
    try {
        const [localBranches, remoteBranches, tags, remoteNames, current] = await Promise.all([
            listRefs(dir, "refs/heads", "-committerdate"),
            listRefs(dir, "refs/remotes", "-committerdate"),
            listRefs(dir, "refs/tags", "-creatordate"),
            read(dir, ["remote"]),
            headRef(dir, true),
        ]);
        const remotes = remoteNames.split("\n").map((line) => line.trim()).filter(Boolean);
        return { current, localBranches, remotes, remoteBranches, tags };
    } catch (e) {
        return { localBranches: [], remotes: [], remoteBranches: [], tags: [], error: errMessage(e) };
    }
}

/** Commits of the current branch that its upstream lacks (ahead) and the other way round (behind). */
export async function aheadBehind(dir: string): Promise<GitAheadBehind> {
    const none: GitAheadBehind = { ahead: 0, behind: 0, hasUpstream: false };
    try {
        const ref = await headRef(dir, false);
        if (!ref) return none;
        const listed = await read(dir, ["for-each-ref", "--format=%(refname)%00%(upstream)%00%(upstream:short)", ref]);
        // The pattern also matches refs below `ref`; a branch without a commit has no line.
        const line = listed.split("\n").map((l) => l.split("\0")).find(([name]) => name === ref);
        const upstreamRef = line?.[1];
        if (!upstreamRef) return none;
        // A deleted upstream branch stays configured.
        if (await acceptExit(1, read(dir, ["rev-parse", "--verify", "-q", upstreamRef])) === undefined) return none;
        const counts = (await read(dir, ["rev-list", "--left-right", "--count", `${upstreamRef}...HEAD`])).trim().split(/\s+/);
        return {
            behind: parseInt(counts[0] ?? "0", 10) || 0,
            ahead: parseInt(counts[1] ?? "0", 10) || 0,
            upstream: line[2],
            hasUpstream: true,
        };
    } catch {
        return none;
    }
}

/** Configured fetch URL of a remote; "" when there is none. */
export async function remoteUrl(dir: string, remote: string): Promise<string> {
    if (!remote) return "";
    try {
        return (await read(dir, ["remote", "get-url", remote])).trim();
    } catch {
        return "";
    }
}

/** The effective `user.name` and `user.email`, to prefill the commit dialog; "" when unset. */
export async function getIdentity(dir: string): Promise<GitIdentity> {
    const value = async (key: string): Promise<string> => {
        try {
            return (await read(dir, ["config", key])).trim();
        } catch {
            return "";
        }
    };
    const [name, email] = await Promise.all([value("user.name"), value("user.email")]);
    return { name, email };
}
