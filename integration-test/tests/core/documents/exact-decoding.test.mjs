import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import iconv from "iconv-lite";
import { test } from "../../../lib/context.mjs";
import { clickTabMenuItem, openTabMenu } from "../../helpers/shell-helpers.mjs";
import {
    click, closeOwnedPages, content, dialogTitle, focusEditor, hostId, member, openBytes, pressSave,
    restoredContent, setContent, waitDialog, waitForDraft, waitForSavedModified, waitNoDialog, withSaveDialogAnswer,
} from "./helpers.mjs";

// US-2541: text that was not decoded exactly is read in its own encoding, and no save replaces it unasked.

const WAIT = { timeout: 10000 };
const LARGE_WAIT = { timeout: 60000 };
const INEXACT_TITLE = "File Was Not Read Exactly";

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** A UTF-8 BOM file with one byte that is not UTF-8; no encoding detector is involved. */
const INEXACT = Buffer.concat([BOM, Buffer.from("first line\n"), Buffer.from([0xff]), Buffer.from(" second line\n")]);
const INEXACT_TEXT = "first line\n\ufffd second line\n";

async function folder(ctx, name) {
    const root = ctx.fixture(`us-2541/${name}`);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    return root;
}

const modified = (ctx, id) => ctx.call(member(id, "modified"), undefined, { dialog: true });

/** A new folder, the file `name` with `bytes` in it, opened; the body gets `{ id, file, root }`. */
async function withFile(ctx, folderName, name, bytes, body) {
    const root = await folder(ctx, folderName);
    const owned = [];
    try {
        const page = await openBytes(ctx, `us-2541/${folderName}/${name}`, bytes);
        owned.push(page.id);
        await body({ ...page, root });
    } finally {
        for (let i = 0; i < 3 && (await dialogTitle(ctx)) !== null; i++) {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
        }
        await closeOwnedPages(ctx, owned);
    }
}

/** A user edit at the end of the text; the rest, U+FFFD included, stays. */
async function typeAtEnd(ctx, id, text) {
    const before = await content(ctx, id);
    await focusEditor(ctx, id);
    await ctx.app.window.screen.pressKey("Control+End");
    await ctx.app.pages[id].editor.replaceSelection(text);
    await ctx.waitFor(() => content(ctx, id), (value) => value === before + text, WAIT);
    return before + text;
}

async function saveWithoutQuestion(ctx, id, file, expected) {
    await pressSave(ctx, id);
    await ctx.waitFor(
        async () => ({ title: await dialogTitle(ctx), written: (await readFile(file)).equals(expected) }),
        (value) => value.title !== null || value.written,
        WAIT,
    );
    ctx.expect(await dialogTitle(ctx)).toBe(null);
    ctx.expect((await readFile(file)).equals(expected)).toBe(true);
    await ctx.waitFor(() => modified(ctx, id), (value) => value === false, WAIT);
}

// Long enough for the encoding detector to recognize windows-1251.
const LEGACY = "Это исходный текст файла в кодировке windows-1251. Он достаточно длинный для определения.\n";
const CONVERTED = "Другая программа переписала этот файл в UTF-8. Текст достаточно длинный для проверки.\n";

const encodingLabel = (ctx) => ctx.app.window.screen.evaluate(
    `() => [...document.querySelectorAll('[data-part="encoding-label"]')]
        .find((label) => label.getClientRects().length > 0)?.textContent ?? ""`,
);

const waitContent = (ctx, id, text) => ctx.waitFor(() => content(ctx, id), (value) => value === text, WAIT);

/** A windows-1251 file, opened and shown as such. */
const withLegacyFile = (ctx, folderName, body) =>
    withFile(ctx, folderName, "legacy.txt", iconv.encode(LEGACY, "windows-1251"), async (page) => {
        await ctx.app.pages.showPage(page.id);
        ctx.expect(await content(ctx, page.id)).toBe(LEGACY);
        ctx.expect(await encodingLabel(ctx)).toBe("windows-1251");
        await body(page);
    });

export default [
    test("remembered encoding: a windows-1251 file rewritten as UTF-8 reloads and saves as UTF-8", async (ctx) => {
        await withLegacyFile(ctx, "converted", async ({ id, file }) => {
            await writeFile(file, CONVERTED, "utf8");
            await waitContent(ctx, id, CONVERTED);
            await ctx.waitFor(() => encodingLabel(ctx), (value) => value === "utf-8", WAIT);
            const mine = `${CONVERTED}Правка после перезагрузки.\n`;
            await setContent(ctx, id, mine);
            await saveWithoutQuestion(ctx, id, file, Buffer.from(mine, "utf8"));
        });
    }),

    test("remembered encoding: a conversion under unsaved edits saves UTF-8 without a question", async (ctx) => {
        await withLegacyFile(ctx, "converted-edits", async ({ id, file }) => {
            const mine = `${LEGACY}Несохранённая правка.\n`;
            await setContent(ctx, id, mine);
            await writeFile(file, LEGACY, "utf8");
            await saveWithoutQuestion(ctx, id, file, Buffer.from(mine, "utf8"));
            ctx.expect(await encodingLabel(ctx)).toBe("utf-8");
        });
    }),

    test("remembered encoding: a second read of a pipe follows the file, an asked encoding is obeyed", async (ctx) => {
        const root = await folder(ctx, "pipe");
        const file = path.join(root, "legacy.txt");
        await writeFile(file, iconv.encode(LEGACY, "windows-1251"));
        const result = await ctx.script(`
            const file = ${JSON.stringify(file)};
            const next = ${JSON.stringify(CONVERTED)};
            const pipe = io.createPipe(new io.FileProvider(file));
            const first = await pipe.readText();
            await app.fs.write(file, next, "utf-8");
            const second = await pipe.readText();
            const asked = await pipe.clone({ encoding: "windows-1251" }).readText();
            const read = await app.fs.read(file, "windows-1251");
            return JSON.stringify({ first, second, asked, read });
        `);
        const { first, second, asked, read } = JSON.parse(result);
        const misread = iconv.decode(Buffer.from(CONVERTED, "utf8"), "windows-1251");
        ctx.expect(first).toBe(LEGACY);
        ctx.expect(second).toBe(CONVERTED);
        ctx.expect(asked).toBe(misread);
        ctx.expect(read).toBe(misread);
    }),

    test("remembered encoding: an ASCII rewrite keeps windows-1251", async (ctx) => {
        await withLegacyFile(ctx, "ascii", async ({ id, file }) => {
            const ascii = "Another program wrote plain ASCII text here.\n";
            await writeFile(file, ascii, "utf8");
            await waitContent(ctx, id, ascii);
            const mine = `${ascii}Снова кириллица.\n`;
            await setContent(ctx, id, mine);
            await saveWithoutQuestion(ctx, id, file, iconv.encode(mine, "windows-1251"));
        });
    }),

    test("exact decoding: a large windows-1251 file keeps its letters", async (ctx) => {
        const root = await folder(ctx, "large");
        const file = path.join(root, "large.log");
        const owned = [];
        try {
            const line = "2024-01-01 12:00:00 INFO service started, the request was handled without errors\n";
            const half = line.repeat(Math.ceil((11 * 1024 * 1024) / line.length));
            const cyrillic = "Сервіс запущено: запит оброблено без помилок, усі перевірки пройдено успішно.\n";
            const text = half + cyrillic + half;
            await writeFile(file, iconv.encode(text, "windows-1251"));
            const page = await ctx.app.pages.openFile(file);
            owned.push(page.id);
            const find = `const p = app.pages.findPage(${JSON.stringify(page.id)});`;
            await ctx.waitFor(() => ctx.script(`${find} return String(p.content.length);`),
                (length) => Number(length) >= 2 * half.length, LARGE_WAIT);
            const first = "changed first line\n";
            await ctx.script(`${find} p.content = ${JSON.stringify(first)} + p.content.slice(p.content.indexOf("\\n") + 1); return "changed";`);
            await pressSave(ctx, page.id);
            await ctx.waitFor(
                async () => ({ title: await dialogTitle(ctx), modified: await modified(ctx, page.id) }),
                (value) => value.title !== null || value.modified === false,
                LARGE_WAIT,
            );
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            const written = await readFile(file);
            const expected = iconv.encode(first + text.slice(line.length), "windows-1251");
            ctx.expect(written.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false);
            ctx.expect(written.equals(expected)).toBe(true);
        } finally {
            await closeOwnedPages(ctx, owned);
            await rm(root, { recursive: true, force: true });
        }
    }),

    test("exact decoding: saving bytes that are not text asks", async (ctx) => {
        await withFile(ctx, "ask", "inexact.txt", INEXACT, async ({ id, file }) => {
            ctx.expect(await content(ctx, id)).toBe(INEXACT_TEXT);
            const mine = await typeAtEnd(ctx, id, "typed\n");

            await pressSave(ctx, id);
            await waitDialog(ctx, INEXACT_TITLE);
            ctx.expect(await ctx.call("dialogs[0].buttons", undefined, { dialog: true })).toEqual(["Overwrite", "Cancel"]);
            await click(ctx, "Cancel");
            await waitNoDialog(ctx);
            ctx.expect((await readFile(file)).equals(INEXACT)).toBe(true);
            ctx.expect(await modified(ctx, id)).toBe(true);

            const result = await ctx.script(
                `const p = app.pages.findPage(${JSON.stringify(id)});
                 try { return (await p.save()) ? "saved" : "not saved"; } catch (e) { return "error: " + e.message; }`,
            );
            ctx.expect(result).toContain("error: Not saved:");
            ctx.expect(result).toContain("not valid");
            ctx.expect((await readFile(file)).equals(INEXACT)).toBe(true);

            const written = Buffer.concat([BOM, Buffer.from(mine, "utf8")]);
            await pressSave(ctx, id);
            await waitDialog(ctx, INEXACT_TITLE);
            await click(ctx, "Overwrite");
            await ctx.waitFor(async () => (await readFile(file)).equals(written), Boolean, WAIT);
            await ctx.waitFor(() => modified(ctx, id), (value) => value === false, WAIT);

            const again = await typeAtEnd(ctx, id, "more\n");
            await saveWithoutQuestion(ctx, id, file, Buffer.concat([BOM, Buffer.from(again, "utf8")]));
        });
    }),

    test("exact decoding: Save As needs no question and keeps the source", async (ctx) => {
        await withFile(ctx, "save-as", "inexact.txt", INEXACT, async ({ id, file, root }) => {
            const copy = path.join(root, "copy.txt");
            const mine = await typeAtEnd(ctx, id, "typed\n");
            await withSaveDialogAnswer(ctx, copy, async () => {
                await openTabMenu(ctx, id);
                await clickTabMenuItem(ctx, "save-as");
                await ctx.waitFor(
                    async () => ({
                        title: await dialogTitle(ctx),
                        saved: (await ctx.app.pages.all).some((page) => page.id === id && page.title === "copy.txt"),
                    }),
                    (value) => value.title !== null || value.saved,
                    WAIT,
                );
            });
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            ctx.expect((await readFile(copy)).equals(Buffer.concat([BOM, Buffer.from(mine, "utf8")]))).toBe(true);
            ctx.expect((await readFile(file)).equals(INEXACT)).toBe(true);
        });
    }),

    test("exact decoding: a real U+FFFD does not ask", async (ctx) => {
        const bytes = Buffer.from("a real \ufffd replacement character\n", "utf8");
        await withFile(ctx, "real", "real.txt", bytes, async ({ id, file }) => {
            const mine = await typeAtEnd(ctx, id, "typed\n");
            await saveWithoutQuestion(ctx, id, file, Buffer.from(mine, "utf8"));
        });
    }),

    test("exact decoding: the question survives a restart", async (ctx) => {
        await withFile(ctx, "restart", "inexact.txt", INEXACT, async ({ id, file }) => {
            const mine = await typeAtEnd(ctx, id, "typed\n");
            await waitForSavedModified(ctx, [id]);
            await waitForDraft(ctx, await hostId(ctx, id), (text) => text.includes("typed"));

            await ctx.restartApp();

            ctx.expect(await restoredContent(ctx, id)).toBe(mine);
            await pressSave(ctx, id);
            await waitDialog(ctx, INEXACT_TITLE);
            await click(ctx, "Cancel");
            await waitNoDialog(ctx);
            ctx.expect((await readFile(file)).equals(INEXACT)).toBe(true);
        });
    }, { requires: ["launch"] }),
];
