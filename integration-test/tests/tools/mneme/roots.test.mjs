import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    CONFIG_PAGE_ID, freshFolder, mustCall, removeFolder, tool, withMneme, writeFile,
} from "./helpers.mjs";

// EPIC-273, NAT-B4: one root that cannot be opened does not stop Mneme.

const MARKER = "kumquatmarker";
const INDEX_FOLDER = [".mneme", "gte-multilingual-base-int8"];

/** Wait until a text search of the root finds the marker document. */
async function waitForSearch(ctx, agent, rootName) {
    await ctx.waitFor(
        async () => (await tool(agent, "search", { query: MARKER, mode: "text", subtree: rootName })).data?.results ?? [],
        (results) => results.some((result) => result.uri.endsWith("good.md")),
        { timeout: 30000, message: `a search of ${rootName} finds its document` },
    );
}

async function missingFolder(ctx) {
    const base = await freshFolder(ctx, "e273/missing-root");
    const good = path.join(base, "good");
    const bad = path.join(base, "gone-folder");
    try {
        await writeFile(path.join(good, "good.md"), `# Good\n\n${MARKER}\n`);
        await withMneme(ctx, async ({ agent, configFile }) => {
            await waitForSearch(ctx, agent, "e273-good");

            const status = (await mustCall(agent, "status", {})).data;
            const badStatus = status.roots.find((root) => root.name === "e273-bad");
            ctx.expect(badStatus?.state).toBe("unavailable");
            ctx.expect(badStatus?.error ?? "").toContain("gone-folder");

            await ctx.app.pages.showPage(CONFIG_PAGE_ID);
            await ctx.app.pages[CONFIG_PAGE_ID].editor.refresh();
            const errorText = () => ctx.app.window.screen.evaluate(
                "() => document.querySelector('[data-name=\"mneme-root-error-e273-bad\"]')?.textContent ?? ''",
            );
            await ctx.waitFor(errorText, (text) => text.includes("gone-folder"),
                { message: "the row of the bad root shows the reason" });

            await ctx.call("window.screen.click", ['[data-name="mneme-remove-e273-bad"]'], { dialog: true });
            await ctx.waitFor(
                (activeContext) => activeContext.call("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                (title) => title === "Remove root",
            );
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[CONFIG_PAGE_ID].editor.roots,
                (roots) => !roots?.some((root) => root.name === "e273-bad"),
                { timeout: 30000 },
            );
            await ctx.waitFor(
                () => ctx.app.window.screen.evaluate(
                    "() => Boolean(document.querySelector('[data-name=\"mneme-remove-e273-bad\"]'))",
                ),
                (shown) => !shown,
            );
            const config = fs.readFileSync(configFile, "utf8");
            ctx.expect(config).not.toContain("e273-bad");
            ctx.expect(config).toContain("e273-good");
        }, { configRoots: [{ name: "e273-good", folder: good }, { name: "e273-bad", folder: bad }] });
    } finally {
        await removeFolder(base).catch(() => {});
    }
}

async function damagedIndex(ctx) {
    const base = await freshFolder(ctx, "e273/damaged-index");
    const good = path.join(base, "good");
    const indexFolder = path.join(good, ...INDEX_FOLDER);
    try {
        await writeFile(path.join(good, "good.md"), `# Good\n\n${MARKER}\n`);
        await writeFile(path.join(indexFolder, "index-v2.db"), "this is not a database\n".repeat(400));
        await withMneme(ctx, async ({ agent }) => {
            await waitForSearch(ctx, agent, "e273-damaged");
            const names = fs.readdirSync(indexFolder);
            ctx.expect(names).toContain("index-v2.db");
            ctx.expect(names.filter((name) => name.startsWith("index-v2.db") && name.endsWith(".bad")).length)
                .toBeGreaterThan(0);
        }, { configRoots: [{ name: "e273-damaged", folder: good }] });
    } finally {
        await removeFolder(base).catch(() => {});
    }
}

export default [
    test("Mneme starts with a missing root folder, shows it and removes it", missingFolder, { requires: ["mneme"] }),
    test("Mneme starts with a damaged index, moves it aside and rebuilds it", damagedIndex, { requires: ["mneme"] }),
];
