import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { dialogText, dismissAlerts, dropOsFiles } from "../../helpers/sidebar-helpers.mjs";
import { findTreeRowRef, freshFolder, openRootPage, removeFolder, withRoot, writeFile } from "./helpers.mjs";

// A drop on a Mneme tree imports into the folder it lands on and replaces no document that the question did not name.

const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
/** The notices of an import. "Mneme started" of the test's own start may still come while the test runs. */
const alertTexts = async (ctx) => (await ctx.call("ui.alerts.list", [], { dialog: true }))
    .map((alert) => alert.message).filter((message) => message !== "Mneme started");
const clickButton = (ctx, label) => ctx.call("window.screen.click", [`text=${JSON.stringify(label)}`], { dialog: true });
const waitDialogClosed = (ctx) => ctx.waitFor(() => dialogText(ctx), (text) => text === "", { timeout: 10000 });

/** The rows of the link collection, dragged by the user onto the Mneme root row. */
const dragLinkToRow = (rowName) => `() => {
    const source = document.querySelector('[data-name="link-row"][draggable="true"]');
    const target = [...document.querySelectorAll('[data-type="tree-provider-view"] [role="treeitem"]')]
        .find((item) => item.textContent.trim().endsWith(${JSON.stringify(rowName)}));
    if (!source || !target) throw new Error("No link row or no Mneme root row");
    const data = new DataTransfer();
    source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: data }));
    for (const type of ["dragenter", "dragover", "drop"]) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    }
    source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: data }));
}`;

/** `withRoot` plus a folder of source files outside the root. */
async function withImport(ctx, rootName, seed, sources, body) {
    const sourceFolder = await freshFolder(ctx, `e277/${rootName}/sources`);
    try {
        for (const [file, content] of Object.entries(sources)) await writeFile(path.join(sourceFolder, file), content);
        await withRoot(ctx, "e277", rootName, seed, async ({ folder }) => {
            const rootPageId = await openRootPage(ctx, rootName);
            await findTreeRowRef(ctx, rootName);
            try {
                await body({ folder, rootPageId, source: (file) => path.join(sourceFolder, file) });
            } finally {
                await dismissAlerts(ctx);
            }
        });
    } finally {
        await removeFolder(ctx.fixture(`e277/${rootName}`)).catch(() => {});
    }
}

export default [
    test("Files dropped on a Mneme folder are imported after the overwrite question", async (ctx) => {
        await withImport(ctx, "e277-folder",
            (folder) => writeFile(path.join(folder, "docs", "notes.md"), "old"),
            { "notes.md": "new", "extra.md": "extra" },
            async ({ folder, source }) => {
                const file = (name) => path.join(folder, "docs", name);
                const drop = async () => {
                    await dropOsFiles(ctx, [source("notes.md"), source("extra.md")], "docs");
                    await ctx.waitFor(
                        async () => ({ dialog: await dialogText(ctx), alerts: await alertTexts(ctx) }),
                        ({ dialog, alerts }) => dialog.includes("overwritten") || alerts.length > 0,
                        { timeout: 10000, message: "the drop asks or reports" },
                    );
                    ctx.expect(await alertTexts(ctx)).toEqual([]);
                    ctx.expect(await dialogText(ctx)).toContain("notes.md");
                };

                await drop();
                await clickButton(ctx, "Cancel");
                await waitDialogClosed(ctx);
                ctx.expect(read(file("notes.md"))).toBe("old");
                ctx.expect(read(file("extra.md"))).toBe(undefined);

                await drop();
                await clickButton(ctx, "Overwrite");
                await ctx.waitFor(
                    async () => read(file("notes.md")) === "new" && read(file("extra.md")) === "extra",
                    Boolean,
                    { timeout: 10000, message: "both files are imported" },
                );
            });
    }, { requires: ["mneme"] }),

    test("One drop of equal names and a folder keeps the first file and imports the rest", async (ctx) => {
        await withImport(ctx, "e277-names",
            async () => {},
            { "a/same.md": "a", "b/same.md": "b", "pack/inner.md": "inner", "c/last.md": "last" },
            async ({ folder, source }) => {
                await dropOsFiles(ctx, ["a/same.md", "b/same.md", "pack", "c/last.md"].map(source), "e277-names");
                await ctx.waitFor(
                    () => alertTexts(ctx),
                    (messages) => messages.length > 0,
                    { timeout: 10000, message: "the import reports" },
                );
                ctx.expect(read(path.join(folder, "same.md"))).toBe("a");
                ctx.expect(read(path.join(folder, "last.md"))).toBe("last");
                ctx.expect(fs.existsSync(path.join(folder, "pack"))).toBe(false);
                const report = (await alertTexts(ctx)).join("\n");
                ctx.expect(report).toContain("also named");
                ctx.expect(report).toContain("pack");
            });
    }, { requires: ["mneme"] }),

    test("A link whose title has a slash does not replace a document", async (ctx) => {
        await withImport(ctx, "e277-link",
            (folder) => writeFile(path.join(folder, "sub", "keep.md"), "keep"),
            { "incoming.md": "new" },
            async ({ folder, source, rootPageId }) => {
                // The collection lies outside the root: its page stands beside the Mneme page, and its rows can be dragged.
                const collection = source("refs.link.json");
                await writeFile(collection, JSON.stringify({
                    links: [{
                        id: "one", title: "sub/keep.md", href: source("incoming.md"),
                        category: "", tags: [], isDirectory: false,
                    }],
                    state: {},
                }));
                const linkPage = await ctx.app.pages.openFile(collection);
                await ctx.app.pages.group(linkPage.id, rootPageId);
                await ctx.waitFor(
                    (activeContext) => activeContext.app.window.screen.evaluate(
                        `() => Boolean(document.querySelector('[data-name="link-row"][draggable="true"]'))`),
                    Boolean,
                    { timeout: 15000, message: "the link collection opens" },
                );
                await findTreeRowRef(ctx, "e277-link");
                await ctx.call("window.screen.evaluate", [dragLinkToRow("e277-link")], { dialog: true });
                const document = path.join(folder, "sub", "keep.md");
                await ctx.waitFor(
                    async () => (await alertTexts(ctx)).length > 0 || read(document) !== "keep",
                    Boolean,
                    { timeout: 10000, message: "the drop ends" },
                );
                ctx.expect(read(document)).toBe("keep");
                ctx.expect((await alertTexts(ctx)).join("\n")).toContain("is not a valid name");
            });
    }, { requires: ["mneme"] }),
];
