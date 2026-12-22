// Settings and side-menu files (US-2466): damaged, edited outside, and saved at the wrong moment.
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    alertMessages, closeAlerts, dataFolder, keptContents, keptCopies, readJson, readText, removeKeptCopies, settle,
} from "./helpers.mjs";

const SETTINGS = "appSettings.json";
const MENU = "menuFolders.json";

/**
 * Write the original settings back and wait until the running app has them. A marker key proves the reload happened:
 * a reload that is still on its way would replace the next test's changes.
 */
async function restoreSettings(ctx, file, original) {
    const marker = Date.now();
    fs.writeFileSync(file, original.replace(/\s*\}\s*$/, `,\n    "us2466-restored": ${marker}\n}\n`));
    await settle(ctx, (active) => active.app.settings.get("us2466-restored"), (value) => value === marker, 5000);
}

const diskHas = (file, expected) => {
    const saved = readJson(file);
    return !!saved && Object.entries(expected).every(([key, value]) => saved[key] === value);
};

/** Set the values in the app and wait until the settings file holds them. */
async function setSettings(ctx, file, values) {
    for (const [key, value] of Object.entries(values)) await ctx.app.settings.set(key, value);
    await ctx.waitFor(async () => diskHas(file, values), Boolean);
}

const lineNamed = (message, line) => new RegExp(`\\bline ${line}\\b`).test(message);

export default [
    test("broken settings at start are kept, reported once, and a fixed file applies", async (ctx) => {
        const data = await dataFolder(ctx);
        const file = path.join(data, SETTINGS);
        const original = readText(file);
        const broken = [
            "{",
            '    "terminal.command": "us2466-marker",',
            '    "language": "en",',
            "    this is not json",
            "}",
            "",
        ].join("\n");
        try {
            removeKeptCopies(data, SETTINGS);
            await ctx.restartApp(() => fs.writeFileSync(file, broken));

            const value = await ctx.app.settings.get("terminal.command");
            const messages = await settle(ctx, alertMessages, (list) => list.some((message) => message.includes(`${SETTINGS}.`)));
            const copies = keptCopies(data, SETTINGS);
            ctx.expect({
                value,
                copies: keptContents(data, SETTINGS),
                alertsNamingLineAndCopy: (messages ?? []).filter((message) =>
                    lineNamed(message, 4) && copies.some((name) => message.includes(name))).length,
            }).toEqual({ value: "", copies: [broken], alertsNamingLineAndCopy: 1 });

            await ctx.restartApp();
            await ctx.app.settings.get("terminal.command");
            ctx.expect({
                alerts: (await alertMessages(ctx)).filter((message) => message.includes(SETTINGS)),
                copies: keptCopies(data, SETTINGS),
            }).toEqual({ alerts: [], copies });

            fs.writeFileSync(file, '{ "terminal.command": "us2466-marker", "language": "en" }\n');
            const applied = await settle(ctx, (active) => active.app.settings.get("terminal.command"),
                (current) => current === "us2466-marker");
            ctx.expect(applied).toBe("us2466-marker");
        } finally {
            await restoreSettings(ctx, file, original);
            removeKeptCopies(data, SETTINGS);
            await closeAlerts(ctx);
        }
    }, { requires: ["launch"] }),

    test("a typo while running is in the copy after the next change", async (ctx) => {
        const data = await dataFolder(ctx);
        const file = path.join(data, SETTINGS);
        const original = readText(file);
        try {
            removeKeptCopies(data, SETTINGS);
            await closeAlerts(ctx);
            await setSettings(ctx, file, { "clipboard.max-items": 321, "terminal.command": "us2466-earlier" });

            const lines = readText(file).trimEnd().split("\n");
            const typoLine = lines.length;
            const broken = [...lines.slice(0, -1), "    this is a typo", "}", ""].join("\n");
            fs.writeFileSync(file, broken);

            const atTypo = await settle(ctx, alertMessages, (list) => list.some((message) => lineNamed(message, typoLine)), 5000);
            await ctx.app.settings.set("terminal.command", "us2466-after");
            await settle(ctx, async () => diskHas(file, { "terminal.command": "us2466-after" }), Boolean, 5000);
            const messages = await settle(ctx, alertMessages,
                (list) => list.some((message) => message.includes(`${SETTINGS}.`)), 5000);
            const copies = keptCopies(data, SETTINGS);
            const saved = readJson(file);

            ctx.expect({
                reportedTypo: (atTypo ?? []).some((message) => lineNamed(message, typoLine)),
                reportedCopy: (messages ?? []).filter((message) => copies.some((name) => message.includes(name))).length,
                copies: keptContents(data, SETTINGS),
                saved: saved && { command: saved["terminal.command"], maxItems: saved["clipboard.max-items"] },
            }).toEqual({
                reportedTypo: true,
                reportedCopy: 1,
                copies: [broken],
                saved: { command: "us2466-after", maxItems: 321 },
            });
        } finally {
            await restoreSettings(ctx, file, original);
            removeKeptCopies(data, SETTINGS);
            await closeAlerts(ctx);
        }
    }),

    test("a setting changed in the app and one in the file both stay", async (ctx) => {
        const data = await dataFolder(ctx);
        const file = path.join(data, SETTINGS);
        const original = readText(file);
        try {
            await setSettings(ctx, file, { "clipboard.max-items": 111 });

            await ctx.script(`
                const file = ${JSON.stringify(file)};
                app.settings.set("terminal.command", "us2466-app");
                const text = await app.fs.read(file);
                await app.fs.write(file, text.replace('"clipboard.max-items": 111', '"clipboard.max-items": 321'));
                return "ok";
            `);

            const expected = { command: "us2466-app", maxItems: 321 };
            const both = await settle(ctx, async (active) => {
                const saved = readJson(file);
                return {
                    memory: {
                        command: await active.app.settings.get("terminal.command"),
                        maxItems: await active.app.settings.get("clipboard.max-items"),
                    },
                    disk: { command: saved?.["terminal.command"], maxItems: saved?.["clipboard.max-items"] },
                };
            }, (state) => JSON.stringify(state) === JSON.stringify({ memory: expected, disk: expected }), 5000);
            ctx.expect(both).toEqual({ memory: expected, disk: expected });
        } finally {
            await restoreSettings(ctx, file, original);
        }
    }),

    test("two folder moves 0.4 s apart both stay", async (ctx) => {
        const data = await dataFolder(ctx);
        const file = path.join(data, MENU);
        const original = readText(file) || "{}";
        const names = ["us2466-a", "us2466-b", "us2466-c"];
        const ids = [];
        const diskOrder = () => (readJson(file)?.folders ?? []).map((folder) => folder.name).filter((name) => names.includes(name));
        try {
            for (const name of names) ids.push(await ctx.app.menuFolders.add({ name, path: ctx.fixture(`us-2466/${name}`) }));
            await ctx.waitFor(async () => diskOrder(), (order) => order.length === names.length);

            const [a, b, c] = ids.map((id) => JSON.stringify(id));
            // The 400 ms between the two moves is what is tested: the reload of the first write arrives after the second move.
            // The first wait lets the reload of the adding save pass before the moves start.
            const trace = await ctx.script(`
                const order = () => app.menuFolders.folders.map((folder) => folder.name).join();
                await new Promise((resolve) => setTimeout(resolve, 1000));
                const start = order();
                app.menuFolders.move(${c}, ${a});
                const first = order();
                await new Promise((resolve) => setTimeout(resolve, 400));
                const reloaded = order();
                app.menuFolders.move(${b}, ${c});
                return JSON.stringify({ start, first, reloaded, second: order() });
            `);
            ctx.log(`folder orders: ${trace}`);

            const expected = ["us2466-b", "us2466-c", "us2466-a"];
            const orders = async (active) => ({
                memory: (await active.app.menuFolders.folders).map((folder) => folder.name).filter((name) => names.includes(name)),
                disk: diskOrder(),
            });
            const both = await settle(ctx, orders,
                (state) => JSON.stringify(state) === JSON.stringify({ memory: expected, disk: expected }), 5000);
            ctx.expect(both).toEqual({ memory: expected, disk: expected });
        } finally {
            for (const id of ids) await ctx.app.menuFolders.remove(id);
            await settle(ctx, async () => diskOrder(), (order) => order.length === 0, 5000);
            fs.writeFileSync(file, original);
        }
    }),

    test("a setting changed right before a restart is kept", async (ctx) => {
        const data = await dataFolder(ctx);
        const file = path.join(data, SETTINGS);
        const original = readText(file);
        try {
            await ctx.app.settings.set("terminal.command", "us2466-before-restart");
            await ctx.restartApp();
            ctx.expect(await ctx.app.settings.get("terminal.command")).toBe("us2466-before-restart");
        } finally {
            await restoreSettings(ctx, file, original);
        }
    }, { requires: ["launch"] }),
];
