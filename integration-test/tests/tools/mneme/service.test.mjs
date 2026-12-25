import fs from "node:fs";
import { test } from "../../../lib/context.mjs";
import { MNEME_PORT, useTestConfig } from "./helpers.mjs";

// EPIC-285, US-2638: Persephone shows why Mneme did not start.

const evaluate = (ctx, script) => ctx.app.window.screen.evaluate(script);
const toasts = (ctx) => evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-type="notification"]')).map((toast) => toast.textContent).join("\\n")`);
const closeToasts = (ctx) => evaluate(ctx, `() => document.querySelectorAll('[data-type="notification"] [data-part="close"] [data-type="icon-button"]').forEach((button) => button.click())`);

async function networkAddress(ctx) {
    const { configFile, restore } = await useTestConfig(ctx);
    const previousEnabled = await ctx.app.settings.get("mneme.enabled");
    const previousPort = await ctx.app.settings.get("mneme.port");
    try {
        await ctx.app.settings.set("mneme.enabled", false);
        // A documentation address: nothing can listen on it.
        fs.appendFileSync(configFile, '\n[transport]\nbind = "192.0.2.1"\n');
        await closeToasts(ctx);
        await ctx.app.settings.set("mneme.port", MNEME_PORT);
        await ctx.app.settings.set("mneme.enabled", true);
        const text = await ctx.waitFor(
            () => toasts(ctx),
            (value) => value.includes("Mneme exited"),
            { timeout: 30000, message: "no notification about the failed start" },
        );
        ctx.expect(text).toContain("listens only on this computer");
        ctx.expect(text).toContain('sets bind = "192.0.2.1"');
    } finally {
        await ctx.app.settings.set("mneme.enabled", false).catch(() => {});
        await ctx.app.settings.set("mneme.port", previousPort).catch(() => {});
        await ctx.app.settings.set("mneme.enabled", previousEnabled).catch(() => {});
        restore();
        await closeToasts(ctx).catch(() => {});
    }
}

export default [
    test("Persephone shows why Mneme refused its bind address", networkAddress, { requires: ["mneme"] }),
];
