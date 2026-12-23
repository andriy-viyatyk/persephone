import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

const BUTTON_REF = /button "Key button" \[ref=(f\d+-e\d+)\]/;

const FIRST_PAINT = "new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); setTimeout(() => resolve(false), 3000); })";

async function captureError(operation) {
    try { await operation(); }
    catch (error) { return error; }
    return undefined;
}

async function withPage(ctx, run, file = "keys.html") {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", file));
    try {
        // Chromium drops input that comes before the first paint of a page.
        await page.editor.evaluate(FIRST_PAINT);
        await run(page.editor, page);
    } finally {
        for (const key of ["Control", "Shift"]) {
            try { await page.editor.keyUp(key); } catch { /* cleanup must not hide the test's own error */ }
        }
        await closeBrowserPage(ctx, page);
    }
}

/** Open the two-site fixture and return the ref of the button inside the iframe. */
async function frameButtonRef(ctx, page) {
    const snapshot = await ctx.waitFor(
        (active) => active.app.pages[page.id].editor.snapshot(),
        (text) => BUTTON_REF.test(text),
        { timeout: 10000 },
    );
    return BUTTON_REF.exec(snapshot)[1];
}

const readLog = (editor) => editor.evaluate("window.log");
const clearLog = (editor) => editor.evaluate("window.log.length = 0");
const readInput = (editor) => editor.evaluate("document.querySelector('#input').value");
const ofType = (log, type) => log.filter((entry) => entry.type === type);

async function waitLog(ctx, page, type, count = 1) {
    const log = await ctx.waitFor(
        (active) => active.app.pages[page.id].editor.evaluate("window.log"),
        (entries) => ofType(entries, type).length >= count,
        { timeout: 5000 },
    );
    return ofType(log, type);
}

export default [
    test("ctrl+a and ControlOrMeta+a select all", async (ctx) => {
        await withPage(ctx, async (editor) => {
            for (const chord of ["ctrl+a", "ControlOrMeta+a"]) {
                await editor.type("#input", "select me");
                await editor.pressKey(chord, { target: "#input" });
                const state = await editor.evaluate("(() => { const i = document.querySelector('#input'); return [i.value, i.selectionStart, i.selectionEnd]; })()");
                ctx.expect(state).toEqual(["select me", 0, 9]);
            }
        });
    }),

    test("an unknown key or modifier is an error and sends nothing", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.evaluate("document.querySelector('#input').focus()");
            await clearLog(editor);
            const cases = [
                [() => editor.pressKey("Retrun"), 'Unknown key "Retrun"'],
                [() => editor.pressKey("Foo+a"), 'Unknown modifier "Foo"'],
                [() => editor.pressKey("Control+"), 'No key after "+"'],
                [() => editor.keyDown("Control+a"), 'keyDown takes one key, not "Control+a"'],
            ];
            for (const [operation, text] of cases) {
                const error = await captureError(operation);
                ctx.expect(error?.message ?? "no error").toContain(text);
            }
            ctx.expect((await readLog(editor)).length).toBe(0);
            ctx.expect(await readInput(editor)).toBe("");
        });
    }),

    test("punctuation and characters outside the US layout are typed", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.evaluate("document.querySelector('#input').focus()");
            await clearLog(editor);
            for (const key of ["?", "Shift+1", "+", "é"]) await editor.pressKey(key);
            await ctx.expect.poll(() => readInput(editor)).toBe("?!+é");
            const bang = ofType(await readLog(editor), "keydown").find((entry) => entry.key === "!");
            ctx.expect([bang?.code, bang?.keyCode]).toEqual(["Digit1", 49]);
        });
    }),

    test("chords with the plus key are accepted", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.evaluate("document.querySelector('#input').focus()");
            await clearLog(editor);
            try {
                await editor.pressKey("Control+Alt++");
                const plus = ofType(await readLog(editor), "keydown").find((entry) => entry.key === "+");
                ctx.expect([plus?.ctrl, plus?.alt]).toEqual([true, true]);
                await clearLog(editor);
                await editor.pressKey("Control++");
                ctx.expect(ofType(await readLog(editor), "keydown").map((entry) => entry.key)).toContain("Control");
            } finally {
                await editor.pressKey("Control+0");
            }
        });
    }),

    test("key name aliases press the named key", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.evaluate("document.querySelector('#input').focus()");
            await clearLog(editor);
            for (const key of ["esc", "Left", "Del"]) await editor.pressKey(key);
            ctx.expect(ofType(await readLog(editor), "keydown").map((entry) => entry.key))
                .toEqual(["Escape", "ArrowLeft", "Delete"]);
        });
    }),

    test("a held Control applies to clicks until keyUp", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.keyDown("Control");
            await clearLog(editor);
            await editor.click("#box");
            await editor.click("#box");
            await ctx.expect.poll(async () => ofType(await readLog(editor), "click").map((entry) => entry.ctrl)).toEqual([true, true]);
            await editor.keyUp("Control");
            await clearLog(editor);
            await editor.click("#box");
            await ctx.expect.poll(async () => ofType(await readLog(editor), "click").map((entry) => entry.ctrl)).toEqual([false]);
        });
    }),

    test("a held Shift applies to wheel and hover", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            await editor.keyDown("Shift");
            await clearLog(editor);
            await editor.hover("#box");
            ctx.expect((await waitLog(ctx, page, "mousemove")).every((entry) => entry.shift)).toBe(true);
            await editor.wheel({ deltaX: 0, deltaY: 40 }, "#box");
            ctx.expect((await waitLog(ctx, page, "wheel"))[0].shift).toBe(true);
        });
    }),

    test("the focus click of type and pressKey carries no held modifier", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.keyDown("Control");
            await clearLog(editor);
            await editor.type("#input", "x");
            await editor.pressKey("z", { target: "#input" });
            const presses = ofType(await readLog(editor), "mousedown");
            ctx.expect(presses.map((entry) => entry.ctrl)).toEqual([false, false]);
        });
    }),

    test("a held modifier stays in its own tab", async (ctx) => {
        await withPage(ctx, async (first) => {
            await withPage(ctx, async (second) => {
                await first.keyDown("Control");
                await clearLog(second);
                await second.click("#box");
                ctx.expect(ofType(await readLog(second), "click").map((entry) => entry.ctrl)).toEqual([false]);
                await first.keyUp("Control");
            });
        });
    }),

    test("a held Control applies to a click in an iframe", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            const ref = await frameButtonRef(ctx, page);
            await editor.keyDown("Control");
            await clearLog(editor);
            await editor.click({ ref });
            ctx.expect((await waitLog(ctx, page, "click"))[0].ctrl).toBe(true);
            await editor.keyUp("Control");
        }, "keys-frame.html");
    }),

    test("keyUp releases a key that was pressed in another frame", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            const ref = await frameButtonRef(ctx, page);
            await editor.keyDown("Control", { target: { ref }, focus: "focus" });
            await editor.keyUp("Control");
            await clearLog(editor);
            await editor.click({ ref });
            ctx.expect((await waitLog(ctx, page, "click"))[0].ctrl).toBe(false);
            await clearLog(editor);
            await editor.pressKey("b", { target: { ref } });
            ctx.expect((await waitLog(ctx, page, "keydown"))[0].ctrl).toBe(false);
        }, "keys-frame.html");
    }),

    test("slow typing sends key events only for mapped characters", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await clearLog(editor);
            await editor.type("#input", "a!é+", { slowly: true });
            ctx.expect(await readInput(editor)).toBe("a!é+");
            ctx.expect(ofType(await readLog(editor), "keydown").map((entry) => entry.key)).toEqual(["a"]);
        });
    }),
];
