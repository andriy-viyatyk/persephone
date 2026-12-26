// Every capability path that the call tree prints can be used.
import { test } from "../../../lib/context.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";

const BOARD = "capability-paths";
const PINNED = 'capabilities["test.paths.echo"].providers["Capability Paths"]';
const SESSION = 'capabilities["agent.session"]';

async function withBoard(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    try {
        await trustFixtureBoard(ctx, root);
        await ctx.waitFor(
            (active) => active.callText("capabilities.$help"),
            (help) => help.includes("test.paths.echo"),
            { timeout: 15000 },
        );
        await run();
    } finally {
        try {
            await ctx.app.boards.stopService(root);
            await ctx.waitFor(
                () => ctx.app.boards.list(),
                (boards) => boards.some((board) => samePath(board.root, root) && board.service?.state === "stopped"),
            );
        } catch { /* The service may not have started. */ }
        await untrustBoard(ctx, root);
    }
}

export default [
    test("capability paths: a pinned provider has no second providers", (ctx) => withBoard(ctx, async () => {
        const description = await ctx.call(`${PINNED}.$describe`);
        ctx.expect(description.members.map((member) => member.name).includes("providers")).toBe(false);
        ctx.expect((description.children ?? []).some((child) => child.path.endsWith(".providers"))).toBe(false);
        ctx.expect(await ctx.call(`${PINNED}.echo`, ["x"])).toEqual({ value: "x" });

        await ctx.expect.rejects(() => ctx.call(`${PINNED}.providers["Capability Paths"].echo`, ["x"]),
            { message: "already pinned" });

        const hits = await ctx.call("helpSearch", ["pin provider echo", 40]);
        ctx.expect(hits.length > 0).toBe(true);
        ctx.expect(hits.filter((hit) => hit.path.split(".providers[").length > 2).map((hit) => hit.path)).toEqual([]);
    }), { requires: ["launch"] }),

    test("capability paths: a name with a hyphen is printed in brackets", (ctx) => withBoard(ctx, async () => {
        const hyphen = `${SESSION}["list-sessions"]`;
        const description = await ctx.call(`${SESSION}.$describe`);
        const paths = (description.children ?? []).map((child) => child.path);
        ctx.expect(paths).toContain(hyphen);
        // Every printed child path is a path that the call tree reads.
        for (const path of paths) await ctx.call(`${path}.$describe`);

        const hits = await ctx.call("helpSearch", ["list-sessions", 20]);
        ctx.expect(hits.length > 0).toBe(true);
        ctx.expect(hits.filter((hit) => hit.path.includes(".list-sessions")).map((hit) => hit.path)).toEqual([]);

        ctx.expect(await ctx.callText(hyphen)).toContain("channel");
    }), { requires: ["launch"] }),
];
