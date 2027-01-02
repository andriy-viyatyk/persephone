import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedSample } from "../helpers.mjs";

const samplePath = "sqlite-viewer/sample.db";

async function waitForDatabase(ctx, pageId) {
    return ctx.waitFor(
        async (activeContext) => {
            try {
                return await activeContext.app.pages[pageId].editor.app.getStats();
            } catch {
                return null;
            }
        },
        (stats) => stats?.tableCount === 2,
        { timeout: 15000 },
    );
}

function sha256(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}

export default [
    test("opens the sample and lists its tables in the model and Tables view", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            const pageId = handle.id;
            const stats = await waitForDatabase(ctx, pageId);
            ctx.expect(stats.tableCount).toBe(2);

            const result = await ctx.app.pages[pageId].editor.app.getTables();
            const tables = result.tables.map(({ name, type, rowCount }) => ({ name, type, rowCount }));
            tables.sort((left, right) => left.name.localeCompare(right.name));
            ctx.expect(tables).toEqual([
                { name: "authors", type: "table", rowCount: 3 },
                { name: "books", type: "table", rowCount: 3 },
            ]);

            const editor = ctx.app.pages[pageId].editor;
            const tabs = await editor.tabs;
            ctx.expect(tabs.some((tab) => tab.id === "board-secondary:tables" && tab.title === "Tables")).toBe(true);
            await editor.switchTab("board-secondary:tables");
            const snapshot = await editor.snapshot();
            ctx.expect(snapshot).toContain("authors");
            ctx.expect(snapshot).toContain("books");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("returns the expected SELECT rows", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            await waitForDatabase(ctx, handle.id);

            const result = await ctx.app.pages[handle.id].editor.app.query(
                "SELECT id, name FROM authors ORDER BY id",
                { format: "rows" },
            );
            ctx.expect(result.columns).toEqual(["id", "name"]);
            ctx.expect(result.rows).toEqual([
                { row: 1, cells: [1, "Sample Author 1"] },
                { row: 2, cells: [2, "Sample Author 2"] },
                { row: 3, cells: [3, "Sample Author 3"] },
            ]);
            ctx.expect(result.rowCount).toBe(3);
            ctx.expect(result.totalRows).toBe(3);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("reports an invalid SELECT as an error", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            await waitForDatabase(ctx, handle.id);

            await ctx.expect.rejects(() => ctx.app.pages[handle.id].editor.app.query("SELECT * FROM no_such_table"));
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("refuses writes and leaves the database bytes unchanged", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            await waitForDatabase(ctx, handle.id);
            const beforeHash = sha256(await readFile(handle.file));

            let writeError = null;
            try {
                await ctx.app.pages[handle.id].editor.app.query(
                    "UPDATE authors SET name = 'Changed' WHERE id = 1",
                );
            } catch (error) {
                writeError = error;
            }
            const writeMessage = typeof writeError?.message === "string" ? writeError.message : String(writeError);
            ctx.expect(writeMessage.toLowerCase().includes("readonly database")).toBe(true);

            const result = await ctx.app.pages[handle.id].editor.app.query(
                "SELECT id, name FROM authors WHERE id = 1",
                { format: "rows" },
            );
            ctx.expect(result.rows).toEqual([{ row: 1, cells: [1, "Sample Author 1"] }]);
            const afterHash = sha256(await readFile(handle.file));
            ctx.expect(afterHash).toBe(beforeHash);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("shows a table that is chosen in the Tables view", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            await waitForDatabase(ctx, handle.id);
            const { editor } = ctx.app.pages[handle.id];

            await editor.switchTab("board-secondary:tables");
            await editor.click('#tables [data-name="books"]');
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[handle.id].editor.app.getStats(),
                (stats) => stats?.onScreen?.sql === 'SELECT * FROM "books" LIMIT 1000',
            );
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[handle.id].editor.evaluate(
                    "() => document.querySelector('#tables [aria-selected=\"true\"]')?.dataset.name ?? null",
                ),
                (name) => name === "books",
            );
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("lists the tables also when the Tables view loads after the database is open", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            await waitForDatabase(ctx, handle.id);
            const { editor } = ctx.app.pages[handle.id];

            await editor.switchTab("board-secondary:tables");
            await editor.evaluate("() => { window.isOldPage = true; setTimeout(() => location.reload(), 50); return true; }");
            await ctx.waitFor(
                async (activeContext) => {
                    try {
                        return await activeContext.app.pages[handle.id].editor.evaluate(
                            "() => window.isOldPage ? null : [...document.querySelectorAll('#tables [data-name]')].map((row) => row.dataset.name).sort()",
                        );
                    } catch {
                        return null; // the frame is loading
                    }
                },
                (names) => JSON.stringify(names) === JSON.stringify(["authors", "books"]),
            );
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("keeps both values of columns with the same name, and large whole numbers", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            await waitForDatabase(ctx, handle.id);

            const result = await ctx.app.pages[handle.id].editor.app.query(
                "SELECT 'left' AS x, 'right' AS x, 9007199254740993 AS big, 5 AS small",
                { format: "rows" },
            );
            ctx.expect(result.columns).toEqual(["x", "x", "big", "small"]);
            ctx.expect(result.rows).toEqual([{ row: 1, cells: ["left", "right", "9007199254740993", 5] }]);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("stops a running query and answers the next one", async (ctx) => {
        let handle;
        try {
            handle = await openPublishedSample(ctx, "sqlite-viewer", samplePath);
            await waitForDatabase(ctx, handle.id);
            const { editor } = ctx.app.pages[handle.id];

            await ctx.set(
                `pages[${JSON.stringify(handle.id)}].editor.app.sql`,
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000000000) SELECT count(*) FROM n",
            );
            await editor.click("#run");
            await editor.click("#stop"); // it is there as soon as the query takes long
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[handle.id].editor.app.getStats(),
                (stats) => !stats?.queryRunning,
            );

            const result = await editor.app.query("SELECT count(*) AS books FROM books", { format: "rows" });
            ctx.expect(result.rows).toEqual([{ row: 1, cells: [3] }]);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),
];
