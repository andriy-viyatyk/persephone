// Help below a node that the main process refuses (the renderer's refused nodes: window-screen.test.mjs).
import { test } from "../../../lib/context.mjs";

async function reply(ctx, path, args) {
    const result = await ctx._getClient().rawCall(path, args, { maxLength: 100000 });
    return { text: result.content.map((block) => block.text ?? "").join("\n"), isError: Boolean(result.isError) };
}

export default [
    test("refused help: main scripts that are switched off", async (ctx) => {
        const scripting = await ctx.app.settings.get("main.scripting.enabled");
        try {
            await ctx.app.settings.set("main.scripting.enabled", false);
            for (const path of ["main.script.execute.$help", "main.script.execute.$describe"]) {
                const answer = await reply(ctx, path);
                ctx.expect({ path, error: answer.isError ? answer.text : "" }).toEqual({ path, error: "" });
                ctx.expect(answer.text).toContain("Refused now");
                ctx.expect(answer.text).toContain("execute(");
            }
            const refused = await reply(ctx, "main.script.execute", ["return 1;"]);
            ctx.expect(refused.isError && refused.text.includes("Allow main-process scripts")).toBe(true);
        } finally {
            await ctx.app.settings.set("main.scripting.enabled", scripting);
        }
    }),
];
