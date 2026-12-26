import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    changeRowAction, confirmReset, createRepository, fillCommit, gitIn, openCommitDialog, pressCommit,
    showChanges, waitForChanges, waitForToast, withGitTree, writeHook, writeIn,
} from "./helpers.mjs";

const PULL_BUTTON = '[data-name="git-tree-pull"] button >> nth=0';

/** A new, empty folder of this test. `rmSync` follows junctions here; the targets of this module are inside the folder. */
function caseFolder(ctx, name) {
    const folder = ctx.fixture(`us-2511/${name}`);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    return folder;
}

function commitAll(git, message) {
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
}

/** A repository whose main branch is pushed to a bare folder, and a second clone of that folder. */
function createWithRemote(ctx, name, files) {
    const root = caseFolder(ctx, name);
    const bare = path.join(root, "remote.git");
    mkdirSync(bare);
    gitIn(bare)("init", "--quiet", "--bare", "-b", "main");
    const repository = createRepository(ctx, `us-2511/${name}/repo`);
    const git = gitIn(repository);
    for (const [file, text] of Object.entries(files)) writeIn(repository, file, text);
    commitAll(git, "initial");
    git("remote", "add", "origin", bare);
    git("push", "--quiet", "-u", "origin", "main");
    const otherFolder = createRepository(ctx, `us-2511/${name}/other`);
    const other = gitIn(otherFolder);
    other("remote", "add", "origin", bare);
    other("pull", "--quiet", "origin", "main");
    const pushFromOther = (file, text, message) => {
        writeIn(otherFolder, file, text);
        commitAll(other, message);
        other("push", "--quiet", "origin", "main");
    };
    return { repository, git, bare, pushFromOther };
}

const names = (output) => output.split("\0").filter(Boolean);
const unmerged = (git) => names(git("diff", "--name-only", "--diff-filter=U", "-z"));
const isFile = (file) => existsSync(file) && lstatSync(file).isFile();
const listing = (folder) => readdirSync(folder).sort().map((name) => `${name}=${readFileSync(path.join(folder, name), "utf8")}`).join(";");
const hasToast = async (ctx, pattern) =>
    (await ctx.call("ui.alerts.list", [], { dialog: true })).some((alert) => pattern.test(alert.message));

async function resetRow(ctx, name) {
    await changeRowAction(ctx, "unstaged", name, "reset-files");
    await confirmReset(ctx);
}

/** Wait until the reset either refused or put a file at `file`. */
async function waitForReset(ctx, file) {
    await ctx.waitFor(async (active) => isFile(file) || await hasToast(active, /Nothing was reset/), Boolean, { timeout: 15000 });
}

async function pull(ctx) {
    await ctx.waitFor((active) => active.call("window.screen.evaluate",
        [`() => { const button = document.querySelector('[data-name="git-tree-pull"] button'); return Boolean(button) && !button.disabled && button.getAttribute('data-disabled') === null; }`],
        { dialog: true }), Boolean, { timeout: 15000 });
    await ctx.call("window.screen.click", [PULL_BUTTON], { dialog: true });
}

async function expectConflictToast(ctx, git, file) {
    const toast = await waitForToast(ctx, /\S/);
    ctx.expect(unmerged(git).join()).toBe(file);
    ctx.expect(toast).toContain("Pull stopped with conflicts");
    ctx.expect(toast).toContain(file);
}

export default [
    test("Git changes: Reset and Stage of [ab].txt change only that file", async (ctx) => {
        caseFolder(ctx, "literal");
        const untracked = createRepository(ctx, "us-2511/literal/untracked");
        writeIn(untracked, "keep.txt", "keep\n");
        commitAll(gitIn(untracked), "initial");
        for (const file of ["a.txt", "b.txt", "[ab].txt"]) writeIn(untracked, file, `${file}\n`);

        await withGitTree(ctx, untracked, async (page) => {
            await showChanges(ctx, page);
            await resetRow(ctx, "[ab].txt");
            await ctx.waitFor(() => existsSync(path.join(untracked, "[ab].txt")), (exists) => !exists, { timeout: 15000 });
            ctx.expect(["a.txt", "b.txt"].filter((file) => existsSync(path.join(untracked, file))).join()).toBe("a.txt,b.txt");
        });

        const tracked = createRepository(ctx, "us-2511/literal/tracked");
        const git = gitIn(tracked);
        for (const file of ["a.txt", "b.txt", "[ab].txt"]) writeIn(tracked, file, "one\n");
        git("--literal-pathspecs", "add", "--", "a.txt", "b.txt", "[ab].txt");
        git("commit", "--quiet", "-m", "initial");
        for (const file of ["a.txt", "b.txt", "[ab].txt"]) writeIn(tracked, file, "two\n");

        await withGitTree(ctx, tracked, async (page) => {
            await showChanges(ctx, page);
            await changeRowAction(ctx, "unstaged", "[ab].txt", "stage-files");
            await waitForChanges(ctx, page, ({ staged }) => staged.length > 0);
            ctx.expect(names(git("diff", "--cached", "--name-only", "-z")).join()).toBe("[ab].txt");
        });
    }, { requires: ["git"] }),

    test("Git changes: Reset and Stage of a deleted file keep the folder that took its place", async (ctx) => {
        caseFolder(ctx, "folder");
        const repository = createRepository(ctx, "us-2511/folder/repo");
        const git = gitIn(repository);
        writeIn(repository, ".gitignore", "*.log\n");
        writeIn(repository, "ff", "tracked\n");
        commitAll(git, "initial");
        rmSync(path.join(repository, "ff"));
        writeIn(repository, "ff/x", "not selected\n");
        writeIn(repository, "ff/s.log", "ignored\n");

        await withGitTree(ctx, repository, async (page) => {
            await showChanges(ctx, page);
            await resetRow(ctx, "ff");
            await waitForReset(ctx, path.join(repository, "ff"));
            const kept = ["ff/x", "ff/s.log"].filter((file) => existsSync(path.join(repository, file)));
            ctx.expect(kept.join()).toBe("ff/x,ff/s.log");

            await changeRowAction(ctx, "unstaged", "ff", "stage-files");
            await waitForChanges(ctx, page, ({ staged }) => staged.length > 0);
            ctx.expect(git("diff", "--cached", "--name-status", "--no-renames").trim()).toBe("D\tff");
        });
    }, { requires: ["git"] }),

    test("Git changes: Reset never writes through a junction", async (ctx) => {
        const root = caseFolder(ctx, "junction");

        // A junction stands where the deleted file was: only the link goes, its target stays.
        const atFile = createRepository(ctx, "us-2511/junction/at-file");
        writeIn(atFile, "ff", "tracked\n");
        commitAll(gitIn(atFile), "initial");
        const targetAtFile = path.join(root, "target-at-file");
        writeIn(targetAtFile, "o.txt", "outside\n");
        rmSync(path.join(atFile, "ff"));
        symlinkSync(targetAtFile, path.join(atFile, "ff"), "junction");

        await withGitTree(ctx, atFile, async (page) => {
            await showChanges(ctx, page);
            await resetRow(ctx, "ff");
            await waitForReset(ctx, path.join(atFile, "ff"));
            ctx.expect(listing(targetAtFile)).toBe("o.txt=outside\n");
            ctx.expect(isFile(path.join(atFile, "ff"))).toBe(true);
        });

        // A junction stands where the parent folder was: refused.
        const atParent = createRepository(ctx, "us-2511/junction/at-parent");
        writeIn(atParent, "dir/f", "tracked\n");
        commitAll(gitIn(atParent), "initial");
        const targetAtParent = path.join(root, "target-at-parent");
        writeIn(targetAtParent, "o.txt", "outside\n");
        rmSync(path.join(atParent, "dir"), { recursive: true });
        symlinkSync(targetAtParent, path.join(atParent, "dir"), "junction");

        await withGitTree(ctx, atParent, async (page) => {
            await showChanges(ctx, page);
            await resetRow(ctx, "dir/f");
            await waitForReset(ctx, path.join(targetAtParent, "f"));
            ctx.expect(listing(targetAtParent)).toBe("o.txt=outside\n");
            ctx.expect(await waitForToast(ctx, /Nothing was reset/)).toContain("dir");
        });
    }, { requires: ["git"] }),

    test("Git changes: A commit refused by a silent hook is not pushed", async (ctx) => {
        const { repository, git, bare } = createWithRemote(ctx, "quiet-hook", { "notes.txt": "one\n" });
        writeIn(repository, "notes.txt", "two\n");
        commitAll(git, "unpushed");
        writeIn(repository, "notes.txt", "three\n");
        git("add", "notes.txt");
        writeHook(repository, "pre-commit", "#!/bin/sh\nexit 1\n");
        const bareHead = () => gitIn(bare)("rev-parse", "main").trim();
        const headBefore = bareHead();

        await withGitTree(ctx, repository, async (page) => {
            await showChanges(ctx, page);
            await openCommitDialog(ctx);
            await fillCommit(ctx, { message: "refused" });
            await pressCommit(ctx, { push: true });
            ctx.expect(bareHead()).toBe(headBefore);
            ctx.expect(await waitForToast(ctx, /Failed to commit/)).toContain("git commit failed");
            ctx.expect(await ctx.call("dialogs.count", undefined, { dialog: true })).toBe(1);
        });
    }, { requires: ["git"] }),

    test("Git changes: Pull reports merge and autostash conflicts with the file name", async (ctx) => {
        const file = "é ї.txt";

        const merge = createWithRemote(ctx, "pull-merge", { [file]: "base\n" });
        merge.git("config", "pull.rebase", "false");
        merge.pushFromOther(file, "theirs\n", "theirs");
        writeIn(merge.repository, file, "ours\n");
        commitAll(merge.git, "ours");
        merge.git("fetch", "--quiet");

        await withGitTree(ctx, merge.repository, async () => {
            await pull(ctx);
            await expectConflictToast(ctx, merge.git, file);
        });

        const stash = createWithRemote(ctx, "pull-autostash", { [file]: "base\n" });
        stash.git("config", "pull.rebase", "true");
        stash.git("config", "rebase.autoStash", "true");
        stash.pushFromOther(file, "theirs\n", "theirs");
        writeIn(stash.repository, file, "not committed\n");
        stash.git("fetch", "--quiet");

        await withGitTree(ctx, stash.repository, async () => {
            await pull(ctx);
            await expectConflictToast(ctx, stash.git, file);
        });
    }, { requires: ["git"] }),

    test("Git changes: Pull with pull.rebase=interactive ends without an editor", async (ctx) => {
        const { repository, git, pushFromOther } = createWithRemote(ctx, "interactive", { "notes.txt": "base\n" });
        git("config", "pull.rebase", "interactive");
        git("config", "sequence.editor", "sleep 45 && false");
        pushFromOther("theirs.txt", "theirs\n", "theirs");
        writeIn(repository, "ours.txt", "ours\n");
        commitAll(git, "ours");
        git("fetch", "--quiet");

        await withGitTree(ctx, repository, async () => {
            await pull(ctx);
            await ctx.waitFor(
                () => existsSync(path.join(repository, ".git", "rebase-merge"))
                    ? "rebase in progress"
                    : git("log", "--format=%s", "main").trim().split("\n").join(),
                (subjects) => subjects === "ours,theirs,initial",
                { timeout: 20000 },
            );
        });
    }, { requires: ["git"] }),
];
