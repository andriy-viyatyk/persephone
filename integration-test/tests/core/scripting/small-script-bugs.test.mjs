import { test } from "../../../lib/context.mjs";
import { closePage } from "../../editors/helpers.mjs";

const REGISTER = `
exports.register = function () {
    globalThis.__us2487.registered += 1;
    app.events.browser.onBookmark.subscribe((event) => {
        if (event.title === "us2487-ping") globalThis.__us2487.hits += 1;
    });
};
`;

// Two clicks in one tick: the second load starts before the first has finished. It may register once or twice.
const RELOAD_TWICE = `() => {
    const button = document.querySelector('[data-name="autoload-reload"]');
    button.click();
    button.click();
}`;

export default [
    test("two quick autoload reloads leave one set of subscriptions", async (ctx) => {
        const library = ctx.fixture("us-2487/library");
        const previous = await ctx.app.settings.get("script-library.path");
        try {
            await ctx.app.fs.mkdir(ctx.fixture("us-2487/library/autoload"));
            await ctx.app.fs.write(ctx.fixture("us-2487/library/autoload/register.js"), REGISTER);
            await ctx.script('globalThis.__us2487 = { registered: 0, hits: 0 }; return "ok";');
            await ctx.app.settings.set("script-library.path", library);
            await ctx.app.window.screen.evaluate(RELOAD_TWICE);
            await ctx.waitFor(
                (active) => active.script("return String(globalThis.__us2487.registered);"),
                (registered) => Number(registered) >= 1,
            );
            // The pause lets a second registration land, so the unfixed code cannot pass by being slow.
            const hits = await ctx.script(
                'await new Promise((resolve) => setTimeout(resolve, 1000)); '
                + 'await app.events.browser.onBookmark.sendAsync({ title: "us2487-ping" }); return String(globalThis.__us2487.hits);');
            ctx.expect(hits).toBe("1"); // unfixed: "2", the first context is never disposed
        } finally {
            await ctx.app.settings.set("script-library.path", previous ?? "");
            // With the old path back, a reload releases the test's subscription.
            await ctx.app.window.screen.evaluate("() => document.querySelector('[data-name=\"autoload-reload\"]')?.click()");
        }
    }),

    test("the result of a script that navigated its page opens beside that page", async (ctx) => {
        const folder = "us-2487/navigate";
        const script = ctx.fixture(`${folder}/navigate.js`);
        const other = ctx.fixture(`${folder}/other.txt`);
        let pageId;
        let groupedId;
        try {
            await ctx.app.fs.mkdir(ctx.fixture(folder));
            await ctx.app.fs.write(other, "other\n");
            await ctx.app.fs.write(script,
                `await app.pages.navigatePageTo(page.id, ${JSON.stringify(other)});\nreturn "us2487-result";\n`);
            pageId = (await ctx.app.pages.openFile(script)).id;
            ctx.expect(await ctx.app.pages[pageId].runScript()).toBe("us2487-result");
            groupedId = (await ctx.app.pages[pageId].grouped).id;
            // unfixed: the result is in a loose tab, and `grouped` here is a new empty page
            ctx.expect(await ctx.app.pages[groupedId].content).toBe("us2487-result");
        } finally {
            for (const id of [groupedId, pageId]) if (id) await closePage(ctx, id);
        }
    }),

    test("app.runAsync rejects when its worker calls process.exit", async (ctx) => {
        const outcome = await ctx.script(`
            const run = app.runAsync(async () => { process.exit(3); }, null)
                .then(() => "resolved", (error) => error.message);
            const limit = new Promise((resolve) => setTimeout(() => resolve("never settled"), 8000));
            return await Promise.race([run, limit]);
        `);
        ctx.expect(outcome).toContain("exited"); // unfixed: "never settled"
    }),
];
