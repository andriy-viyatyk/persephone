/**
 * Main-process scripts are on by default only in dev builds. A production build needs the setting; it stays on
 * in the test profile, which the runner resets for every module.
 */
async function enableMainScripts(ctx) {
    if (!(await ctx.app.settings.get("main.scripting.enabled"))) await ctx.app.settings.set("main.scripting.enabled", true);
}

/** Run a script in the main process of the owned app and return its result. */
export async function inMain(ctx, code) {
    await enableMainScripts(ctx);
    const outcome = await ctx.app.main.script.execute(code);
    ctx.expect({ isError: outcome.isError, error: outcome.isError ? outcome.result : undefined })
        .toEqual({ isError: false, error: undefined });
    return outcome.result;
}

/** Run main-process code and return its result; a script error fails the test. */
export async function mainScript(ctx, code) {
    await enableMainScripts(ctx);
    const result = await ctx.app.main.script.execute(code);
    ctx.expect(result.isError ? result.text : "").toBe("");
    return result.result;
}
