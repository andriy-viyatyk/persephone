// window.screen follows the access rule of the pages that it shows, and help below a refused node is
// answered without a word about the user's private page.
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../helpers.mjs";
import { MARKER, mainScript, viewSource, withLinks, withServers } from "./helpers.mjs";

const PAGE_TITLE = "US-2479";
const REFUSED = "Refused now";

/** Everything the agent gets for one call. */
async function reply(ctx, path, args) {
    const result = await ctx._getClient().rawCall(path, args, { maxLength: 100000 });
    return {
        text: result.content.map((block) => block.text ?? `[${block.type}]`).join("\n"),
        isError: Boolean(result.isError),
        hasImage: result.content.some((block) => block.type === "image"),
    };
}

/** The reply of a help call: answered, and it says that the node is refused. */
async function help(ctx, path) {
    const answer = await reply(ctx, path);
    ctx.expect({ path, error: answer.isError ? answer.text : "" }).toEqual({ path, error: "" });
    return answer.text;
}

const scriptOutcome = async (ctx, code) => (await ctx.app.script.execute(
    `try { return String(await ${code}); } catch (error) { return error.code ?? String(error.message); }`)).text;

const agentPage = (ctx) => openBrowserPage(ctx, fixturePage(ctx, "profiles", "storage.html"), { incognito: true });

/** The user's own Incognito page on the loopback page, loaded and in front. */
async function userPage(ctx, { userOpen, newBrowserPage, urlA }) {
    const before = (await ctx.app.pages.all).map((page) => page.id);
    await userOpen(urlA);
    const id = await newBrowserPage(before);
    await ctx.waitFor(() => mainScript(ctx, `return electron.webContents.getAllWebContents()
        .some((c) => c.getURL() === ${JSON.stringify(urlA)} && !c.isLoading());`), Boolean, { timeout: 15000 });
    await ctx.app.pages.showPage(id);
    return id;
}

const withUserPage = (ctx, body) => withServers(ctx, async ({ direct, pageUrl, owned }) => {
    await withLinks(ctx, owned, async (links) => {
        await body({ links, owned, secrets: [MARKER, String(direct.port), PAGE_TITLE, pageUrl] });
    }, [pageUrl, `${pageUrl}&second=1`]);
});

export default [
    test("window screen: a visible private page of the agent is allowed", async (ctx) => {
        const agent = await agentPage(ctx);
        try {
            await activatePage(ctx, agent.id);
            ctx.expect(await ctx.callText("window.screen.snapshot", [])).toContain("Browser (agent)");
            ctx.expect((await reply(ctx, "window.screen.screenshot", [])).hasImage).toBe(true);
            ctx.expect((await reply(ctx, "window.screen.click.$help")).isError).toBe(false);
            ctx.expect((await reply(ctx, "window.screen.recording.state")).isError).toBe(false);
            ctx.expect(await scriptOutcome(ctx, `app.window.screen.evaluate("1+1")`)).toBe("2");
        } finally {
            await closeBrowserPage(ctx, agent);
        }
    }),

    test("window screen: a user's private page refuses the window, also beside a page of the agent", async (ctx) => {
        const agent = await agentPage(ctx);
        try {
            await withUserPage(ctx, async ({ links, secrets }) => {
                const userId = await userPage(ctx, links);
                await ctx.expect.rejects(() => ctx.call("window.screen.snapshot", []), { message: "private page" });
                await ctx.app.pages.group(agent.id, userId);
                await ctx.app.pages.showPage(agent.id);
                await ctx.expect.rejects(() => ctx.call("window.screen.snapshot", []), { message: "private page" });
                await ctx.expect.rejects(() => ctx.call("window.screen.screenshot", []), { message: "private page" });
                ctx.expect(await scriptOutcome(ctx, `app.window.screen.evaluate("1+1")`)).toBe("private-page");
                // The agent's own page stays readable; what it says of its partner holds nothing of it.
                for (const path of [`pages["${agent.id}"].$help`, `pages["${agent.id}"].$describe`,
                    `pages["${agent.id}"].grouped.editor.$help`]) {
                    const text = await help(ctx, path);
                    ctx.expect({ path, leaked: secrets.filter((secret) => text.includes(secret)) }).toEqual({ path, leaked: [] });
                }
                await ctx.app.pages.ungroup(agent.id);
            });
        } finally {
            await closeBrowserPage(ctx, agent);
        }
    }, { requires: ["launch"] }),

    test("window screen: help below a refused node shows nothing of the page", async (ctx) => {
        await withUserPage(ctx, async ({ links, owned, secrets }) => {
            const userId = await userPage(ctx, links);
            const page = `pages[${JSON.stringify(userId)}]`;
            const count = (await ctx.app.pages.all).length;
            const said = [];
            const ask = async (path) => {
                const text = await help(ctx, path);
                said.push(text);
                return text;
            };

            for (const path of [
                "window.screen.click.$help", "window.screen.click.$describe", "window.screen[\"click\"].$help",
                "windows[0].window.screen.click.$help", "window.screen.recording.start.$help",
                "window.screen.recording.state.$help",
            ]) ctx.expect(await ask(path)).toContain(REFUSED);
            const recording = await ask("window.screen.recording.$help");
            ctx.expect(recording).toContain(REFUSED);
            ctx.expect(recording).toContain("start(");
            ctx.expect(await ask("window.screen.recording.$describe")).toContain("\"restricted\"");

            const editor = await ask(`${page}.editor.$help`);
            ctx.expect(editor).toContain(REFUSED);
            ctx.expect(editor).toContain("snapshot(");
            // The static rows are listed in the same groups as the rows of an open page.
            ctx.expect(editor).toContain("Go to a page:");
            ctx.expect(editor).toContain("Test tools, only on a page you opened");
            ctx.expect(/^\s*app(\s|$)/m.test(editor)).toBe(false);
            for (const path of [
                `${page}.editor.$describe`, `${page}["editor"].$help`, `${page}.editor.snapshot.$help`,
                `${page}.editor.tabs[0].$help`, `${page}.editor["tabs"][0].$help`, `${page}.editor.url.$help`,
                `${page}.editor["url"].$describe`, `${page}.data.x.$help`, `${page}.grouped.$help`,
                `${page}.grouped.editor.$help`, `${page}.content.$help`, `pages.activePage.editor.$help`,
                "page.editor.$describe", `windows[0].${page}.editor.$help`, `${page}["grouped"]["editor"].url.$help`,
                `${page}.editor.elements.$help`, `${page}.editor.highlight.$help`, `${page}.editor.storage.set.$help`,
                `${page}.tab.$help`, `${page}.editorSwitches.$help`, `${page}.panels.explorer.$help`,
                `${page}.runScript.$help`, `${page}.title.$describe`, `${page}.editor.goto.$help`,
            ]) {
                // `$help` says it in words; `$describe` of a node carries it as `restricted`.
                const text = await ask(path);
                ctx.expect({ path, refused: text.includes(REFUSED) || text.includes("\"restricted\"") })
                    .toEqual({ path, refused: true });
            }

            // Unknown names, `app` included (the static rows have no model): the library's own error.
            for (const path of [`${page}.editor.snapshop.$help`, `${page}.editor.app.$help`, `${page}.editor.app.x.$describe`,
                `${page}.editor.storage.items.$help`]) {
                const unknown = await reply(ctx, path);
                said.push(unknown.text);
                ctx.expect({ path, isError: unknown.isError }).toEqual({ path, isError: true });
            }

            ctx.expect((await ctx.app.pages.all).length).toBe(count);
            ctx.expect(secrets.filter((secret) => said.some((text) => text.includes(secret)))).toEqual([]);

            // Everything that is not a question for help is refused as before.
            for (const [path, args] of [
                [`${page}.editor.snapshot`, []], [`${page}.editor.url`], [`${page}.editor.query("body").$help`],
                [`${page}.grouped`], [`${page}.editor`], ["window.screen.click", ["body"]],
            ]) {
                const answer = await reply(ctx, path, args);
                ctx.expect({ path, refused: answer.isError && /private (page|.*mode)|Incognito or Tor/i.test(answer.text) })
                    .toEqual({ path, refused: true });
            }

            // A session-only page of the user does not tell which editor it has.
            const sourceId = await viewSource(ctx, owned, userId);
            const source = `pages[${JSON.stringify(sourceId)}]`;
            await ctx.app.pages.showPage(sourceId);
            for (const path of [`${source}.editor.$help`, `${source}.editor.$describe`, `${source}.editor.getText.$help`,
                `${source}.content.$help`, `${source}.tab.$help`]) {
                const text = await help(ctx, path);
                ctx.expect(text.includes(REFUSED) || text.includes("\"restricted\"")).toBe(true);
                ctx.expect([MARKER, "monaco", "TextEditor", PAGE_TITLE].filter((secret) => text.includes(secret))).toEqual([]);
            }
        });
    }, { requires: ["launch"] }),

    test("window screen: a board screenshot is refused under a user's private popover", async (ctx) => {
        const root = fixtureBoard(ctx, "model-events/shape-board");
        let board;
        try {
            await trustFixtureBoard(ctx, root);
            board = await openBoardPage(ctx, root);
            const shot = `pages[${JSON.stringify(board.id)}].editor.screenshot`;
            ctx.expect((await reply(ctx, shot, [])).hasImage).toBe(true);
            await withUserPage(ctx, async ({ links }) => {
                const userId = await userPage(ctx, links);
                await ctx.app.pages.pinTab(userId, "right");
                try {
                    await ctx.app.pages.showPage(board.id);
                    await ctx.app.pages.openPopover(userId);
                    await ctx.expect.rejects(() => ctx.call(shot, []), { message: "private page" });
                    ctx.expect(await scriptOutcome(ctx,
                        `app.pages.findPage(${JSON.stringify(board.id)}).editor.screenshot()`)).toBe("private-page");
                    await ctx.app.pages.closePopover();
                    ctx.expect((await reply(ctx, shot, [])).hasImage).toBe(true);
                } finally {
                    await ctx.app.pages.closePopover();
                    await ctx.app.pages.unpinTab(userId);
                }
            });
        } finally {
            await closeBoardPage(ctx, board?.id);
            await untrustBoard(ctx, root);
        }
    }, { requires: ["launch"] }),

    test("window screen: help below an untrusted board is answered", async (ctx) => {
        const root = fixtureBoard(ctx, "model-events/shape-board");
        const known = new Set((await ctx.app.pages.all).map((page) => page.id));
        let id;
        try {
            await ctx.app.boards.openBoard(root);
            const pages = await ctx.waitFor((active) => active.app.pages.all,
                (items) => items.some((page) => !known.has(page.id) && page.editor === "board-view"));
            id = pages.find((page) => !known.has(page.id) && page.editor === "board-view").id;
            const editor = `pages[${JSON.stringify(id)}].editor`;
            for (const path of [`${editor}.snapshot.$help`, `${editor}.tabs[0].$help`]) {
                ctx.expect(await help(ctx, path)).toContain(REFUSED);
            }
            const refused = await reply(ctx, `${editor}.snapshot`, []);
            ctx.expect(refused.isError && refused.text.includes("Trust this board")).toBe(true);
        } finally {
            await closeBoardPage(ctx, id);
        }
    }),
];
