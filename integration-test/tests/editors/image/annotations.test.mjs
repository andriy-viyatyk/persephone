import { test } from "../../../lib/context.mjs";
import { closePage, makePng, openImagePage } from "../helpers.mjs";
import { pressLayoutKey, UKRAINIAN } from "../../helpers/layout-keys.mjs";

const IMAGE = '[data-type="image-view"]';
// Focus the image without clicking it: a click while Ctrl is held would draw a dot.
const KEY_ON_IMAGE = { target: IMAGE, focus: "focus" };

async function annotationState(ctx, pageId) {
    return ctx.app.pages[pageId].editor.annotationState;
}

async function drawAtCenter(ctx, pageId) {
    const bounds = JSON.parse(await ctx.app.window.screen.evaluate(`() => {
        const rect = document.querySelector('[data-page-id="${pageId}"] [data-type="image-annotation-overlay"]').getBoundingClientRect();
        return JSON.stringify({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    }`));
    await ctx.app.window.screen.dragTo({
        from: { x: bounds.left + bounds.width * 0.25, y: bounds.top + bounds.height * 0.4 },
        to: { x: bounds.left + bounds.width * 0.75, y: bounds.top + bounds.height * 0.6 },
    });
}

async function closeAnnotatedPage(ctx, pageId) {
    if (!pageId) return;
    try {
        // Marks make closing ask "Discard image annotations?"; clear them so the shared close helper never sees it.
        try { await ctx.app.pages[pageId].editor.clearAnnotations(); } catch { /* not an image page, or already closed */ }
        await closePage(ctx, pageId);
    } catch { /* cleanup should not mask the test failure */ }
}

export default [
    test("Image annotation mode leaves default drag as pan and hides the panel", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/pan", "plain.png", makePng(32, 24));
            const visible = await ctx.app.window.screen.evaluate(`() => !document.querySelector('[data-page-id="${page.id}"] [data-name="image-annotation-panel"]').hidden`);
            ctx.expect(visible).toBe(false);
            await ctx.app.window.screen.dragTo({ from: { x: 520, y: 420 }, to: { x: 560, y: 450 } });
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(0);
            // While drawing, a right-button drag still pans, draws nothing and opens no context menu.
            await ctx.app.pages[page.id].editor.setAnnotationPinned(true);
            const imageLeft = () => ctx.app.window.screen.evaluate(`() => document.querySelector('[data-page-id="${page.id}"] [data-type="image-view"] img').getBoundingClientRect().left`);
            const before = await imageLeft();
            const center = JSON.parse(await ctx.app.window.screen.evaluate(`() => { const r = document.querySelector('[data-page-id="${page.id}"] [data-type="image-view"]').getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); }`));
            await ctx.app.window.screen.mouseDown(center, { button: "right" });
            await ctx.app.window.screen.mouseMove({ x: center.x + 60, y: center.y + 30 }, { steps: 4 });
            await ctx.app.window.screen.mouseUp({ x: center.x + 60, y: center.y + 30 }, { button: "right" });
            ctx.expect(Math.round((await imageLeft()) - before)).toBe(60);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(0);
            ctx.expect(await ctx.app.window.screen.count('[data-type="menu"], [role="menu"]')).toBe(0);
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("Primary modifier reveals annotation controls and pin keeps them visible", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/panel", "plain.png", makePng(32, 24));
            await ctx.app.window.screen.keyDown("Control", KEY_ON_IMAGE);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => !document.querySelector('[data-page-id="${page.id}"] [data-name="image-annotation-panel"]').hidden`)).toBe(true);
            await ctx.app.window.screen.keyUp("Control", KEY_ON_IMAGE);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-page-id="${page.id}"] [data-name="image-annotation-panel"]').hidden`)).toBe(true);
            // Clicking a tool while the modifier is held must leave focus on the image, so the next press works.
            await ctx.app.window.screen.keyDown("Control", KEY_ON_IMAGE);
            await ctx.app.window.screen.click(`[data-page-id="${page.id}"] [data-name="annotation-tool-arrow"]`);
            await ctx.app.window.screen.keyUp("Control");
            await ctx.app.window.screen.keyDown("Control");
            const afterToolClick = await annotationState(ctx, page.id);
            await ctx.app.window.screen.keyUp("Control");
            ctx.expect([afterToolClick.mode, afterToolClick.tool]).toEqual(["drawing", "arrow"]);
            await ctx.app.pages[page.id].editor.setAnnotationPinned(true);
            await ctx.app.window.screen.keyDown("Control", KEY_ON_IMAGE);
            await ctx.app.window.screen.keyUp("Control", KEY_ON_IMAGE);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => !document.querySelector('[data-page-id="${page.id}"] [data-name="image-annotation-panel"]').hidden`)).toBe(true);
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("All annotation tools commit one mark per pointer gesture", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/tools", "tools.png", makePng(64, 48));
            const editor = ctx.app.pages[page.id].editor;
            await editor.setAnnotationPinned(true);
            for (const tool of ["pencil", "line", "arrow", "rectangle", "highlighter"]) {
                await editor.setAnnotationTool(tool);
                await drawAtCenter(ctx, page.id);
            }
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(5);
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("Undo button, primary+Z, and Clear return annotations to clean state", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/undo", "undo.png", makePng(64, 48));
            const editor = ctx.app.pages[page.id].editor;
            await editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            await ctx.app.window.screen.click(`[data-page-id="${page.id}"] [data-name="annotation-undo"]`);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(0);
            await drawAtCenter(ctx, page.id);
            await ctx.app.window.screen.keyDown("Control", KEY_ON_IMAGE);
            await ctx.app.window.screen.pressKey("z", KEY_ON_IMAGE);
            await ctx.app.window.screen.keyUp("Control", KEY_ON_IMAGE);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(0);
            await drawAtCenter(ctx, page.id);
            await ctx.app.window.screen.click(`[data-page-id="${page.id}"] [data-name="annotation-clear"]`);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(0);
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("Marked image asks before discard and Cancel keeps annotations", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/release", "marked.png", makePng(64, 48));
            const editor = ctx.app.pages[page.id].editor;
            await editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
            const close = ctx.call("pages.closePage", [page.id], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.callText("dialogs[0].message", undefined, { dialog: true }).catch(() => ""), (message) => message.includes("Discard image annotations"));
            await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            await close;
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(1);
            await editor.clearAnnotations();
            await editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            const confirmedClose = ctx.call("pages.closePage", [page.id], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.callText("dialogs[0].message", undefined, { dialog: true }).catch(() => ""), (message) => message.includes("Discard image annotations"));
            await ctx.call("dialogs[0].click", ["Yes"], { dialog: true });
            await confirmedClose;
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (items) => !items.some((item) => item.id === page.id));
            page = undefined;
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("Read exports native-size pixels with annotations and leaves other image pixels intact", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/export", "pixels.png", makePng(32, 24));
            const editor = ctx.app.pages[page.id].editor;
            await editor.setAnnotationPinned(true);
            // Tool, ink and width are remembered across images, so set all three.
            await editor.setAnnotationTool("pencil");
            await editor.setAnnotationColor("black");
            await editor.setAnnotationWidth(8);
            await drawAtCenter(ctx, page.id);
            const pixels = JSON.parse(await ctx.script(`
                const image = await page.editor.read();
                const blob = new Blob([Buffer.from(image.data, "base64")], { type: image.mimeType });
                const url = URL.createObjectURL(blob);
                try {
                    const element = new Image();
                    await new Promise((resolve, reject) => { element.onload = resolve; element.onerror = reject; element.src = url; });
                    const canvas = document.createElement("canvas"); canvas.width = element.naturalWidth; canvas.height = element.naturalHeight;
                    const context = canvas.getContext("2d"); context.drawImage(element, 0, 0);
                    return JSON.stringify({ width: image.width, height: image.height, annotated: Array.from(context.getImageData(16, 12, 1, 1).data), untouched: Array.from(context.getImageData(1, 1, 1, 1).data) });
                } finally { URL.revokeObjectURL(url); }
            `));
            ctx.expect([pixels.width, pixels.height]).toEqual([32, 24]);
            ctx.expect(pixels.annotated[0] < pixels.untouched[0]).toBe(true);
            ctx.expect(pixels.untouched.slice(0, 3)).toEqual([220, 40, 70]);
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("A mark drawn past the image edge grows the exported picture with white paper", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/outside", "outside.png", makePng(32, 24));
            const editor = ctx.app.pages[page.id].editor;
            await editor.setAnnotationPinned(true);
            await editor.setAnnotationTool("line");
            await editor.setAnnotationColor("black");
            await editor.setAnnotationWidth(2);
            const bounds = JSON.parse(await ctx.app.window.screen.evaluate(`() => {
                const rect = document.querySelector('[data-page-id="${page.id}"] [data-type="image-annotation-overlay"]').getBoundingClientRect();
                return JSON.stringify({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
            }`));
            // From the image center to a point on the empty viewer right of the image.
            const centerY = bounds.top + bounds.height / 2;
            await ctx.app.window.screen.dragTo({
                from: { x: bounds.left + bounds.width / 2, y: centerY },
                to: { x: bounds.left + bounds.width + 60, y: centerY },
            });
            await ctx.waitFor(() => annotationState(ctx, page.id), (state) => state.markCount === 1);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => {
                const paper = document.querySelector('[data-page-id="${page.id}"] [data-part="canvas-extension"]');
                return paper && !paper.hidden ? "shown" : "hidden";
            }`)).toBe("shown");
            const pixels = JSON.parse(await ctx.script(`
                const image = await page.editor.read();
                const blob = new Blob([Buffer.from(image.data, "base64")], { type: image.mimeType });
                const url = URL.createObjectURL(blob);
                try {
                    const element = new Image();
                    await new Promise((resolve, reject) => { element.onload = resolve; element.onerror = reject; element.src = url; });
                    const canvas = document.createElement("canvas"); canvas.width = element.naturalWidth; canvas.height = element.naturalHeight;
                    const context = canvas.getContext("2d"); context.drawImage(element, 0, 0);
                    return JSON.stringify({ width: element.naturalWidth, height: element.naturalHeight, added: Array.from(context.getImageData(element.naturalWidth - 1, 0, 1, 1).data), image: Array.from(context.getImageData(1, 1, 1, 1).data) });
                } finally { URL.revokeObjectURL(url); }
            `));
            // Wider on the right only; the image keeps its place and the added area is white.
            ctx.expect(pixels.width > 32).toBe(true);
            ctx.expect(pixels.height).toBe(24);
            ctx.expect(pixels.image.slice(0, 3)).toEqual([220, 40, 70]);
            ctx.expect(pixels.added).toEqual([255, 255, 255, 255]);
            // Undo shrinks the picture back to the image.
            await editor.undoAnnotation();
            ctx.expect(await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-page-id="${page.id}"] [data-part="canvas-extension"]').hidden ? "hidden" : "shown"`)).toBe("hidden");
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("Ctrl+wheel zooms the image without changing application zoom", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/wheel", "wheel.png", makePng(64, 48));
            const before = await ctx.app.window.screen.evaluate("() => window.devicePixelRatio");
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: -120 }, IMAGE, { modifiers: ["Control"] });
            ctx.expect(await ctx.waitFor((activeContext) => ctx.app.window.screen.evaluate(`() => document.querySelector('[data-page-id="${page.id}"] [data-type="image-view"] [data-part="zoom-indicator"]').textContent`), (value) => value !== "100%")).not.toBe("100%");
            ctx.expect(await ctx.app.window.screen.evaluate("() => window.devicePixelRatio")).toBe(before);
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("Annotations and modified state survive application restart", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/restart", "restart.png", makePng(64, 48));
            await page.node.editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            const filePath = page.filePath;
            await ctx.restartApp();
            const isRestored = (item) => item.filePath === filePath && item.editor === "image-view";
            const restored = (await ctx.waitFor(async (activeContext) => await activeContext.app.pages.all, (items) => items.some(isRestored))).find(isRestored);
            page = { id: restored.id, node: ctx.handle(ctx.app.pages[restored.id]) };
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(1);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }, { requires: ["launch"] }),

    test("Duplicating a marked image preserves its annotation cache under the new editor id", async (ctx) => {
        // A file-backed image: the duplicate gets a fresh editor id, so its marks come only from the copied cache.
        // (Duplicating a cache-only Snip/Pasted image is checked manually: the runner cannot paste a bitmap.)
        let page;
        let duplicateId;
        try {
            page = await openImagePage(ctx, "us-2435/annotations/duplicate", "duplicate.png", makePng(64, 48));
            await page.node.editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            // The right-click opens the tab menu; { dialog: true } lets the call return while it is open.
            await ctx.call("window.screen.click", [`[data-page-id="${page.id}"]`, { button: "right", nth: 0 }], { dialog: true });
            await ctx.call("menus[0].click", ["page-tab-duplicate"], { dialog: true });
            const isDuplicate = (item) => item.id !== page.id && item.title === "duplicate.png" && item.editor === "image-view";
            const duplicate = (await ctx.waitFor(async (activeContext) => await activeContext.app.pages.all, (items) => items.some(isDuplicate))).find(isDuplicate);
            duplicateId = duplicate.id;
            ctx.expect((await annotationState(ctx, duplicateId)).markCount).toBe(1);
            ctx.expect(await ctx.app.pages[duplicateId].modified).toBe(true);
        } finally {
            await closeAnnotatedPage(ctx, duplicateId);
            await closeAnnotatedPage(ctx, page?.id);
        }
    }),

    test("Moving a marked image to a new window carries its annotations", async (ctx) => {
        // The source saves the page before main asks the new window to restore it (US-2436), so the mark drawn
        // just before the move must arrive. (Moving a window's last page, which closes that window, is checked by hand:
        // the runner stops on a popup menu outside the test window.)
        let anchor;
        let page;
        let windowIndex;
        const inWindow = (index, member) => `windows[${index}].pages[${JSON.stringify(page.id)}].${member}`;
        // Window indexes are not positions: probe a few past the count for the open window that holds the page.
        const windowWithPage = async (active, exceptIndex) => {
            const count = await active.call("windows.count");
            for (let index = 0; index < count + 4; index++) {
                if (index === exceptIndex) continue;
                try {
                    if (await active.call(`windows[${index}].status`) !== "open") continue;
                    if (await active.call(inWindow(index, "editor.id")) === "image-view") return index;
                } catch { /* no such window, or the page is not there */ }
            }
            return null;
        };
        try {
            // A second page keeps the test window open after the marked page leaves it.
            anchor = await openImagePage(ctx, "us-2436/move", "anchor.png", makePng(16, 16));
            page = await openImagePage(ctx, "us-2436/move", "moved.png", makePng(64, 48));
            await page.node.editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            const sourceIndex = await windowWithPage(ctx);
            await ctx.call("window.screen.click", [`[data-name="page-tab"][data-page-id="${page.id}"]`, { button: "right" }], { dialog: true });
            await ctx.call("menus[0].click", ["page-tab-open-in-new-window"], { dialog: true });
            windowIndex = await ctx.waitFor((active) => windowWithPage(active, sourceIndex), (index) => index !== null, { timeout: 15000 });
            ctx.expect((await ctx.call(inWindow(windowIndex, "editor.annotationState"))).markCount).toBe(1);
            ctx.expect(await ctx.call(inWindow(windowIndex, "modified"))).toBe(true);
            ctx.expect((await ctx.app.pages.all).some((item) => item.id === page.id)).toBe(false);
        } finally {
            if (windowIndex !== undefined) {
                // Without marks the moved page is unmodified, so closing the window forgets it.
                try { await ctx.call(inWindow(windowIndex, "editor.clearAnnotations"), []); } catch { /* the move did not arrive */ }
                try { await ctx.call(`windows[${windowIndex}].window.close`, []); } catch { /* window may already be closed */ }
            }
            await closeAnnotatedPage(ctx, page?.id);
            await closeAnnotatedPage(ctx, anchor?.id);
        }
    }),

    test("Keyboard layout: Ctrl+Z undoes an image mark on a Ukrainian layout", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2533/undo-uk", "undo.png", makePng(64, 48));
            await ctx.app.pages[page.id].editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(1);
            await pressLayoutKey(ctx, `[data-page-id="${page.id}"] [data-type="image-view"]`, "KeyZ", UKRAINIAN.KeyZ);
            await ctx.waitFor((activeContext) => annotationState(activeContext, page.id), (state) => state.markCount === 0,
                { timeout: 3000, message: "Ctrl+Z removes the mark" });
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),

    test("Keyboard layout: Ctrl+Z, not Ctrl+Y, undoes an image mark on a German layout", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2533/undo-de", "undo.png", makePng(64, 48));
            await ctx.app.pages[page.id].editor.setAnnotationPinned(true);
            await drawAtCenter(ctx, page.id);
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(1);
            // The first mark goes away only with the key labelled Z: Ctrl+Y sits where the US layout has Z.
            await pressLayoutKey(ctx, `[data-page-id="${page.id}"] [data-type="image-view"]`, "KeyZ", "y");
            ctx.expect((await annotationState(ctx, page.id)).markCount).toBe(1);
            await pressLayoutKey(ctx, `[data-page-id="${page.id}"] [data-type="image-view"]`, "KeyY", "z");
            await ctx.waitFor((activeContext) => annotationState(activeContext, page.id), (state) => state.markCount === 0,
                { timeout: 3000, message: "Ctrl+Z removes the mark" });
        } finally { await closeAnnotatedPage(ctx, page?.id); }
    }),
];
