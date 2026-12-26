import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { KILL_OWN_APP, runProduct } from "./helpers.mjs";

const passing = (...names) => `export default [\n${names.map((name) => `    test(${JSON.stringify(name)}, async () => {}),`).join("\n")}\n];\n`;
const BROKEN = 'import "./missing.mjs";\n';
const SAVED = "test-results/last-failed.json";
const saved = (...failed) => `${JSON.stringify({ version: 1, failed })}\n`;

const outcomes = (run) => run.events.filter((event) => event.event === "test-end").map((event) => [event.test, event.status]);
const eventOf = (run, name) => run.events.find((event) => event.event === name);
const report = (run, name) => readFile(path.join(run.folder, "test-results", name), "utf8");
/** The saved rerun list as sorted [file name, test name] pairs. */
const savedList = async (run) => JSON.parse(await report(run, "last-failed.json")).failed
    .map((item) => [path.basename(item.file), item.name]).sort();

export default [
    test("a broken test file fails the run under --grep and test.only", async (ctx) => {
        const run = await runProduct(ctx, "broken-filtered", {
            "broken.test.mjs": BROKEN,
            "ok.test.mjs": 'export default test.only("login", async () => {});\n',
        }, ["--grep", "login"]);
        ctx.expect(run.code).toBe(1);
        ctx.expect(outcomes(run)).toContainEqual(["<module import>", "failed"]);
    }, { requires: ["launch"] }),

    test("rerun-failed after fixing an import runs the whole file", async (ctx) => {
        const first = await runProduct(ctx, "rerun-import", { "a.test.mjs": BROKEN });
        ctx.expect(first.code).toBe(1);
        const second = await runProduct(ctx, "rerun-import", { "a.test.mjs": passing("a", "b") }, ["--rerun-failed"]);
        ctx.expect(outcomes(second)).toEqual([["a", "passed"], ["b", "passed"]]);
        ctx.expect(second.code).toBe(0);
    }, { requires: ["launch"] }),

    test("a grep that matches nothing fails before the app starts", async (ctx) => {
        const list = saved({ file: "kept.test.mjs", name: "kept" });
        const run = await runProduct(ctx, "no-match", { "a.test.mjs": passing("a"), [SAVED]: list }, ["--grep", "zzz"]);
        ctx.expect(run.code).toBe(1);
        ctx.expect(eventOf(run, "run-end").errorSummary).toContain("No tests matched");
        ctx.expect(eventOf(run, "run-start").testWindow).toBeUndefined();
        ctx.expect(await report(run, "last-failed.json")).toBe(list);
    }, { requires: ["launch"] }),

    test("rerun-failed with only gone names fails once and clears the list", async (ctx) => {
        const list = saved({ file: "a.test.mjs", name: "gone" });
        const first = await runProduct(ctx, "stale", { "a.test.mjs": passing("a"), [SAVED]: list }, ["--rerun-failed"]);
        ctx.expect(first.code).toBe(1);
        ctx.expect(eventOf(first, "run-end").errorSummary).toContain("None of the saved failed tests exist");
        ctx.expect(await savedList(first)).toEqual([]);
        const second = await runProduct(ctx, "stale", {}, ["--rerun-failed"]);
        ctx.expect(second.code).toBe(0);
    }, { requires: ["launch"] }),

    test("a narrowed rerun keeps the failures it did not run", async (ctx) => {
        const list = saved({ file: "a.test.mjs", name: "a" }, { file: "a.test.mjs", name: "b" }, { file: "b.test.mjs", name: "c" });
        const run = await runProduct(ctx, "narrowed", { "a.test.mjs": passing("a", "b"), "b.test.mjs": passing("c"), [SAVED]: list },
            ["--rerun-failed", "--grep", "^a$"]);
        ctx.expect(run.code).toBe(0);
        ctx.expect(await savedList(run)).toEqual([["a.test.mjs", "b"], ["b.test.mjs", "c"]]);
        ctx.expect(await report(run, "report.md")).toContain("2 saved failures were not part of this run");
        ctx.expect(JSON.parse(await report(run, "report.json")).savedNotRun).toBe(2);
    }, { requires: ["launch"] }),

    test("a skipped test and a test outside the folder stay saved", async (ctx) => {
        const list = saved({ file: "a.test.mjs", name: "a" }, { file: "a.test.mjs", name: "m" },
            { file: "../outside.test.mjs", name: "x" }, { file: "gone.test.mjs", name: "y" });
        const run = await runProduct(ctx, "outside", {
            "a.test.mjs": 'export default [\n    test("a", async () => {}),\n    test("m", async () => {}, { requires: ["mic"] }),\n];\n',
            "../outside.test.mjs": passing("x"),
            [SAVED]: list,
        }, ["--rerun-failed"]);
        ctx.expect(run.code).toBe(0);
        ctx.expect(await savedList(run)).toEqual([["a.test.mjs", "m"], ["outside.test.mjs", "x"]]);
        ctx.expect(JSON.parse(await report(run, "report.json")).stale.map((item) => item.name)).toEqual(["y"]);
    }, { requires: ["launch"] }),

    test("rerun-failed with nothing saved exits 0 and writes nothing", async (ctx) => {
        const first = await runProduct(ctx, "nothing-saved", { "a.test.mjs": passing("a") });
        ctx.expect(first.code).toBe(0);
        const before = await report(first, "report.json");
        const second = await runProduct(ctx, "nothing-saved", {}, ["--rerun-failed"]);
        ctx.expect(second.code).toBe(0);
        ctx.expect(await report(second, "report.json")).toBe(before);
        ctx.expect(eventOf(second, "run-start").testWindow).toBeUndefined();
    }, { requires: ["launch"] }),

    test("a run that loses the app keeps every unreached test", async (ctx) => {
        const run = await runProduct(ctx, "lost-app", {
            "a.test.mjs": `export default test("kills the app", async (ctx) => { await ctx.script(${JSON.stringify(KILL_OWN_APP)}); });\n`,
            "b.test.mjs": passing("b1", "b2"),
        });
        ctx.expect(run.code).toBe(1);
        const results = JSON.parse(await report(run, "report.json")).results;
        ctx.expect(results.filter((item) => item.name.startsWith("b")).map((item) => [item.name, item.status])).toEqual([["b1", "not-run"], ["b2", "not-run"]]);
        const rerun = JSON.parse(await report(run, "last-failed.json")).failed.map((item) => item.name);
        ctx.expect(rerun).toContain("b1");
        ctx.expect(rerun).toContain("b2");
    }, { requires: ["launch"] }),

    test("a failed setup keeps the old rerun list", async (ctx) => {
        const list = saved({ file: "kept.test.mjs", name: "kept" });
        const run = await runProduct(ctx, "failed-setup", { "a.test.mjs": passing("a"), [SAVED]: list }, ["--test-setup", "./no-such.mjs"]);
        ctx.expect(run.code).toBe(1);
        ctx.expect(await report(run, "last-failed.json")).toBe(list);
    }, { requires: ["launch"] }),
];
