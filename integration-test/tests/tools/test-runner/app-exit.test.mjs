import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { KILL_OWN_APP, runProduct } from "./helpers.mjs";

const CRASH = /The app under test exited \((code \d+|signal \w+).*\) (during|before) /;

export default [
    test("a crash of the app fails the waiting call at once and names the exit", async (ctx) => {
        const run = await runProduct(ctx, "crash", {
            "a.test.mjs": `export default [
    test("kills the app", async (ctx) => {
        await ctx.call("pages.all");
        await ctx.expect.rejects(() => ctx.script(${JSON.stringify(KILL_OWN_APP)}));
    }),
    test("waits", async (ctx) => { await ctx.waitFor("pages.all", () => true, { retryErrors: true, timeout: 60000 }); }),
];
`,
            "b.test.mjs": 'export default test("passing", async () => {});\n',
        });
        ctx.expect(run.code).toBe(1);
        const results = JSON.parse(await readFile(path.join(run.folder, "test-results", "report.json"), "utf8")).results;
        const [first, second, third] = ["kills the app", "waits", "passing"].map((name) => results.find((item) => item.name === name));
        const logFile = path.join(run.folder, "test-results", "app-main.log");
        for (const result of [first, second]) {
            ctx.expect(result.error).toMatch(CRASH);
            ctx.expect(result.error.toLowerCase()).toContain(logFile.toLowerCase());
            ctx.expect(result.durationMs < 15000).toBe(true);
        }
        // The step is the call that was waiting, not an earlier call that had already returned.
        ctx.expect(first.error).toContain("during call script.execute");
        ctx.expect(second.error).toContain(first.error.split("\n").find((line) => CRASH.test(line)));
        ctx.expect(third.status).toBe("not-run");
        ctx.expect(run.events.find((event) => event.event === "run-end").errorSummary).toContain("exited");
    }, { requires: ["launch"] }),
];
