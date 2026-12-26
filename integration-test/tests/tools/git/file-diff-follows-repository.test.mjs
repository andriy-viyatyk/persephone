import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closePage } from "../../editors/helpers.mjs";
import {
    changeRowAction, createRepository, fillCommit, gitIn, openCommitDialog, pressCommit,
    showChanges, withGitTree, writeIn,
} from "./helpers.mjs";

const MODIFIED = ".monaco-diff-editor .editor.modified";
const MODIFIED_LINES = `${MODIFIED} .view-lines:not(.line-delete)`;

const lines = (count, prefix = "line") => Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}\n`).join("");

/** The text drawn on one side of the visible diff editor. */
const sideText = (ctx, side) => ctx.app.window.screen.evaluate(`() => {
    const editor = Array.from(document.querySelectorAll('.monaco-diff-editor .editor.${side}'))
        .find((element) => element.getClientRects().length > 0);
    if (!editor) return '';
    return Array.from(editor.querySelectorAll('.view-lines:not(.line-delete) .view-line'))
        .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
        .map((line) => line.textContent).join('\\n').replaceAll(String.fromCharCode(160), ' ');
}`);

/** The first visible line number and the cursor's line number of the right side. */
const viewOf = (ctx) => ctx.app.window.screen.evaluate(`() => {
    const editor = Array.from(document.querySelectorAll('${MODIFIED}'))
        .find((element) => element.getClientRects().length > 0);
    if (!editor) return null;
    const top = editor.getBoundingClientRect().top;
    const numbers = Array.from(editor.querySelectorAll('.line-numbers'))
        .filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().top >= top)
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return {
        first: numbers[0]?.textContent ?? '',
        cursor: editor.querySelector('.line-numbers.active-line-number')?.textContent ?? '',
    };
}`);

const editorOf = (ctx, id) => ctx.app.pages[id].editor;
const contentOf = (ctx, id) => ctx.callText(`pages[${JSON.stringify(id)}].content`);

/** `from` must never go back to "loading" once the diff is shown. */
async function waitForFrom(ctx, id, predicate, message) {
    return ctx.waitFor(async (active) => {
        const from = await editorOf(active, id).from;
        active.expect(from === undefined).toBe(false);
        return from;
    }, predicate, { message, timeout: 15000 });
}

const waitForSide = (ctx, side, predicate, message) =>
    ctx.waitFor((active) => sideText(active, side), predicate, { message, timeout: 15000 });

/** Nothing may change for a while: read and check repeatedly. */
async function staysFor(read, check, ms = 2000) {
    const until = Date.now() + ms;
    do {
        check(await read());
    } while (Date.now() < until);
}

async function waitForDiff(ctx, id) {
    await ctx.waitFor((active) => editorOf(active, id).id, (editor) => editor === "file-diff", { timeout: 15000 });
    await ctx.waitFor((active) => editorOf(active, id).from, Boolean, { timeout: 15000 });
}

async function goToLine(ctx, line) {
    // The pane, not its lines: they are taller than the window once the diff is scrolled.
    await ctx.app.window.screen.click(MODIFIED);
    await ctx.app.window.screen.pressKey("Control+g", { target: MODIFIED });
    await ctx.waitFor((active) => active.app.window.screen.evaluate(
        "() => Boolean(document.activeElement?.closest('.quick-input-widget'))"), Boolean);
    for (const digit of String(line)) await ctx.app.window.screen.pressKey(digit);
    await ctx.app.window.screen.pressKey("Enter");
    await ctx.waitFor(viewOf, (view) => view?.cursor === String(line), { message: `the cursor is on line ${line}` });
}

/** Cleanup of a page opened on a file: nothing is saved. */
async function closeDiffPage(ctx, id) {
    const node = ctx.handle(ctx.app.pages[id]);
    if (await node.editor.id === "file-diff") {
        await node.editorSwitches.switchTo("monaco");
        await ctx.waitFor((active) => editorOf(active, id).id, (editor) => editor === "monaco");
    }
    await closePage(ctx, id);
}

/** `prepare` builds a repository and returns the file to open in File Diff. */
async function withDiffPage(ctx, name, prepare, body) {
    const folder = ctx.fixture(`us-2582/${name}`);
    rmSync(folder, { recursive: true, force: true });
    const previous = await ctx.app.settings.get("git.enabled");
    let page;
    try {
        const prepared = prepare();
        // The setup blocks the test host; let it see a closed connection before the next call.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!previous) await ctx.app.settings.set("git.enabled", true);
        page = await ctx.app.pages.openFile(prepared.file);
        const id = page.id;
        await ctx.handle(ctx.app.pages[id]).editorSwitches.switchTo("file-diff");
        await waitForDiff(ctx, id);
        await body({ id, ...prepared });
    } finally {
        if (page) await closeDiffPage(ctx, page.id);
        await ctx.app.settings.set("git.enabled", previous);
    }
}

function committedFile(ctx, folder, name, committed, working) {
    const repository = createRepository(ctx, folder);
    const git = gitIn(repository);
    const file = writeIn(repository, name, committed);
    git("add", "-A");
    git("commit", "--quiet", "-m", "initial");
    writeIn(repository, name, working);
    return { repository, git, file };
}

const clickRow = async (ctx, list, name) => {
    await ctx.waitFor((active) => active.app.window.screen.evaluate(
        `() => (document.querySelector('[data-name="git-changes-${list}"]')?.textContent ?? '').includes(${JSON.stringify(name)})`),
    Boolean, { timeout: 15000 });
    await ctx.app.window.screen.click(`[data-name="git-changes-${list}"] >> text=${JSON.stringify(name)}`);
};

const interceptShow = (ctx) => ctx.script(`const bridge = window.electron.ipcRenderer; const original = bridge.sendMessage;
    let held = []; let count = 0; let holding = false;
    bridge.sendMessage = (channel, args, id) => {
        if (channel === "gitShow") { count++; if (holding) { held.push([channel, args, id]); return; } }
        return original.call(bridge, channel, args, id); };
    const send = () => held.splice(0).forEach((a) => original.call(bridge, ...a));
    window.__us2582 = {
        count: () => count,
        held: () => held.length,
        hold: () => { holding = true; },
        step: () => send(),
        release: () => { holding = false; send(); },
        restore: () => { holding = false; send(); bridge.sendMessage = original; delete window.__us2582; },
    };
    return true;`);
const probe = (ctx, member) => ctx.script(`return window.__us2582.${member}();`);
const restoreShow = (ctx) => ctx.script("window.__us2582?.restore(); return true;");

export default [
    test("Git Diff follows stage, edit, stage and commit", async (ctx) => {
        const { repository, git } = committedFile(ctx, "us-2582/flow/repo", "sub/notes.txt", "one\n", "one\ntwo\n");
        const initial = git("rev-parse", "HEAD").trim();

        await withGitTree(ctx, repository, async (page) => {
            const id = page.id;
            await showChanges(ctx, page);
            await clickRow(ctx, "unstaged", "sub/notes.txt");
            await waitForDiff(ctx, id);
            await waitForFrom(ctx, id, (from) => from.kind === "commit" && from.hash === initial, "the last commit is the left side");
            await waitForSide(ctx, "original", (text) => text.includes("one") && !text.includes("two"), "the committed text");

            await changeRowAction(ctx, "unstaged", "sub/notes.txt", "stage-files");
            await waitForFrom(ctx, id, (from) => from.kind === "staged", "the left side becomes Staged");
            await waitForSide(ctx, "original", (text) => text.includes("two"), "the staged text");

            await ctx.app.window.screen.click(`${MODIFIED_LINES} >> nth=0`);
            await ctx.app.window.screen.pressKey("Control+End", { target: MODIFIED });
            await ctx.app.window.screen.pressKey("X", { target: MODIFIED });
            await ctx.waitFor((active) => contentOf(active, id), (text) => text === "one\ntwo\nX", { message: "the typed letter" });
            await ctx.app.window.screen.pressKey("Control+s", { target: MODIFIED });
            await ctx.waitFor((active) => active.app.pages[id].modified, (modified) => modified === false);
            ctx.expect(readFileSync(path.join(repository, "sub/notes.txt"), "utf8")).toBe("one\ntwo\nX");

            await changeRowAction(ctx, "unstaged", "sub/notes.txt", "stage-files");
            await waitForSide(ctx, "original", (text) => text.includes("X"), "the second staged text");
            ctx.expect((await editorOf(ctx, id).from).kind).toBe("staged");

            await openCommitDialog(ctx);
            await fillCommit(ctx, { message: "second" });
            await pressCommit(ctx);
            await waitForFrom(ctx, id, (from) => from.kind === "commit" && from.hash !== initial, "the new commit is the left side");
            ctx.expect((await editorOf(ctx, id).from).hash).toBe(git("rev-parse", "HEAD").trim());
            await waitForSide(ctx, "original", (text) => text.includes("X"), "the committed text");
            ctx.expect(await contentOf(ctx, id)).toBe("one\ntwo\nX");
        });
    }, { requires: ["git"] }),

    test("Git Diff follows a stage outside the app and keeps cursor and scroll", async (ctx) => {
        const committed = lines(300);
        const working = lines(20, "added") + committed;
        await withDiffPage(ctx, "scroll", () => committedFile(ctx, "us-2582/scroll/repo", "big.txt", committed, working), async ({ id, git }) => {
            await waitForSide(ctx, "modified", (text) => text.includes("added 1"), "the working text");
            await goToLine(ctx, 200);
            const before = await viewOf(ctx);

            git("add", "big.txt");
            await waitForFrom(ctx, id, (from) => from.kind === "staged", "the left side becomes Staged");
            await waitForSide(ctx, "original", (text) => text.includes("line 180"), "the left side is scrolled along");
            await ctx.waitFor(viewOf, (view) => view?.first === before.first && view.cursor === before.cursor,
                { message: `the view stays at ${JSON.stringify(before)}` });
            await staysFor(() => viewOf(ctx), (view) => ctx.expect(view).toEqual(before), 500);

            // No target from here on: it would click the editor and move the cursor.
            await ctx.app.window.screen.pressKey("Z");
            const expected = working.split("\n");
            expected[199] = `Z${expected[199]}`;
            await ctx.waitFor((active) => contentOf(active, id), (text) => text === expected.join("\n"),
                { message: "the letter lands on line 200" });
        });
    }, { requires: ["git"] }),

    test("Git Diff follows the repository while text is typed", async (ctx) => {
        await withDiffPage(ctx, "typing", () => committedFile(ctx, "us-2582/typing/repo", "notes.txt", "one\n", "one\ntwo\n"), async ({ id, git }) => {
            await waitForSide(ctx, "modified", (text) => text.includes("two"), "the working text");
            await ctx.app.window.screen.click(`${MODIFIED_LINES} >> nth=0`);
            await ctx.app.window.screen.pressKey("Control+End", { target: MODIFIED });
            const type = async (letter, expected) => {
                // No target: it would click the editor and move the cursor that must survive the refresh.
                await ctx.app.window.screen.pressKey(letter);
                await ctx.waitFor((active) => contentOf(active, id), (text) => text === expected, { message: `typed ${letter}` });
            };
            try {
                await interceptShow(ctx);
                await probe(ctx, "hold");
                git("add", "notes.txt");
                // The refresh is now reading the repository.
                await ctx.waitFor((active) => probe(active, "held"), (held) => Number(held) >= 2,
                    { message: "the refresh is reading", timeout: 15000 });
                await type("A", "one\ntwo\nA");
                await probe(ctx, "step");
                // Then the changed left side is read.
                await ctx.waitFor((active) => probe(active, "held"), (held) => Number(held) >= 1,
                    { message: "the left side is read again", timeout: 15000 });
                await type("B", "one\ntwo\nAB");
                await probe(ctx, "release");
                await waitForFrom(ctx, id, (from) => from.kind === "staged", "the left side becomes Staged");
                await waitForSide(ctx, "original", (text) => text.includes("two"), "the staged text");
                await type("C", "one\ntwo\nABC");
                await staysFor(() => contentOf(ctx, id), (text) => ctx.expect(text).toBe("one\ntwo\nABC"), 1000);
                ctx.expect(await sideText(ctx, "modified")).toContain("ABC");
            } finally {
                await restoreShow(ctx);
            }
        });
    }, { requires: ["git"] }),

    test("Git Diff follows a second stage from the Staged list", async (ctx) => {
        const { repository, git } = committedFile(ctx, "us-2582/staged/repo", "big.txt", lines(200), lines(200).replace("line 100\n", "first 100\n"));
        git("add", "big.txt");

        await withGitTree(ctx, repository, async (page) => {
            const id = page.id;
            await showChanges(ctx, page);
            await clickRow(ctx, "staged", "big.txt");
            await waitForDiff(ctx, id);
            await waitForSide(ctx, "modified", (text) => text.includes("line 1"), "the staged text");
            await goToLine(ctx, 100);
            await waitForSide(ctx, "modified", (text) => text.includes("first 100"), "line 100");
            const before = await viewOf(ctx);

            writeIn(repository, "big.txt", lines(200).replace("line 100\n", "second 100\n"));
            git("add", "big.txt");
            await waitForSide(ctx, "modified", (text) => text.includes("second 100"), "the new staged text");
            ctx.expect(await viewOf(ctx)).toEqual(before);
            ctx.expect((await editorOf(ctx, id).from).kind).toBe("head");
            ctx.expect((await editorOf(ctx, id).to).kind).toBe("staged");
        });
    }, { requires: ["git"] }),

    test("Git Diff follows the repository but keeps a chosen commit", async (ctx) => {
        const prepare = () => {
            const prepared = committedFile(ctx, "us-2582/chosen/repo", "notes.txt", "initial text\n", "second text\n");
            prepared.git("commit", "--quiet", "-am", "second");
            writeIn(prepared.repository, "notes.txt", "working text\n");
            return prepared;
        };
        await withDiffPage(ctx, "chosen", prepare, async ({ id, git }) => {
            await ctx.app.window.screen.click('[data-name="file-diff-picker-from"]');
            await ctx.app.window.screen.click('[data-name="file-diff-picker-from-popover"] >> text="initial"');
            await waitForSide(ctx, "original", (text) => text.includes("initial text"), "the chosen commit");
            const chosen = (await editorOf(ctx, id).from).hash;

            git("add", "notes.txt");
            await ctx.waitFor((active) => editorOf(active, id).hasStaged, Boolean, { message: "the stage is seen", timeout: 15000 });
            git("commit", "--quiet", "-m", "third");
            await ctx.waitFor((active) => editorOf(active, id).hasStaged, (staged) => staged === false,
                { message: "the commit is seen", timeout: 15000 });
            ctx.expect((await editorOf(ctx, id).from).hash).toBe(chosen);
            await staysFor(() => sideText(ctx, "original"), (text) => ctx.expect(text).toContain("initial text"), 500);
        });
    }, { requires: ["git"] }),

    test("Git Diff follows a linked worktree", async (ctx) => {
        const prepare = () => {
            const { git } = committedFile(ctx, "us-2582/worktree/repo", "notes.txt", "one\n", "one\n");
            const tree = path.join(ctx.fixture("us-2582/worktree"), "tree");
            git("worktree", "add", "--quiet", "-b", "other", tree);
            const file = writeIn(tree, "notes.txt", "one\ntwo\n");
            return { file, git: gitIn(tree) };
        };
        await withDiffPage(ctx, "worktree", prepare, async ({ id, git }) => {
            await waitForFrom(ctx, id, (from) => from.kind === "commit", "the last commit is the left side");
            git("add", "notes.txt");
            await waitForFrom(ctx, id, (from) => from.kind === "staged", "the left side becomes Staged");
            await waitForSide(ctx, "original", (text) => text.includes("two"), "the staged text");
        });
    }, { requires: ["git"] }),

    test("Git Diff follows one change with one refresh", async (ctx) => {
        await withDiffPage(ctx, "loop", () => committedFile(ctx, "us-2582/loop/repo", "notes.txt", "one\n", "one\ntwo\n"), async ({ id, git }) => {
            try {
                await interceptShow(ctx);
                git("add", "notes.txt");
                await waitForFrom(ctx, id, (from) => from.kind === "staged", "the left side becomes Staged");
                await waitForSide(ctx, "original", (text) => text.includes("two"), "the staged text");
                const settled = Number(await probe(ctx, "count"));
                await staysFor(() => probe(ctx, "count"), (count) => ctx.expect(Number(count)).toBe(settled));
            } finally {
                await restoreShow(ctx);
            }
        });
    }, { requires: ["git"] }),

    test("Git Diff follows a staged rename to its old name", async (ctx) => {
        const { repository, git } = committedFile(ctx, "us-2582/rename/repo", "old.txt", lines(20), lines(20));
        git("mv", "old.txt", "new.txt");
        writeIn(repository, "new.txt", lines(20).replace("line 3\n", "changed 3\n"));
        git("add", "-A");

        await withGitTree(ctx, repository, async (page) => {
            const id = page.id;
            await showChanges(ctx, page);
            await clickRow(ctx, "staged", "new.txt");
            await waitForDiff(ctx, id);
            const from = await editorOf(ctx, id).from;
            ctx.expect(from.kind).toBe("head");
            ctx.expect(from.path).toBe("old.txt");
            await waitForSide(ctx, "original", (text) => text.includes("line 3"), "the old text");

            git("commit", "--quiet", "-m", "rename");
            await waitForSide(ctx, "original", (text) => text.includes("changed 3"), "HEAD shows the committed text");
            ctx.expect(await sideText(ctx, "modified")).toContain("changed 3");
        });
    }, { requires: ["git"] }),

    test("Git Diff follows a rename from a commit to its old name", async (ctx) => {
        const { repository, git } = committedFile(ctx, "us-2582/commit-rename/repo", "old.txt", lines(20), lines(20));
        git("mv", "old.txt", "new.txt");
        writeIn(repository, "new.txt", lines(20).replace("line 3\n", "changed 3\n"));
        git("add", "-A");
        git("commit", "--quiet", "-m", "rename it");

        await withGitTree(ctx, repository, async (page) => {
            await ctx.app.window.screen.waitFor({ text: "rename it", timeout: 15000 });
            await ctx.app.window.screen.click('text="rename it"');
            await ctx.app.window.screen.click('text="Diff"');
            await ctx.app.window.screen.waitFor({ selector: '[data-name="commit-diff-files"]', timeout: 15000 });
            const before = new Set((await ctx.app.pages.all).map((item) => item.id));
            await ctx.waitFor((active) => active.app.window.screen.evaluate(
                "() => (document.querySelector('[data-name=\"commit-diff-files\"]')?.textContent ?? '').includes('new.txt')"), Boolean);
            await ctx.call("window.screen.click", ['[data-name="commit-diff-files"] >> text="new.txt"', { button: "right" }], { dialog: true });
            await ctx.waitFor(
                (active) => active.call("menus[0].items", undefined, { dialog: true }).catch(() => []),
                (items) => items.some((item) => item.id === "open-in-new-tab"),
            );
            await ctx.call("menus[0].click", ["open-in-new-tab"], { dialog: true });
            const opened = await ctx.waitFor((active) => active.app.pages.all,
                (all) => all.some((item) => !before.has(item.id)));
            const id = opened.find((item) => !before.has(item.id)).id;
            ctx.expect(id === page.id).toBe(false);
            await waitForDiff(ctx, id);
            ctx.expect((await editorOf(ctx, id).from).path).toBe("old.txt");
            await waitForSide(ctx, "original", (text) => text.includes("line 3"), "the old text");
            await waitForSide(ctx, "modified", (text) => text.includes("changed 3"), "the new text");
        });
    }, { requires: ["git"] }),
];
