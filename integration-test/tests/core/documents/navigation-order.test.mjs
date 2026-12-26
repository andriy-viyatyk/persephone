import { test } from "../../../lib/context.mjs";
import { closeOwnedPages, content, member } from "./helpers.mjs";

// Overlapping navigations of one page. The slow load is a file whose reads are held in the renderer until the
// test releases or fails them.
const root = "us-2498";
const TEXT_A = "document a";
const TEXT_B = "document b";
const TEXT_SLOW = "slow document";

const lines = (id) => `[data-name="page-slot"][data-page-id="${id}"] .monaco-editor-host-root .view-lines`;

/** Keep every read of a file named `slow.txt` unfinished until `release` or `fail`. */
const holdSlowReads = (ctx) => ctx.script(`const files = require("fs").promises; const original = files.readFile;
    const held = [];
    files.readFile = function (...args) {
        if (!String(args[0]).endsWith("slow.txt")) return original.apply(this, args);
        return new Promise((resolve, reject) => held.push({ args, resolve, reject }));
    };
    const restore = () => { files.readFile = original; };
    window.__us2498 = {
        results: {},
        count: () => held.length,
        release: () => { restore(); held.splice(0).forEach(h => original.apply(files, h.args).then(h.resolve, h.reject)); },
        fail: () => { restore(); held.splice(0).forEach(h => h.reject(new Error("us2498 forced failure"))); },
    };
    return true;`);

const release = (ctx) => ctx.script("window.__us2498.release(); return true;");
const fail = (ctx) => ctx.script("window.__us2498.fail(); return true;");
const unhold = (ctx) => ctx.script("window.__us2498?.release(); delete window.__us2498; return true;");

/** Start a navigation without waiting for it; its answer is read with `result`. It may open a question. */
const navigate = (ctx, id, key, file) => ctx.call("script.execute", [`const results = window.__us2498.results;
    results[${JSON.stringify(key)}] = "pending";
    app.pages.navigatePageTo(${JSON.stringify(id)}, ${JSON.stringify(file)}).then(
        value => { results[${JSON.stringify(key)}] = value; },
        error => { results[${JSON.stringify(key)}] = String(error); });
    return true;`], { dialog: true });

const result = async (ctx, key) =>
    String(await ctx.script(`return String(window.__us2498.results[${JSON.stringify(key)}]);`));

const finished = (ctx, key) => ctx.waitFor((c) => result(c, key), (value) => value !== "pending",
    { message: `the "${key}" navigation ends` });

const waitForHeld = (ctx) => ctx.waitFor((c) => c.script("return window.__us2498.count();"),
    (count) => Number(count) > 0, { message: "the slow file is being read" });

const waitForContent = (ctx, id, expected) => ctx.waitFor((c) => content(c, id), (value) => value === expected,
    { message: `the page shows ${JSON.stringify(expected)}` });

const dialogTitle = (ctx) => ctx.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => "");

const waitForQuestion = (ctx) => ctx.waitFor((c) => dialogTitle(c), (title) => title.includes("Unsaved Changes"),
    { timeout: 5000, dialog: true, message: "the page asks about unsaved changes" });

const dontSave = (ctx) => ctx.call("dialogs[0].click", ["Don't Save"], { dialog: true });
const cancel = (ctx) => ctx.call("dialogs[0].cancel", [], { dialog: true });

/** Type at the end of the text, which now is `before`. */
async function typeAtEnd(ctx, id, value, before = TEXT_A) {
    const screen = ctx.app.window.screen;
    await screen.click(lines(id));
    await screen.pressKey("Control+End");
    for (const character of value) await screen.pressKey(character);
    await waitForContent(ctx, id, `${before}${value}`);
}

async function closeQuestions(ctx) {
    for (let index = 0; index < 3 && await dialogTitle(ctx); index++) await cancel(ctx).catch(() => undefined);
}

/** A page that shows `a.txt`, with `b.txt` and a held `slow.txt` beside it. */
function scenario(name, folder, body) {
    return test(`Navigation order: ${name}`, async (ctx) => {
        const files = {
            a: ctx.fixture(`${root}/${folder}/a.txt`),
            b: ctx.fixture(`${root}/${folder}/b.txt`),
            slow: ctx.fixture(`${root}/${folder}/slow.txt`),
        };
        let id;
        try {
            await ctx.app.fs.write(files.a, TEXT_A);
            await ctx.app.fs.write(files.b, TEXT_B);
            await ctx.app.fs.write(files.slow, TEXT_SLOW);
            id = (await ctx.app.pages.openFile(files.a)).id;
            await waitForContent(ctx, id, TEXT_A);
            await holdSlowReads(ctx);
            await body(ctx, { id, files });
        } finally {
            await closeQuestions(ctx);
            await unhold(ctx);
            await closeQuestions(ctx);
            await closeOwnedPages(ctx, [id]);
        }
    });
}

const alertsNaming = async (ctx, text) => (await ctx.app.ui.alerts.list())
    .filter((alert) => alert.message.includes(text)).length;

async function lastRequestWins(ctx, { id, files }, settle) {
    await navigate(ctx, id, "slow", files.slow);
    await waitForHeld(ctx);
    await navigate(ctx, id, "b", files.b);
    await waitForContent(ctx, id, TEXT_B);
    await settle(ctx);
    ctx.expect(await finished(ctx, "slow")).toBe("false");
    ctx.expect(await content(ctx, id)).toBe(TEXT_B);
}

export default [
    scenario("the last file asked for stays, and a dropped load that fails is silent", "failed",
        async (ctx, state) => {
            await lastRequestWins(ctx, state, fail);
            ctx.expect(await alertsNaming(ctx, "us2498 forced failure")).toBe(0);
            ctx.expect(await alertsNaming(ctx, "slow.txt")).toBe(0);
            await ctx.script(`await app.pages.findPage(${JSON.stringify(state.id)}).history.back(); return true;`);
            await waitForContent(ctx, state.id, TEXT_A);
        }),

    scenario("the last file asked for stays when the dropped load succeeds", "succeeded",
        (ctx, state) => lastRequestWins(ctx, state, release)),

    scenario("text typed while a file loads is asked about", "typed", async (ctx, { id, files }) => {
        await navigate(ctx, id, "slow", files.slow);
        await waitForHeld(ctx);
        await typeAtEnd(ctx, id, "-typed");
        await release(ctx);
        await waitForQuestion(ctx);
        await cancel(ctx);
        ctx.expect(await finished(ctx, "slow")).toBe("false");
        ctx.expect(await content(ctx, id)).toBe(`${TEXT_A}-typed`);
        ctx.expect(await ctx.app.pages[id].modified).toBe(true);
    }),

    scenario("Don't Save is asked once for overlapping navigations", "once", async (ctx, { id, files }) => {
        await typeAtEnd(ctx, id, "-typed");
        await navigate(ctx, id, "slow", files.slow);
        await waitForQuestion(ctx);
        await dontSave(ctx);
        await waitForHeld(ctx);
        await navigate(ctx, id, "b", files.b);
        const seen = await ctx.waitFor(async (c) => await dialogTitle(c)
            ? "question"
            : (await content(c, id)) === TEXT_B ? "b" : "", Boolean, { dialog: true });
        ctx.expect(seen).toBe("b");
        await release(ctx);
        ctx.expect(await finished(ctx, "slow")).toBe("false");
        ctx.expect(await content(ctx, id)).toBe(TEXT_B);
    }),

    scenario("an edit made after Don't Save is asked about again", "again", async (ctx, { id, files }) => {
        await typeAtEnd(ctx, id, "-one");
        await navigate(ctx, id, "slow", files.slow);
        await waitForQuestion(ctx);
        await dontSave(ctx);
        await waitForHeld(ctx);
        await typeAtEnd(ctx, id, "-two", `${TEXT_A}-one`);
        await release(ctx);
        await waitForQuestion(ctx);
        await cancel(ctx);
        ctx.expect(await finished(ctx, "slow")).toBe("false");
        ctx.expect(await content(ctx, id)).toBe(`${TEXT_A}-one-two`);
        ctx.expect(await ctx.app.pages[id].modified).toBe(true);
    }),

    scenario("a page closed while a file loads gets nothing", "closed", async (ctx, { id, files }) => {
        await navigate(ctx, id, "slow", files.slow);
        await waitForHeld(ctx);
        await ctx.app.pages.closePage(id);
        await ctx.waitFor((c) => c.app.pages.all, (pages) => !pages.some((page) => page.id === id));
        await release(ctx);
        ctx.expect(await finished(ctx, "slow")).toBe("false");
        ctx.expect((await ctx.app.pages.all).some((page) => page.id === id)).toBe(false);
    }),
];
