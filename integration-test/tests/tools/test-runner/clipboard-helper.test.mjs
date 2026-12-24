import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "../../../lib/context.mjs";
import { runProduct } from "./helpers.mjs";

const helperUrl = (name) => JSON.stringify(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../helpers", name)).href);

const NAMES = [
    "every format comes back",
    "a nested use keeps the first save",
    "an empty clipboard stays empty",
    "files come back as the same list",
    "a clipboard that cannot be saved is not written",
    "a test leaves the clipboard unrestored",
    "the next test finds it restored",
];

// Every nested test installs the stand-in before anything can write; the real clipboard is never touched.
const nestedFile = () => `
import { clipboardTextIs, restoreClipboard, saveClipboard, withUserClipboard, writeClipboardText } from ${helperUrl("clipboard.mjs")};
import { installClipboardStandIn, removeClipboardStandIn, setStandIn, standInState } from ${helperUrl("clipboard-stand-in.mjs")};

export { restoreClipboard as afterEach };
export async function afterAll(ctx) { await removeClipboardStandIn(ctx); }

const start = async (ctx, kind) => {
    ctx.expect(await installClipboardStandIn(ctx)).toBe(true);
    await setStandIn(ctx, kind);
};
const [rich, nested, empty, files, unreadable, leaves, next] = ${JSON.stringify(NAMES)};

export default [
    test(rich, async (ctx) => {
        await start(ctx, "rich");
        await withUserClipboard(ctx, async () => {
            await writeClipboardText(ctx, "other");
            ctx.expect((await standInState(ctx)).rich).toBe(false);
        });
        ctx.expect((await standInState(ctx)).rich).toBe(true);
    }),
    test(nested, async (ctx) => {
        await start(ctx, "rich");
        await withUserClipboard(ctx, async () => {
            await withUserClipboard(ctx, () => writeClipboardText(ctx, "other"));
            ctx.expect(await clipboardTextIs(ctx, "other")).toBe(true);
        });
        ctx.expect((await standInState(ctx)).rich).toBe(true);
    }),
    test(empty, async (ctx) => {
        await start(ctx, "empty");
        await withUserClipboard(ctx, () => writeClipboardText(ctx, "other"));
        ctx.expect((await standInState(ctx)).empty).toBe(true);
    }),
    test(files, async (ctx) => {
        await start(ctx, "files");
        await withUserClipboard(ctx, () => writeClipboardText(ctx, "other"));
        ctx.expect((await standInState(ctx)).files).toBe(true);
    }),
    test(unreadable, async (ctx) => {
        await start(ctx, "unreadable");
        let ran = false;
        let message = "";
        try { await withUserClipboard(ctx, async () => { ran = true; }); }
        catch (error) { message = error.message; }
        ctx.expect(message).toContain("The clipboard was not saved");
        ctx.expect(ran).toBe(false);
        ctx.expect((await standInState(ctx)).writes).toBe(0);
    }),
    test(leaves, async (ctx) => {
        await start(ctx, "rich");
        await saveClipboard(ctx);
        await writeClipboardText(ctx, "other");
    }),
    test(next, async (ctx) => {
        ctx.expect(await installClipboardStandIn(ctx)).toBe(true);
        ctx.expect((await standInState(ctx)).rich).toBe(true);
    }),
];
`;

export default test("clipboard helper: keeps every format and puts no content into the log", async (ctx) => {
    const run = await runProduct(ctx, "clipboard-helper", { "clip.test.mjs": nestedFile() });
    const ended = run.events.filter((event) => event.event === "test-end").map((event) => [event.test, event.status]);
    ctx.expect(ended).toEqual(NAMES.map((name) => [name, "passed"]));
    ctx.expect(run.code).toBe(0);

    const log = await readFile(path.join(run.folder, "test-results", "tests.log"), "utf8");
    ctx.expect(log.includes("script.execute")).toBe(true);
    ctx.expect(log.includes("made-up-clip-")).toBe(false);
}, { requires: ["launch"] });
