// The help of a browser page lists its members in the order of the work, lists one of each pair of equal
// members, and explains the options of a member in that member's help.
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

const SHARED_GROUPS = [
    "Read; call these on this node, e.g. <this path>.snapshot()",
    "Act; locators and \"…\" options: click.$help",
    "Wait for something",
];
const BROWSER_GROUPS = [
    "Go to a page",
    SHARED_GROUPS[0],
    "Read the first match only",
    SHARED_GROUPS[1],
    SHARED_GROUPS[2],
    "Tabs, pop-ups and page dialogs",
    "Test tools, only on a page you opened or a test run adopted",
    "Site extension",
    "View, storage and browser controls",
];
const NAVIGATION_MEMBERS = ["navigateAndWait", "back", "forward", "reload", "waitForNavigation", "waitForURL"];

/** The member list of a `$help` text: the names outside every group, and each group with its names. */
function memberList(text) {
    const lines = text.split(/\r?\n/);
    const outside = [];
    const groups = [];
    let group;
    for (const line of lines.slice(lines.indexOf("members:") + 1)) {
        const title = /^ {2}(\S.*):$/.exec(line);
        if (title) {
            group = { title: title[1], names: [] };
            groups.push(group);
            continue;
        }
        const member = /^( {2}| {4})([A-Za-z]+)(\(| —| ->)/.exec(line);
        if (!member) continue;
        if (member[1].length === 4) group.names.push(member[2]);
        else outside.push({ name: member[2], after: groups.length });
    }
    const names = [...outside.map((entry) => entry.name), ...groups.flatMap((entry) => entry.names)];
    return { outside, groups, names };
}

async function withBrowserPage(ctx, body) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "observe-waits.html"), { incognito: true });
    const editor = `pages[${JSON.stringify(page.id)}].editor`;
    try {
        await body({ editor, help: (member) => ctx.callText(`${editor}.${member}.$help`) });
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

export default [
    test("browser help: groups in the order of the work", async (ctx) => {
        await withBrowserPage(ctx, async ({ editor }) => {
            const list = memberList(await ctx.callText(`${editor}.$help`));
            ctx.expect(list.groups.map((group) => group.title)).toEqual(BROWSER_GROUPS);
            // `id` and `name` stand before the first group, and so does `app`, which is listed while the page is
            // still probed for a model; the curated controls close the last one.
            ctx.expect(list.outside.filter((entry) => entry.name !== "app")).toEqual([{ name: "id", after: 0 }, { name: "name", after: 0 }]);
            ctx.expect(list.outside.every((entry) => entry.after === 0)).toBe(true);
            ctx.expect(list.groups.at(-1).names.slice(-2)).toEqual(["elements", "highlight"]);
            const groupOf = (name) => list.groups.find((group) => group.names.includes(name))?.title;
            const expected = ["navigateAndWait", "snapshot", "getText", "click", "waitFor", "dialogs", "route", "siteActions", "setViewport"];
            ctx.expect(expected.map(groupOf)).toEqual(BROWSER_GROUPS);
        });
    }),

    test("browser help: duplicates are unlisted and still work", async (ctx) => {
        await withBrowserPage(ctx, async ({ editor, help }) => {
            const { names } = memberList(await ctx.callText(`${editor}.$help`));
            ctx.expect(["wait", "waitForSelector", "exists"].filter((name) => names.includes(name))).toEqual([]);
            ctx.expect(["waitFor", "count", "getText", "innerText"].filter((name) => names.includes(name)).length).toBe(4);

            await ctx.call(`${editor}.wait`, [10]);
            await ctx.call(`${editor}.waitForSelector`, ["#status"]);
            ctx.expect(await ctx.call(`${editor}.exists`, ["#status"])).toBe(true);

            ctx.expect(await help("wait")).toContain("use waitFor({ time })");
            ctx.expect(await help("waitForSelector")).toContain("use waitFor({ selector");
            ctx.expect(await help("exists")).toContain("use count(");
            ctx.expect(await help("goto")).toContain("Same as navigateAndWait");
        });
    }),

    test("browser help: navigation members explain themselves", async (ctx) => {
        await withBrowserPage(ctx, async ({ editor, help }) => {
            for (const member of NAVIGATION_MEMBERS) {
                const text = await help(member);
                const missing = ["'domcontentloaded'", "{ url, status }", "default 10000", "tabId"].filter((part) => !text.includes(part));
                ctx.expect({ member, missing }).toEqual({ member, missing: [] });
            }
            const whole = await ctx.callText(`${editor}.$help`);
            const body = whole.slice(0, whole.indexOf("\nmembers:"));
            ctx.expect(body.includes("waitUntil is")).toBe(false);
        });
    }),

    test("browser help: options are in the member's help", async (ctx) => {
        await withBrowserPage(ctx, async ({ help }) => {
            const expected = {
                route: ["resourceTypes (a list", "delayMs }", "tabId"],
                setViewport: ["deviceScaleFactor defaults to 1", "tabId"],
                dialogs: ["Options: policy", "'manual'", "tabId"],
                waitFor: ["plain sleep in seconds", "tabId"],
                getText: ["Options: tabId"],
                clearViewport: ["Options: tabId"],
            };
            for (const [member, parts] of Object.entries(expected)) {
                const text = await help(member);
                ctx.expect({ member, missing: parts.filter((part) => !text.includes(part)) }).toEqual({ member, missing: [] });
            }
        });
    }),

    test("browser help: the app window has the three shared groups", async (ctx) => {
        const text = await ctx.callText("window.screen.$help");
        ctx.expect(memberList(text).groups.map((group) => group.title)).toEqual(SHARED_GROUPS);
        ctx.expect(text.includes("Go to a page")).toBe(false);
    }),
];
