import { test } from "../../../lib/context.mjs";
import { closeEditorPage, closePage, openHtmlPage, dismissAlerts, readPngSummary } from "../helpers.mjs";
import { withUserClipboard } from "../../helpers/clipboard.mjs";
import { ROW_LABEL } from "../../helpers/ui-parts.mjs";

export { restoreClipboard as afterEach } from "../../helpers/clipboard.mjs";

export const alone = "clipboard";

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

async function renderedSnapshot(ctx) {
    return ctx.callText("window.screen.snapshot", [{ maxChars: 12000 }]);
}

export default [
    test("HTML Preview runs scripts and reflects source edits", async (ctx) => {
        const initial = [
            "<!doctype html>",
            "<html><body><h1>Original heading</h1><p id=\"result\">Before script</p>",
            "<script>document.querySelector('#result').textContent = 'Script ran';</script>",
            "</body></html>",
            "",
        ].join("\n");
        const updated = initial.replace("Original heading", "Updated heading");
        let page;
        try {
            page = await openHtmlPage(ctx, "us-2048/html/live-edit", "page.html", initial);
            ctx.expect(await ctx.app.pages[page.id].editor.id).toBe("html-view");
            ctx.expect(await ctx.app.pages[page.id].editor.viewMounted).toBe(true);
            ctx.expect(await ctx.app.pages[page.id].editor.html).toBe(initial);

            const scriptSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ maxChars: 12000 }]),
                (snapshot) => snapshot.includes("Script ran"),
            );
            ctx.expect(scriptSnapshot).toContain("Original heading");

            await ctx.app.pages[page.id].editorSwitches.switchTo("monaco");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "monaco");
            await ctx.app.window.screen.pressKey("Control+a", { target: ".monaco-editor-host-root .monaco-editor" });
            await ctx.app.pages[page.id].editor.replaceSelection(updated);
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].content`),
                (content) => content === updated,
            )).toBe(updated);

            await ctx.app.pages[page.id].editorSwitches.switchTo("html-view");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "html-view");
            const updatedSnapshot = await ctx.waitFor(
                (activeContext) => renderedSnapshot(activeContext),
                (snapshot) => snapshot.includes("Updated heading"),
            );
            ctx.expect(updatedSnapshot).toContain("Script ran");
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally {
            await closeEditorPage(ctx, page);
        }
    }),

    test("plain local HTML loads a relative image resource", async (ctx) => {
        const folder = "us-2048/html/local-resources";
        const image = [
            '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">',
            '<title>Local resource graphic</title><rect width="24" height="24" fill="green"/>',
            "</svg>",
            "",
        ].join("\n");
        const html = [
            '<!doctype html><html><body><img id="graphic" src="./graphic.svg" alt="Relative graphic">',
            '<p id="status">Waiting for relative image</p>',
            '<script>const image=document.querySelector("#graphic");const status=document.querySelector("#status");',
            'const report=()=>{status.textContent=image.naturalWidth>0?"Relative image loaded":"Relative image failed"};',
            'image.addEventListener("load",report);image.addEventListener("error",report);if(image.complete)report();</script>',
            "</body></html>",
            "",
        ].join("\n");
        await ctx.app.fs.write(ctx.fixture(`${folder}/graphic.svg`), image);
        let page;
        try {
            page = await openHtmlPage(ctx, folder, "page.html", html);
            const snapshot = await ctx.waitFor(
                (activeContext) => renderedSnapshot(activeContext),
                (value) => value.includes("Relative image loaded"),
            );
            ctx.expect(snapshot).toContain("Relative graphic");
            ctx.expect(snapshot).toContain("Relative image loaded");
        } finally {
            await closeEditorPage(ctx, page);
        }
    }),

    test("A # link switches the page of a prototype, a link to another document does nothing", async (ctx) => {
        const folder = "us-2676/html/hash-links";
        const html = [
            "<!doctype html><html><body>",
            '<nav><a href="#/second">Second tab</a> <a href="other.html">Other document</a></nav>',
            '<svg width="120" height="24"><a href="#/drawn"><text y="18">Drawn tab</text></a></svg><div id="host"></div>',
            '<p id="shown">First page shown</p>',
            "<script>",
            'const shown=document.querySelector("#shown");',
            'document.querySelector("#host").attachShadow({mode:"open"}).innerHTML=\'<a href="other.html">Component link</a>\';',
            'addEventListener("hashchange",()=>{shown.textContent=`Page ${location.hash} shown`});',
            'addEventListener("click",(event)=>{const link=event.composedPath()[0].textContent;if(/Other|Component/.test(link))shown.textContent+=`, ${link} clicked`});',
            "</script></body></html>",
            "",
        ].join("\n");
        await ctx.app.fs.write(ctx.fixture(`${folder}/other.html`), "<!doctype html><p>Other document opened</p>\n");
        const clickLink = async (name) => {
            const snapshot = await ctx.waitFor(
                (activeContext) => renderedSnapshot(activeContext),
                (value) => value.includes(`link "${name}"`),
            );
            const ref = new RegExp(`link "${name}" \\[ref=([\\w-]+)`).exec(snapshot)?.[1];
            await ctx.app.window.screen.click({ ref });
        };
        let page;
        try {
            page = await openHtmlPage(ctx, folder, "page.html", html);
            const waitForText = (text) => ctx.waitFor(
                (activeContext) => renderedSnapshot(activeContext),
                (value) => value.includes(text) || value.includes("Other document opened"),
            );
            await clickLink("Drawn tab");
            ctx.expect(await waitForText("Page #/drawn shown")).toContain("Page #/drawn shown");
            await clickLink("Second tab");
            ctx.expect(await waitForText("Page #/second shown")).toContain("Page #/second shown");
            // The click reaches the page, and the page stays.
            await clickLink("Other document");
            await clickLink("Component link");
            const shown = "Page #/second shown, Other document clicked, Component link clicked";
            ctx.expect(await waitForText(shown)).toContain(shown);
        } finally {
            await closeEditorPage(ctx, page);
        }
    }),

    test("Show Resources opens a collection containing page resources", async (ctx) => {
        const folder = "us-2048/html/resources";
        const source = [
            '<!doctype html><html><head><link rel="stylesheet" href="styles/site.css">',
            '<script src="scripts/page.js"></script></head><body>',
            '<img src="images/logo.svg" alt="Logo"><a href="https://example.invalid/docs">Docs</a>',
            "</body></html>",
            "",
        ].join("\n");
        let page;
        const existingIds = new Set((await ctx.app.pages.all).map((entry) => entry.id));
        let pageIds = new Set();
        try {
            page = await openHtmlPage(ctx, folder, "index.html", source);
            pageIds.add(page.id);
            await ctx.app.pages[page.id].editorSwitches.switchTo("monaco");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "monaco");
            const countBefore = (await ctx.app.pages.all).length;
            const resourceButton = (await ctx.app.pages[page.id].editor.elements)
                .find((element) => element.name === "text-show-resources");
            ctx.expect(resourceButton.visible).toBe(true);
            await dismissAlerts(ctx);
            await ctx.app.window.screen.click(`[data-page-id="${page.id}"] [data-name="text-show-resources"]`);
            const pagesAfterClick = await ctx.waitFor(
                async (activeContext) => {
                    const pages = await ctx.app.pages.all;
                    pageIds = new Set([...pageIds, ...pages.filter((entry) => !existingIds.has(entry.id)).map((entry) => entry.id)]);
                    return pages;
                },
                (pages) => pages.some((entry) => entry.title.includes("Resources") && entry.editor === "link-view"),
            );
            const collection = pagesAfterClick.find((entry) => !existingIds.has(entry.id)
                && entry.title.includes("Resources") && entry.editor === "link-view");
            ctx.expect(collection).toBeTruthy();
            ctx.expect(collection.title).toContain("Resources");
            ctx.expect(collection.editor).toBe("link-view");
            const categories = ["Stylesheets", "Scripts", "Images", "Links"];
            // The folder sign, the name and the number of links in it.
            const categoryRow = (category) => new RegExp(`treeitem "(?:\\u{1F4C1} ?)?${category} 1"`, "u");
            const collectionRoot = `[data-page-id="${collection.id}"][data-name="page-slot"]`;
            // The Resources collection renders after its page opens; wait for it instead of reading once.
            const snapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ root: collectionRoot, maxChars: 12000 }]),
                (text) => categories.every((category) => categoryRow(category).test(text)),
                { timeout: 10000 },
            );
            for (const category of categories) {
                ctx.expect(snapshot).toMatch(categoryRow(category));
            }
            const categoryCounts = await ctx.app.window.screen.evaluate(`() => {
                const pageSlot = document.querySelector('[data-page-id="${collection.id}"][data-name="page-slot"]');
                if (!pageSlot) return null;
                return Object.fromEntries(${JSON.stringify(categories)}.map((label) => {
                    const row = Array.from(pageSlot.querySelectorAll('[role="treeitem"]'))
                        .find((candidate) => candidate.querySelector("${ROW_LABEL}")?.textContent.trim() === label);
                    return [label, row?.querySelector(".pk-list-trailing")?.textContent.trim() ?? null];
                }));
            }`);
            for (const category of categories) {
                ctx.expect(categoryCounts?.[category]).toBe("1");
            }
            ctx.expect(snapshot).toContain("site.css");
            ctx.expect(snapshot).toContain("page.js");
            ctx.expect(snapshot).toContain("Logo");
            ctx.expect(snapshot).toContain("Docs");
        } finally {
            for (const pageId of pageIds) {
                if (pageId !== page?.id) await closePage(ctx, pageId);
            }
            await closeEditorPage(ctx, page);
        }
    }),

    test("HTML capture saves a PNG and copy completes", async (ctx) => {
        let page;
        try {
            page = await openHtmlPage(ctx, "us-2048/html/capture", "page.html", "<!doctype html><h1>Capture this page</h1>\n");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.viewMounted, (mounted) => mounted === true);
            const pngPath = ctx.fixture("us-2048/html/capture/page.png");
            ctx.expect(await ctx.app.pages[page.id].editor.savePngToFile(pngPath)).toBe(pngPath);
            const summary = await readPngSummary(ctx, pngPath);
            ctx.expect(summary.size > 8).toBe(true);
            ctx.expect(summary.signature).toEqual(pngSignature);
            ctx.expect(await withUserClipboard(ctx, () => ctx.app.pages[page.id].editor.copyImageToClipboard())).toBe(null);
        } finally {
            await closeEditorPage(ctx, page);
        }
    }),
];
