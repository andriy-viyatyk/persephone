import { test } from "../../../lib/context.mjs";

const triggerSelector = '[data-name="header-snip-button"]';
const switchSelector = '[data-name="header-quick-settings-keep-screen-awake-switch"]';

export default [
    test("Keep Screen Awake switch and header indicator follow the app-wide state", async (ctx) => {
        try {
            ctx.expect(await ctx.app.window.keepScreenAwake).toBe(false);
            await ctx.app.window.screen.click(triggerSelector);
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(`() => document.querySelector(${JSON.stringify(switchSelector)})?.getAttribute("aria-checked")`),
                (value) => value === "false",
            );

            await ctx.app.window.screen.click(switchSelector);
            await ctx.waitFor((activeContext) => activeContext.app.window.keepScreenAwake, Boolean);
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(`() => {
                    const trigger = document.querySelector(${JSON.stringify(triggerSelector)});
                    const control = document.querySelector(${JSON.stringify(switchSelector)});
                    return control?.getAttribute("aria-checked") === "true"
                        && trigger?.hasAttribute("data-keep-screen-awake") === true
                        && trigger?.title === "Keep Screen Awake is on";
                }`),
                Boolean,
            );

            await ctx.app.window.screen.click(switchSelector);
            await ctx.waitFor((activeContext) => activeContext.app.window.keepScreenAwake, (active) => active === false);
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(`() => {
                    const trigger = document.querySelector(${JSON.stringify(triggerSelector)});
                    const control = document.querySelector(${JSON.stringify(switchSelector)});
                    return control?.getAttribute("aria-checked") === "false"
                        && trigger?.hasAttribute("data-keep-screen-awake") === false
                        && trigger?.title === "Open quick settings";
                }`),
                Boolean,
            );
        } finally {
            const active = await ctx.app.window.keepScreenAwake;
            if (active) {
                const isOpen = await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(switchSelector)}))`);
                if (!isOpen) await ctx.app.window.screen.click(triggerSelector);
                await ctx.app.window.screen.click(switchSelector);
                await ctx.waitFor((activeContext) => activeContext.app.window.keepScreenAwake, (value) => value === false);
            }
        }
    }),
];
