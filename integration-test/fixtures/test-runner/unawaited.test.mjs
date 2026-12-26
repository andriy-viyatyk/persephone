// Run by tools/test-runner/assertions.test.mjs through a nested product runner; not part of the suite itself.
let strayAfterEach = false;

export async function afterEach(ctx) {
    if (!strayAfterEach) return;
    strayAfterEach = false;
    ctx.call("pages.all");
}

export async function afterAll(ctx) {
    ctx.call("pages.all");
}

export default [
    test("stray call", async (ctx) => {
        ctx.call("pages.all");
    }),
    test("stray stand-in method", async (ctx) => {
        ctx.app.pages.addEditorPage("monaco", "plaintext", "stray");
    }),
    test("stray poll", async (ctx) => {
        ctx.expect.poll(() => 1, { timeout: 500 }).toBe(2);
    }),
    test("stray rejects", async (ctx) => {
        ctx.expect.rejects(() => { throw new Error("made-up"); });
    }),
    test("stray waitFor", async (ctx) => {
        ctx.waitFor(() => 1, () => false, { timeout: 500 });
    }),
    test("stray rejected call", async (ctx) => {
        ctx.call("no.such.member");
        await ctx.call("pages.all");
    }),
    test("stray in afterEach", async () => {
        strayAfterEach = true;
    }),
    test("own error wins", async (ctx) => {
        ctx.call("pages.all");
        throw new Error("own error");
    }),
    test("started now, awaited later", async (ctx) => {
        const later = ctx.call("pages.all");
        await ctx.call("pages.all");
        await later;
    }),
    test("Promise.all", async (ctx) => {
        await Promise.all([ctx.call("pages.all"), ctx.app.pages.all, ctx.app.pages.addEditorPage("monaco", "plaintext", "kept")]);
    }),
    test("returned call", (ctx) => ctx.call("pages.all")),
    test("returned from try/finally", async (ctx) => {
        const read = async () => {
            try { return ctx.call("pages.all"); }
            finally { await ctx.call("pages.all"); }
        };
        await read();
    }),
    test("for await", async (ctx) => {
        for await (const pages of [ctx.call("pages.all"), ctx.call("pages.all")]) ctx.expect(pages).toBeDefined();
    }),
    test("next test is clean", async (ctx) => {
        ctx.expect(await ctx.call("pages.all")).toBeDefined();
    }),
];
