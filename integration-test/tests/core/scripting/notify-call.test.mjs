// `ui.notify` through the agent's `call` answers when the toast is on screen; the user's answer is read by runId.
import { test } from "../../../lib/context.mjs";
import { TOAST } from "../../helpers/ui-parts.mjs";

const LONG_CALL = { timeout: 60000 };
/** A call that waits for its toast takes the 2 to 25 seconds that the toast is up. */
const AT_ONCE_MS = 3000;

/** The reply as the agent gets it: the runner's decoder hides runId and `_meta`. */
const raw = async (ctx, path, args, maxLength = 20000) => {
    const reply = await ctx._getClient().rawCall(path, args, { ...LONG_CALL, maxLength });
    const roles = reply._meta?.["persephone/blocks"] ?? [];
    const block = (role) => reply.content[roles.indexOf(role)]?.text;
    return { isError: reply.isError === true, pending: reply._meta?.["persephone/pending"], body: block("body") };
};

const notify = (ctx, args) => ctx.call("ui.notify", args, LONG_CALL);
const alerts = (ctx) => ctx.call("ui.alerts.list", []);
const closeAll = (ctx) => ctx.call("ui.alerts.closeAll", []).catch(() => {});

export default [
    test("notify call: answers while the toast is up and gives the click by runId", async (ctx) => {
        try {
            const started = Date.now();
            const answer = await notify(ctx, ["us2666-click", "error"]);
            ctx.expect(Date.now() - started < AT_ONCE_MS).toBe(true);
            ctx.expect(Object.keys(answer).sort()).toEqual(["key", "runId"]);
            const toast = (await alerts(ctx)).find((alert) => alert.key === answer.key);
            ctx.expect(toast?.message).toBe("us2666-click");
            ctx.expect(toast?.visible).toBe(true);
            ctx.expect((await raw(ctx, "script.result", [answer.runId, { timeoutMs: 0 }])).pending?.runId)
                .toBe(answer.runId);

            await ctx.waitFor(() => ctx.app.window.screen.evaluate(`() => {
                const toast = [...document.querySelectorAll('${TOAST}')]
                    .find((item) => item.textContent.includes("us2666-click"));
                toast?.click();
                return Boolean(toast);
            }`), Boolean);
            ctx.expect(await ctx.call("script.result", [answer.runId], LONG_CALL)).toBe("clicked");
            ctx.expect((await alerts(ctx)).some((alert) => alert.key === answer.key)).toBe(false);
        } finally {
            await closeAll(ctx);
        }
    }),

    test("notify call: a closed toast answers null", async (ctx) => {
        try {
            const answer = await notify(ctx, ["us2666-close", "info", { persistent: true }]);
            ctx.expect(await ctx.call("ui.alerts.close", [answer.key])).toBe(true);
            ctx.expect(await ctx.call("script.result", [answer.runId], LONG_CALL)).toBe(null);
        } finally {
            await closeAll(ctx);
        }
    }),

    test("notify call: wrong arguments raise no toast", async (ctx) => {
        try {
            await closeAll(ctx);
            await ctx.expect.rejects(() => notify(ctx, [5]), { message: "message" });
            await ctx.expect.rejects(() => notify(ctx, ["us2666-bogus", "bogus"]), { message: "type" });
            ctx.expect(await alerts(ctx)).toEqual([]);
        } finally {
            await closeAll(ctx);
        }
    }),

    test("notify call: a script and app.call still wait for the close", async (ctx) => {
        try {
            const outcome = await ctx.script(`
                app.ui.alerts.closeAll();
                const direct = app.ui.notify("us2666-script", "info", { persistent: true });
                const viaCall = app.call("ui.notify", { args: ["us2666-app-call", "error"] });
                const wait = (promise) => Promise.race([
                    promise.then(() => "settled"),
                    new Promise((resolve) => setTimeout(() => resolve("waiting"), 1500)),
                ]);
                const before = await Promise.all([wait(direct), wait(viaCall)]);
                app.ui.alerts.closeAll();
                // app.call hands a JavaScript \`undefined\` on as null.
                const after = (await Promise.all([direct, viaCall])).map((value) => value ?? "closed");
                return JSON.stringify({ before, after });
            `);
            ctx.expect(JSON.parse(outcome)).toEqual({ before: ["waiting", "waiting"], after: ["closed", "closed"] });
        } finally {
            await closeAll(ctx);
        }
    }),

    test("notify call: toast answers do not push out other results", async (ctx) => {
        try {
            const cut = await raw(ctx, "script.execute", ['return "x".repeat(5000) + "END";'], 1000);
            const scriptRun = JSON.parse(cut.body).runId;
            ctx.expect(Boolean(scriptRun)).toBe(true);

            let last;
            for (let index = 0; index < 33; index += 1) last = await notify(ctx, [`us2666-pool-${index}`, "error"]);
            await closeAll(ctx);

            const script = await raw(ctx, "script.result", [scriptRun], 100000);
            ctx.expect(script.isError).toBe(false);
            ctx.expect(JSON.parse(script.body).text).toMatch(/END$/);
            ctx.expect(await ctx.call("script.result", [last.runId], LONG_CALL)).toBe(null);
        } finally {
            await closeAll(ctx);
        }
    }),
];
