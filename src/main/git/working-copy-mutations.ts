/** Changes to a working copy. No function throws: a failure is `{ ok: false, error }` for the renderer to toast. */
import fs from "node:fs/promises";
import path from "node:path";
import type { GitFetchOptions, GitIdentity, GitMutationResult, GitPullOptions, GitPullResult, GitPushOptions, GitPushResult, GitSwitchTarget } from "../../ipc/git-ipc";
import { errMessage } from "../../shared/utils";
import { checkDiscard } from "./working-copy-discard-guard";
import { parseNulList } from "./git-output";
import { classifyPushRejection } from "./git-push";
import { acceptExit, runWorkingCopy, withPaths } from "./git-runner";

async function mutation(run: () => Promise<void>): Promise<GitMutationResult> {
    try {
        await run();
        return { ok: true };
    } catch (e) {
        return { ok: false, error: errMessage(e) };
    }
}

const change = (dir: string, args: string[]): Promise<string> => runWorkingCopy(dir, args, { mutating: true });
const query = (dir: string, args: string[]): Promise<string> => runWorkingCopy(dir, args, { mutating: false });
const network = (dir: string, args: string[]): Promise<string> =>
    runWorkingCopy(dir, args, { mutating: true, network: true });

const lines = (output: string): string[] => output.split("\n").map((line) => line.trim()).filter(Boolean);

/**
 * True when a folder stands at the path of an index entry, so plain `add` would also stage every file in it.
 * A nested repository arrives with a trailing slash and is added as it is.
 */
async function needsUpdateOnly(dir: string, name: string): Promise<boolean> {
    if (name.endsWith("/")) return false;
    const file = path.join(dir, name);
    try {
        if (!(await fs.stat(file)).isDirectory()) return false;
        if (!(await fs.lstat(file)).isSymbolicLink()) return true;
    } catch {
        return false; // Deleted: plain `add` stages that.
    }
    // A link to a folder: where Git sees it as a file, `add -u` would leave a new one out without an error.
    const others = await query(dir, withPaths(["ls-files", "--others", "-z"], [name]));
    return !parseNulList(others).includes(name);
}

export async function stage(dir: string, paths: string[]): Promise<GitMutationResult> {
    if (!paths.length) return { ok: true };
    return mutation(async () => {
        withPaths([], paths); // Validate before the file-system looks.
        const updateOnly: string[] = [];
        const added: string[] = [];
        for (const name of paths) (await needsUpdateOnly(dir, name) ? updateOnly : added).push(name);
        if (updateOnly.length) await change(dir, withPaths(["add", "-u"], updateOnly));
        if (added.length) await change(dir, withPaths(["add"], added));
    });
}

/** Also works before the first commit. */
export async function unstage(dir: string, paths: string[]): Promise<GitMutationResult> {
    if (!paths.length) return { ok: true };
    return mutation(async () => {
        await change(dir, withPaths(["reset", "-q"], paths));
    });
}

/** Restore tracked paths from the index and delete untracked ones. DESTRUCTIVE: the caller confirms first. */
export async function discard(dir: string, trackedPaths: string[], untrackedPaths: string[]): Promise<GitMutationResult> {
    if (!trackedPaths.length && !untrackedPaths.length) return { ok: true };
    return mutation(async () => {
        const { links } = await checkDiscard(dir, trackedPaths, untrackedPaths);
        for (const link of links) await fs.unlink(path.join(dir, link));
        if (untrackedPaths.length) {
            // Only intent-to-add entries differ as "added" between index and work tree. They must leave the
            // index, or `clean` keeps the file.
            const intended = parseNulList(await query(dir, withPaths(
                ["diff", "--name-only", "--diff-filter=A", "--no-renames", "-z"], untrackedPaths)));
            if (intended.length) await change(dir, withPaths(["reset", "-q"], intended));
            await change(dir, withPaths(["clean", "-f"], untrackedPaths));
        }
        // Last: it runs the post-checkout hook and returns the hook's exit code.
        if (trackedPaths.length) await change(dir, withPaths(["checkout"], trackedPaths));
    });
}

/** Commit what is staged. `identity` applies to this commit only; no config file is written. */
export async function commit(dir: string, message: string, identity?: GitIdentity): Promise<GitMutationResult> {
    if (!message.trim()) return { ok: false, error: "Empty commit message" };
    return mutation(async () => {
        const config = identity && (identity.name || identity.email)
            ? ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`]
            : [];
        await change(dir, [...config, "commit", "-m", message]);
    });
}

export async function switchTo(dir: string, target: GitSwitchTarget): Promise<GitMutationResult> {
    return mutation(async () => {
        switch (target.type) {
            case "branch":
                await change(dir, ["switch", target.name]);
                break;
            case "commit":
                await change(dir, ["switch", "--detach", target.hash]);
                break;
            case "tag":
                await change(dir, ["switch", "--detach", target.name]);
                break;
            case "remote": {
                // "origin/feature/x" → local "feature/x" (strip the first segment = remote name).
                const short = target.ref.slice(target.ref.indexOf("/") + 1);
                // Checked first: a failing post-checkout hook gives exit 1 after the branch was created.
                const local = await acceptExit(1, query(dir, ["rev-parse", "--verify", "-q", `refs/heads/${short}`]));
                await change(dir, local === undefined ? ["switch", "-c", short, "--track", target.ref] : ["switch", short]);
                break;
            }
        }
    });
}

/** `checkout` true also switches to the new branch, keeping the staged index. */
export async function createBranch(dir: string, name: string, startPoint?: string, checkout = false): Promise<GitMutationResult> {
    if (!name.trim()) return { ok: false, error: "Empty branch name" };
    // `git branch -D <ref>` is a delete.
    if (name.startsWith("-")) return { ok: false, error: `Invalid branch name: "${name}"` };
    return mutation(async () => {
        const start = startPoint ? [startPoint] : [];
        await change(dir, checkout ? ["switch", "-c", name, ...start] : ["branch", name, ...start]);
    });
}

/** Fetch one remote, or all of them. */
export async function fetch(dir: string, opts: GitFetchOptions = {}): Promise<GitMutationResult> {
    return mutation(async () => {
        await network(dir, opts.remote ? ["fetch", "--prune", opts.remote] : ["fetch", "--all", "--prune"]);
    });
}

/**
 * Push the current (or given) branch, to "origin" or the first remote. Adds `-u` when the branch has no
 * upstream. Never forces. `rejected` means the remote moved: fetch or pull first.
 */
export async function push(dir: string, opts: GitPushOptions = {}): Promise<GitPushResult> {
    try {
        let remote = opts.remote;
        if (!remote) {
            const remotes = lines(await query(dir, ["remote"]));
            remote = remotes.includes("origin") ? "origin" : remotes[0];
        }
        const head = opts.branch ? undefined : await acceptExit(1, query(dir, ["symbolic-ref", "-q", "HEAD"]));
        const branch = opts.branch || head?.trim().replace(/^refs\/heads\//, "");

        const args = ["push"];
        if (remote && branch) {
            const upstream = await query(dir, ["for-each-ref", "--format=%(upstream)", `refs/heads/${branch}`]);
            if (!upstream.trim()) args.push("-u");
            args.push(remote, branch);
        }
        await network(dir, args);
        return { ok: true };
    } catch (e) {
        const error = errMessage(e);
        return { ok: false, error, rejected: classifyPushRejection(error) === "moved" };
    }
}

/** Pull from the upstream. Unmerged files are a failure also when Git exits 0 (autostash re-apply). */
export async function pull(dir: string, opts: GitPullOptions = {}): Promise<GitPullResult> {
    const args = ["pull"];
    if (opts.rebase) args.push("--rebase");
    if (opts.ffOnly) args.push("--ff-only");

    let summary = "";
    let failure: string | undefined;
    try {
        summary = (await network(dir, args)).trim();
    } catch (e) {
        failure = errMessage(e);
    }
    let conflicts: string[] = [];
    try {
        conflicts = parseNulList(await query(dir, ["diff", "--name-only", "--diff-filter=U", "-z"]));
    } catch {
        // The pull's own result stands.
    }
    if (conflicts.length) {
        return { ok: false, hadConflicts: true, conflicts, error: failure ?? (summary || "The pull left unmerged files.") };
    }
    return failure === undefined ? { ok: true, summary: summary || undefined } : { ok: false, error: failure };
}
