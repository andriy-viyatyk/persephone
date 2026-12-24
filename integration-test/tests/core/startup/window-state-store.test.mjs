// The file of window sizes and check times (US-2604). Every file lives in the isolated test profile.
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { alertMessages, readText, settle } from "../data-files/helpers.mjs";

/** Far future: the published-boards check of the test app stays quiet. */
const NEVER_CHECK = 4102444800000;
/** Cut-off JSON, as a killed in-place write leaves it. */
const CUT = '{"cut';

const oldState = (extra) => JSON.stringify({
    windowState: { x: 0, y: 0, width: 1000, height: 700 },
    "published-boards-lastTime": NEVER_CHECK,
    ...extra,
});

const parsed = (file) => {
    try { return JSON.parse(readText(file)); } catch { return undefined; }
};

const putBack = (file, text) => {
    if (text === undefined) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, text);
};

const configAlerts = async (ctx) => (await alertMessages(ctx)).filter((message) => message.includes("config.json"));

/** The alerts about `config.json`, after the app had `timeout` ms to raise one. */
const waitConfigAlerts = (ctx, timeout) => settle(ctx, configAlerts, (messages) => messages.length > 0, timeout);

/** Runs `run` and then restarts the app with both files as they were before. */
async function withStateFiles(ctx, run) {
    const { userData } = await ctx.app.main.runtime.paths;
    const config = path.join(userData, "config.json");
    const state = path.join(userData, "data", "appState.json");
    const saved = [config, state].map((file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined));
    const locks = [];
    const release = async () => { while (locks.length) await locks.pop()(); };
    try {
        await run({ config, state, locks, release });
    } finally {
        await release();
        await ctx.restartApp(() => {
            putBack(config, saved[0]);
            putBack(state, saved[1]);
        });
    }
}

export default [
    test("a damaged config.json does not stop the start and is reported once", async (ctx) => {
        await withStateFiles(ctx, async ({ config, state }) => {
            await ctx.restartApp(() => {
                fs.rmSync(state, { force: true });
                fs.writeFileSync(config, CUT);
            });
            const alerts = await waitConfigAlerts(ctx, 8000);
            ctx.expect(alerts.length).toBe(1);
            ctx.expect(readText(config)).toBe(CUT);
            const values = await settle(ctx, () => parsed(state), (value) => value !== undefined);
            ctx.expect(typeof values).toBe("object");

            await ctx.restartApp();
            ctx.expect((await waitConfigAlerts(ctx, 3000)).length).toBe(0);
            ctx.expect(readText(config)).toBe(CUT);
        });
    }, { requires: ["launch"] }),

    test("a locked config.json is imported later and nothing is lost", async (ctx) => {
        const OLD = oldState({ "future-key": { a: 1 } });
        await withStateFiles(ctx, async ({ config, state, locks, release }) => {
            await ctx.restartApp(async () => {
                fs.rmSync(state, { force: true });
                fs.writeFileSync(config, OLD);
                locks.push(await lockFile(config));
            });
            ctx.expect((await waitConfigAlerts(ctx, 3000)).length).toBe(0);
            ctx.expect(fs.existsSync(state)).toBe(false);
            await release();

            if (await ctx.app.window.isMaximized) {
                await ctx.app.window.restore();
                await ctx.waitFor((active) => active.app.window.isMaximized, (value) => value === false);
            }
            await ctx.app.window.screen.evaluate("() => window.resizeTo(900, 600)");
            const values = await settle(
                ctx,
                () => parsed(state),
                (value) => value?.["future-key"] !== undefined && Math.abs(value.windowState?.width - 900) <= 2,
            );
            ctx.expect(JSON.stringify(values?.["future-key"])).toBe('{"a":1}');
            ctx.expect(Math.abs(values?.windowState?.width - 900) <= 2).toBe(true);
            ctx.expect(readText(config)).toBe(OLD);
        });
    }, { requires: ["launch", "windows"] }),

    test("the old config.json is imported once with every value", async (ctx) => {
        // Raw text: an object literal cannot hold `__proto__`.
        const OLD = `{"windowState":{"x":0,"y":0,"width":1000,"height":700},"published-boards-lastTime":${NEVER_CHECK},"dialog":{"lastDir":{"open":"C:/made-up"}},"boardWindowState":{"aaaa":{"x":5,"y":6,"width":811,"height":613}},"future-key":{"list":[1,"two",null]},"__proto__":{"y":"keep"}}`;
        const expected = JSON.parse(OLD);
        const own = (value, key) => JSON.stringify(value && Object.getOwnPropertyDescriptor(value, key)?.value);
        await withStateFiles(ctx, async ({ config, state }) => {
            await ctx.restartApp(() => {
                fs.rmSync(state, { force: true });
                fs.writeFileSync(config, OLD);
            });
            const values = await settle(ctx, () => parsed(state), (value) => value !== undefined);
            for (const key of ["dialog", "boardWindowState", "future-key", "__proto__"]) {
                ctx.expect(own(values, key)).toBe(own(expected, key));
            }
            ctx.expect(readText(config)).toBe(OLD);
            // The size that main gives the window; the renderer's own numbers follow the display's scale factor.
            const width = await settle(ctx,
                () => inMain(ctx, "return openWindows.mainWindow.window.getNormalBounds().width;"),
                (value) => Math.abs(value - 1000) <= 2);
            ctx.expect(width >= 998 && width <= 1002 ? "1000" : `width ${width}`).toBe("1000");

            const changed = `{"late-key":1,${OLD.slice(1)}`;
            await ctx.restartApp(() => fs.writeFileSync(config, changed));
            const after = await settle(ctx, () => parsed(state), (value) => value?.["late-key"] !== undefined, 3000);
            ctx.expect(after !== undefined && !("late-key" in after)).toBe(true);
        });
    }, { requires: ["launch"] }),
];
