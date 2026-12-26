// A method of `pages` that opens a page returns its summary, and the page list tells browser pages apart.
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { fixturePage } from "../helpers.mjs";

/** Run `body`; the pages it lists in `owned` are closed afterwards. */
async function withOwnedPages(ctx, body) {
    const owned = [];
    const track = (page) => {
        if (page?.id) owned.push(page.id);
        return page;
    };
    try { await body(track); } finally { await closeOwnedPages(ctx, owned); }
}

const openIncognito = async (ctx, track, url) => track(await ctx.app.pages.showBrowserPage({ incognito: true, url }));

export default [
    test("page openers: showBrowserPage returns the page and its id drives it", async (ctx) => {
        await withOwnedPages(ctx, async (track) => {
            const url = fixturePage(ctx, "tabs", "tabs.html");
            const page = await openIncognito(ctx, track, url);
            ctx.expect(page?.kind).toBe("Page");
            ctx.expect(page.editor).toBe("browser-view");
            ctx.expect(page.openedByAgent).toBe(true);
            ctx.expect(page.url).toBe(url);
            await ctx.waitFor((active) => active.app.pages[page.id].editor.evaluate("document.body.innerText"),
                (text) => String(text).includes("tab"), { timeout: 15000 });
        });
    }),

    test("page openers: every opener returns the page that it opens", async (ctx) => {
        await withOwnedPages(ctx, async (track) => {
            const first = ctx.fixture("us-2665/first.txt");
            const second = ctx.fixture("us-2665/second.txt");
            await ctx.app.fs.write(first, "one\n");
            await ctx.app.fs.write(second, "two\n");

            const left = track(await ctx.app.pages.openDiff({ firstPath: first, secondPath: second }));
            ctx.expect(left?.filePath).toBe(first);
            const right = track(await ctx.app.pages.openUrl(second));
            ctx.expect(right?.filePath).toBe(second);

            ctx.expect(track(await ctx.app.pages.showSettingsPage())?.id).toBe("settings-page");
            ctx.expect(track(await ctx.app.pages.showSettingsPage())?.id).toBe("settings-page");
            ctx.expect(track(await ctx.app.pages.showToolsHubPage({ tab: "tools" }))?.id).toBe("tools-hub-page");
            ctx.expect(track(await ctx.app.pages.showAboutPage())?.id).toBe("about-page");
            ctx.expect(track(await ctx.app.pages.showMnemeConfigPage())?.id).toBe("mneme-config-page");
            ctx.expect(track(await ctx.app.pages.showMcpInspectorPage())?.editor).toBe("mcp-view");

            const url = fixturePage(ctx, "tabs", "tabs.html");
            const text = track(await ctx.app.pages.openUrl(url, { editor: "monaco" }));
            ctx.expect(text?.kind).toBe("Page");
            ctx.expect(text.editor).toBe("monaco");
            const web = track(await ctx.app.pages.openUrl(url));
            ctx.expect(web?.editor).toBe("browser-view");
        });
    }),

    test("page openers: openFileWithDialog returns the chosen page, and nothing when cancelled", async (ctx) => {
        await withOwnedPages(ctx, async (track) => {
            const file = ctx.fixture("us-2665/chosen.txt");
            await ctx.app.fs.write(file, "chosen\n");
            const dialog = { dialog: true };
            let round = 0;
            // The script keeps running behind the dialog and writes what the opener returned.
            const openAndAnswer = async (answer) => {
                round += 1;
                const out = ctx.fixture(`us-2665/result-${round}.json`);
                await ctx.app.fs.write(out, "");
                await ctx.call("script.execute", [
                    `const chosen = await app.pages.openFileWithDialog(); await app.fs.write(${JSON.stringify(out)}, JSON.stringify(chosen ?? "nothing"));`,
                ], dialog);
                await ctx.waitFor("dialogs.count", (count) => count === 1, dialog);
                if (answer === "Open") {
                    await ctx.call("window.screen.type", ['[data-name="open-url-input"]', file], dialog);
                }
                await ctx.call("dialogs[0].click", [answer], dialog);
                return JSON.parse(await ctx.waitFor(() => ctx.callText("fs.read", [out]), Boolean));
            };
            const opened = track(await openAndAnswer("Open"));
            ctx.expect(opened.filePath).toBe(file);
            ctx.expect(await openAndAnswer("Cancel")).toBe("nothing");
        });
    }),

    test("page openers: a script that ends with an opener prints the page summary", async (ctx) => {
        await withOwnedPages(ctx, async (track) => {
            const text = await ctx.script("return await app.pages.showSettingsPage()");
            track({ id: "settings-page" });
            const printed = JSON.parse(text);
            ctx.expect(printed.id).toBe("settings-page");
            ctx.expect(printed.kind).toBe("Page");
            ctx.expect(text.includes("callContext")).toBe(false);
        });
    }),

    test("page openers: the page list tells two browser pages apart and shows no query", async (ctx) => {
        await withOwnedPages(ctx, async (track) => {
            const shortUrl = `${fixturePage(ctx, "tabs", "tabs.html")}?token=secret-one#frag`;
            const longName = `${"long-name-".repeat(9)}end.html`;
            const longUrl = `${fixturePage(ctx, "tabs", longName)}?token=secret-two`;
            const short = await openIncognito(ctx, track, shortUrl);
            const long = await openIncognito(ctx, track, longUrl);
            const host = new URL(shortUrl).host;

            const lineOf = async (id) => (await ctx.call("pages.$describe")).children
                .map((child) => child.summary).find((summary) => summary.includes(`id=${id} `));
            const shortLine = await lineOf(short.id);
            const longLine = await lineOf(long.id);
            ctx.expect(shortLine).toContain(`address=${host}/browser/tabs/tabs.html`);
            ctx.expect(longLine).toContain(`address=${host}/browser/tabs/long-name-`);
            ctx.expect(longLine).toContain("…");
            ctx.expect(longLine).toContain("end.html");
            for (const line of [shortLine, longLine]) {
                ctx.expect(line.includes("secret")).toBe(false);
                ctx.expect(line.includes("?")).toBe(false);
                ctx.expect(line.includes("#")).toBe(false);
            }

            const active = (await ctx.call("$describe")).children.find((child) => child.segment === ".page").summary;
            ctx.expect(active).toContain(`address=${host}/browser/tabs/long-name-`);
            ctx.expect(active.includes("secret")).toBe(false);
        });
    }),
];
