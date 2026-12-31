import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { close, open } from "../../helpers/pilot-helpers.mjs";
import { pressLayoutKey, UKRAINIAN } from "../../helpers/layout-keys.mjs";
import { openTextPage } from "../../helpers/shell-helpers.mjs";
import { makePng } from "../helpers.mjs";

async function openMarkdown(ctx, folder, filename, content) {
    return open(ctx, `${folder}/${filename}`, content, "md-view");
}

async function closePage(ctx, page) {
    if (page && await ctx.app.pages[page.id].modified) {
        await ctx.app.pages[page.id].editorSwitches.switchTo("monaco");
        await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "monaco");
        await ctx.app.pages[page.id].editor.saveFile();
        await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].modified, (modified) => modified === false);
    }
    if (page) await close(ctx, page.id);
}

/** Click an in-page link and wait until the heading (the `index`-th with this text) is at the top of the preview. */
async function followAnchor(ctx, pageId, href, heading, index) {
    const scope = `[data-page-id="${pageId}"]`;
    await ctx.waitFor((activeContext) => activeContext.app.window.screen.evaluate(`() => {
        const scroll = document.querySelector('${scope} [data-name="markdown-scroll"]');
        const link = Array.from(scroll?.querySelectorAll("a[href]") ?? [])
            .find((anchor) => decodeURIComponent(anchor.getAttribute("href")) === ${JSON.stringify(href)});
        if (!link) return false;
        scroll.scrollTop = 0;
        link.click();
        return true;
    }`), Boolean, { message: `the link ${href} is rendered` });
    await ctx.waitFor((activeContext) => activeContext.app.window.screen.evaluate(`() => {
        const scroll = document.querySelector('${scope} [data-name="markdown-scroll"]');
        const target = Array.from(scroll.querySelectorAll("h2"))
            .filter((element) => element.textContent.trim() === ${JSON.stringify(heading)})[${index}];
        return Math.abs(target.getBoundingClientRect().top - scroll.getBoundingClientRect().top);
    }`), (distance) => distance < 40, { timeout: 3000, message: `${href} scrolls to "${heading}" number ${index + 1}` });
}

/** A document whose three matches are far below the first screen. */
const farMatches = (extra = []) => [
    "# Search",
    "",
    ...Array.from({ length: 150 }, (_, index) => `Filler before ${index + 1}.\n`),
    "The config value.\n",
    "A second config value.\n",
    "A third config value.\n",
    ...Array.from({ length: 50 }, (_, index) => `Filler after ${index + 1}.\n`),
    ...extra,
].join("\n");

/** The preview's scroll panel and its current search match. The matches are highlights of the browser, not elements. */
const searchView = (ctx, pageId) => ctx.app.window.screen.evaluate(`() => {
    const scroll = document.querySelector('[data-page-id="${pageId}"] [data-name="markdown-scroll"]');
    const ranges = (name) => [...(CSS.highlights.get(name) ?? [])]
        .filter((range) => scroll?.contains(range.startContainer))
        .map((place) => {
            const range = document.createRange();
            range.setStart(place.startContainer, place.startOffset);
            range.setEnd(place.endContainer, place.endOffset);
            return range;
        });
    const active = ranges("pk-found-current");
    const panel = scroll?.getBoundingClientRect();
    const mark = active[0]?.getBoundingClientRect();
    return {
        count: active.length,
        text: active[0]?.toString() ?? "",
        index: ranges("pk-found").findIndex((range) => active[0]?.compareBoundaryPoints(Range.START_TO_START, range) === 0),
        visible: Boolean(mark && mark.top >= panel.top && mark.bottom <= panel.bottom),
        scrollTop: scroll?.scrollTop ?? -1,
    };
}`);

const scrollToTop = (ctx, pageId) => ctx.app.window.screen.evaluate(`() => {
    document.querySelector('[data-page-id="${pageId}"] [data-name="markdown-scroll"]').scrollTop = 0;
    return true;
}`);

/**
 * The place and size of the minimap marker, and what they should be now: the copy is as wide as the minimap, at most a
 * quarter of the text, and the marker goes from its top to its end while the text does the same.
 */
const minimapMarker = (ctx, pageId) => ctx.app.window.screen.evaluate(`() => {
    const scroll = document.querySelector('[data-page-id="${pageId}"] [data-name="markdown-scroll"]');
    const minimap = document.querySelector('[data-page-id="${pageId}"] [data-type="minimap"]');
    if (!scroll?.clientWidth || !minimap) return { height: 0, top: 0, expectedHeight: 0, expectedTop: 0, width: 0, scrollHeight: 0 };
    const mark = minimap.querySelector('.pk-minimap-mark').getBoundingClientRect();
    const scale = Math.min(0.25, minimap.clientWidth / scroll.clientWidth);
    const expectedHeight = scroll.clientHeight * scale;
    const way = Math.min(scroll.scrollHeight * scale, minimap.clientHeight) - expectedHeight;
    return {
        height: mark.height,
        top: mark.top - minimap.getBoundingClientRect().top,
        expectedHeight,
        expectedTop: way * scroll.scrollTop / (scroll.scrollHeight - scroll.clientHeight),
        width: scroll.clientWidth,
        scrollHeight: scroll.scrollHeight,
    };
}`);

const markerRight = (marker) => marker.expectedHeight > 0
    && Math.abs(marker.height - marker.expectedHeight) <= 2 && Math.abs(marker.top - marker.expectedTop) <= 2;

const scrollToEnd = (ctx, pageId) => ctx.app.window.screen.evaluate(`() => {
    const scroll = document.querySelector('[data-page-id="${pageId}"] [data-name="markdown-scroll"]');
    scroll.scrollTop = scroll.scrollHeight;
    return true;
}`);

const paragraphs = (count) => Array.from({ length: count }, (_, index) =>
    `Paragraph ${index + 1}. ${"Words that wrap again when the page gets narrower. ".repeat(6)}\n`);

export default [
    test("Markdown files open in preview and render headings, lists, code, and tables", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2044/rendering", "document.md", [
                "# Rendering sample",
                "",
                "## Details",
                "",
                "- first item",
                "- second item",
                "",
                "```js",
                "const answer = 42;",
                "```",
                "",
                "| Name | Count |",
                "| --- | ---: |",
                "| answer | 42 |",
                "",
            ].join("\n"));

            ctx.expect(await ctx.app.pages[page.id].editor.id).toBe("md-view");
            const html = await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].editor.html`),
                (rendered) => rendered.includes("<h1") && rendered.includes("<ul")
                    && rendered.includes("<pre") && rendered.includes("<table"),
            );
            ctx.expect(html).toContain("<h2");
            ctx.expect(html).toContain("<li");
            ctx.expect(html).toContain("<code");
            ctx.expect(html).toContain("<th");
            ctx.expect(html).toContain("<td");
        } finally {
            await closePage(ctx, page);
        }
    }),

    test("a Markdown document from the web loads only web resources", async (ctx) => {
        const previousIds = new Set((await ctx.app.pages.all).map((entry) => entry.id));
        let id;
        try {
            await ctx.app.pages.openUrl(ctx.httpUrl("/markdown-origin/web.md"), { editor: "md-view" });
            id = (await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (entries) => entries.some((entry) => !previousIds.has(entry.id) && entry.editor === "md-view"),
            )).find((entry) => !previousIds.has(entry.id)).id;
            const html = await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(id)}].editor.html`),
                (rendered) => rendered.includes("<pre") || rendered.includes("mermaid-diagram"),
            );

            ctx.expect(html.includes("file:")).toBe(false);
            ctx.expect(html.includes("mermaid-diagram")).toBe(false);
            // A style may change a colour, but load nothing; `srcset` is not used at all.
            ctx.expect(html).toContain('style="color: red;"');
            ctx.expect(html.includes("srcset")).toBe(false);
            ctx.expect(html).toContain(`src="${ctx.httpUrl("/image.png")}"`);
            ctx.expect(html).toContain(`src="${ctx.httpUrl("/image.png?sig=a%2Bb%2F")}"`);
            ctx.expect(html).toContain('href="https://example.invalid/find?q=C%23%2Fa%2Bb"');
            ctx.expect(html).toContain(`href="${ctx.httpUrl("/markdown-origin/other.md")}"`);
        } finally {
            if (id) await close(ctx, id);
        }
    }),

    test("a local Markdown document keeps local images and literal percent names", async (ctx) => {
        let page;
        let draftId;
        try {
            page = await openMarkdown(ctx, "us-2441/local", "local.md", [
                '<img src="file:///persephone-missing/b.png" alt="local">',
                "",
                '<div style="background-image:url(file:///persephone-missing/d.png)">background</div>',
                "",
                "[p](a%2520b.md)",
                "",
                "[h](c%23d.md)",
                "",
            ].join("\n"));
            const html = await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].editor.html`),
                (rendered) => rendered.includes("background</div>"),
            );
            ctx.expect(html).toContain('src="file:///persephone-missing/b.png"');
            // An image comes from an address in `src` only, also in a local document.
            ctx.expect(html.includes("persephone-missing/d.png")).toBe(false);
            ctx.expect(html).toContain('a%2520b.md"');
            ctx.expect(html).toContain('c%23d.md"');

            const draft = await ctx.app.pages.addEditorPage("md-view", "markdown", "us-2441-draft",
                "```mermaid\nflowchart LR\n    Start --> Finish\n```\n");
            draftId = draft.id;
            const draftHtml = await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(draftId)}].editor.html`),
                (rendered) => rendered.includes("data:image/svg+xml"),
            );
            ctx.expect(draftHtml).toContain("mermaid-diagram");
        } finally {
            if (draftId) await close(ctx, draftId);
            await closePage(ctx, page);
        }
    }),

    test("a Mermaid fence in Markdown renders a diagram image", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2044/mermaid", "flow.md", [
                "# Flow",
                "",
                "```mermaid",
                "flowchart LR",
                "    Start --> Finish",
                "```",
                "",
            ].join("\n"));

            const html = await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].editor.html`),
                (rendered) => rendered.includes('data-type="mermaid-diagram"') && rendered.includes("<img"),
            );
            ctx.expect(html).toContain("mermaid-diagram");
            ctx.expect(html).toContain("data:image/svg+xml");
        } finally {
            await closePage(ctx, page);
        }
    }),

    test("local Markdown links open in the same page and heading links scroll to their target", async (ctx) => {
        const folder = "us-2044/navigation";
        const targetContent = "# Details\n\nOpened from the local Markdown link.\n";
        await ctx.app.fs.write(ctx.fixture(`${folder}/details.md`), targetContent);

        const filler = Array.from(
            { length: 30 },
            (_, index) => `Paragraph ${index + 1} keeps the target below the preview viewport.`,
        );
        const indexContent = [
            "# Navigation",
            "",
            "[Jump to conclusion](#conclusion)",
            "",
            ...filler,
            "",
            "## Conclusion",
            "",
            "The heading anchor target.",
            "",
            "[Open details](details.md)",
            "",
        ].join("\n");

        let page;
        try {
            page = await openMarkdown(ctx, folder, "index.md", indexContent);
            const initialScrollTop = await ctx.app.window.screen.evaluate("() => document.querySelector('[data-name=\"markdown-scroll\"]')?.scrollTop ?? -1");
            ctx.expect(initialScrollTop).toBe(0);
            const pageCountBefore = (await ctx.app.pages.all).length;

            await ctx.app.window.screen.click('[data-name="markdown-scroll"] >> text=Jump to conclusion');
            const anchoredScrollTop = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate("() => document.querySelector('[data-name=\"markdown-scroll\"]')?.scrollTop ?? -1"),
                (scrollTop) => scrollTop > 0,
            );
            ctx.expect(anchoredScrollTop > initialScrollTop).toBe(true);

            await ctx.app.window.screen.click('[data-name="markdown-scroll"] >> text=Open details');
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].content`),
                (content) => content === targetContent,
            )).toBe(targetContent);
            ctx.expect(await ctx.app.pages[page.id].title).toBe("details.md");
            const pagesAfterNavigation = await ctx.app.pages.all;
            ctx.expect(pagesAfterNavigation.length).toBe(pageCountBefore);
            ctx.expect(pagesAfterNavigation.some((entry) => entry.id === page.id)).toBe(true);
        } finally {
            await closePage(ctx, page);
        }
    }),

    test("the Markdown find bar finds and cycles through preview text", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2044/find", "search.md", [
                "# Search",
                "",
                "The needle appears here.",
                "",
                "A second needle appears here.",
                "",
            ].join("\n"));
            ctx.expect(await ctx.app.pages[page.id].editor.totalMatches).toBe(0);

            await ctx.app.pages[page.id].editor.openSearch();
            ctx.expect(await ctx.app.pages[page.id].editor.elements.then(
                (elements) => elements.find((element) => element.name === "find-input").visible,
            )).toBe(true);
            await ctx.app.window.screen.type(`[data-page-id="${page.id}"] [data-name="find-input"]`, "needle");

            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.totalMatches, (count) => count === 2);
            ctx.expect(await ctx.app.pages[page.id].editor.searchText).toBe("needle");
            ctx.expect(await ctx.app.pages[page.id].editor.currentMatchIndex).toBe(0);
            ctx.expect(await searchView(ctx, page.id)).toMatchObject({ count: 1, index: 0, text: "needle" });

            await ctx.app.pages[page.id].editor.nextMatch();
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.currentMatchIndex,
                (index) => index === 1,
            )).toBe(1);
            ctx.expect(await searchView(ctx, page.id)).toMatchObject({ count: 1, index: 1, text: "needle" });
        } finally {
            if (page) await ctx.app.pages[page.id].editor.closeSearch();
            await closePage(ctx, page);
        }
    }),

    test("a longer search text with the same matches keeps the current match", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2576/longer", "search.md", farMatches());
            await ctx.app.pages[page.id].editor.openSearch();
            await ctx.app.window.screen.type(`[data-page-id="${page.id}"] [data-name="find-input"]`, "conf");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.totalMatches, (count) => count === 3);
            await ctx.waitFor((activeContext) => searchView(activeContext, page.id), (view) => view.visible,
                { message: "the first match is marked and visible" });
            await scrollToTop(ctx, page.id);

            await ctx.app.window.screen.pressKey("i");
            await ctx.app.window.screen.pressKey("g");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.searchText, (text) => text === "config");

            const view = await ctx.waitFor((activeContext) => searchView(activeContext, page.id),
                (found) => found.count === 1 && found.text === "config" && found.visible,
                { timeout: 3000, message: "the current match is marked and scrolled into view" });
            ctx.expect(view.index).toBe(0);
        } finally {
            if (page) await ctx.app.pages[page.id].editor.closeSearch();
            await closePage(ctx, page);
        }
    }),

    test("a changed file keeps the current match without scrolling", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2576/changed", "search.md", farMatches());
            await ctx.app.pages[page.id].editor.openSearch();
            await ctx.app.window.screen.type(`[data-page-id="${page.id}"] [data-name="find-input"]`, "config");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.totalMatches, (count) => count === 3);
            await ctx.app.pages[page.id].editor.nextMatch();
            let last = -1;
            await ctx.waitFor((activeContext) => searchView(activeContext, page.id), (view) => {
                const settled = view.index === 1 && view.visible && view.scrollTop === last;
                last = view.scrollTop;
                return settled;
            }, { message: "the second match is marked and the scroll has ended" });
            await scrollToTop(ctx, page.id);

            await ctx.app.fs.write(page.filePath, farMatches(["The added paragraph.\n"]));
            await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].editor.html`),
                (rendered) => rendered.includes("The added paragraph."),
                { timeout: 5000, message: "the preview shows the changed file" });

            // A smooth scroll starts after the render: watch for a short time.
            const until = Date.now() + 800;
            let view;
            do {
                view = await searchView(ctx, page.id);
                ctx.expect(view.scrollTop).toBe(0);
            } while (Date.now() < until);
            ctx.expect(view.count).toBe(1);
            ctx.expect(view.index).toBe(1);
        } finally {
            if (page) await ctx.app.pages[page.id].editor.closeSearch();
            await closePage(ctx, page);
        }
    }),

    test("editing Markdown in Text Editor updates the rendered preview", async (ctx) => {
        const initial = "# Original heading\n\nOriginal preview text.\n";
        const updated = "# Updated heading\n\nUpdated preview text.\n";
        let page;
        try {
            page = await openMarkdown(ctx, "us-2044/live-edit", "live.md", initial);
            ctx.expect(await ctx.callText(`pages[${JSON.stringify(page.id)}].content`)).toBe(initial);
            ctx.expect(await ctx.app.pages[page.id].editor.id).toBe("md-view");

            await ctx.app.pages[page.id].editorSwitches.switchTo("monaco");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "monaco");
            await ctx.app.window.screen.pressKey("Control+a", { target: ".monaco-editor-host-root .monaco-editor" });
            await ctx.app.pages[page.id].editor.replaceSelection(updated);
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].content`),
                (content) => content === updated,
            )).toBe(updated);

            await ctx.app.pages[page.id].editorSwitches.switchTo("md-view");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "md-view");
            const html = await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].editor.html`),
                (rendered) => rendered.includes("Updated heading") && rendered.includes("Updated preview text."),
            );
            ctx.expect(html).toContain("<h1");
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally {
            await closePage(ctx, page);
        }
    }),

    test("Heading anchors: table-of-contents links scroll to Cyrillic headings, also a repeated one", async (ctx) => {
        const filler = (part) => Array.from({ length: 30 }, (_, index) => `Filler ${part} ${index + 1}.\n`);
        let page;
        try {
            page = await openMarkdown(ctx, "us-2533/cyrillic", "toc.md", [
                "# Зміст",
                "",
                "- [Встановлення](#встановлення)",
                "- [Налаштування, друге](#налаштування-1)",
                "",
                ...filler("a"),
                "## Встановлення",
                "",
                ...filler("b"),
                "## Налаштування",
                "",
                ...filler("c"),
                "## Налаштування",
                "",
                ...filler("d"),
            ].join("\n"));

            await followAnchor(ctx, page.id, "#встановлення", "Встановлення", 0);
            await followAnchor(ctx, page.id, "#налаштування-1", "Налаштування", 1);
        } finally {
            await closePage(ctx, page);
        }
    }),

    test("Heading anchors: old ASCII links to accented and mixed-script headings still work", async (ctx) => {
        const filler = (part) => Array.from({ length: 30 }, (_, index) => `Filler ${part} ${index + 1}.\n`);
        let page;
        try {
            page = await openMarkdown(ctx, "us-2533/legacy", "old-links.md", [
                "# Old links",
                "",
                "[first](#rsum)",
                "[second](#rsum-1)",
                "[step](#2)",
                "",
                ...filler("a"),
                "## Résumé",
                "",
                ...filler("b"),
                "## Résumé",
                "",
                ...filler("c"),
                "## Крок 2",
                "",
                ...filler("d"),
            ].join("\n"));

            await followAnchor(ctx, page.id, "#rsum", "Résumé", 0);
            await followAnchor(ctx, page.id, "#rsum-1", "Résumé", 1);
            await followAnchor(ctx, page.id, "#2", "Крок 2", 0);
        } finally {
            await closePage(ctx, page);
        }
    }),

    test("Keyboard layout: Ctrl+F opens the Markdown find bar on a Ukrainian layout", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2533/find", "find.md", "# Find\n\nA needle.\n");
            await pressLayoutKey(ctx, `[data-page-id="${page.id}"] [data-name="markdown-scroll"]`, "KeyF", UKRAINIAN.KeyF);
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.searchVisible, Boolean,
                { timeout: 3000, message: "Ctrl+F on a Ukrainian layout opens the find bar" });
        } finally {
            if (page) await ctx.app.pages[page.id].editor.closeSearch();
            await closePage(ctx, page);
        }
    }),

    test("Keyboard layout: Ctrl+Shift+F in a Markdown page does not open the find bar", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2533/shift-find", "shift.md", "# Find\n\nA needle.\n");
            const scroll = `[data-page-id="${page.id}"] [data-name="markdown-scroll"]`;
            await pressLayoutKey(ctx, scroll, "KeyF", "F", { shiftKey: true });
            await pressLayoutKey(ctx, scroll, "KeyF", "А", { shiftKey: true });
            ctx.expect(await ctx.app.pages[page.id].editor.searchVisible).toBe(false);
        } finally {
            await closePage(ctx, page);
        }
    }),

    test("the minimap marker follows when the page is split", async (ctx) => {
        let page, other;
        try {
            page = await openMarkdown(ctx, "us-2625/minimap-split", "long.md", paragraphs(60).join("\n"));
            other = await openTextPage(ctx, "us-2625/minimap-split", "other.txt", "other\n");
            await ctx.app.pages.showPage(page.id);
            const before = await ctx.waitFor((activeContext) => minimapMarker(activeContext, page.id), markerRight);
            await ctx.app.pages.group(page.id, other.id);
            await ctx.waitFor((activeContext) => minimapMarker(activeContext, page.id),
                (marker) => marker.width < before.width * 0.8 && markerRight(marker),
                { timeout: 3000, message: "the marker is right after the split" });
        } finally {
            if (other) await close(ctx, other.id);
            await closePage(ctx, page);
        }
    }),

    test("the minimap marker follows an image that loads late", async (ctx) => {
        let page, released = false;
        const held = [];
        const image = makePng(400, 2000);
        const send = (response) => response.writeHead(200, { "content-type": "image/png" }).end(image);
        const server = createServer((_request, response) => (released ? send(response) : held.push(response)));
        try {
            await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
            const url = `http://127.0.0.1:${server.address().port}/late.png`;
            page = await openMarkdown(ctx, "us-2625/minimap-image", "late.md",
                [...paragraphs(10), `![late](${url})`, "", ...paragraphs(10)].join("\n"));
            const before = await ctx.waitFor((activeContext) => minimapMarker(activeContext, page.id), markerRight);
            await ctx.waitFor(() => held.length, (count) => count > 0, { message: "the image is requested" });
            released = true;
            held.splice(0).forEach(send);
            await ctx.waitFor((activeContext) => minimapMarker(activeContext, page.id),
                (marker) => marker.scrollHeight > before.scrollHeight + 1000 && markerRight(marker),
                { timeout: 3000, message: "the marker is right after the image loaded" });
            await scrollToEnd(ctx, page.id);
            await ctx.waitFor((activeContext) => minimapMarker(activeContext, page.id),
                (marker) => marker.expectedTop > 0 && markerRight(marker),
                { timeout: 3000, message: "the marker reaches the end of the longer text" });
        } finally {
            held.splice(0).forEach((response) => response.destroy());
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
            await closePage(ctx, page);
        }
    }),

    test("the minimap copy cannot be reached and clicks still scroll", async (ctx) => {
        let page;
        try {
            page = await openMarkdown(ctx, "us-2625/minimap-inert", "links.md",
                [...paragraphs(40), "[us2625-last-link](https://example.invalid/last)", ""].join("\n"));
            const scope = `[data-page-id="${page.id}"]`;
            const scroll = `${scope} [data-name="markdown-scroll"]`;
            const scrollTop = () => ctx.app.window.screen.evaluate(`() => document.querySelector('${scroll}').scrollTop`);
            await ctx.waitFor((activeContext) => activeContext.app.window.screen.evaluate(
                `() => document.querySelectorAll('${scope} [data-type="minimap"] a').length`), (count) => count === 1);
            const snapshot = await ctx.callText("window.screen.snapshot", [{ maxChars: 200000 }]);
            ctx.expect(snapshot.split('link "us2625-last-link"').length - 1).toBe(1);

            await ctx.app.window.screen.evaluate(`() => { document.querySelector('${scroll} a[href]').focus(); return true; }`);
            await ctx.app.window.screen.pressKey("Tab");
            ctx.expect(await ctx.app.window.screen.evaluate(
                `() => Boolean(document.activeElement?.closest('[data-type="minimap"]'))`)).toBe(false);

            await ctx.app.window.screen.evaluate(`() => { document.querySelector('${scroll}').scrollTop = 0; return true; }`);
            await ctx.app.window.screen.click(`${scope} [data-type="minimap"]`);
            const clicked = await ctx.waitFor(scrollTop, (top) => top > 0);
            const marker = JSON.parse(await ctx.app.window.screen.evaluate(`() => {
                const r = document.querySelector('${scope} [data-type="minimap"] .pk-minimap-mark').getBoundingClientRect();
                return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
            }`));
            await ctx.app.window.screen.dragTo({ from: marker, to: { x: marker.x, y: marker.y - 40 } });
            await ctx.waitFor(scrollTop, (top) => top < clicked);
        } finally {
            await closePage(ctx, page);
        }
    }),
];
