import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";

const INITIAL = "initial text\n";
const SECOND = "second text\n";
const WORKING = "working text\n";
const MODIFIED = ".monaco-diff-editor .editor.modified";
// The working lines only: the inline layout also draws removed lines inside the modified editor.
const MODIFIED_LINES = `${MODIFIED} .view-lines:not(.line-delete)`;

const modifiedText = (ctx) => ctx.app.window.screen.evaluate(
    `() => Array.from(document.querySelectorAll('${MODIFIED_LINES} .view-line')).map((line) => line.textContent).join('\\n').replaceAll(String.fromCharCode(160), ' ')`,
);
const waitForModifiedText = (ctx, text) => ctx.waitFor(modifiedText, (shown) => shown.includes(text.trim()),
    { message: `the modified side shows ${JSON.stringify(text)}` });

async function pickTo(ctx, label) {
    await ctx.app.window.screen.click('[data-name="file-diff-picker-to"]');
    await ctx.app.window.screen.click(`[data-name="file-diff-picker-to-popover"] >> text="${label}"`);
}

/** Nothing may change for a short while: read and check repeatedly. */
async function staysFor(read, check, ms = 500) {
    const until = Date.now() + ms;
    do {
        check(await read());
    } while (Date.now() < until);
}

/** A repository with two commits of notes.txt and an uncommitted change, open in File Diff. */
async function withDiffPage(ctx, name, body) {
    const repository = ctx.fixture(`us-2469/${name}`);
    const filePath = path.join(repository, "notes.txt");
    const git = (...args) => execFileSync("git", args, { cwd: repository, encoding: "utf8" });
    const previousGitEnabled = await ctx.app.settings.get("git.enabled");
    let page;
    try {
        rmSync(repository, { recursive: true, force: true });
        mkdirSync(repository, { recursive: true });
        git("init", "--quiet");
        git("config", "user.name", "Persephone UI Test");
        git("config", "user.email", "uitest@example.invalid");
        git("config", "core.autocrlf", "false");
        await ctx.app.fs.write(filePath, INITIAL);
        git("add", "notes.txt");
        git("commit", "--quiet", "-m", "initial");
        const initialHash = git("rev-parse", "HEAD").trim();
        await ctx.app.fs.write(filePath, SECOND);
        git("commit", "--quiet", "-am", "second");
        await ctx.app.fs.write(filePath, WORKING);

        if (!previousGitEnabled) await ctx.app.settings.set("git.enabled", true);
        page = await ctx.app.pages.openFile(filePath);
        const id = page.id;
        await ctx.handle(ctx.app.pages[id]).editorSwitches.switchTo("file-diff");
        await ctx.waitFor((active) => active.app.pages[id].editor.id, (editor) => editor === "file-diff");
        await ctx.waitFor((active) => active.app.pages[id].editor.from, (revision) => revision?.kind === "commit");
        await waitForModifiedText(ctx, WORKING);
        const content = () => ctx.callText(`pages[${JSON.stringify(id)}].content`);
        await body({ id, initialHash, content });
    } finally {
        if (page) {
            const node = ctx.handle(ctx.app.pages[page.id]);
            try {
                if (await node.editor.id === "file-diff") {
                    await node.editorSwitches.switchTo("monaco");
                    await ctx.waitFor((active) => active.app.pages[page.id].editor.id, (editor) => editor === "monaco");
                }
                if (await node.modified) await node.editor.saveFile();
            } finally {
                await ctx.app.pages.closePage(page.id);
            }
        }
        await ctx.app.settings.set("git.enabled", previousGitEnabled);
        try {
            rmSync(repository, { recursive: true, force: true, maxRetries: 10 });
        } catch {
            // Git may still hold the folder; the next run makes a fresh profile.
        }
    }
}

export default [
    test("a late revision does not replace the working side", async (ctx) => {
        await withDiffPage(ctx, "late-revision", async ({ initialHash, content }) => {
            try {
                // Keep only the request for the chosen revision unsent.
                await ctx.script(`const bridge = window.electron.ipcRenderer; const original = bridge.sendMessage;
                    const held = [];
                    bridge.sendMessage = (channel, args, id) => {
                        if (channel !== "gitShow" || args[1] !== ${JSON.stringify(initialHash)}) return original.call(bridge, channel, args, id);
                        held.push([channel, args, id]); };
                    window.__us2469 = {
                        count: () => held.length,
                        release: () => { bridge.sendMessage = original; held.splice(0).forEach((a) => original.call(bridge, ...a)); },
                    };
                    return true;`);
                await pickTo(ctx, "initial");
                await ctx.waitFor((active) => active.script("return window.__us2469.count();"), (count) => Number(count) > 0,
                    { message: "the chosen revision is waiting" });
                await pickTo(ctx, "Unstaged changes");
                await ctx.script("window.__us2469.release(); return true;");
                await staysFor(() => modifiedText(ctx), (text) => ctx.expect(text.trim()).toBe(WORKING.trim()));

                await ctx.app.window.screen.pressKey("Control+End", { target: MODIFIED });
                await ctx.app.window.screen.pressKey("X", { target: MODIFIED });
                await ctx.waitFor(content, (text) => text !== WORKING, { message: "the typed letter reaches the page" });
                ctx.expect(await content()).toBe(`${WORKING}X`);
            } finally {
                await ctx.script("window.__us2469?.release(); delete window.__us2469; return true;");
            }
        });
    }, { requires: ["git"] }),

    test("Undo after returning to Unstaged keeps the working text", async (ctx) => {
        await withDiffPage(ctx, "undo", async ({ content }) => {
            await pickTo(ctx, "initial");
            await waitForModifiedText(ctx, INITIAL);
            await pickTo(ctx, "Unstaged changes");
            await waitForModifiedText(ctx, WORKING);
            await ctx.app.window.screen.click(MODIFIED_LINES);
            await ctx.app.window.screen.pressKey("Control+z", { target: MODIFIED });
            await staysFor(content, (text) => ctx.expect(text).toBe(WORKING));
        });
    }, { requires: ["git"] }),

    test("a second activation of a revision button closes its picker", async (ctx) => {
        await withDiffPage(ctx, "picker-toggle", async () => {
            const button = '[data-name="file-diff-picker-to"]';
            const open = () => ctx.app.window.screen.evaluate(
                "() => Boolean(document.querySelector('[data-name=\"file-diff-picker-to-popover\"]'))");

            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, Boolean);
            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, (shown) => !shown);

            await ctx.app.window.screen.pressKey("Enter", { target: button, focus: "focus" });
            await ctx.waitFor(open, Boolean);
            await ctx.app.window.screen.pressKey("Enter", { target: button, focus: "focus" });
            await ctx.waitFor(open, (shown) => !shown);
        });
    }, { requires: ["git"] }),
];
