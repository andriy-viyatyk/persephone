// A drawing changes only when the user changes it (US-2613): what cannot be read is never written over, what was only
// opened is not modified, and the background is part of the drawing.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage } from "../../helpers/boards.mjs";

function rectangle(id, x) {
    return {
        id, type: "rectangle", x, y: 200, width: 120, height: 80, angle: 0, strokeColor: "#1e1e1e",
        backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1,
        opacity: 100, groupIds: [], frameId: null, index: `a${x / 100}`, roundness: null, seed: x, version: 1,
        versionNonce: x, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
    };
}

const drawing = (elements) => JSON.stringify({
    type: "excalidraw", version: 2, source: "https://excalidraw.com", elements,
    appState: { viewBackgroundColor: "#ffffff" }, files: {},
}, null, 2);

const DAMAGED = `{ "type": "excalidraw", "elements": [
<<<<<<< ours
`;

// No seed, version, groupIds or index, and a text without a size: what a script writes.
const MINIMAL = JSON.stringify({
    type: "excalidraw",
    elements: [
        { id: "m1", type: "rectangle", x: 100, y: 100, width: 200, height: 100 },
        { id: "m2", type: "text", x: 100, y: 260, text: "Minimal label" },
    ],
});

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const settle = (ctx, ms) => {
    const started = Date.now();
    return ctx.waitFor(() => Date.now() - started, (elapsed) => elapsed >= ms, { timeout: ms + 10000 });
};

async function drawingFile(ctx, name, text) {
    const file = ctx.fixture(`boards/excalidraw/scene/${name}.excalidraw`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    return file;
}

async function open(ctx, file) {
    const id = (await ctx.app.pages.openFile(file)).id;
    await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
    return id;
}

const modelValue = (ctx, id, member, expected) => ctx.waitFor(async (active) => {
    try { return await active.app.pages[id].editor.app[member]; } catch { return null; }
}, (value) => value === expected, { timeout: 15000 });

async function openMounted(ctx, file, elementCount) {
    const id = await open(ctx, file);
    await modelValue(ctx, id, "editorIsMounted", true);
    await modelValue(ctx, id, "elementCount", elementCount);
    return id;
}

const frame = (ctx, id) => ctx.handle(ctx.app.pages[id].editor);
const modified = (ctx, id, value) => ctx.waitFor(`pages[${JSON.stringify(id)}].modified`, (now) => now === value);

async function rejects(action) {
    try { await action(); } catch { return true; }
    return false;
}

async function close(ctx, ids) {
    for (const id of ids) await closeBoardPage(ctx, id);
}

export default [
    test("scene: a background change alone is saved", async (ctx) => {
        const cases = [["background", [rectangle("r1", 100)]], ["background-empty", []]];
        for (const [name, elements] of cases) {
            const file = await drawingFile(ctx, name, drawing(elements));
            let id;
            try {
                id = await openMounted(ctx, file, elements.length);
                const editor = frame(ctx, id);
                await editor.click('[data-testid="main-menu-trigger"]');
                await editor.click('[data-testid="color-top-pick-#fffce8"]');
                await modified(ctx, id, true);
                ctx.expect(await ctx.app.pages[id].save()).toBe(true);
                ctx.expect(JSON.parse(await readFile(file, "utf8")).appState.viewBackgroundColor).toBe("#fffce8");
            } finally {
                await close(ctx, [id]);
            }
        }
    }),

    test("scene: a damaged file is not overwritten", async (ctx) => {
        const file = await drawingFile(ctx, "damaged", DAMAGED);
        let id;
        try {
            id = await open(ctx, file);
            const editor = frame(ctx, id);
            await editor.waitFor({ selector: '[data-name="draw-error"]' });
            ctx.expect((await editor.innerText('[data-name="draw-error-reason"]')).length > 0).toBe(true);
            ctx.expect(typeof await ctx.app.pages[id].editor.app.contentError).toBe("string");
            ctx.expect(await ctx.app.pages[id].editor.app.editorIsMounted).toBe(false);
            ctx.expect(await rejects(() => ctx.app.pages[id].editor.app.elementCount)).toBe(true);

            await editor.pressKey("r");
            await editor.mouseDown({ x: 200, y: 200 });
            await editor.mouseMove({ x: 320, y: 280 });
            await editor.mouseUp({ x: 320, y: 280 });
            await editor.pressKey("Control+s");
            await settle(ctx, 2000);
            ctx.expect(await readFile(file, "utf8")).toBe(DAMAGED);
            ctx.expect(await ctx.app.pages[id].modified).toBe(false);

            await editor.click('[data-name="draw-error-open-text"]');
            await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.id`, (value) => value === "monaco");
        } finally {
            await close(ctx, [id]);
        }
    }),

    test("scene: a drawing whose shape would be lost is refused", async (ctx) => {
        // Excalidraw drops these two without a word, and the next stroke would write the file without them.
        const cases = [
            ["unknown-type", { ...rectangle("u1", 300), type: "hexagon" }, "hexagon"],
            ["no-size", { id: "n1", type: "rectangle", x: 10, y: 10 }, "no width or height"],
        ];
        for (const [name, element, reason] of cases) {
            const text = drawing([rectangle("r1", 100), element]);
            const file = await drawingFile(ctx, name, text);
            let id;
            try {
                id = await open(ctx, file);
                const shown = await ctx.waitFor(async (active) => {
                    try { return await active.app.pages[id].editor.app.contentError; } catch { return null; }
                }, (value) => typeof value === "string", { timeout: 15000 });
                ctx.expect(shown).toContain(reason);
                ctx.expect(await readFile(file, "utf8")).toBe(text);
            } finally {
                await close(ctx, [id]);
            }
        }
    }),

    test("scene: an open drawing becomes damaged and good again", async (ctx) => {
        const file = await drawingFile(ctx, "changing", drawing([rectangle("r1", 100)]));
        let id;
        try {
            id = await openMounted(ctx, file, 1);
            const editor = frame(ctx, id);
            await writeFile(file, DAMAGED);
            await editor.waitFor({ selector: '[data-name="draw-error"]' });
            ctx.expect(await rejects(() => ctx.app.pages[id].editor.app.addImage(PNG))).toBe(true);
            await settle(ctx, 2000);
            ctx.expect(await readFile(file, "utf8")).toBe(DAMAGED);

            await writeFile(file, drawing([rectangle("r2", 100), rectangle("r3", 300)]));
            await editor.waitFor({ selector: '[data-name="draw-error"]', state: "hidden" });
            await modelValue(ctx, id, "elementCount", 2);
            ctx.expect(await ctx.app.pages[id].modified).toBe(false);
        } finally {
            await close(ctx, [id]);
        }
    }),

    test("scene: minimal elements written by a script are drawn and not rewritten", async (ctx) => {
        const file = await drawingFile(ctx, "script", drawing([]));
        let id;
        try {
            id = await openMounted(ctx, file, 0);
            await ctx.set(`pages[${JSON.stringify(id)}].content`, MINIMAL);
            await modelValue(ctx, id, "elementCount", 2);
            await settle(ctx, 2000);
            ctx.expect(await ctx.callText(`pages[${JSON.stringify(id)}].content`)).toBe(MINIMAL);
            ctx.expect(await ctx.app.pages[id].editor.app.exportAsSvg()).toContain("Minimal label");
        } finally {
            // The script's text is unsaved: saving it leaves nothing to ask about.
            if (id) await ctx.app.pages[id].save();
            await close(ctx, [id]);
        }
    }),

    test("scene: opening minimal elements does not modify", async (ctx) => {
        const file = await drawingFile(ctx, "minimal", MINIMAL);
        let id;
        try {
            id = await openMounted(ctx, file, 2);
            await settle(ctx, 2000);
            ctx.expect(await ctx.app.pages[id].modified).toBe(false);
            ctx.expect(await readFile(file, "utf8")).toBe(MINIMAL);
        } finally {
            await close(ctx, [id]);
        }
    }),
];
