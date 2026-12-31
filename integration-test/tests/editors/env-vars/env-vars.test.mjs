import { test } from "../../../lib/context.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { createStore, openEnvVarsFromSettings, restoreStore, screenSnapshot } from "./helpers.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

/**
 * The variables file open as text in one page and the fixture board in another, then
 * \`persephone.var.show()\` from the board.
 */
async function showFromBoardOverTextPage(ctx, folder, edit, verify) {
    const root = fixtureBoard(ctx, "bridge/bridge-board");
    const namespace = await ctx.app.boardVars.namespaceFor(root);
    // "aaa" sorts first, so it is selected unless show() selects the board's namespace.
    const content = `${JSON.stringify({
        "aaa-other": { default: { OTHER: "1" } },
        [namespace]: { default: { TOKEN: "made-up" } },
    }, null, 4)}\n`;
    let store;
    let textPage;
    let board;
    try {
        store = await createStore(ctx, folder, "vars.env.json", content);
        await ctx.app.pages.openFile(store.filePath);
        const id = await ctx.waitFor("pages.activePage.id", Boolean);
        textPage = { id };
        await ctx.app.pages[id].editorSwitches.switchTo("monaco");
        await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.id`, (value) => value === "monaco");
        await edit?.(id, namespace);
        await trustFixtureBoard(ctx, root);
        board = await openBoardPage(ctx, root);
        const shown = await board.editor.evaluate(
            "async () => { try { await window.persephone.var.show(); return 'shown'; } catch (error) { return String(error); } }",
        );
        ctx.expect(shown).toBe("shown");
        await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.id`, (value) => value === "env-vars-view");
        ctx.expect(await ctx.app.pages.activePage.id).toBe(id);
        await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.selectedNamespace`, (value) => value === namespace);
        await verify?.(id, store, content);
    } finally {
        await closeBoardPage(ctx, board?.id);
        await untrustBoard(ctx, root);
        if (textPage) await ctx.set(`pages[${JSON.stringify(textPage.id)}].content`, "{}\n").catch(() => {});
        await restoreStore(ctx, store, textPage);
    }
}

export default [
    test("Settings opens the Environment Variables editor and namespace/profile values persist", async (ctx) => {
        let store;
        let page;
        try {
            store = await createStore(ctx, "us-2052/persistence", "vars.env.json");
            page = await openEnvVarsFromSettings(ctx);
            const editor = page.node.editor;
            ctx.expect(await ctx.app.pages[page.id].editor.id).toBe("env-vars-view");
            ctx.expect(await editor.namespaces).toEqual([]);

            ctx.expect(await editor.addNamespace("us-2052-test")).toBe(true);
            ctx.expect(await editor.addProfile("us-2052-test", "integration")).toBe(true);
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.profiles, (profiles) => profiles.includes("integration"));
            await editor.selectProfile("integration");

            const gridSnapshot = await ctx.waitFor(screenSnapshot, (snapshot) => snapshot.includes('button "Add variable"'));
            ctx.expect(gridSnapshot).toContain('button "Add variable"');
            await ctx.app.window.screen.click('text="Add variable"');
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate('() => document.querySelectorAll(\'[data-name="env-vars-grid"] [data-type="data-cell"]\').length'),
                (cellCount) => cellCount === 2,
            );
            await ctx.app.window.screen.click('[data-name="env-vars-grid"] [data-type="data-cell"][data-col="0"]', { clickCount: 2 });
            await ctx.app.window.screen.type('[data-type="cell-editor"]', "API_TOKEN");
            await ctx.app.window.screen.pressKey("Tab");
            await ctx.app.window.screen.pressKey("Enter");
            await ctx.app.window.screen.type('[data-type="cell-editor"]', "test-secret-value");
            await ctx.app.window.screen.pressKey("Enter");
            const variables = await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.variables, (rows) => rows.some((row) => row.name === "API_TOKEN"));
            ctx.expect(variables.find((row) => row.name === "API_TOKEN").value).toBe("test-secret-value");

            const closeResult = await ctx.call("pages.closePage", [page.id], { dialog: true });
            if (closeResult?.pending) {
                await ctx.waitFor(
                    (activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                    (title) => title === "Unsaved Changes",
                );
                await ctx.call("dialogs[0].click", ["Save"], { dialog: true });
            }
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((entry) => entry.id === page.id));
            page = await openEnvVarsFromSettings(ctx);
            const reopenedEditor = page.node.editor;
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.variables, (rows) => rows.some((row) => row.name === "API_TOKEN"))).toEqual([
                { name: "API_TOKEN", value: "test-secret-value" },
            ]);

            await ctx.call(`pages[${JSON.stringify(page.id)}].editor.deleteProfile`, ["us-2052-test", "integration"], { dialog: true });
            const profileDialogTitle = await ctx.waitFor(
                (activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                (title) => title.toLowerCase().includes("profile"),
            );
            ctx.expect(profileDialogTitle.toLowerCase()).toContain("profile");
            ctx.expect(await ctx.callText("dialogs[0].message", undefined, { dialog: true })).toContain("integration");
            await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.profiles, (profiles) => !profiles.includes("integration"))).toEqual([]);

            await ctx.call(`pages[${JSON.stringify(page.id)}].editor.deleteNamespace`, ["us-2052-test"], { dialog: true });
            const namespaceDialogTitle = await ctx.waitFor(
                (activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                (title) => title.toLowerCase().includes("namespace"),
            );
            ctx.expect(namespaceDialogTitle.toLowerCase()).toContain("namespace");
            await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.namespaces, (namespaces) => !namespaces.includes("us-2052-test"))).toEqual([]);
        } finally {
            await restoreStore(ctx, store, page);
        }
    }),

    test("Encrypted environment variables show Locked and unlock through the page control", async (ctx) => {
        let store;
        let page;
        const password = "us-2052-test-password";
        const plaintext = JSON.stringify({ "us-2052-encrypted": { default: { TOKEN: "decrypted-value" } } }, null, 4) + "\n";
        try {
            const encrypted = JSON.parse(await ctx.script(`return JSON.stringify(await app.shell.encryption.encrypt(${JSON.stringify(plaintext)}, ${JSON.stringify(password)}));`));
            store = await createStore(ctx, "us-2052/locked", "encrypted.env.json", `${encrypted}\n`);
            page = await openEnvVarsFromSettings(ctx);
            const editor = page.node.editor;
            // The page is in the list before its file is read.
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.status, (status) => status === "locked");
            ctx.expect(await editor.encrypted).toBe(true);
            ctx.expect(await screenSnapshot(ctx)).toContain("This environment variables file is encrypted.");
            const elements = await editor.elements;
            ctx.expect(elements.some((element) => element.name === "env-vars-unlock" && element.visible)).toBe(true);
            await ctx.call("window.screen.click", ['[data-name="env-vars-unlock"]'], { dialog: true });
            await ctx.call("dialogs[0].click", ["Decrypt"], { dialog: true });
            const dialog = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }], { dialog: true }),
                (snapshot) => snapshot.includes("textbox") && snapshot.includes('button "Decrypt"'),
            );
            const passwordField = dialog.match(/textbox[^\n]*\[ref=(e\d+)\]/i)?.[1];
            ctx.expect(passwordField).toBeTruthy();
            await ctx.call("window.screen.click", [{ ref: passwordField }], { dialog: true });
            await ctx.call("window.screen.type", [{ ref: passwordField }, password], { dialog: true });
            await ctx.call("dialogs[0].click", ["Decrypt"], { dialog: true });
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.status, (status) => status === "ok")).toBe("ok");
            ctx.expect(await editor.unlocked).toBe(true);
            ctx.expect(await editor.variables).toEqual([{ name: "TOKEN", value: "decrypted-value" }]);
        } finally {
            await restoreStore(ctx, store, page);
        }
    }),

    test("Variables page: show() switches a page that has the file open as text", async (ctx) => {
        await showFromBoardOverTextPage(ctx, "us-2052/show-text");
    }),

    test("Variables page: show() keeps unsaved text edits of the variables file", async (ctx) => {
        await showFromBoardOverTextPage(
            ctx,
            "us-2052/show-unsaved",
            async (id, namespace) => {
                await ctx.set(`pages[${JSON.stringify(id)}].content`, `${JSON.stringify({
                    "aaa-other": { default: { OTHER: "1" } },
                    [namespace]: { default: { TOKEN: "edited-not-saved" } },
                }, null, 4)}\n`);
                await ctx.waitFor(`pages[${JSON.stringify(id)}].modified`, (value) => value === true);
            },
            async (id, store, saved) => {
                ctx.expect(await ctx.app.pages[id].editor.variables).toEqual([{ name: "TOKEN", value: "edited-not-saved" }]);
                ctx.expect(await ctx.app.pages[id].modified).toBe(true);
                ctx.expect(await ctx.app.fs.read(store.filePath)).toBe(saved);
            },
        );
    }),

    test("A locked variables file is an error, not an empty store", async (ctx) => {
        const root = fixtureBoard(ctx, "bridge/bridge-board");
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const content = `${JSON.stringify({ [namespace]: { default: { TOKEN: "made-up" } } }, null, 4)}\n`;
        const readToken = "async () => { try { return { value: await window.persephone.var.get('TOKEN') }; }"
            + " catch (error) { return { code: error.code }; } }";
        let store;
        let board;
        let unlock;
        try {
            // Setting the path drops any loaded variables file, so the board's call is the first read.
            store = await createStore(ctx, "us-2052/locked-read", "vars.env.json", content);
            await trustFixtureBoard(ctx, root);
            unlock = await lockFile(store.filePath, "None");
            board = await openBoardPage(ctx, root);
            ctx.expect(await board.editor.evaluate(readToken)).toEqual({ code: "board-vars-unavailable" });
            await unlock();
            unlock = undefined;
            ctx.expect(await board.editor.evaluate(readToken)).toEqual({ value: "made-up" });
        } finally {
            await unlock?.();
            await closeBoardPage(ctx, board?.id);
            await untrustBoard(ctx, root);
            await restoreStore(ctx, store);
        }
    }, { requires: ["windows"] }),
];
