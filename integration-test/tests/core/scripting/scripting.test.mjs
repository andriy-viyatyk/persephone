import { test } from "../../../lib/context.mjs";
import { startRedirectOrigins } from "../../helpers/redirect-origins.mjs";

const closePages = async (ctx, pageIds) => {
    for (const pageId of new Set(pageIds.filter(Boolean))) {
        try {
            await /* ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength. */ ctx.call("pages.closePage", [pageId], { dialog: true });
            const buttons = await /* ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength. */ ctx.call("dialogs[0].buttons", undefined, { dialog: true }).catch(() => undefined);
            const discard = buttons?.find((button) => /don't save|discard/i.test(button));
            if (discard) await /* ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength. */ ctx.call("dialogs[0].click", [discard], { dialog: true });
        } catch {
            // Cleanup must not hide the original test failure.
        }
    }
};

const pagePath = (pageId, member) => `pages[${JSON.stringify(pageId)}].${member}`;

export default [
    test("JavaScript and TypeScript transform their page and create grouped output", async (ctx) => {
        const openedPageIds = [];
        try {
            const javascript = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2032-javascript.js", 'const value = "before"; page.content = value.replace("before", "after"); return page.content;');
            openedPageIds.push(javascript.id);
            await ctx.app.pages.showPage(javascript.id);

            const javascriptResult = await ctx.app.pages[javascript.id].runScript();
            ctx.expect(javascriptResult).toBe("after");
            ctx.expect(await ctx.app.pages[javascript.id].content).toBe("after");
            const javascriptOutput = await ctx.app.pages[javascript.id].grouped;
            openedPageIds.push(javascriptOutput.id);
            ctx.expect(await ctx.app.pages[javascriptOutput.id].content).toBe("after");

            const typescript = await ctx.app.pages.addEditorPage("monaco", "typescript", "us-2032-typescript.ts", 'type Change = { before: string; after: string }; const change: Change = { before: "before", after: "after" }; page.content = change.before.replace(change.before, change.after); return page.content;');
            openedPageIds.push(typescript.id);
            await ctx.app.pages.showPage(typescript.id);
            const typescriptResult = await ctx.app.pages[typescript.id].runScript();
            ctx.expect(typescriptResult).toBe("after");
            ctx.expect(await ctx.app.pages[typescript.id].content).toBe("after");
            const typescriptOutput = await ctx.app.pages[typescript.id].grouped;
            openedPageIds.push(typescriptOutput.id);
            ctx.expect(await ctx.app.pages[typescriptOutput.id].content).toBe("after");
        } finally {
            await closePages(ctx, openedPageIds);
        }
    }),

    test("app and io read pages, fixture files, and fixture HTTP responses", async (ctx) => {
        const openedPageIds = [];
        const folderPath = ctx.fixture("us-2032/scripting/app-io");
        const filePath = ctx.fixture("us-2032/scripting/app-io/source.txt");
        try {
            const page = await ctx.app.pages.addEmptyPage();
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            const url = ctx.httpUrl("/echo?source=us-2032");
            const code = [
                `await app.fs.mkdir(${JSON.stringify(folderPath)});`,
                `await app.fs.write(${JSON.stringify(filePath)}, "fixture file content\\n");`,
                `const pageIsActive = app.pages.activePage.id === ${JSON.stringify(page.id)};`,
                `const fileText = await io.createPipe(new io.FileProvider(${JSON.stringify(filePath)})).readText();`,
                `const httpText = await io.createPipe(new io.HttpProvider(${JSON.stringify(url)})).readText();`,
                "const echo = JSON.parse(httpText);",
                "JSON.stringify({ pageIsActive, fileText, method: echo.method, body: echo.body });",
            ].join("\n");

            const result = JSON.parse(await ctx.script(code));
            ctx.expect(result.pageIsActive).toBe(true);
            ctx.expect(result.fileText).toBe("fixture file content\n");
            ctx.expect(result.method).toBe("GET");
            ctx.expect(result.body).toBe("");
        } finally {
            await ctx.app.fs.delete(filePath).catch(() => {});
            await ctx.app.fs.removeDir(folderPath, true).catch(() => {});
            await closePages(ctx, openedPageIds);
        }
    }),

    test("app.fetch drops credentials on a redirect to another origin", async (ctx) => {
        const origins = await startRedirectOrigins();
        const { a, b } = origins;
        const redirect = (from, to) => `${from}?to=${encodeURIComponent(to)}`;
        const fetchEcho = async (url) => {
            const options = {
                timeout: 5000,
                headers: {
                    authorization: "Bearer test", Cookie: "c=1", "PROXY-Authorization": "Basic x",
                    "X-Api-Key": "k", host: "old.invalid",
                },
            };
            return JSON.parse(await ctx.script([
                "try {",
                `    const response = await app.fetch(${JSON.stringify(url)}, ${JSON.stringify(options)});`,
                "    return JSON.stringify(await response.json());",
                "} catch (error) {",
                "    return JSON.stringify({ error: error.message });",
                "}",
            ].join("\n")));
        };
        const expectNoCredentials = (headers) => {
            ctx.expect(headers.authorization).toBe(undefined);
            ctx.expect(headers.cookie).toBe(undefined);
            ctx.expect(headers["proxy-authorization"]).toBe(undefined);
        };
        try {
            const cross = await fetchEcho(redirect(`${a.origin}/redirect`, `${b.origin}/echo`));
            expectNoCredentials(cross.headers);
            ctx.expect(cross.headers["x-api-key"]).toBe("k");
            ctx.expect(cross.headers.host).toBe(new URL(b.origin).host);

            const relative = await fetchEcho(redirect(`${a.origin}/dir/redirect`, "httpdocs/echo"));
            ctx.expect(relative.url).toBe("/dir/httpdocs/echo");
            ctx.expect(relative.headers.authorization).toBe("Bearer test");
            ctx.expect(relative.headers.cookie).toBe("c=1");

            const back = await fetchEcho(redirect(`${a.origin}/redirect`, redirect(`${b.origin}/redirect`, `${a.origin}/echo`)));
            ctx.expect(back.url).toBe("/echo");
            expectNoCredentials(back.headers);

            const refused = await fetchEcho(redirect(`${a.origin}/redirect`, "ftp://127.0.0.1/x"));
            ctx.expect(/unsupported protocol/.test(refused.error)).toBe(true);
        } finally {
            await origins.close();
        }
    }),

    test("script log output is visible in grouped Log View with its levels", async (ctx) => {
        const openedPageIds = [];
        try {
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2032-log.js", 'ui.info("US-2032 info marker")\nui.warn("US-2032 warning marker")');
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            await ctx.app.pages[page.id].runScript();

            const grouped = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].grouped,
                (value) => value?.editor === "log-view",
            );
            openedPageIds.push(grouped.id);
            const entries = await ctx.waitFor((activeContext) => activeContext.app.pages[grouped.id].editor.entries, (value) => Array.isArray(value)
                    && value.some((entry) => JSON.stringify(entry).includes("US-2032 info marker"))
                    && value.some((entry) => JSON.stringify(entry).includes("US-2032 warning marker")));
            const info = entries.find((entry) => JSON.stringify(entry).includes("US-2032 info marker"));
            const warning = entries.find((entry) => JSON.stringify(entry).includes("US-2032 warning marker"));
            ctx.expect(info.type).toBe("log.info");
            ctx.expect(warning.type).toBe("log.warn");
        } finally {
            await closePages(ctx, openedPageIds);
        }
    }),

    test("script errors reach the result and leave the page usable", async (ctx) => {
        const openedPageIds = [];
        try {
            const page = await ctx.app.pages.addEmptyPage();
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            const failure = await ctx.app.script.execute('throw new Error("US-2032 intentional script failure")', page.id, "javascript");

            ctx.expect(failure.isError).toBe(true);
            ctx.expect(failure.text).toContain("US-2032 intentional script failure");
            const recovery = await ctx.app.script.execute('page.data.us2032Recovery = "still-usable"', page.id, "javascript");
            ctx.expect(recovery.isError).toBe(false);
            ctx.expect(recovery.text).toBe("still-usable");
            ctx.expect(await ctx.app.pages[page.id].data.us2032Recovery).toBe("still-usable");
            ctx.expect((await ctx.app.pages.all).some((entry) => entry.id === page.id)).toBe(true);
        } finally {
            await closePages(ctx, openedPageIds);
        }
    }),

    test("F5 shows the error name and script line on the output page", async (ctx) => {
        const openedPageIds = [];
        try {
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2453-f5.js", "const a = 1;\nconst m = null;\n\nm.value;\nconst d = 1;");
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            await ctx.app.window.screen.click(`[data-name="page-slot"][data-page-id=${JSON.stringify(page.id)}] [data-name="page-editor"]`);
            await ctx.app.window.screen.pressKey("F5");

            const grouped = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].grouped,
                (value) => Boolean(value?.id),
            );
            openedPageIds.push(grouped.id);
            const output = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[grouped.id].content,
                (value) => typeof value === "string" && value.includes("reading 'value'"),
            );
            ctx.expect(output).toContain("TypeError: ");
            ctx.expect(output).toContain("at script:4:");
            ctx.expect(/http:\/\/|src\/renderer/.test(output)).toBe(false);
        } finally {
            await closePages(ctx, openedPageIds);
        }
    }),

    test("script.execute reports the error name and script line", async (ctx) => {
        const openedPageIds = [];
        try {
            const page = await ctx.app.pages.addEmptyPage();
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            const rows = [
                ["const a = 1;\nawait new Promise(r => setTimeout(r, 5));\nthrow new TypeError('late');", "javascript", ["TypeError: late", "script:3:"]],
                ["\n\nnull.x;", "javascript", ["TypeError: ", "script:3:"]],
                ["page.data.us2453.y();", "javascript", ["TypeError: ", "script:1:"]],
                ["const a = null;\na.x;\n// trailing comment", "javascript", ["TypeError: ", "script:2:"]],
                ["type T = {\n a: number\n};\nthrow new RangeError('ts');", "typescript", ["RangeError: ts", "script:4:"]],
                ["const a = 1;\nconst b = 2;\nconst c = ;", "javascript", ["SyntaxError: ", "(3:11)"]],
                ["throw { code: 7 };", "javascript", ['Error: {"code":7}']],
            ];
            for (const [code, language, expected] of rows) {
                const failure = await ctx.app.script.execute(code, page.id, language);
                ctx.expect(failure.isError).toBe(true);
                for (const part of expected) ctx.expect(failure.text).toContain(part);
                ctx.expect(/http:\/\/|src\/renderer/.test(failure.text)).toBe(false);
            }
        } finally {
            await closePages(ctx, openedPageIds);
        }
    }),

    test("a failing expression script runs once and reports its error", async (ctx) => {
        const openedPageIds = [];
        try {
            const page = await ctx.app.pages.addEmptyPage();
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            // A statement-free script is tried as an expression first; its runtime error must not
            // send it through the statement path a second time (US-2370).
            const failure = await ctx.app.script.execute(
                '(async () => { page.data.us2370Runs = (page.data.us2370Runs ?? 0) + 1; const p = undefined; return p.x; })()',
                page.id,
                "javascript",
            );

            ctx.expect(failure.isError).toBe(true);
            ctx.expect(failure.text).toContain("Cannot read properties of undefined");
            ctx.expect(await ctx.app.pages[page.id].data.us2370Runs).toBe(1);
        } finally {
            await closePages(ctx, openedPageIds);
        }
    }),

    test("an inline script input dialog can be answered through the dialog-aware call", async (ctx) => {
        const openedPageIds = [];
        try {
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2032-dialog.js", 'const result = await app.ui.input("US-2032 script input", { value: "dialog-answer" }); page.content = result?.value ?? ""; return result?.value ?? "";');
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);

            const pending = await /* ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength. */ ctx.call(pagePath(page.id, "runScript"), [], { dialog: true });
            ctx.expect(pending.pending).toBe(true);
            ctx.expect(await ctx.waitFor(
                (activeContext) => /* ctx.call remains because the app stand-in cannot pass call options such as dialog. */ activeContext.call("dialogs[0].message", undefined, { dialog: true }),
                (value) => value === "US-2032 script input",
            )).toBe("US-2032 script input");
            ctx.expect(await /* ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength. */ ctx.call("dialogs[0].value", undefined, { dialog: true })).toBe("dialog-answer");
            ctx.expect(await /* ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength. */ ctx.call("dialogs[0].click", ["OK"], { dialog: true })).toBe(true);

            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].content, (value) => value === "dialog-answer")).toBe("dialog-answer");
            const grouped = await ctx.app.pages[page.id].grouped;
            openedPageIds.push(grouped.id);
            ctx.expect(await ctx.app.pages[grouped.id].content).toBe("dialog-answer");
        } finally {
            await /* ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength. */ ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
            await closePages(ctx, openedPageIds);
        }
    }),

    test("a selected script-library entry runs from the related-script panel command", async (ctx) => {
        const openedPageIds = [];
        const libraryPath = ctx.fixture("us-2032/scripting/library");
        const scriptFolder = ctx.fixture("us-2032/scripting/library/script-panel/all");
        const libraryScript = ctx.fixture("us-2032/scripting/library/script-panel/all/transform.js");
        const sourcePath = ctx.fixture("us-2032/scripting/library/source.txt");
        const previousLibraryPath = await ctx.script("app.settings.get(\"script-library.path\")");
        try {
            await ctx.app.fs.mkdir(scriptFolder);
            await ctx.app.fs.write(libraryScript, 'page.content = page.content.replace("original", "from-library"); return page.content;\n');
            await ctx.app.fs.write(sourcePath, "original source\n");
            await ctx.script(`app.settings.set("script-library.path", ${JSON.stringify(libraryPath)});`);
            const page = await ctx.app.pages.openFile(sourcePath);
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            await ctx.app.pages[page.id].editor.toggleScriptPanel();

            const availableScripts = await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.scriptAvailableScripts, (value) => Array.isArray(value) && value.includes(libraryScript));
            ctx.expect(availableScripts.includes(libraryScript)).toBe(true);
            await ctx.app.pages[page.id].editor.selectScript(libraryScript);
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.scriptSelectedScript, (value) => value === libraryScript)).toBe(libraryScript);
            await ctx.app.window.screen.click('[data-name="script-run"]');

            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].content, (value) => value === "from-library source\n")).toBe("from-library source\n");
            const grouped = await ctx.app.pages[page.id].grouped;
            openedPageIds.push(grouped.id);
        } finally {
            await ctx.script(`app.settings.set("script-library.path", ${JSON.stringify(previousLibraryPath)});`).catch(() => {});
            await ctx.app.fs.removeDir(ctx.fixture("us-2032/scripting/library"), true).catch(() => {});
            await closePages(ctx, openedPageIds);
        }
    }),


    test("Small faults: the script library shows the folder set last", async (ctx) => {
        const root = ctx.fixture("us-2500/library");
        const script = (library) => ctx.fixture(`us-2500/library/${library}/script-panel/all/${library}.js`);
        const first = ctx.fixture("us-2500/library/first");
        const deep = ctx.fixture("us-2500/library/deep");
        const small = ctx.fixture("us-2500/library/small");
        const source = ctx.fixture("us-2500/library/source.txt");
        const previousLibraryPath = await ctx.script("app.settings.get(\"script-library.path\")");
        const openedPageIds = [];
        try {
            for (const library of ["first", "deep", "small"]) await ctx.app.fs.write(script(library), "return page.content;\n");
            // A scan walks every folder, so this one ends long after the small one.
            await ctx.app.fs.write(`${deep}/${"d/".repeat(30)}leaf.js`, "");
            await ctx.app.fs.write(source, "source\n");
            await ctx.script(`app.settings.set("script-library.path", ${JSON.stringify(first)});`);
            const page = await ctx.app.pages.openFile(source);
            openedPageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);
            await ctx.app.pages[page.id].editor.toggleScriptPanel();
            const scripts = () => ctx.app.pages[page.id].editor.scriptAvailableScripts;
            await ctx.waitFor(scripts, (value) => Array.isArray(value) && value.includes(script("first")));

            await ctx.script(`app.settings.set("script-library.path", ${JSON.stringify(deep)}); app.settings.set("script-library.path", ${JSON.stringify(small)});`);
            await ctx.waitFor(scripts, (value) => value.includes(script("deep")) || value.includes(script("small")));
            ctx.expect(await scripts()).toEqual([script("small")]);
        } finally {
            await ctx.script(`app.settings.set("script-library.path", ${JSON.stringify(previousLibraryPath)});`).catch(() => {});
            await closePages(ctx, openedPageIds);
            await ctx.app.fs.removeDir(root, true).catch(() => {});
        }
    }),
];
