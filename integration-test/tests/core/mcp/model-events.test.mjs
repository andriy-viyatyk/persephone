// An event that says "read this page's model again" goes only to a session that has read the model.
import { test } from "../../../lib/context.mjs";
import { McpClient } from "../../../lib/client.mjs";
import { createTimeouts, MCP_URL } from "../../../lib/config.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../browser/helpers.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const SHAPE = "shape changed";
const RELOADED = "board reloaded";

/** One MCP session of its own; its first call empties the backlog of events. */
async function withSessions(count, body) {
    const clients = [];
    try {
        for (let index = 0; index < count; index += 1) {
            const client = new McpClient(MCP_URL, createTimeouts());
            clients.push(client);
            await client.connect();
        }
        const sessions = clients.map((client) => async (path, args) => {
            const result = await client.rawCall(path, args, { maxLength: 100000 });
            const raw = JSON.stringify(result);
            const texts = result.content.filter((block) => block.type === "text").map((block) => block.text);
            if (result.isError) throw new Error(`${path}: ${texts.join("\n")}`);
            return {
                events: texts.filter((text) => text.startsWith("--- events ---")).join("\n"),
                body: texts.find((text) => !text.startsWith("--- ")) ?? "",
                leaked: ["_modelReads", "_eventCursor"].filter((field) => raw.includes(field)),
            };
        });
        for (const session of sessions) await session("version");
        await body(sessions);
    } finally {
        await Promise.allSettled(clients.map((client) => client.close()));
    }
}

/** The next reply of a session holds, or does not hold, an event with this text. */
async function next(ctx, session, text) {
    const answer = await session("version");
    ctx.expect(answer.leaked).toEqual([]);
    return answer.events.includes(text);
}

/** Run `change` and wait until the window has logged one more event of `kind` for the page. */
async function logged(ctx, pageId, kind, change) {
    const count = async (active) => (await active.call("events.recent", [200]))
        .filter((event) => event.kind === kind && event.path?.includes(pageId)).length;
    const before = await count(ctx);
    await change();
    await ctx.waitFor((active) => count(active), (now) => now > before, { timeout: 10000 });
}

const app = (pageId) => `pages[${JSON.stringify(pageId)}].editor.app`;

async function withShapeBoard(ctx, body) {
    const root = fixtureBoard(ctx, "model-events/shape-board");
    let board;
    try {
        await trustFixtureBoard(ctx, root);
        board = await openBoardPage(ctx, root);
        await ctx.waitFor(async (active) => {
            try { return await active.call(`${app(board.id)}.$describe`); } catch { return null; }
        }, Boolean, { timeout: 10000 });
        await body(board.id);
    } finally {
        await closeBoardPage(ctx, board?.id);
        await untrustBoard(ctx, root);
    }
}

export default [
    test("model events: only the session that read the model gets the shape event", async (ctx) => {
        await withShapeBoard(ctx, async (id) => {
            await withSessions(3, async ([reader, other, grower]) => {
                await reader(`${app(id)}.$describe`);
                // Neither lists more of the model than the `app` member line.
                await other(`pages[${JSON.stringify(id)}].editor.$help`);
                await other(`pages[${JSON.stringify(id)}].editor`);
                await logged(ctx, id, "shape-changed", () => grower(`${app(id)}.grow`, []));
                ctx.expect(await next(ctx, reader, SHAPE)).toBe(true);
                ctx.expect(await next(ctx, other, SHAPE)).toBe(false);
                ctx.expect((await other("events.recent", [50])).body).toContain(SHAPE);
                await other(`${app(id)}.$describe`);
                ctx.expect(await next(ctx, other, SHAPE)).toBe(false);
            });
        });
    }),

    test("model events: a read through script.execute counts", async (ctx) => {
        await withShapeBoard(ctx, async (id) => {
            await withSessions(2, async ([reader, grower]) => {
                await reader("script.execute", [`return await app.call(${JSON.stringify(`${app(id)}.$describe`)});`]);
                await logged(ctx, id, "shape-changed", () => grower(`${app(id)}.grow`, []));
                ctx.expect(await next(ctx, reader, SHAPE)).toBe(true);
            });
        });
    }),

    test("model events: wait skips the model of an unread page", async (ctx) => {
        await withShapeBoard(ctx, async (id) => {
            await withSessions(3, async ([reader, waiter, grower]) => {
                await reader(`${app(id)}.$describe`);
                const waiting = waiter("events.wait", [3000]);
                await grower("version");
                await logged(ctx, id, "shape-changed", () => grower(`${app(id)}.grow`, []));
                const unread = JSON.parse((await waiting).body);
                ctx.expect(unread.event?.kind === "shape-changed").toBe(false);
                // The same event is there for the session that read the model, and recent keeps it for all.
                const read = JSON.parse((await reader("events.wait", [3000])).body);
                ctx.expect(read.event?.kind).toBe("shape-changed");
                ctx.expect((await waiter("events.recent", [50])).body).toContain(SHAPE);
            });
        });
    }),

    test("model events: a reload event follows the same rule", async (ctx) => {
        await withShapeBoard(ctx, async (id) => {
            await withSessions(3, async ([reader, other, reloader]) => {
                await reader(`${app(id)}.$describe`);
                await logged(ctx, id, "board-reloaded", () => reloader(`pages[${JSON.stringify(id)}].editor.reload`, []));
                ctx.expect(await next(ctx, reader, RELOADED)).toBe(true);
                ctx.expect(await next(ctx, other, RELOADED)).toBe(false);
            });
        });
    }),

    test("model events: a browser page model follows the same rule", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-models", "page-model.html"));
        try {
            await ctx.waitFor(async (active) => {
                try { return await active.call(`${app(page.id)}.$describe`); } catch { return null; }
            }, Boolean, { timeout: 10000 });
            await withSessions(3, async ([reader, other, grower]) => {
                await reader(`${app(page.id)}.$describe`);
                await logged(ctx, page.id, "shape-changed", () => grower(
                    `pages[${JSON.stringify(page.id)}].editor.evaluate`, ["() => window.__grow()"]));
                ctx.expect(await next(ctx, reader, SHAPE)).toBe(true);
                ctx.expect(await next(ctx, other, SHAPE)).toBe(false);
            });
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),
];
