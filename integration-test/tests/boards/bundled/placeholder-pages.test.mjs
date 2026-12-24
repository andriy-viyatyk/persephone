// Board pages of a disabled bundled board, and Board properties of a bundled board (US-2598, BED-B8, BED-B9).
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage } from "../../helpers/boards.mjs";
import { clickSwitch, segment, slot } from "../../editors/switching/helpers.mjs";
import { dismissAlerts } from "../../helpers/sidebar-helpers.mjs";

const DISABLED = "disabled-bundled-boards";
const SCENE = JSON.stringify({
    type: "excalidraw", version: 2, source: "https://excalidraw.com",
    elements: [{
        id: "us2598-rectangle", type: "rectangle", x: 20, y: 30, width: 120, height: 80, angle: 0, strokeColor: "#1e1e1e",
        backgroundColor: "#ffffff", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
        groupIds: [], frameId: null, index: "a0", roundness: { type: 3 }, seed: 2598, version: 1, versionNonce: 2598,
        isDeleted: false, boundElements: [], updated: 0, link: null, locked: false,
    }],
    appState: { viewBackgroundColor: "#ffffff", gridSize: null, zoom: { value: 1 } },
    files: {},
}, null, 2);

function drawing(ctx, name) {
    const file = ctx.fixture(`boards/us2598/bundled/${name}.excalidraw`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, SCENE);
    return file;
}

async function remote(ctx, pageId, member, predicate) {
    return ctx.waitFor(async (active) => {
        try { return await active.app.pages[pageId].editor.app[member]; } catch { return null; }
    }, predicate, { timeout: 20000 });
}

async function openDrawing(ctx, file) {
    const id = (await ctx.app.pages.openFile(file)).id;
    await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, { timeout: 20000 });
    await remote(ctx, id, "editorIsMounted", (mounted) => mounted === true);
    return id;
}

/** What the page offers once it says something about the board: the Enable or the Trust button. */
function placeholder(ctx, id) {
    return ctx.waitFor((active) => active.app.window.screen.evaluate(`() => {
        const page = document.querySelector(${JSON.stringify(slot(id))});
        const enable = !!page?.querySelector('[data-name="board-enable"]');
        const trust = !!page?.querySelector('[data-name="board-trust"]');
        if (!enable && !trust) return null;
        return { enable, trust, switchChoices: document.querySelectorAll(${JSON.stringify(segment(id))}).length >= 2 };
    }`), (value) => value !== null, { timeout: 15000 });
}

const elements = async (ctx, id) => JSON.parse(await ctx.callText(`pages[${JSON.stringify(id)}].content`)).elements.length;

async function openProperties(ctx, id) {
    await ctx.app.window.screen.click(`${slot(id)} [data-name="board-toolbar-more"]`);
    await ctx.app.window.screen.click('text="Board properties"');
    await ctx.waitFor((active) => active.app.pages[id].editor.id, (editor) => editor === "board-info");
}

function properties(ctx, id, ready) {
    return ctx.waitFor((active) => active.app.window.screen.evaluate(`() => {
        const page = document.querySelector(${JSON.stringify(slot(id))});
        if (!page?.querySelector('[data-name^="board-info-"]')) return null;
        const has = (name) => !!page.querySelector('[data-name="' + name + '"]');
        return {
            bundled: page.innerText.includes("Bundled with Persephone"), notTrusted: page.innerText.includes("Not trusted"),
            open: has("board-info-open"), unregister: has("board-info-unregister"),
            disable: has("board-info-disable"), enable: has("board-info-enable"),
        };
    }`), ready, { timeout: 15000 });
}

export default [
    test("disabling a bundled board keeps the editor switch and Enable brings the drawing back", async (ctx) => {
        const file = drawing(ctx, "disabled");
        const imagePath = ctx.fixture("http/image.png");
        const previous = await ctx.app.settings.get(DISABLED);
        let id;
        try {
            await ctx.app.settings.set(DISABLED, previous.filter((entry) => entry !== "excalidraw"));
            id = await openDrawing(ctx, file);
            const dataUrl = `data:image/png;base64,${fs.readFileSync(imagePath).toString("base64")}`;
            await ctx.app.pages[id].editor.app.addImage(dataUrl, { x: 40, y: 60 });
            await ctx.waitFor(`pages[${JSON.stringify(id)}].modified`, (modified) => modified === true);

            await ctx.app.settings.set(DISABLED, [...previous, "excalidraw"]);
            ctx.expect(await placeholder(ctx, id)).toEqual({ enable: true, trust: false, switchChoices: true });
            ctx.expect(await ctx.app.pages[id].editor.renderState).toBe("disabled");

            await ctx.app.window.screen.click(`${slot(id)} [data-name="board-enable"]`);
            await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, { timeout: 20000 });
            ctx.expect(await remote(ctx, id, "elementCount", (count) => count === 2)).toBe(2);
            ctx.expect(await ctx.app.pages[id].modified).toBe(true);
            ctx.expect(JSON.parse(fs.readFileSync(file, "utf8")).elements.length).toBe(1);

            await ctx.app.settings.set(DISABLED, [...previous, "excalidraw"]);
            await placeholder(ctx, id);
            // Turning the board off under its running frame can make Excalidraw report that its library cannot be
            // read; that alert covers the toolbar.
            await dismissAlerts(ctx);
            await clickSwitch(ctx, id, "monaco");
            await ctx.waitFor((active) => active.app.pages[id].editor.id, (editor) => editor === "monaco");
            ctx.expect(await elements(ctx, id)).toBe(2);
            ctx.expect(await ctx.app.pages[id].modified).toBe(true);
        } finally {
            // A modified page asks before it closes, so the drawing (a work copy) is saved first.
            if (id) { try { await ctx.app.pages[id].save(); } catch { /* cleanup must not hide the test failure */ } }
            await closeBoardPage(ctx, id);
            await ctx.app.settings.set(DISABLED, previous);
            await dismissAlerts(ctx);
        }
    }),

    test("Board properties of a bundled board offers Disable and Enable", async (ctx) => {
        const previous = await ctx.app.settings.get(DISABLED);
        let id;
        try {
            await ctx.app.settings.set(DISABLED, previous.filter((entry) => entry !== "excalidraw"));
            id = await openDrawing(ctx, drawing(ctx, "properties"));
            await openProperties(ctx, id);
            ctx.expect(await properties(ctx, id, (value) => value !== null)).toEqual(
                { bundled: true, notTrusted: false, open: true, unregister: false, disable: true, enable: false });

            await ctx.app.window.screen.click(`${slot(id)} [data-name="board-info-disable"]`);
            ctx.expect(await properties(ctx, id, (value) => value?.enable === true)).toEqual(
                { bundled: true, notTrusted: false, open: false, unregister: false, disable: false, enable: true });
            ctx.expect(await ctx.app.pages[id].editor.id).toBe("board-info");
            ctx.expect((await ctx.app.settings.get(DISABLED)).includes("excalidraw")).toBe(true);
            ctx.expect((await ctx.app.pages[id].editor.properties).isDisabled).toBe(true);

            await ctx.app.window.screen.click(`${slot(id)} [data-name="board-info-enable"]`);
            await properties(ctx, id, (value) => value?.disable === true);
            ctx.expect((await ctx.app.settings.get(DISABLED)).includes("excalidraw")).toBe(false);
        } finally {
            await closeBoardPage(ctx, id);
            await ctx.app.settings.set(DISABLED, previous);
        }
    }),

    test("unregistering a bundled board is refused with a clear error", async (ctx) => {
        let id;
        try {
            id = await openDrawing(ctx, drawing(ctx, "unregister"));
            const root = await ctx.app.pages[id].editor.boardRoot;
            let message = "the call succeeded";
            try { await ctx.call("boards.unregisterBoard", [root]); } catch (error) { message = String(error.message ?? error); }
            ctx.expect(message.includes("bundled with Persephone") ? "refused" : message).toBe("refused");
        } finally {
            await closeBoardPage(ctx, id);
        }
    }),
];
