import { test } from "../../../lib/context.mjs";
import { TOAST } from "../../helpers/ui-parts.mjs";

/** The drawn toasts, top to bottom. */
const drawn = (ctx) => ctx.app.window.screen.evaluate(`() => [...document.querySelectorAll('${TOAST}:not([hidden])')]
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((toast) => toast.textContent)`);

const waitingLine = (ctx) => ctx.app.window.screen.evaluate(`() => {
    const line = document.querySelector('[data-name="notifications-more"]');
    return line && !line.hidden ? line.textContent : "";
}`);

const notify = (ctx, alerts) => ctx.script(`
    for (const [name, type] of ${JSON.stringify(alerts)}) app.ui.notify(name, type);
    return "ok";
`);

const closeAll = (ctx) => ctx.script('app.ui.alerts.closeAll(); return "ok";');

async function expectBar(ctx, toasts, line) {
    await ctx.waitFor(async (activeContext) => ({ drawn: await drawn(activeContext), line: await waitingLine(activeContext) }),
        (bar) => JSON.stringify(bar) === JSON.stringify({ drawn: toasts, line }),
        { timeout: 3000, message: `drawn ${toasts.join(",")} with line "${line}"` });
}

const errors = (count) => Array.from({ length: count }, (_, index) => [`e${index + 1}`, "error"]);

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
                `() => [...document.querySelectorAll('${TOAST}:not([hidden])')].map((toast) => toast.textContent).join('\\n')`);
            ctx.expect(drawn).toContain("us2493-second");
        } finally {
            await ctx.script('app.ui.alerts.closeAll(); return "ok";');
        }
    }),

    test("a fourth error is drawn and the bar says how many wait", async (ctx) => {
        try {
            await closeAll(ctx);
            await notify(ctx, errors(4));
            await expectBar(ctx, ["e2", "e3", "e4"], "Waiting notifications: 1");
            await notify(ctx, [["e5", "error"]]);
            await expectBar(ctx, ["e3", "e4", "e5"], "Waiting notifications: 2");
        } finally {
            await closeAll(ctx);
        }
    }),

    test("closing a drawn error brings a waiting one back", async (ctx) => {
        try {
            await closeAll(ctx);
            await notify(ctx, errors(5));
            await expectBar(ctx, ["e3", "e4", "e5"], "Waiting notifications: 2");
            await ctx.app.window.screen.evaluate(`() => {
                [...document.querySelectorAll('${TOAST}')].find((toast) => toast.textContent === "e5")
                    .querySelector('button').click();
                return true;
            }`);
            await expectBar(ctx, ["e2", "e3", "e4"], "Waiting notifications: 1");
        } finally {
            await closeAll(ctx);
        }
    }),

    test("a warning stays when another error arrives behind three errors", async (ctx) => {
        try {
            await closeAll(ctx);
            await notify(ctx, [...errors(3), ["us2625-warning", "warning"], ["e4", "error"]]);
            await expectBar(ctx, ["e2", "e3", "us2625-warning", "e4"], "Waiting notifications: 1");
        } finally {
            await closeAll(ctx);
        }
    }),
];
