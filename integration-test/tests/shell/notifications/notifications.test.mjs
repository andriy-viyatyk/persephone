import { test } from "../../../lib/context.mjs";

export default [
    test("behind three errors a new toast is drawn, and a pushed-out one resolves", async (ctx) => {
        try {
            const outcome = await ctx.script(`
                app.ui.alerts.closeAll();
                for (const name of ["e1", "e2", "e3"]) app.ui.notify(name, "error");
                const first = app.ui.notify("us2493-first", "info").then(() => "settled");
                app.ui.notify("us2493-second", "info");
                const limit = new Promise((resolve) => setTimeout(() => resolve("hung"), 2000));
                const result = await Promise.race([first, limit]);
                return JSON.stringify([result, app.ui.alerts.list().map((alert) => [alert.message, alert.visible])]);
            `);
            ctx.expect(JSON.parse(outcome)).toEqual(["settled",
                [["e1", true], ["e2", true], ["e3", true], ["us2493-second", true]]]);
            const drawn = await ctx.app.window.screen.evaluate(
                "() => [...document.querySelectorAll('[data-type=\"notification\"]')].map((toast) => toast.textContent).join('\\n')");
            ctx.expect(drawn).toContain("us2493-second");
        } finally {
            await ctx.script('app.ui.alerts.closeAll(); return "ok";');
        }
    }),
];
