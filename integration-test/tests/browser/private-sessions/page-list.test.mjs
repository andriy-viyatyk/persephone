// The page list shows the address of a browser page that the agent may read, and nothing of a user's
// private page. The pages are loopback fixtures.
import { test } from "../../../lib/context.mjs";
import { withLinks, withServers } from "./helpers.mjs";

export default [
    test("page list: a user's Incognito page shows no address", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async ({ urlA, userOpen, newBrowserPage }) => {
                const before = (await ctx.app.pages.all).filter((page) => page.editor === "browser-view")
                    .map((page) => page.id);
                await userOpen(urlA);
                const userPage = await newBrowserPage(before);

                const line = (await ctx.call("pages.$describe")).children
                    .find((child) => child.summary.includes(`id=${userPage} `));
                ctx.expect(Boolean(line.restricted)).toBe(true);
                ctx.expect(line.summary.includes("address=")).toBe(false);
                ctx.expect(line.summary.includes("storage.html")).toBe(false);
                ctx.expect(line.summary.includes("us2550-a")).toBe(false);

                // The new page is the active one; `restricted` on the root's line says that this is the private page.
                const active = (await ctx.call("$describe")).children.find((child) => child.segment === ".page");
                ctx.expect(Boolean(active.restricted)).toBe(true);
                ctx.expect(active.summary.includes("address=")).toBe(false);
                ctx.expect(active.summary.includes("us2550-a")).toBe(false);

                const summary = await ctx.app.pages.findPage(userPage);
                ctx.expect(summary.title).toBe("Browser");
                ctx.expect("url" in summary).toBe(false);
            });
        });
    }, { requires: ["launch"] }),
];
