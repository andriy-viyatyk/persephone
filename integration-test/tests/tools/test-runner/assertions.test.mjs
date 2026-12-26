import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { runProduct } from "./helpers.mjs";

/** Message of what `action` throws, so a silent pass is a readable difference. */
const thrown = (action) => {
    try { action(); } catch (error) { return error.message; }
    return "no error";
};

const WRONG_TYPES = [
    ["toContain", [undefined, null, 5, {}], ["x"]],
    ["toContainEqual", [undefined, 5], [{}]],
    ["toHaveLength", [undefined, 5, {}], [1]],
    ["toHaveProperty", [undefined, null], ["a"]],
    ["toMatch", [undefined, 5], [/x/]],
    ["toMatchObject", [undefined, "text"], [{}]],
    ["toBeGreaterThan", [undefined, "2"], [1]],
    ["toBeGreaterThanOrEqual", [undefined, "2"], [1]],
    ["toBeLessThan", [undefined, "0"], [1]],
    ["toBeLessThanOrEqual", [undefined, "0"], [1]],
    ["toThrow", [undefined, "text"], []],
];

export default [
    test("a promise given to expect is rejected, also nested", async (ctx) => {
        ctx.expect(thrown(() => ctx.expect(Promise.resolve(false)))).toMatch(/Await it first/);
        ctx.expect(thrown(() => ctx.expect({ a: [Promise.reject(new Error("stray"))] }))).toMatch(/Await it first/);
        ctx.expect(thrown(() => ctx.expect(1).toBe(Promise.resolve(1)))).toMatch(/Await it first/);
        ctx.expect(thrown(() => ctx.expect({ then() {} }))).toMatch(/Await it first/);
    }),

    test("matchers reject the wrong received type in both directions", async (ctx) => {
        const silent = [];
        for (const [matcher, values, args] of WRONG_TYPES) {
            for (const value of values) {
                for (const negated of [false, true]) {
                    const message = thrown(() => {
                        const side = negated ? ctx.expect(value).not : ctx.expect(value);
                        side[matcher](...args);
                    });
                    if (!message.startsWith(`${matcher} needs`)) silent.push(`${negated ? "not." : ""}${matcher} on ${JSON.stringify(value)}: ${message}`);
                }
            }
        }
        ctx.expect(silent).toEqual([]);
        ctx.expect(thrown(() => ctx.expect("abc").not.toContain(undefined))).toMatch(/^toContain needs/);
        ctx.expect(thrown(() => ctx.expect("a").not.toHaveLength(-1))).toMatch(/non-negative integer/);
        ctx.expect(new Set([1])).toContain(1);
        ctx.expect(NaN).not.toBeGreaterThan(1);
    }),

    test("toThrow rejects an async function", async (ctx) => {
        for (const action of [async () => {}, async () => { throw new Error("x"); }]) {
            ctx.expect(thrown(() => ctx.expect(action).toThrow())).toMatch(/returned a promise/);
            ctx.expect(thrown(() => ctx.expect(action).not.toThrow())).toMatch(/returned a promise/);
        }
    }),

    test("expect.rejects resolves with the error", async (ctx) => {
        const made = Object.assign(new Error("made-up"), { code: "E_MADE_UP" });
        const sync = () => { throw made; };
        ctx.expect(await ctx.expect.rejects(sync)).toBe(made);
        ctx.expect(await ctx.expect.rejects(async () => { throw made; }, { message: "made-up", code: "E_MADE_UP" })).toBe(made);
        ctx.expect(await ctx.expect.rejects(sync, { message: /^MADE-up$/i })).toBe(made);
        ctx.expect((await ctx.expect.rejects(() => ctx.app.pages.noSuchMember)).message).toContain("noSuchMember");
        ctx.expect((await ctx.expect.rejects(() => ctx.app.pages.noSuchMethod())).message).toContain("noSuchMethod");
        const later = ctx.expect.rejects(sync);
        ctx.expect(await ctx.app.pages.all).toBeDefined();
        ctx.expect(await later).toBe(made);
    }),

    test("expect.rejects fails on a value, a wrong message and a wrong code", async (ctx) => {
        const made = new Error("made-up");
        const sync = () => { throw made; };
        await ctx.expect.rejects(() => ctx.expect.rejects(() => 5), { message: "Expected the call to reject, but it returned: 5" });
        await ctx.expect.rejects(() => ctx.expect.rejects(async () => "text", { message: "x", code: "y" }),
            { message: 'Expected the call to reject with message containing "x" and code "y", but it returned: "text"' });
        await ctx.expect.rejects(() => ctx.expect.rejects(() => ctx.handle(ctx.app.pages)), { message: "it returned: an app stand-in" });
        const wrongMessage = await ctx.expect.rejects(() => ctx.expect.rejects(sync, { message: "other" }), { message: "Actual message: made-up" });
        ctx.expect(wrongMessage.cause).toBe(made);
        ctx.expect(wrongMessage.message).not.toContain("Actual code");
        await ctx.expect.rejects(() => ctx.expect.rejects(sync, { code: "E_OTHER" }), { message: "Actual code: none" });
        await ctx.expect.rejects(() => ctx.expect.rejects(() => { throw Object.assign(new Error("made-up"), { code: "E_MADE_UP" }); }, { code: "E_OTHER" }),
            { message: 'Actual code: "E_MADE_UP"' });
    }),

    test("expect.rejects refuses wrong arguments", async (ctx) => {
        const fail = () => { throw new Error("made-up"); };
        const refused = [
            () => ctx.expect.rejects(Promise.resolve()),
            () => ctx.expect.rejects(Promise.reject(new Error("stray"))),
            () => ctx.expect.rejects(ctx.app.pages),
            () => ctx.expect.rejects("text"),
            () => ctx.expect.rejects(fail, "text"),
            () => ctx.expect.rejects(fail, { msg: "made-up" }),
            () => ctx.expect.rejects(fail, { message: "" }),
            () => ctx.expect.rejects(fail, { code: 5 }),
        ];
        for (const action of refused) ctx.expect(thrown(action)).toMatch(/^expect\.rejects /);
    }),

    test("expect.rejects does not take a request timeout as the rejection", async (ctx) => {
        const slow = () => ctx.call("script.execute", ["return await new Promise((resolve) => setTimeout(resolve, 3000));"], { timeout: 300 });
        await ctx.expect.rejects(() => ctx.expect.rejects(slow), { message: "Request timed out" });
        await ctx.expect.rejects(slow, { message: "Request timed out" });
    }),

    test("expect.poll waits through a wrong type when negated", async (ctx) => {
        let samples = 0;
        await ctx.expect.poll(() => (++samples < 3 ? undefined : "ok"), { interval: 20, timeout: 2_000 }).not.toContain("x");
        ctx.expect(samples).toBe(3);
    }),

    test("a run fails tests that do not await a host call", async (ctx) => {
        const source = await readFile(ctx.fixture("test-runner/unawaited.test.mjs"), "utf8");
        const run = await runProduct(ctx, "unawaited", { "unawaited.test.mjs": source });
        ctx.expect(run.code).toBe(1);
        const { results } = JSON.parse(await readFile(path.join(run.folder, "test-results", "report.json"), "utf8"));
        const stray = ["stray call", "stray stand-in method", "stray poll", "stray rejects", "stray waitFor", "stray rejected call", "stray in afterEach", "<afterAll>"];
        const passing = ["started now, awaited later", "Promise.all", "returned call", "returned from try/finally", "for await", "next test is clean"];
        const summary = (item) => [item.name, item.status, /not awaited/.test(item.error ?? item.cleanupErrors?.join() ?? ""), /unawaited\.test\.mjs:\d+$/.test(item.location ?? "")];
        const of = (names) => results.filter((item) => names.includes(item.name)).map(summary).sort();
        ctx.expect(of(stray)).toEqual(stray.map((name) => [name, "failed", true, true]).sort());
        ctx.expect(of(passing)).toEqual(passing.map((name) => [name, "passed", false, false]).sort());
        ctx.expect(results.find((item) => item.name === "own error wins").error).toBe("own error");
    }, { requires: ["launch"] }),

    test("an adopted browser page is released at cleanup", async (ctx) => {
        const run = await runProduct(ctx, "adopted", {
            "a.test.mjs": `export default test("adopts a page", async (ctx) => {
    await ctx.openBrowser("about:blank");
    await ctx.usePage({ url: "about:blank" });
});
`,
        });
        ctx.expect(run.code).toBe(0);
        const log = await readFile(path.join(run.folder, "test-results", "tests.log"), "utf8");
        const released = log.split(/\r?\n/).filter((line) => line.includes("test-run-released")).map((line) => JSON.parse(line));
        ctx.expect(released.map((event) => event.ok)).toEqual([true]);
    }, { requires: ["launch"] }),
];
