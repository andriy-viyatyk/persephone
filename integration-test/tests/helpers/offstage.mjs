// Shared steps of the tests of pages that an automation operation draws behind the visible one (US-2657).

/** Run JavaScript in the app; the code returns a JSON value of its last statement. */
export async function inApp(ctx, code) {
    const run = await ctx.app.script.execute(code);
    if (run.isError) throw new Error(run.text);
    return JSON.parse(run.text);
}

export async function errorOf(run) {
    try {
        await run();
    } catch (error) {
        return error;
    }
    return undefined;
}

/** Script source: the page slots, and a wait that keeps a page drawn for as long as a test needs. */
export const SLOTS = `
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const editorOf = (id) => app.pages.all.find((item) => item.id === id).editor;
const slot = (id) => document.querySelector('[data-name="page-slot"][data-page-id="' + id + '"]');
const rect = (id) => { const box = slot(id).getBoundingClientRect(); return [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)]; };
const state = (id) => ({ behind: slot(id).dataset.offstage !== undefined, display: slot(id).style.display,
    z: slot(id).style.zIndex, hidden: slot(id).getAttribute("aria-hidden") });
async function hold(id) {
    const editor = editorOf(id);
    const done = editor.waitForFunction("() => window.releaseTest === true", { timeout: 20000 });
    done.catch(() => {});
    for (let i = 0; i < 200 && slot(id).style.display === "none"; i++) await sleep(20);
    return { done, release: async () => { await editor.evaluate("window.releaseTest = true"); await done; } };
}
`;

/** Script source: take the window's own picture and snapshot while \`id\` is held; magenta marks the held page. */
export const windowWhileHeld = (id) => `${SLOTS}
const held = await hold(${JSON.stringify(id)});
const behind = state(${JSON.stringify(id)}).behind;
const snapshot = await app.window.screen.snapshot();
const shot = await app.window.screen.screenshot();
await held.release();
const bytes = Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0));
const bitmap = await createImageBitmap(new Blob([bytes], { type: shot.mimeType }));
const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
context.drawImage(bitmap, 0, 0);
const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
let magenta = 0;
for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 240 && pixels[i + 1] < 20 && pixels[i + 2] > 240) magenta++;
JSON.stringify({ behind, magenta, secret: /secret/i.test(snapshot) });`;

const inSlot = (pageId) => `document.querySelector('[data-name="page-slot"][data-page-id="${pageId}"]')`;

/** A text page with the keyboard focus in its editor, as a user who types there. */
export async function openFocusedTextPage(ctx, language = "plaintext") {
    const id = await inApp(ctx, `const created = app.pages.addEditorPage("monaco", ${JSON.stringify(language)}, "typing", ""); JSON.stringify(created.id);`);
    await ctx.waitFor(() => inApp(ctx, `
        const input = ${inSlot(id)}?.querySelector(".native-edit-context, textarea");
        input?.focus();
        JSON.stringify(!!input && document.activeElement === input);`), Boolean, { timeout: 10000 });
    return {
        id,
        hasFocus: () => inApp(ctx, `JSON.stringify(${inSlot(id)}.contains(document.activeElement));`),
        content: () => inApp(ctx, `JSON.stringify(app.pages.findPage(${JSON.stringify(id)}).content);`),
        // A page that a key leaked into would ask about saving: it is left to the runner, which closes its window.
        close: () => inApp(ctx, `const text = app.pages.findPage(${JSON.stringify(id)}); if (!text.content) await app.pages.closePage(text.id); JSON.stringify(true);`),
    };
}
