import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { clickElement, openLinksPage } from "../../editors/links/helpers.mjs";
import { findTreeRowRef, mustCall, openRootPage, withRoot, writeFile } from "./helpers.mjs";

// EPIC-285: every Mneme document can be linked, whatever its name is, and old links keep working.

const ROOT = "e285-links";

/** Each document has its own content and heading, so a wrong document is seen. */
const documentText = (heading, extra = "") => `# ${heading}\n\nText of ${heading}. ${extra}\n`;

const AWKWARD = ["C# notes.md", "My Note (draft).md", "100% done.md", "a%20b.md", "a b.md", "Мій запис.md"];
const headingOf = (name) => `Heading of ${name.replace(/[#%()]/gu, "").replace(".md", "")}`;

const link = (address) => `mneme://${address.replace(/[ %#?()]/gu, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

const seed = (documents) => async (folder) => {
    for (const [name, text] of Object.entries(documents)) await writeFile(path.join(folder, name), text);
};

const awkwardDocuments = () => Object.fromEntries(AWKWARD.map((name) => [name, documentText(headingOf(name))]));

const allPages = (ctx) => ctx.app.pages.all;
const contentOf = (ctx, pageId) => ctx.callText(`pages[${JSON.stringify(pageId)}].content`, undefined, { maxLength: 100000 });

/** Wait for a page of the document `name` that shows `text`; returns its page id. */
async function waitForDocument(ctx, name, text) {
    let seen = [];
    let found;
    await ctx.waitFor(
        async (active) => {
            seen = [];
            for (const page of await allPages(active)) {
                if (!page.title.includes(name)) {
                    seen.push(page.title);
                    continue;
                }
                const content = await contentOf(active, page.id).catch((error) => String(error.message));
                seen.push(`${page.title}: ${content.slice(0, 400)}`);
                if (content === text) found = page.id;
            }
            return found;
        },
        Boolean,
        { timeout: 15000, message: `"${name}" did not open with its content` },
    ).catch((error) => {
        throw new Error(`${error.message}; pages: ${JSON.stringify(seen)}`);
    });
    return found;
}

async function openFromTree(ctx, rootPageId, name) {
    await ctx.app.pages.showPage(rootPageId);
    await ctx.app.window.screen.click({ ref: await findTreeRowRef(ctx, name) });
}

const anchor = (scope, text) => ({
    find: `Array.from(document.querySelectorAll(${JSON.stringify(`${scope} a`)})).find((a) => a.checkVisibility({ checkVisibilityCSS: true }) && a.textContent.trim() === ${JSON.stringify(text)})`,
    label: `link ${text}`,
});

async function treeOpensEveryName(ctx) {
    const documents = awkwardDocuments();
    await withRoot(ctx, "e285", ROOT, seed({ ...documents, "C.md": documentText("Wrong C"), C: "wrong C\n" }), async () => {
        const rootPageId = await openRootPage(ctx, ROOT);
        const opened = [];
        for (const name of AWKWARD) {
            await openFromTree(ctx, rootPageId, name);
            const pageId = await waitForDocument(ctx, name, documents[name]);
            const page = (await allPages(ctx)).find((entry) => entry.id === pageId);
            opened.push({ title: page.title, filePath: await ctx.app.pages[pageId].filePath });
        }
        ctx.expect(opened).toEqual(AWKWARD.map((name) => ({ title: name, filePath: link(`${ROOT}/${name}`) })));
    });
}

async function searchResultOpens(ctx) {
    const names = ["My Note (draft).md", "C# notes.md"];
    const documents = Object.fromEntries(names.map((name) => [name, documentText(headingOf(name), "quincefruit")]));
    await withRoot(ctx, "e285", ROOT, seed(documents), async () => {
        const rootPageId = await openRootPage(ctx, ROOT);
        const editor = ctx.app.pages[rootPageId].editor;
        await editor.setMode("text");
        await editor.setQuery("quincefruit");
        await ctx.waitFor(
            async () => {
                await editor.runSearch();
                return (await editor.results) ?? [];
            },
            (results) => results.length === names.length,
            { timeout: 30000, message: "text search does not find both documents" },
        );
        for (const name of names) {
            await ctx.app.pages.showPage(rootPageId);
            await clickElement(ctx, anchor('[data-name="mneme-search-results"]', headingOf(name)));
            await waitForDocument(ctx, name, documents[name]);
        }
    });
}

async function oldLinksOpen(ctx) {
    const documents = {
        "C# notes.md": documentText("Sharp"),
        "x%20y.md": documentText("Literal percent"),
        "My Note.md": documentText("Plain note"),
    };
    const links = [
        ["raw sharp", `mneme://${ROOT}/C# notes.md`, "C# notes.md"],
        ["literal percent", `mneme://${ROOT}/x%20y.md`, "x%20y.md"],
        ["raw space", `mneme://${ROOT}/My Note.md`, "My Note.md"],
        ["encoded space", `mneme://${ROOT}/My%20Note.md`, "My Note.md"],
    ];
    const content = JSON.stringify({
        links: links.map(([title, href], index) => ({ id: `l${index}`, title, href, category: "", tags: [] })),
        state: {},
    }, null, 2) + "\n";
    await withRoot(ctx, "e285", ROOT, seed(documents), async () => {
        const collection = await openLinksPage(ctx, "e285/old-links", "old.link.json", content);
        for (const [title, , name] of links) {
            await ctx.app.pages.showPage(collection.id);
            const row = `Array.from(document.querySelectorAll('[data-name="link-row"]')).find((r) => r.checkVisibility({ checkVisibilityCSS: true }) && r.innerText.split("\\n").map((l) => l.trim()).includes(${JSON.stringify(title)}))`;
            // A double click opens a list row; a single one selects it.
            await clickElement(ctx, { find: row, label: title }, { clickCount: 2 });
            await waitForDocument(ctx, name, documents[name]);
        }
        // The raw and the encoded link of one document are one page.
        ctx.expect((await allPages(ctx)).filter((page) => page.title === "My Note.md").length).toBe(1);
    });
}

async function linksInsideDocument(ctx) {
    const filler = "A filler line.\n\n".repeat(80);
    const documents = {
        "index.md": "# Index\n\n[draft](<My Note (draft).md>)\n\n[sharp](C%23%20notes.md#second)\n\n[percent](<100% done.md>)\n",
        "My Note (draft).md": documentText("Draft"),
        "C# notes.md": `# Sharp\n\n${filler}## Second\n\n${filler}`,
        "100% done.md": documentText("Done"),
    };
    await withRoot(ctx, "e285", ROOT, seed(documents), async () => {
        const rootPageId = await openRootPage(ctx, ROOT);
        const follow = async (text, name) => {
            await openFromTree(ctx, rootPageId, "index.md");
            await waitForDocument(ctx, "index.md", documents["index.md"]);
            // The minimap holds a copy of the text; the document's own link comes first.
            await clickElement(ctx, anchor('[data-name="markdown-scroll"]', text), { nth: 0 });
            return waitForDocument(ctx, name, documents[name]);
        };
        await follow("draft", "My Note (draft).md");
        const sharp = await follow("sharp", "C# notes.md");
        await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => {
            const scroll = document.querySelector('[data-page-id="${sharp}"] [data-name="markdown-scroll"]');
            const target = Array.from(scroll?.querySelectorAll("h2") ?? []).find((h) => h.textContent.trim() === "Second");
            return target ? Math.abs(target.getBoundingClientRect().top - scroll.getBoundingClientRect().top) : -1;
        }`), (distance) => distance >= 0 && distance < 40, { timeout: 5000, message: "the link does not scroll to Second" });
        await follow("percent", "100% done.md");
    });
}

async function savedAndRefreshed(ctx) {
    const name = "C# notes.md";
    const text = documentText("Sharp");
    await withRoot(ctx, "e285", ROOT, seed({ [name]: text }), async ({ agent, folder }) => {
        const file = path.join(folder, name);
        const rootPageId = await openRootPage(ctx, ROOT);
        await openFromTree(ctx, rootPageId, name);
        const pageId = await waitForDocument(ctx, name, text);
        await ctx.app.pages[pageId].editorSwitches.switchTo("monaco");
        await ctx.app.window.screen.click('[data-name="page-editor"]');
        await ctx.app.window.screen.pressKey("Control+End");
        await ctx.app.pages[pageId].editor.replaceSelection("Added by the user.\n");
        await ctx.waitFor(() => contentOf(ctx, pageId), (value) => value === `${text}Added by the user.\n`);
        await ctx.call("window.screen.pressKey", ["Control+S"], { dialog: true });
        await ctx.waitFor(async () => fs.readFileSync(file, "utf8"), (value) => value === `${text}Added by the user.\n`,
            { timeout: 15000, message: "the saved document did not change on disk" });
        await ctx.waitFor((active) => active.app.pages[pageId].modified, (modified) => modified === false);
        await mustCall(agent, "edit", { path: `${ROOT}/${name}`, old_string: "Added by the user.", new_string: "Changed by the agent." });
        await ctx.waitFor(() => contentOf(ctx, pageId), (value) => value === `${text}Changed by the agent.\n`,
            { timeout: 15000, message: "the page was not refreshed" });
    });
}

async function survivesRestart(ctx) {
    const name = "C# notes.md";
    const text = documentText("Sharp");
    await withRoot(ctx, "e285", ROOT, seed({ [name]: text }), async () => {
        const rootPageId = await openRootPage(ctx, ROOT);
        await openFromTree(ctx, rootPageId, name);
        await waitForDocument(ctx, name, text);
        await ctx.restartApp();
        await waitForDocument(ctx, name, text);
        const count = (await allPages(ctx)).length;
        await ctx.script(`await app.openRawLink(${JSON.stringify(`mneme://${ROOT}/${name}`)});`);
        await waitForDocument(ctx, name, text);
        const titles = (await allPages(ctx)).map((page) => page.title);
        ctx.expect({ count: titles.length, matching: titles.filter((title) => title === name).length })
            .toEqual({ count, matching: 1 });
    });
}

export default [
    test("Mneme tree opens every name", treeOpensEveryName, { requires: ["mneme"] }),
    test("Mneme search result opens", searchResultOpens, { requires: ["mneme"] }),
    test("Old Mneme links still open", oldLinksOpen, { requires: ["mneme"] }),
    test("Links inside a Mneme document", linksInsideDocument, { requires: ["mneme"] }),
    test("Mneme document with a special name is saved and refreshed", savedAndRefreshed, { requires: ["mneme"] }),
    test("Mneme page with a special name survives a restart", survivesRestart, { requires: ["mneme", "launch"] }),
];
