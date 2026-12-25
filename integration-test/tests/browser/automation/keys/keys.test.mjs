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

const KEY_INPUT_REF = /textbox "Key input" \[ref=(f\d+-e\d+)\]/;

/** Text in the cross-site iframe's input, run the steps, then type "z": "z" alone shows that Control+a selected all. */
async function selectAllInFrame(ctx, editor, page, steps) {
    await frameButtonRef(ctx, page);
    const ref = KEY_INPUT_REF.exec(await editor.snapshot())[1];
    await editor.type({ ref }, "select me");
    await clearLog(editor);
    await editor.evaluate("window.topKeys.length = 0");
    await steps({ ref });
    await editor.pressKey("z");
    const log = await ctx.waitFor(
        (active) => active.app.pages[page.id].editor.evaluate("window.log"),
        (entries) => ofType(entries, "input").length >= 1,
        { timeout: 5000 },
    );
    ctx.expect({ value: ofType(log, "input").at(-1).value, topKeys: await editor.evaluate("window.topKeys") })
        .toEqual({ value: "z", topKeys: [] });
}

/** Click the input inside the same-site iframe: snapshots and locators do not see it. */
async function clickSameSiteInput(editor) {
    await editor.clickAt(await editor.evaluate("(() => { const f = document.querySelector('#child'); const r = f.getBoundingClientRect(); const i = f.contentDocument.querySelector('#input').getBoundingClientRect(); return { x: r.left + f.clientLeft + i.left + i.width / 2, y: r.top + f.clientTop + i.top + i.height / 2 }; })()"));
}

export default [
    test("frame chord: target in a cross-site iframe, focus click", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            await selectAllInFrame(ctx, editor, page, (target) => editor.pressKey("Control+a", { target }));
        }, "keys-frame.html");
    }),

    test("frame chord: target in a cross-site iframe, focus without click", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            await selectAllInFrame(ctx, editor, page, (target) => editor.pressKey("Control+a", { target, focus: "focus" }));
        }, "keys-frame.html");
    }),

    test("frame chord: no target while the focus is in a cross-site iframe", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            await selectAllInFrame(ctx, editor, page, () => editor.pressKey("Control+a"));
        }, "keys-frame.html");
    }),

    test("frame chord: a modifier held with keyDown across a press in the frame", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            await selectAllInFrame(ctx, editor, page, async (target) => {
                await editor.keyDown("Control", { target, focus: "focus" });
                await editor.pressKey("a", { target, focus: "focus" });
                await editor.keyUp("Control");
            });
        }, "keys-frame.html");
    }),

    test("frame chord: F5 reloads the page while the focus is in a cross-site iframe", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            const ref = await frameButtonRef(ctx, page);
            await editor.click({ ref });
            await editor.evaluate("window.reloadMarker = 'before reload'");
            const navigation = editor.waitForNavigation();
            await editor.pressKey("F5", { target: { ref } });
            await navigation;
            ctx.expect(await editor.evaluate("window.reloadMarker ?? null")).toBe(null);
        }, "keys-frame.html");
    }),

    test("frame chord: same-site iframe, no target", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            await clickSameSiteInput(editor);
            for (const key of ["q", "Control+a", "z"]) await editor.pressKey(key);
            await ctx.expect.poll(() => editor.evaluate("document.querySelector('#child').contentDocument.querySelector('#input').value")).toBe("z");
            ctx.expect(await editor.evaluate("window.topKeys")).toEqual([]);
        }, "keys-same.html");
    }),

    test("synthetic key with a target reaches that element, in the page and in a cross-site iframe", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            await editor.pressKey("q", { target: "#input", synthetic: true });
            ctx.expect(ofType(await readLog(editor), "keydown").map((entry) => entry.target)).toEqual(["input"]);
        });
        await withPage(ctx, async (editor, page) => {
            await frameButtonRef(ctx, page);
            const ref = KEY_INPUT_REF.exec(await editor.snapshot())[1];
            await editor.evaluate("window.topKeys.length = 0");
            await editor.pressKey("q", { target: { ref }, synthetic: true });
            const downs = await waitLog(ctx, page, "keydown");
            ctx.expect({ target: downs[0].target, topKeys: await editor.evaluate("window.topKeys") })
                .toEqual({ target: "input", topKeys: [] });
        }, "keys-frame.html");
    }),

    test("synthetic key without a target goes into a same-site iframe that has the focus", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await clickSameSiteInput(editor);
            await editor.evaluate("window.topKeys.length = 0");
            await editor.pressKey("q", { synthetic: true });
            const log = await editor.evaluate("document.querySelector('#child').contentWindow.log");
            ctx.expect({ targets: ofType(log, "keydown").map((entry) => entry.target), topKeys: await editor.evaluate("window.topKeys") })
                .toEqual({ targets: ["input"], topKeys: [] });
        }, "keys-same.html");
    }),

    test("synthetic keyDown and keyUp send their own events only", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.evaluate("document.querySelector('#input').focus()");
            await clearLog(editor);
            await editor.keyDown("q", { synthetic: true });
            await editor.keyUp("q", { synthetic: true });
            ctx.expect((await readLog(editor)).map((entry) => entry.type)).toEqual(["keydown", "keypress", "keyup"]);
        });
    }),

    test("keyUp of a modifier reports it as released, on both routes", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.evaluate("document.querySelector('#input').focus()");
            await clearLog(editor);
            for (const key of ["Control", "Shift"]) {
                await editor.keyDown(key);
                await editor.keyUp(key);
            }
            await editor.pressKey("Control+Shift+a");
            const ups = ofType(await readLog(editor), "keyup").map((entry) => [entry.key.toLowerCase(), entry.ctrl, entry.shift]);
            ctx.expect(ups).toEqual([
                ["control", false, false], ["shift", false, false],
                ["a", true, true], ["shift", true, false], ["control", false, false],
            ]);
        });
    }),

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
