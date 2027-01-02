import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedSample } from "../helpers.mjs";

const REQUIRES = { requires: ["launch", "published-board-checkout"] };
const RUN_AS_ADMINISTRATOR = 0x2000;

const u16 = (value) => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };
const u32 = (value) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
const wide = (text) => Buffer.from(text, "utf16le");
const shellItem = (...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u16(body.length + 2), body]); };

/** A folder (0x31) or a file (0x32) of an ID list. `version` is that of the block with the long name: 3 is Windows XP, 9 is Windows 11. */
function entry(type, shortName, longName, version) {
    const nameAt = { 3: 20, 9: 46 }[version];
    const short = Buffer.concat([shortName, Buffer.alloc(shortName.length % 2 ? 1 : 2)]);
    const long = wide(`${longName}\0`);
    const extension = Buffer.concat([u16(nameAt + long.length + 2), u16(version), u32(0xbeef0004), Buffer.alloc(8), u16(nameAt), Buffer.alloc(nameAt - 18), long, u16(14 + short.length)]);
    return shellItem(Buffer.from([type, 0]), Buffer.alloc(10), short, extension);
}

const idList = (...entries) => Buffer.concat([shellItem(Buffer.from([0x2f]), Buffer.from("C:\\\0"), Buffer.alloc(18)), ...entries, u16(0)]);

/** A path in the code page of some computer, as LinkInfo has it. */
function linkInfo(path) {
    const volume = Buffer.concat([u32(17), u32(3), u32(0x1a2b3c4d), u32(16), Buffer.alloc(1)]);
    const size = 28 + volume.length + path.length + 2;
    return Buffer.concat([u32(size), u32(28), u32(1), u32(28), u32(28 + volume.length), u32(0), u32(size - 1), volume, path, Buffer.alloc(2)]);
}

function shortcut({ items, info, args, flags = 0, tail = Buffer.alloc(0) }) {
    const header = Buffer.concat([
        u32(0x4c), Buffer.from("0114020000000000c000000000000046", "hex"),
        u32(flags | 0x80 | (items ? 1 : 0) | (info ? 2 : 0) | (args ? 0x20 : 0)),
        Buffer.alloc(36), u32(1), Buffer.alloc(12),
    ]);
    return Buffer.concat([
        header,
        ...(items ? [u16(items.length), items] : []),
        ...(info ? [info] : []),
        ...(args ? [u16(args.length), wide(args)] : []),
        u32(0), tail,
    ]);
}

/** Opens a shortcut with these bytes, and calls `check` with what the page shows. */
async function withShortcut(ctx, name, bytes, check) {
    const sample = `shortcut-viewer/${name}`;
    const file = ctx.fixture(`boards-samples/${sample}`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
    const handle = await openPublishedSample(ctx, "shortcut-viewer", sample);
    try {
        const editor = ctx.app.pages[handle.id].editor;
        const shown = await ctx.waitFor(
            () => editor.evaluate(`() => ({
                isReady: !document.querySelector("#viewer").hidden || document.querySelector("#message").dataset.tone === "danger",
                isFileShown: !document.querySelector("#viewer").hidden,
                target: document.querySelector("#target").textContent,
                kinds: document.querySelector("#kinds").innerText,
                warnings: [...document.querySelectorAll(".sv-note[data-warning]")].map((note) => note.innerText),
                rows: Object.fromEntries([...document.querySelectorAll(".sv-row")].map((row) => [row.querySelector("dt")?.textContent ?? "", row.querySelector("dd").innerText])),
                message: document.querySelector("#message").innerText,
            })`),
            (value) => value?.isReady === true,
            { timeout: 10000 },
        );
        check(shown);
    } finally {
        await closePublishedSample(ctx, handle);
    }
}

export default [
    test("Shortcut Viewer shows the target, its arguments and who it runs as", async (ctx) => {
        const bytes = shortcut({ info: linkInfo(Buffer.from("D:\\Trail Survey\\maps.exe")), args: "--season autumn", flags: RUN_AS_ADMINISTRATOR });
        await withShortcut(ctx, "maps.lnk", bytes, ({ target, kinds, warnings, rows }) => {
            ctx.expect(target).toBe("D:\\Trail Survey\\maps.exe");
            ctx.expect(kinds).toContain("Runs as administrator");
            ctx.expect(rows.Target).toBe('"D:\\Trail Survey\\maps.exe" --season autumn');
            ctx.expect(rows["Volume serial number"]).toBe("1A2B-3C4D");
            ctx.expect(warnings.length).toBe(0);
        });
    }, REQUIRES),

    test("Shortcut Viewer reads long names of an old Windows, and paths in another code page", async (ctx) => {
        const old = idList(entry(0x31, Buffer.from("FIELDN~1"), "Field notes", 3), entry(0x32, Buffer.from("BRIDGE~1.TXT"), "bridges and crossings.txt", 3));
        await withShortcut(ctx, "old.lnk", shortcut({ items: old }), ({ target }) => ctx.expect(target).toBe("C:\\Field notes\\bridges and crossings.txt"));

        const cyrillic = Buffer.from([0xea, 0xe0, 0xf0, 0xf2, 0xe0]); // "карта" in windows-1251
        const items = idList(entry(0x32, cyrillic, "карта.txt", 9));
        const info = linkInfo(Buffer.concat([Buffer.from("C:\\"), cyrillic, Buffer.from(".txt")]));
        await withShortcut(ctx, "cyrillic.lnk", shortcut({ items, info }), ({ target }) => ctx.expect(target).toBe("C:\\карта.txt"));
    }, REQUIRES),

    test("Shortcut Viewer warns of a command behind a long gap, and shows data after the end", async (ctx) => {
        const bytes = shortcut({ info: linkInfo(Buffer.from("C:\\Windows\\System32\\cmd.exe")), args: `/c${" ".repeat(400)}start notes.txt`, tail: Buffer.alloc(900, 1) });
        await withShortcut(ctx, "gap.lnk", bytes, ({ warnings, rows }) => {
            ctx.expect(warnings.length).toBe(1);
            ctx.expect(rows.Arguments).toContain("U+0020 × 400");
            ctx.expect(rows.Arguments).toContain("start notes.txt");
            ctx.expect(rows["Data after the end"]).toBe("900 B");
        });
    }, REQUIRES),

    test("Shortcut Viewer keeps what is before the damage, and says when a file is no shortcut", async (ctx) => {
        const bytes = shortcut({ info: linkInfo(Buffer.from("C:\\notes.txt")), args: "x".repeat(40) });
        await withShortcut(ctx, "cut.lnk", bytes.subarray(0, bytes.length - 30), ({ target, warnings }) => {
            ctx.expect(target).toBe("C:\\notes.txt");
            ctx.expect(warnings.length).toBe(1);
        });
        await withShortcut(ctx, "text.lnk", Buffer.from("only a text ".repeat(20)), ({ isFileShown, message }) => {
            ctx.expect(isFileShown).toBe(false);
            ctx.expect(message).toContain("This file is not a Windows shortcut (.lnk).");
        });
    }, REQUIRES),
];
