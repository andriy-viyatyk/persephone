import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    changeRowAction, confirmReset, createRepository, fillCommit, gitIn, openCommitDialog, pressCommit,
    waitForChanges, waitForToast, withGitTree, writeIn,
} from "./helpers.mjs";

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });
const click = (ctx, selector) => ctx.call("window.screen.click", [selector], { dialog: true });

/** Text of the first element that matches, or "". */
const textOf = (ctx, selector) => evaluate(ctx,
    `() => document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);

const diffText = (ctx) => evaluate(ctx,
    "() => Array.from(document.querySelectorAll('.monaco-diff-editor .view-line')).map((line) => line.textContent).join('\\n').replaceAll(String.fromCharCode(160), ' ')");

const lines = (prefix) => Array.from({ length: 12 }, (_, index) => `${prefix} line ${index + 1}\n`).join("");

const names = (text) => text.split("\0").filter(Boolean).sort();

function commitAll(git, message) {
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
}

/** The paths that differ between HEAD and the index, with their status letters. */
const staged = (git) => git("diff", "--cached", "--name-status", "-M").trim();

async function openDiffTab(ctx, subject) {
    await ctx.app.window.screen.waitFor({ text: subject, timeout: 15000 });
    await click(ctx, `text=${JSON.stringify(subject)}`);
    await click(ctx, '[data-name="git-tree-bottom-tab-select"] >> text="Diff"');
}

/** The Diff tab's file list, once it shows `name`: its text and the number of its rows. */
async function commitFileList(ctx, name) {
    const read = (active) => evaluate(active, `() => {
        const list = document.querySelector('[data-name="commit-diff-files"]');
        return { text: list?.textContent ?? '', rows: list?.querySelectorAll('.git-status-badge').length ?? 0 };
    }`);
    return ctx.waitFor(read, (list) => list.text.includes(name),
        { message: `the commit's file list shows ${name}`, timeout: 10000 });
}

export default [
    test("Unstage and reset of a renamed file keep the rename whole", async (ctx) => {
        const repository = createRepository(ctx, "us-2512/rename");
        const git = gitIn(repository);
        writeIn(repository, "old.txt", lines("kept"));
        commitAll(git, "commit initial");
        git("mv", "old.txt", "new.txt");
        writeIn(repository, "new.txt", `${lines("kept")}edited\n`);

        await withGitTree(ctx, repository, async (page) => {
            await changeRowAction(ctx, "unstaged", "new.txt", "reset-files");
            await confirmReset(ctx);
            await waitForChanges(ctx, page, (changes) => changes.unstaged.length === 0);
            ctx.expect(staged(git)).toContain("old.txt\tnew.txt");
            ctx.expect(readFileSync(path.join(repository, "new.txt"), "utf8")).toBe(lines("kept"));
            ctx.expect(existsSync(path.join(repository, "old.txt"))).toBe(false);

            await changeRowAction(ctx, "staged", "new.txt", "unstage-files");
            await waitForChanges(ctx, page, (changes) => !changes.staged.some((change) => change.path === "new.txt"));
            ctx.expect(staged(git)).toBe("");

            writeIn(repository, "other.txt", "unrelated\n");
            git("add", "other.txt");
            git("commit", "--quiet", "-m", "commit unrelated");
            ctx.expect(git("ls-tree", "--name-only", "HEAD").split("\n")).toContain("old.txt");
        });
    }, { requires: ["git"] }),

    test("Reset refuses a file with an add/add conflict", async (ctx) => {
        const repository = createRepository(ctx, "us-2512/conflict");
        const git = gitIn(repository);
        writeIn(repository, "base.txt", "base\n");
        commitAll(git, "commit initial");
        git("switch", "--quiet", "-c", "side");
        writeIn(repository, "c.txt", "side text\n");
        commitAll(git, "commit side");
        git("switch", "--quiet", "main");
        writeIn(repository, "c.txt", "main text\n");
        commitAll(git, "commit main");
        try {
            git("merge", "side");
        } catch {
            // The conflict is the setup.
        }
        const unmerged = git("ls-files", "-u");
        ctx.expect(unmerged).toContain("c.txt");
        const conflicted = readFileSync(path.join(repository, "c.txt"), "utf8");

        await withGitTree(ctx, repository, async () => {
            await ctx.waitFor((active) => textOf(active, '[data-name="git-changes-unstaged"]'),
                (text) => text.includes("c.txt"), { timeout: 15000 });
            const badge = await textOf(ctx, '[data-name="git-changes-unstaged"] .git-status-badge');

            await changeRowAction(ctx, "unstaged", "c.txt", "reset-files");
            await confirmReset(ctx);
            await waitForToast(ctx, "is unmerged");
            ctx.expect(readFileSync(path.join(repository, "c.txt"), "utf8")).toBe(conflicted);
            ctx.expect(git("ls-files", "-u")).toBe(unmerged);
            ctx.expect(badge).toBe("!");
        });
    }, { requires: ["git"] }),

    test("Reset of an intent-to-add file says it is deleted and deletes it", async (ctx) => {
        const repository = createRepository(ctx, "us-2512/intent-to-add");
        const git = gitIn(repository);
        writeIn(repository, "base.txt", "base\n");
        commitAll(git, "commit initial");
        const file = writeIn(repository, "added.txt", "new content\n");
        git("add", "-N", "added.txt");

        await withGitTree(ctx, repository, async (page) => {
            await changeRowAction(ctx, "unstaged", "added.txt", "reset-files");
            const message = await confirmReset(ctx);
            ctx.expect(message).toContain("deleted");
            await waitForChanges(ctx, page, (changes) => changes.unstaged.length === 0 && changes.staged.length === 0);
            ctx.expect(existsSync(file)).toBe(false);
            ctx.expect(git("ls-files", "added.txt")).toBe("");
        });
    }, { requires: ["git"] }),

    test("A file name with non-ASCII letters, spaces and brackets is handled as itself", async (ctx) => {
        const name = "ї sp [ab].txt";
        const repository = createRepository(ctx, "us-2512/names");
        const git = gitIn(repository);
        const all = [name, "a.txt", "b.txt"];
        for (const file of all) writeIn(repository, file, "first text\n");
        commitAll(git, "commit initial");
        for (const file of all) writeIn(repository, file, "second text\n");
        const stagedNames = () => names(git("diff", "--cached", "--name-only", "-z"));
        const dirtyNames = () => names(git("diff", "--name-only", "-z"));

        await withGitTree(ctx, repository, async (page) => {
            const listed = (list) => list.map((change) => change.path);

            await changeRowAction(ctx, "unstaged", name, "stage-files");
            await waitForChanges(ctx, page, (changes) => listed(changes.staged).includes(name));
            ctx.expect(stagedNames()).toEqual([name]);

            await changeRowAction(ctx, "staged", name, "unstage-files");
            await waitForChanges(ctx, page, (changes) => changes.staged.length === 0);
            ctx.expect(stagedNames()).toEqual([]);
            ctx.expect(dirtyNames()).toEqual([...all].sort());

            await changeRowAction(ctx, "unstaged", name, "reset-files");
            await confirmReset(ctx);
            await waitForChanges(ctx, page, (changes) => !listed(changes.unstaged).includes(name));
            ctx.expect(dirtyNames()).toEqual(["a.txt", "b.txt"]);
            ctx.expect(readFileSync(path.join(repository, name), "utf8")).toBe("first text\n");

            writeIn(repository, name, "third text\n");
            await waitForChanges(ctx, page, (changes) => listed(changes.unstaged).includes(name));
            await changeRowAction(ctx, "unstaged", name, "stage-files");
            await waitForChanges(ctx, page, (changes) => listed(changes.staged).includes(name));
            await openCommitDialog(ctx);
            await fillCommit(ctx, { message: "commit change first" });
            await pressCommit(ctx);
            await waitForChanges(ctx, page, (changes) => changes.staged.length === 0);
            ctx.expect(names(git("show", "--name-only", "--pretty=format:", "-z", "HEAD"))).toEqual([name]);
            git("commit", "--quiet", "-m", "commit only b", "b.txt");

            await openDiffTab(ctx, "commit change first");
            const list = await commitFileList(ctx, name);
            ctx.expect(list.rows).toBe(1);
            await ctx.waitFor((active) => diffText(active),
                (text) => text.includes("first text") && text.includes("third text"),
                { message: "the diff shows both sides" });

            const filePage = await ctx.app.pages.openFile(path.join(repository, name));
            await ctx.handle(ctx.app.pages[filePage.id]).editorSwitches.switchTo("file-diff");
            await ctx.waitFor((active) => active.app.pages[filePage.id].editor.id, (id) => id === "file-diff");
            await click(ctx, '[data-name="file-diff-picker-to"]');
            const history = await ctx.waitFor(
                (active) => textOf(active, '[data-name="file-diff-picker-to-popover"]'),
                (text) => text.includes("commit change first") && text.includes("commit initial"),
                { message: "the file history lists the file's commits", timeout: 15000 });
            ctx.expect(history.includes("commit only b")).toBe(false);
            await click(ctx, '[data-name="file-diff-picker-to"]');
        });
    }, { requires: ["git"] }),

    test("The Diff tab lists the files of a root commit, a rename and a merge", async (ctx) => {
        const repository = createRepository(ctx, "us-2512/commit-files");
        const git = gitIn(repository);
        // Short, so that both changed lines are on screen: the narrow diff is inline and Monaco renders only what shows.
        const kept = "kept 1\nkept 2\nkept 3\n";
        writeIn(repository, "first.txt", `${kept}before rename\n`);
        commitAll(git, "commit root");
        git("mv", "first.txt", "moved.txt");
        writeIn(repository, "moved.txt", `${kept}after rename\n`);
        commitAll(git, "commit rename");
        git("switch", "--quiet", "-c", "side");
        writeIn(repository, "side.txt", "side\n");
        commitAll(git, "commit side");
        git("switch", "--quiet", "main");
        git("merge", "--quiet", "--no-ff", "-m", "commit merge", "side");

        await withGitTree(ctx, repository, async () => {
            await openDiffTab(ctx, "commit root");
            ctx.expect((await commitFileList(ctx, "first.txt")).rows).toBe(1);

            await openDiffTab(ctx, "commit merge");
            ctx.expect((await commitFileList(ctx, "side.txt")).rows).toBe(1);

            await openDiffTab(ctx, "commit rename");
            const renamed = await commitFileList(ctx, "moved.txt");
            ctx.expect(renamed.rows).toBe(1);
            await ctx.waitFor((active) => diffText(active),
                (text) => text.includes("before rename") && text.includes("after rename"),
                { message: "the diff of the rename shows the old text" });
        });
    }, { requires: ["git"] }),

    test("A commit on a detached HEAD needs no branch name", async (ctx) => {
        const repository = createRepository(ctx, "us-2512/detached");
        const git = gitIn(repository);
        writeIn(repository, "base.txt", "base\n");
        commitAll(git, "commit initial");
        git("checkout", "--quiet", "--detach");
        writeIn(repository, "base.txt", "changed\n");
        git("add", "base.txt");
        const before = git("rev-parse", "HEAD").trim();

        await withGitTree(ctx, repository, async (page) => {
            await waitForChanges(ctx, page, (changes) => changes.staged.length === 1);
            const branch = await ctx.call(`pages[${JSON.stringify(page.id)}].panels.git.branch`, undefined, { dialog: true });
            ctx.expect(branch ?? null).toBe(null);

            await openCommitDialog(ctx);
            ctx.expect(await evaluate(ctx,
                "() => document.querySelector('[data-name=\"commit-branch\"] input')?.value ?? null")).toBe("");
            await fillCommit(ctx, { message: "commit detached" });
            // The button as the user sees it; `dialogs[0].click` checks the branch name itself.
            // The selector engine finds text in descendants only, and the label is the button's own text.
            await evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-name="commit-dialog"] button'))
                .find((button) => button.textContent.trim() === 'Commit' && !button.disabled)?.click()`);
            await waitForChanges(ctx, page, (changes) => changes.staged.length === 0);
            ctx.expect(git("rev-parse", "HEAD~1").trim()).toBe(before);
            ctx.expect(git("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("HEAD");
        });
    }, { requires: ["git"] }),
];
