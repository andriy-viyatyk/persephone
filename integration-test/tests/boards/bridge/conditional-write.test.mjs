// `persephone.writeFile(path, data, { expected })` replaces a file only while it still holds that text (US-2556).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { isWindows } from "../../../../src/shared/platform.ts";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "bridge/bridge-board";

/** Trust the fixture board and run `body` with an empty folder of the test's own inside it. */
async function withBoard(ctx, slug, body) {
    const root = fixtureBoard(ctx, BOARD);
    const folder = path.join(root, "us2556", slug);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        /** The result of each write: "ok" or the error code. Several writes start at the same time. */
        const write = (...writes) => page.editor.evaluate(`() => Promise.all(${JSON.stringify(writes)}.map(
            ([file, data, options]) => window.persephone.writeFile(file, data, options)
                .then(() => "ok", (error) => String(error?.code))))`);
        await body({ folder, write });
    } finally {
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

/** Another spelling of the same file, where the system has one: names on Linux are case-sensitive. */
const respelled = (file) => isWindows ? file.toUpperCase() : file;
const read = (file) => readFile(file, "utf8").catch(() => null);

export default [
    test("conditional write: a changed file is not replaced", async (ctx) => {
        await withBoard(ctx, "changed", async ({ folder, write }) => {
            const file = path.join(folder, "a.txt");
            await writeFile(file, "one");
            ctx.expect(await write([file, "two", { expected: "other" }])).toEqual(["conflict"]);
            ctx.expect(await read(file)).toBe("one");
            ctx.expect(await write([file, "two", { expected: "one" }])).toEqual(["ok"]);
            ctx.expect(await read(file)).toBe("two");
            ctx.expect(await write([file, "three"])).toEqual(["ok"]);
            ctx.expect(await read(file)).toBe("three");
        });
    }),

    test("conditional write: null creates only a missing file", async (ctx) => {
        await withBoard(ctx, "missing", async ({ folder, write }) => {
            const file = path.join(folder, "new", "a.txt");
            ctx.expect(await write([file, "first", { expected: null }])).toEqual(["ok"]);
            ctx.expect(await write([file, "second", { expected: null }])).toEqual(["conflict"]);
            ctx.expect(await read(file)).toBe("first");
        });
    }),

    test("conditional write: of two writes with one expected text, one conflicts", async (ctx) => {
        await withBoard(ctx, "two", async ({ folder, write }) => {
            const file = path.join(folder, "a.txt");
            await writeFile(file, "one");
            const replaced = await write([file, "left", { expected: "one" }], [respelled(file), "right", { expected: "one" }]);
            ctx.expect([...replaced].sort()).toEqual(["conflict", "ok"]);
            const created = path.join(folder, "b.txt");
            const results = await write([created, "left", { expected: null }], [respelled(created), "right", { expected: null }]);
            ctx.expect([...results].sort()).toEqual(["conflict", "ok"]);
        });
    }),

    test("conditional write: a wrong expected value or encoding is refused", async (ctx) => {
        await withBoard(ctx, "invalid", async ({ folder, write }) => {
            const file = path.join(folder, "a.txt");
            await writeFile(file, "one");
            ctx.expect(await write([file, "two", { expected: 1 }])).toEqual(["invalid-argument"]);
            ctx.expect(await write([file, "dHdv", { expected: "one", encoding: "base64" }])).toEqual(["invalid-argument"]);
            ctx.expect(await read(file)).toBe("one");
        });
    }),
];
