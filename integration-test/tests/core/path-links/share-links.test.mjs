// `file://` links to a network share (US-2568). The only "share" is the admin share of this computer,
// `\\127.0.0.1\C$`, over the test's own work folder: no other computer is contacted.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import { isWindows } from "../../../../src/shared/platform.ts";
import { test } from "../../../lib/context.mjs";
import { makePng } from "../../editors/helpers.mjs";
import { closePagesCreatedSince } from "../../helpers/shell-helpers.mjs";

const WAIT = { timeout: 15000 };
const HOST = "127.0.0.1";
const page = (id, member) => `pages[${JSON.stringify(id)}].${member}`;

const segments = (local) => local.slice(3).split("\\").map(encodeURIComponent).join("/");
const uncPath = (local) => `\\\\${HOST}\\${local[0]}$\\${local.slice(3)}`;
const uncUrl = (local) => `file://${HOST}/${local[0]}$/${segments(local)}`;

/** A fresh folder of this test on the system drive; its pages are closed and the recent list is put back. */
async function withCase(ctx, name, body) {
    const base = path.resolve(ctx.fixture(`us-2568/${name}`));
    if (isWindows) ctx.expect(base.slice(0, 3).toUpperCase()).toBe("C:\\");
    const known = new Set((await ctx.app.pages.all).map((item) => item.id));
    await ctx.app.recent.load();
    const recent = await ctx.app.recent.files;
    await rm(base, { recursive: true, force: true });
    await mkdir(base, { recursive: true });
    if (isWindows) {
        // A machine without the share fails here rather than passing a test that reads nothing.
        await writeFile(path.join(base, "share.txt"), "share");
        ctx.expect(await readFile(uncPath(path.join(base, "share.txt")), "utf8")).toBe("share");
    }
    try {
        await body(base, known);
    } finally {
        try { await closePagesCreatedSince(ctx, known); } catch { /* cleanup must not hide the failure */ }
        await ctx.app.recent.clear();
        for (const file of [...recent].reverse()) await ctx.app.recent.add(file);
    }
}

const waitForFile = async (ctx, expected, message) => {
    const pages = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => item.filePath === expected), { ...WAIT, message });
    return pages.find((item) => item.filePath === expected).id;
};

const waitForContent = (ctx, known, expected) => ctx.waitFor(async (active) => {
    for (const item of await active.app.pages.all) {
        if (known.has(item.id)) continue;
        if (await active.callText(page(item.id, "content")).catch(() => "") === expected) return item.id;
    }
    return null;
}, Boolean, { ...WAIT, message: `No page shows ${JSON.stringify(expected)}` });

async function makeZip(file, entries) {
    const zip = new JSZip();
    for (const [name, data] of Object.entries(entries)) zip.file(name, data);
    await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }));
}

export default [
    test("a file link with a host opens the file on the share", async (ctx) => {
        await withCase(ctx, "open", async (base) => {
            const file = path.join(base, "page two.md");
            await writeFile(file, "on the share\n");
            await ctx.app.pages.openUrl(uncUrl(file));
            const id = await waitForFile(ctx, uncPath(file), "The file on the share did not open");
            ctx.expect(await ctx.callText(page(id, "content"))).toBe("on the share\n");
        });
    }, { requires: ["windows"] }),

    test("a relative link in Markdown on a share opens in the same page", async (ctx) => {
        await withCase(ctx, "markdown", async (base) => {
            await writeFile(path.join(base, "index.md"), "[next](page%20two.md)\n");
            await writeFile(path.join(base, "page two.md"), "# Two\n");
            const opened = await ctx.app.pages.openFile(uncPath(path.join(base, "index.md")));
            await ctx.app.pages[opened.id].editorSwitches.switchTo("md-view");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => {
                const link = document.querySelector('[data-page-id="${opened.id}"] [data-name="markdown-scroll"] a[href]');
                if (!link) return false;
                link.click();
                return true;
            }`), Boolean, { ...WAIT, message: "The link is not rendered" });
            const target = uncPath(path.join(base, "page two.md"));
            await ctx.waitFor((active) => active.app.pages[opened.id].filePath, (value) => value === target,
                { ...WAIT, message: "The link did not open page two.md" });
        });
    }, { requires: ["windows"] }),

    test("a local file URL gives a native path and keeps archive entry slashes", async (ctx) => {
        await withCase(ctx, "local", async (base, known) => {
            const file = path.join(base, "local file.txt");
            await writeFile(file, "local\n");
            await ctx.app.pages.openUrl(pathToFileURL(file).href);
            await waitForFile(ctx, file, "The file URL did not give the native path");

            const first = path.join(base, "a.zip");
            const second = path.join(base, "b.zip");
            await makeZip(first, { "dir/x.txt": "entry of a\n" });
            await makeZip(second, { "dir/x.txt": "entry of b\n" });
            await ctx.app.pages.openUrl(`${pathToFileURL(first).href}!dir/x.txt`);
            await waitForContent(ctx, known, "entry of a\n");
            // Two slashes and a drive letter: the form that Node also reads as a local path.
            await ctx.app.pages.openUrl(`file://${pathToFileURL(second).href.slice("file:///".length)}!dir/x.txt`);
            await waitForContent(ctx, known, "entry of b\n");
        });
    }, { requires: ["windows"] }),

    // The guard of US-2568 returns early; this is the same tile whose read fails on the local disk.
    test("a tile with an archive image that cannot be read leaves the app working", async (ctx) => {
        await withCase(ctx, "broken-tile", async (base) => {
            const archive = path.join(base, `pics-${Date.now()}.zip`);
            await makeZip(archive, { "a.png": makePng(32, 32) });
            const tile = (id, title, imgSrc) => ({ id, title, href: `https://example.com/${id}`, category: "Pics", tags: [], imgSrc });
            const collection = path.join(base, "tiles.link.json");
            await writeFile(collection, JSON.stringify({
                links: [tile("broken", "Broken image", `${archive}!missing.png`), tile("local", "Local image", `${archive}!a.png`)],
                state: { categoryViewMode: { Pics: "tiles-landscape" } },
            }, null, 2) + "\n");
            const opened = await ctx.app.pages.openFile(collection);
            await ctx.app.pages[opened.id].editorSwitches.switchTo("link-view");
            await ctx.app.window.screen.click('text="Pics"');
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector(
                '[data-page-id="${opened.id}"] [data-name="link-tile"] img[src^="blob:"]'))`), Boolean,
                { ...WAIT, message: "The local image did not show" });
        });
    }),

    test("a tile does not read an archive on a share", async (ctx) => {
        await withCase(ctx, "tile", async (base) => {
            // A new name in every run: the app remembers the images it has read.
            const archive = path.join(base, `pics-${Date.now()}.zip`);
            await makeZip(archive, { "a.png": makePng(32, 32) });
            const tile = (id, title, imgSrc) => ({ id, title, href: `https://example.com/${id}`, category: "Pics", tags: [], imgSrc });
            const collection = path.join(base, "tiles.link.json");
            // The tile of the share comes first, so its image is asked for first.
            await writeFile(collection, JSON.stringify({
                links: [
                    tile("share", "On a share", `${uncUrl(archive)}!a.png`),
                    tile("local", "Local image", `${archive}!a.png`),
                ],
                state: { categoryViewMode: { Pics: "tiles-landscape" } },
            }, null, 2) + "\n");
            const opened = await ctx.app.pages.openFile(collection);
            await ctx.app.pages[opened.id].editorSwitches.switchTo("link-view");
            await ctx.app.window.screen.click('text="Pics"');
            const images = () => ctx.app.window.screen.evaluate(`() => Object.fromEntries(Array.from(document.querySelectorAll(
                '[data-page-id="${opened.id}"] [data-name="link-tile"]')).filter((tile) => tile.checkVisibility()).map((tile) => [
                    ["On a share", "Local image"].find((title) => tile.textContent.includes(title)),
                    Boolean(tile.querySelector('img[src^="blob:"]')),
                ]))`);
            await ctx.waitFor(images, (value) => value["Local image"] === true, { ...WAIT, message: "The local image did not show" });
            // Time for the other read to finish: a few round trips to the app.
            for (let index = 0; index < 10; index++) await ctx.app.pages.all;
            ctx.expect(await images()).toEqual({ "On a share": false, "Local image": true });
        });
    }, { requires: ["windows"] }),
];
