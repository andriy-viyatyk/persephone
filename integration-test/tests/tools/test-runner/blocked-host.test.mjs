import { test } from "../../../lib/context.mjs";

const APP_KEEP_ALIVE_MS = 5000;

export default test("a test that blocked its process for longer than the app keeps a connection can still call the app", async (ctx) => {
    await ctx.app.pages.all;
    const end = Date.now() + APP_KEEP_ALIVE_MS + 1500;
    while (Date.now() < end); // Like a long `execFileSync`.
    ctx.expect(await ctx.app.pages.all).toBeDefined();
});
