import { writeFileSync } from "node:fs";
import { test } from "../../../lib/context.mjs";
import { closePage, makePng, openImagePage } from "../helpers.mjs";
import { chooseMenuItem, closeLinksPage, linkRow, openLinksPage, rightClick } from "../links/helpers.mjs";

const NOT_A_PNG = Buffer.from("US-2531: these bytes are not an image\n");

const annotationState = (ctx, pageId) => ctx.app.pages[pageId].editor.annotationState;

/** Close an image page; marks that cannot be shown still make it ask before they are discarded. */
async function discardPage(ctx, pageId) {
    if (!pageId) return;
    try {
        const closed = await ctx.call("pages.closePage", [pageId], { dialog: true });
        if (closed?.pending) await ctx.call("dialogs[0].click", ["Yes"], { dialog: true });
    } catch { /* cleanup should not mask the test failure */ }
}

async function writeBytes(ctx, filePath, bytes) {
    await ctx.script(`await app.fs.writeBinary(${JSON.stringify(filePath)}, Buffer.from(${JSON.stringify(bytes.toString("base64"))}, "base64"));`);
}

/** Wait until the page shows in the image viewer, not the loading or "restore failed" shell. */
async function waitForImagePage(ctx, pageId) {
    await ctx.waitFor((active) => active.app.pages.all, (items) => items.some((item) => item.id === pageId && item.editor === "image-view"), { message: "The page did not come back as an image page" });
    await ctx.app.pages.showPage(pageId);
    await ctx.waitFor((active) => active.app.pages[pageId].editor.elements, (elements) => elements.some((element) => element.name === "image-copy" && element.visible), { message: "The image viewer is not shown" });
}

async function drawAcrossCenter(ctx, pageId) {
    const bounds = JSON.parse(await ctx.app.window.screen.evaluate(`() => {
        const rect = document.querySelector('[data-page-id="${pageId}"] [data-type="image-annotation-overlay"]').getBoundingClientRect();
        return JSON.stringify({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    }`));
    await ctx.app.window.screen.dragTo({
        from: { x: bounds.left + bounds.width * 0.25, y: bounds.top + bounds.height * 0.5 },
        to: { x: bounds.left + bounds.width * 0.75, y: bounds.top + bounds.height * 0.5 },
    });
}

export default [
    test("Unreadable image: a damaged PNG opens as an image page where drawing is off", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2531/damaged", "damaged.png", NOT_A_PNG);
            await waitForImagePage(ctx, page.id);
            await ctx.app.pages[page.id].editor.setAnnotationPinned(true);
            const state = await annotationState(ctx, page.id);
            ctx.expect([state.mode, state.markCount]).toEqual(["pan", 0]);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(false);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => {
                // The tab has the same data-page-id, so look below every element that carries it.
                const find = (selector) => document.querySelector('[data-page-id="${page.id}"] ' + selector);
                return [
                    find('[data-name="image-annotation-panel"]').hidden,
                    find('[data-type="image-annotation-overlay"]').hasAttribute("data-drawing"),
                    find('[data-name="image-annotation-hint"]').textContent,
                ].join("|");
            }`)).toBe("true|false|");
        } finally { await discardPage(ctx, page?.id); }
    }),

    test("Unreadable image: a restart with a damaged image page keeps every page and the unsaved text", async (ctx) => {
        let image;
        let textId;
        try {
            const filePath = ctx.fixture("us-2531/restart/damaged.png");
            await writeBytes(ctx, filePath, NOT_A_PNG);
            // The first test covers the open itself; a failed open still leaves its page, which must not hurt the restart.
            await ctx.app.pages.openFile(filePath).catch(() => {});
            image = (await ctx.app.pages.all).find((item) => item.filePath === filePath);
            textId = (await ctx.app.pages.addEditorPage("monaco", "plaintext", "US-2531 notes")).id;
            await ctx.set(`pages[${JSON.stringify(textId)}].content`, "typed just before the restart");
            await ctx.restartApp();
            await ctx.waitFor((active) => active.callText(`pages[${JSON.stringify(textId)}].content`).catch(() => ""), (content) => content === "typed just before the restart", { message: "The unsaved text is gone" });
            await waitForImagePage(ctx, image.id);
        } finally {
            await discardPage(ctx, image?.id);
            if (textId) await closePage(ctx, textId).catch(() => {});
        }
    }, { requires: ["launch"] }),

    test("Unreadable image: stored marks survive a session in which the image cannot be read", async (ctx) => {
        let page;
        const good = makePng(64, 48);
        try {
            page = await openImagePage(ctx, "us-2531/marks", "marked.png", good);
            await ctx.app.pages[page.id].editor.setAnnotationPinned(true);
            await drawAcrossCenter(ctx, page.id);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(1);

            await ctx.restartApp(() => writeFileSync(page.filePath, NOT_A_PNG));
            await waitForImagePage(ctx, page.id);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(0);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
            // A script can still ask to clear: the marks nobody can see stay.
            await ctx.app.pages[page.id].editor.clearAnnotations();
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);

            await ctx.restartApp(() => writeFileSync(page.filePath, good));
            await waitForImagePage(ctx, page.id);
            await ctx.waitFor(() => annotationState(ctx, page.id), (state) => state.markCount === 1, { message: "The stored mark is gone" });
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally { await discardPage(ctx, page?.id); }
    }, { requires: ["launch"] }),

    test("Unreadable image: an image address that answers 404 opens the viewer page", async (ctx) => {
        let links;
        let imageId;
        try {
            const content = JSON.stringify({
                links: [{ id: "broken", title: "Broken picture", href: "https://example.com/broken", category: "", tags: [], imgSrc: ctx.httpUrl("/us-2531-missing.png") }],
                state: {},
            }, null, 2) + "\n";
            links = await openLinksPage(ctx, "us-2531/not-found", "collection.link.json", content);
            await rightClick(ctx, linkRow("Broken picture"));
            await chooseMenuItem(ctx, "link-open-image-in-new-tab");
            const isImage = (item) => item.title === "us-2531-missing.png" && item.editor === "image-view";
            imageId = (await ctx.waitFor((active) => active.app.pages.all, (items) => items.some(isImage), { message: "No image page opened" })).find(isImage).id;
            await waitForImagePage(ctx, imageId);
            ctx.expect((await annotationState(ctx, imageId)).markCount).toBe(0);
        } finally {
            await discardPage(ctx, imageId);
            await closeLinksPage(ctx, links);
        }
    }),

    test("Late image: a mark on a file created after opening is stored where it was drawn", async (ctx) => {
        let pageId;
        try {
            const filePath = ctx.fixture("us-2531/late/placeholder.txt").replace("placeholder.txt", "late.png");
            await ctx.app.fs.write(ctx.fixture("us-2531/late/placeholder.txt"), "keeps the folder\n");
            pageId = (await ctx.app.pages.openFile(filePath)).id;
            await waitForImagePageShell(ctx, pageId);
            await writeBytes(ctx, filePath, makePng(64, 48));
            await ctx.waitFor((active) => active.app.pages[pageId].editor.elements, (elements) => elements.some((element) => element.name === "image-copy" && element.visible), { message: "The created image did not appear" });
            const editor = ctx.app.pages[pageId].editor;
            await editor.setAnnotationPinned(true);
            await editor.setAnnotationTool("pencil");
            await editor.setAnnotationColor("black");
            await editor.setAnnotationWidth(8);
            await ctx.waitFor(() => annotationState(ctx, pageId), (state) => state.mode === "drawing");
            await drawAcrossCenter(ctx, pageId);
            ctx.expect((await annotationState(ctx, pageId)).markCount).toBe(1);
            const pixels = JSON.parse(await ctx.script(`
                const image = await app.pages.findPage(${JSON.stringify(pageId)}).editor.read();
                const url = URL.createObjectURL(new Blob([Buffer.from(image.data, "base64")], { type: image.mimeType }));
                try {
                    const element = new Image();
                    await new Promise((resolve, reject) => { element.onload = resolve; element.onerror = reject; element.src = url; });
                    const canvas = document.createElement("canvas"); canvas.width = element.naturalWidth; canvas.height = element.naturalHeight;
                    const context = canvas.getContext("2d"); context.drawImage(element, 0, 0);
                    const red = (x, y) => context.getImageData(x, y, 1, 1).data[0];
                    return JSON.stringify({ width: element.naturalWidth, height: element.naturalHeight, center: red(32, 24), corner: red(1, 1) });
                } finally { URL.revokeObjectURL(url); }
            `));
            // The stroke crosses the image center, in image pixels, and leaves the corner alone.
            ctx.expect([pixels.width, pixels.height, pixels.center < 100, pixels.corner]).toEqual([64, 48, true, 220]);
        } finally { await discardPage(ctx, pageId); }
    }),
];

/** The page of a missing file: the viewer is up, without an image. */
async function waitForImagePageShell(ctx, pageId) {
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-page-id="${pageId}"] [data-type="image-view"]'))`), Boolean, { message: "No image viewer for the missing file" });
}
