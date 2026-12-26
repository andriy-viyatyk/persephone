import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { git as runGit } from "../../helpers/git.mjs";

async function openTextPage(ctx, fixtureFolder, filename, content) {
    const filePath = ctx.fixture(`${fixtureFolder}/${filename}`);
    await ctx.app.fs.write(filePath, content);
    const page = await ctx.app.pages.openFile(filePath);
    return { ...page, node: ctx.handle(ctx.app.pages[page.id]), filePath };
}

async function closePage(ctx, page) {
    if (!page) return;
    if (await ctx.app.pages[page.id].modified) {
        const editorId = await ctx.app.pages[page.id].editor.id;
        if (editorId === "monaco") await ctx.app.pages[page.id].editor.saveFile();
    }
    await ctx.app.pages.closePage(page.id);
}

const MODIFIED_SIDE = '[data-name="compare-root"] .monaco-diff-editor .editor.modified';

const waitForModifiedSide = (ctx, text) => ctx.waitFor(
    (active) => active.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('${MODIFIED_SIDE} .view-line')).map((line) => line.textContent).join('\\n').replaceAll(String.fromCharCode(160), ' ')`),
    (rendered) => rendered.includes(text),
    { message: `the right side shows ${JSON.stringify(text)}` },
);

/** Two unmodified files in compare mode. The files are written with node's fs, as another program would. */
async function withComparedFiles(ctx, folder, rightContent, body) {
    let left;
    let right;
    try {
        const directory = ctx.fixture(folder);
        mkdirSync(directory, { recursive: true });
        const leftPath = path.join(directory, "left.txt");
        const rightPath = path.join(directory, "right.txt");
        writeFileSync(leftPath, "left first\nshared\n");
        writeFileSync(rightPath, rightContent);
        left = await ctx.app.pages.openFile(leftPath);
        right = await ctx.app.pages.openFile(rightPath);
        await ctx.app.pages.group(left.id, right.id);
        await ctx.app.pages.compare.enter(left.id);
        await ctx.waitFor((active) => active.app.pages.compare.pairs, (pairs) => pairs.length === 1);
        await waitForModifiedSide(ctx, "shared");
        await body({ rightPath, rightId: right.id, node: ctx.handle(ctx.app.pages[right.id]) });
    } finally {
        await closePage(ctx, right);
        await closePage(ctx, left);
    }
}

export default [
    test("compare mode shows grouped text changes and exits back to both editors", async (ctx) => {
        let left;
        let right;
        try {
            left = await openTextPage(ctx, "us-2046/compare-mode", "original.txt", "before\nshared\n");
            right = await openTextPage(ctx, "us-2046/compare-mode", "updated.txt", "after\nshared\n");
            await ctx.app.pages.group(left.id, right.id);
            ctx.expect(await ctx.app.pages.isGrouped(left.id)).toBe(true);
            ctx.expect(await ctx.app.pages.isGrouped(right.id)).toBe(true);

            await ctx.app.pages.compare.enter(left.id);
            const pairs = await ctx.waitFor((activeContext) => activeContext.app.pages.compare.pairs, (value) => value.length === 1);
            ctx.expect(pairs[0].leftPageId).toBe(left.id);
            ctx.expect(pairs[0].rightPageId).toBe(right.id);

            const compareElements = await ctx.app.pages.compare.elements;
            ctx.expect(compareElements.find((element) => element.name === "compare-root").visible).toBe(true);
            const renderedDiff = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate("() => Array.from(document.querySelectorAll('.monaco-diff-editor .view-line')).map((line) => line.textContent).join('\\n').replaceAll(String.fromCharCode(160), ' ')"),
                (text) => text.includes("before") && text.includes("after"),
            );
            ctx.expect(renderedDiff).toContain("before");
            ctx.expect(renderedDiff).toContain("after");

            await ctx.app.window.screen.click('[data-name="compare-exit"]');
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages.compare.pairs, (value) => value.length === 0)).toEqual([]);
            ctx.expect(await ctx.app.pages[left.id].editor.id).toBe("monaco");
            ctx.expect(await ctx.app.pages[right.id].editor.id).toBe("monaco");
            ctx.expect(await ctx.app.pages.isGrouped(left.id)).toBe(true);
            ctx.expect(await ctx.callText(`pages[${JSON.stringify(left.id)}].content`)).toBe("before\nshared\n");
            ctx.expect(await ctx.callText(`pages[${JSON.stringify(right.id)}].content`)).toBe("after\nshared\n");
        } finally {
            await closePage(ctx, right);
            await closePage(ctx, left);
        }
    }),

    test("Compare sync: a change by another program is shown and does not mark the page modified", async (ctx) => {
        await withComparedFiles(ctx, "us-2532/external", "right original\nshared\n", async ({ rightPath, node }) => {
            writeFileSync(rightPath, "disk first\nshared\n");
            await waitForModifiedSide(ctx, "disk first");
            ctx.expect(await node.modified).toBe(false);

            writeFileSync(rightPath, "disk second, longer\nshared\n");
            await waitForModifiedSide(ctx, "disk second");
            ctx.expect(await node.modified).toBe(false);
            ctx.expect(await node.content).toBe("disk second, longer\nshared\n");
        });
    }),

    test("Compare sync: typing after a disk change keeps the new line endings of the file", async (ctx) => {
        await withComparedFiles(ctx, "us-2532/typing", "right original\nshared\n", async ({ rightPath, node }) => {
            writeFileSync(rightPath, "disk text\r\nshared\r\n");
            await waitForModifiedSide(ctx, "disk text");
            ctx.expect(await node.modified).toBe(false);

            const screen = ctx.app.window.screen;
            await screen.click(`${MODIFIED_SIDE} .view-lines`);
            await screen.pressKey("Control+Home");
            await screen.pressKey("x");
            await ctx.waitFor(() => node.modified, (modified) => modified === true);
            await node.editor.saveFile();
            await ctx.waitFor(
                () => readFileSync(rightPath, "utf8"),
                (saved) => saved === "xdisk text\r\nshared\r\n",
                { timeout: 5000, message: "the file holds the typed text with CRLF line endings" },
            );
            ctx.expect(await node.modified).toBe(false);
        });
    }),

    test("Compare sync: a file that becomes locked cannot be typed into, and undo does not bring its plain text back", async (ctx) => {
        await withComparedFiles(ctx, "us-2532/locked", "right original\nshared\n", async ({ rightPath, node }) => {
            const locked = await ctx.callText("shell.encryption.encrypt", ["right original\nshared\n", "US-2532 made-up password"]);
            writeFileSync(rightPath, locked);
            await waitForModifiedSide(ctx, locked.slice(0, 20));

            const screen = ctx.app.window.screen;
            // The locked text is one long line that can be scrolled sideways: click the part of it that shows.
            await screen.click(`${MODIFIED_SIDE} .editor-scrollable`, { position: { x: 60, y: 8 } });
            await screen.pressKey("Control+Home");
            await screen.pressKey("x");
            await screen.pressKey("Control+z");
            ctx.expect(await node.content).toBe(locked);
            ctx.expect(await node.modified).toBe(false);
        });
    }),

    test("Compare sync: a rename does not mark a file with mixed line endings modified", async (ctx) => {
        const mixed = "first\r\nshared\nlast\r\n";
        await withComparedFiles(ctx, "us-2532/mixed", mixed, async ({ rightPath, rightId, node }) => {
            ctx.expect(await node.modified).toBe(false);
            await node.editor.renameFile("renamed.txt");
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="compare-root"]').textContent`),
                (text) => text.includes("renamed.txt"),
            );
            ctx.expect(await ctx.app.pages[rightId].modified).toBe(false);
            ctx.expect(readFileSync(path.join(path.dirname(rightPath), "renamed.txt"), "utf8")).toBe(mixed);
        });
    }),

    test("Git Diff shows committed and working revisions and saves edits from the working side", async (ctx) => {
        const fixtureFolder = "us-2046/git-diff";
        const repository = ctx.fixture(fixtureFolder);
        const filePath = path.join(repository, "notes.txt");
        const initial = "committed version\n";
        const changed = "working version\n";
        const edited = "edited working version";
        const previousGitEnabled = await ctx.app.settings.get("git.enabled");
        let page;

        try {
            rmSync(repository, { recursive: true, force: true });
            mkdirSync(repository, { recursive: true });
            await ctx.app.fs.write(filePath, initial);
            runGit(["init", "--quiet"], { cwd: repository });
            runGit(["config", "user.name", "Persephone UI Test"], { cwd: repository });
            runGit(["config", "user.email", "uitest@example.invalid"], { cwd: repository });
            runGit(["add", "notes.txt"], { cwd: repository });
            runGit(["commit", "--quiet", "-m", "initial"], { cwd: repository });
            await ctx.app.fs.write(filePath, changed);

            if (!previousGitEnabled) await ctx.app.settings.set("git.enabled", true);
            page = await ctx.app.pages.openFile(filePath);
            const node = ctx.handle(ctx.app.pages[page.id]);
            await node.editorSwitches.switchTo("file-diff");
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "file-diff")).toBe("file-diff");
            const fromRevision = await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.from, (revision) => revision?.kind === "commit");
            ctx.expect(fromRevision.kind).toBe("commit");
            ctx.expect(fromRevision.hash.length > 0).toBe(true);
            ctx.expect((await node.editor.to).kind).toBe("unstaged");
            ctx.expect(await node.editor.readOnly).toBe(false);

            const renderedDiff = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate("() => Array.from(document.querySelectorAll('.monaco-diff-editor .view-line')).map((line) => line.textContent).join('\\n').replaceAll(String.fromCharCode(160), ' ')"),
                (text) => text.includes("committed version") && text.includes("working version"),
            );
            ctx.expect(renderedDiff).toContain("committed version");
            ctx.expect(renderedDiff).toContain("working version");

            const modifiedSide = ".monaco-diff-editor .editor.modified";
            await ctx.app.window.screen.pressKey("Control+a", { target: modifiedSide });
            for (const character of edited) {
                const key = character === "\n" ? "Enter" : character === " " ? "Space" : character;
                await ctx.app.window.screen.pressKey(key);
            }
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].content`),
                (content) => content === edited,
            )).toBe(edited);

            await ctx.app.window.screen.pressKey("Control+s", { target: modifiedSide });
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.callText("fs.read", [filePath]),
                (content) => content === edited,
            )).toBe(edited);
        } finally {
            try {
                if (page) {
                    const node = ctx.handle(ctx.app.pages[page.id]);
                    try {
                        if (await node.editor.id === "file-diff") {
                            await node.editorSwitches.switchTo("monaco");
                            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "monaco");
                        }
                        if (await node.modified) await node.editor.saveFile();
                    } finally {
                        await ctx.app.pages.closePage(page.id);
                    }
                }
            } finally {
                if (previousGitEnabled !== undefined && (await ctx.app.settings.get("git.enabled")) !== previousGitEnabled) {
                    await ctx.app.settings.set("git.enabled", previousGitEnabled);
                }
            }
        }
    }, { requires: ["git"] }),
];
