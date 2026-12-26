import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { collectModuleReport } from "../../../lib/aggregate-report.mjs";
import { runProduct } from "./helpers.mjs";

const PASSING = "armed clipboard passes";
const FAILING = "armed clipboard keeps-this-name fails";

// Only the page clipboard is armed and written; the system clipboard is not touched.
const clipboardFile = (url) => `
const open = async (ctx) => {
    const editor = await ctx.openBrowser(${JSON.stringify(url)});
    await editor.clipboard.arm();
    await editor.clipboard.writeText("a");
    return editor;
};

export default [
    test(${JSON.stringify(PASSING)}, async (ctx) => { await open(ctx); }),
    test(${JSON.stringify(FAILING)}, async (ctx) => {
        const editor = await open(ctx);
        await editor.clipboard.writeText("keeps-this-name");
        throw new Error("banana leaked keeps-this-name");
    }),
];
`;

// The dialog exists before the test and the file end, so each cleanup finds and dismisses it.
const DIALOG_FILE = `
const leaveDialog = async (ctx) => {
    await ctx.script('setTimeout(() => app.ui.confirm("made-up question"), 0); true;');
    await ctx.waitFor("dialogs.count", (count) => count > 0, { dialog: true });
};

export async function afterAll(ctx) {
    await leaveDialog(ctx);
}

export default test("leaves a dialog open", leaveDialog);
`;

export default [
    test("report text: a short clipboard text leaves the reports readable", async (ctx) => {
        const run = await runProduct(ctx, "report-clipboard", { "clip.test.mjs": clipboardFile(ctx.httpUrl("/browser/automation/input-clipboard.html")) });
        ctx.expect(run.code).toBe(1);
        const expected = [[PASSING, "passed"], [FAILING, "failed"]];
        ctx.expect(run.events.filter((event) => event.event === "test-end").map((event) => [event.test, event.status])).toEqual(expected);

        const results = path.join(run.folder, "test-results");
        const report = JSON.parse(await readFile(path.join(results, "report.json"), "utf8"));
        ctx.expect(report.results.map((item) => [item.name, item.status])).toEqual(expected);
        ctx.expect(report.results.map((item) => path.basename(item.file))).toEqual(["clip.test.mjs", "clip.test.mjs"]);
        ctx.expect(await readFile(path.join(results, "report.md"), "utf8")).toContain(`## PASSED: ${PASSING}`);

        const log = (await readFile(path.join(results, "tests.log"), "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
        ctx.expect(log.filter((event) => `${event.event}${event.file ?? ""}`.includes("[redacted]"))).toEqual([]);

        const failed = report.results[1];
        ctx.expect(failed.error).toBe("banana leaked [redacted]");
        ctx.expect(run.events.find((event) => event.event === "test-end" && event.status === "failed").errorSummary).toBe("banana leaked [redacted]");
        ctx.expect(failed.screenshots.length).toBeGreaterThan(0);
        for (const relative of [...failed.screenshots, failed.failureBundle]) await access(path.join(results, relative));
    }, { requires: ["launch"] }),

    test("report text: the suite report shows what a cleanup said", async (ctx) => {
        const run = await runProduct(ctx, "report-cleanup", { "dialog.test.mjs": DIALOG_FILE });
        ctx.expect(run.code).toBe(1);
        const file = path.join(run.folder, "dialog.test.mjs");
        const collected = await collectModuleReport(path.join(run.folder, "test-results"),
            [{ file, absoluteFile: file, name: "leaves a dialog open", requires: [] }], { name: "dev", attach: false, with: [] });
        ctx.expect(collected.map((item) => [item.name, item.status])).toEqual([["leaves a dialog open", "failed"], ["<afterAll>", "failed"]]);
        for (const item of collected) ctx.expect(item.failure?.message).toContain("left a renderer dialog");
    }, { requires: ["launch"] }),
];
