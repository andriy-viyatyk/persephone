import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    createRepository, fillCommit, gitIn, openCommitDialog, pressCommit, waitForToast, withGitTree, writeIn,
} from "./helpers.mjs";

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });
const click = (ctx, selector) => ctx.call("window.screen.click", [selector], { dialog: true });

const isShown = (ctx, selector) => evaluate(ctx,
    `() => Array.from(document.querySelectorAll(${JSON.stringify(selector)})).some((element) => element.getClientRects().length > 0)`);

const ERROR_LINES = '[data-name="git-history-error"], [data-name="git-changes-error"], [data-name="git-refs-error"], '
    + '[data-name="git-commit-diff-error"], [data-name="git-revisions-error"]';

const page$ = (page) => `pages[${JSON.stringify(page.id)}]`;

const readEditor = (ctx, page, member) => ctx.call(`${page$(page)}.editor.${member}`, undefined, { dialog: true });

function commitAll(git, message) {
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
}

/** A repository with one commit on main and one staged change. */
function stagedRepository(ctx, folder) {
    const repository = createRepository(ctx, folder);
    const git = gitIn(repository);
    writeIn(repository, "base.txt", "base\n");
    commitAll(git, "commit initial");
    writeIn(repository, "base.txt", "changed\n");
    git("add", "base.txt");
    return repository;
}

/** `count` empty commits "c 1".."c <count>" on main, with tag t<tagged> on commit "c <tagged>". */
function importHistory(repository, count, tagged) {
    let stream = "";
    for (let number = 1; number <= count; number += 1) {
        const message = `c ${number}`;
        stream += `commit refs/heads/main\nmark :${number}\n`
            + `committer Persephone UI Test <uitest@example.invalid> ${1700000000 + number} +0000\n`
            + `data ${message.length}\n${message}\n`;
        if (number > 1) stream += `from :${number - 1}\n`;
    }
    stream += `reset refs/tags/t${tagged}\nfrom :${tagged}\n`;
    execFileSync("git", ["fast-import", "--quiet"], { cwd: repository, input: stream, stdio: ["pipe", "ignore", "pipe"] });
    gitIn(repository)("reset", "--quiet", "--hard");
}

/** The subject of the topmost history row that is in view. */
const firstVisibleSubject = (ctx) => evaluate(ctx, `() => {
    const node = document.querySelector('.git-graph-node');
    const grid = node?.closest('[data-type="data-grid"]');
    if (!grid) return null;
    const header = grid.querySelector('.avg-header-cell[data-column-key]');
    const top = header ? header.getBoundingClientRect().bottom : grid.getBoundingClientRect().top;
    const rows = Array.from(grid.querySelectorAll('*'))
        .filter((element) => !element.children.length && /^c \\d+$/.test(element.textContent))
        .map((element) => ({ text: element.textContent, rect: element.getBoundingClientRect() }))
        .filter((row) => row.rect.height > 0 && row.rect.top + row.rect.height / 2 > top)
        .sort((a, b) => a.rect.top - b.rect.top);
    return rows[0]?.text ?? null;
}`);

const waitForLoaded = (ctx, page, count) => ctx.waitFor(
    (active) => readEditor(active, page, "loadedCommitCount"),
    (loaded) => loaded === count,
    { message: `${count} commits are loaded`, timeout: 20000 });

/** The history and the status of a freshly opened page are read. */
async function waitForRead(ctx, page, commits) {
    await waitForLoaded(ctx, page, commits);
    await ctx.waitFor((active) => evaluate(active,
        "() => { const button = document.querySelector('[data-name=\"git-tree-refresh\"]'); return Boolean(button) && !button.disabled && button.getAttribute('data-disabled') === null; }"),
    Boolean, { timeout: 15000 });
    await ctx.waitFor((active) => isShown(active, '[data-name="git-changes"]'), Boolean, { timeout: 15000 });
}

/**
 * Opening a page can still cause one watcher reload (the app's own first status run), which starts 500 ms later.
 * It changes nothing that can be seen, so read for a while instead of waiting for a state.
 */
async function letOpeningSettle(ctx, page) {
    const until = Date.now() + 1500;
    do {
        await readEditor(ctx, page, "loadedCommitCount");
    } while (Date.now() < until);
}

const waitForErrorLine = (ctx, name) => ctx.waitFor(
    (active) => evaluate(active, `() => {
        const line = document.querySelector('[data-name="${name}"]');
        return line && line.getClientRects().length > 0 ? line.textContent : '';
    }`),
    (text) => text.includes("Git could not read the repository"),
    { message: `the line ${name} says that Git could not read the repository`, timeout: 10000 });

export default [
    test("A branch switched while the commit dialog is open is not committed to", async (ctx) => {
        const repository = stagedRepository(ctx, "us-2513/switched");
        const git = gitIn(repository);
        const count = (branch) => git("rev-list", "--count", branch).trim();

        await withGitTree(ctx, repository, async () => {
            await openCommitDialog(ctx);
            await fillCommit(ctx, { message: "commit from dialog" });
            git("switch", "--quiet", "-c", "other");
            await pressCommit(ctx);
            ctx.expect(count("other")).toBe("1");
            ctx.expect(count("main")).toBe("1");
            ctx.expect(git("diff", "--cached", "--name-only").trim()).toBe("base.txt");
            await waitForToast(ctx, "The current branch is now other");
            ctx.expect(await isShown(ctx, '[data-name="commit-dialog"]')).toBe(true);

            await fillCommit(ctx, { branch: "other" });
            await pressCommit(ctx);
            ctx.expect(git("log", "-1", "--format=%s", "other").trim()).toBe("commit from dialog");
            ctx.expect(count("main")).toBe("1");
        });
    }, { requires: ["git"] }),

    test("Loaded history, selection and scroll survive a saved file and a commit from outside", async (ctx) => {
        const repository = createRepository(ctx, "us-2513/history");
        const git = gitIn(repository);
        importHistory(repository, 450, 100);

        await withGitTree(ctx, repository, async (page) => {
            await waitForRead(ctx, page, 200);
            await letOpeningSettle(ctx, page);
            await click(ctx, '[data-action="load-more"]');
            await waitForLoaded(ctx, page, 400);
            await ctx.waitFor((active) => readEditor(active, page, "refs"),
                (refs) => refs?.tags.includes("t100"), { timeout: 15000 });
            await ctx.call(`${page$(page)}.editor.revealRef`, ["t100", "tag"], { dialog: true });
            await ctx.app.window.screen.waitFor({ text: "c 100", timeout: 15000 });
            await click(ctx, 'text="c 100"');
            const selected = async () => (await readEditor(ctx, page, "selectedCommit"))?.subject ?? null;
            await ctx.waitFor(selected, (subject) => subject === "c 100");
            const firstRow = await firstVisibleSubject(ctx);
            ctx.expect(Boolean(firstRow)).toBe(true);

            writeIn(repository, "new.txt", "saved\n");
            await ctx.waitFor((active) => active.call(`${page$(page)}.panels.git.unstaged`, undefined, { dialog: true }),
                (changes) => changes?.some((change) => change.path === "new.txt"), { timeout: 15000 });
            await ctx.waitFor((active) => evaluate(active,
                "() => !document.querySelector('[data-name=\"git-tree-refresh\"]')?.disabled"), Boolean);
            ctx.expect(await readEditor(ctx, page, "loadedCommitCount")).toBe(400);
            ctx.expect(await selected()).toBe("c 100");
            ctx.expect(await firstVisibleSubject(ctx)).toBe(firstRow);

            await click(ctx, '[data-action="load-all"]');
            await waitForLoaded(ctx, page, 450);
            git("commit", "--quiet", "--allow-empty", "-m", "outside");
            await ctx.waitFor((active) => readEditor(active, page, "commits"),
                (commits) => commits?.[0]?.subject === "outside", { timeout: 20000 });
            ctx.expect(await readEditor(ctx, page, "loadedCommitCount")).toBe(451);
            ctx.expect(await selected()).toBe("c 100");
        });
    }, { requires: ["git"] }),

    test("A commit on a new branch can be retried after a failed hook", async (ctx) => {
        const repository = stagedRepository(ctx, "us-2513/hook");
        const git = gitIn(repository);
        const hook = path.join(repository, ".git", "hooks", "pre-commit");
        writeIn(repository, path.join(".git", "hooks", "pre-commit"), '#!/bin/sh\necho "the hook refuses" >&2\nexit 1\n');
        const main = git("rev-parse", "main").trim();

        await withGitTree(ctx, repository, async () => {
            await openCommitDialog(ctx);
            await fillCommit(ctx, { message: "commit on topic", branch: "topic" });
            await pressCommit(ctx);
            await waitForToast(ctx, "the hook refuses");
            ctx.expect(await isShown(ctx, '[data-name="commit-dialog"]')).toBe(true);
            ctx.expect(git("rev-parse", "topic").trim()).toBe(main);

            rmSync(hook);
            await pressCommit(ctx);
            const toasts = await ctx.call("ui.alerts.list", [], { dialog: true });
            ctx.expect(toasts.map((toast) => toast.message).filter((text) => text.includes("already exists"))).toEqual([]);
            ctx.expect(git("log", "-1", "--format=%s", "topic").trim()).toBe("commit on topic");
            ctx.expect(git("rev-parse", "main").trim()).toBe(main);
            await ctx.waitFor((active) => isShown(active, '[data-name="commit-dialog"]'), (shown) => !shown);
        });
    }, { requires: ["git"] }),

    test("A repository Git cannot read shows an error line and keeps the lists", async (ctx) => {
        const noErrorLine = async () => ctx.expect(await isShown(ctx, ERROR_LINES)).toBe(false);

        const unborn = createRepository(ctx, "us-2513/unborn");
        writeIn(unborn, "first.txt", "first\n");
        await withGitTree(ctx, unborn, async (page) => {
            await waitForRead(ctx, page, 0);
            await ctx.waitFor((active) => active.call(`${page$(page)}.panels.git.unstaged`, undefined, { dialog: true }),
                (changes) => changes?.length === 1, { timeout: 15000 });
            await noErrorLine();
        });

        const repository = createRepository(ctx, "us-2513/broken");
        const git = gitIn(repository);
        writeIn(repository, "readme.txt", "text\n");
        commitAll(git, "commit initial");
        git("checkout", "--quiet", "--detach");
        const config = path.join(repository, ".git", "config");
        const goodConfig = readFileSync(config, "utf8");

        await withGitTree(ctx, repository, async (page) => {
            await waitForRead(ctx, page, 1);
            await noErrorLine();
            try {
                appendFileSync(config, "[broken\n");
                await waitForErrorLine(ctx, "git-history-error");
                await waitForErrorLine(ctx, "git-changes-error");
                ctx.expect(await readEditor(ctx, page, "loadedCommitCount")).toBe(1);

                await click(ctx, '[data-name="git-panel-tabs"] >> text="Branches"');
                await waitForErrorLine(ctx, "git-refs-error");
                await click(ctx, 'text="commit initial"');
                await click(ctx, '[data-name="git-tree-bottom-tab-select"] >> text="Diff"');
                await waitForErrorLine(ctx, "git-commit-diff-error");
                ctx.expect((await evaluate(ctx,
                    "() => document.querySelector('[data-name=\"commit-diff\"]')?.textContent ?? ''"))
                    .includes("No file changes")).toBe(false);
            } finally {
                writeFileSync(config, goodConfig);
            }
            await ctx.waitFor((active) => isShown(active, ERROR_LINES), (shown) => !shown,
                { message: "every error line is gone", timeout: 15000 });
            await ctx.waitFor((active) => evaluate(active,
                "() => document.querySelector('[data-name=\"commit-diff-files\"]')?.textContent ?? ''"),
            (text) => text.includes("readme.txt"), { timeout: 15000 });
        });
    }, { requires: ["git"] }),
];
