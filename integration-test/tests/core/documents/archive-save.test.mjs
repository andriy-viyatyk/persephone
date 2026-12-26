import { randomBytes } from "node:crypto";
import { link, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { test } from "../../../lib/context.mjs";
import { denyAccess, restoreAccess } from "../../helpers/deny-access.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { pressWindowShortcut, replacePageContent } from "../../helpers/shell-helpers.mjs";
import { elementShown } from "../../helpers/sidebar-helpers.mjs";
import { closeOwnedPages, content, pressSave, savedState, tabDeleted, waitForAlert } from "./helpers.mjs";

// US-2565: every write of an archive entry goes through one writer per archive, and leaves the archive
// either fully written or unchanged.

const WAIT = { timeout: 20000 };
const SCRIPT = { timeout: 60000 };

async function folder(ctx, name) {
    const root = ctx.fixture(`us-2565/${name}`);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    return root;
}

/** A ZIP with the given text entries. "big" adds 8 MB of random bytes, so that a rewrite takes a while. */
async function makeZip(file, entries, { big = false } = {}) {
    const zip = new JSZip();
    for (const [name, text] of Object.entries(entries)) zip.file(name, text);
    if (big) zip.file("big.bin", randomBytes(8 * 1024 * 1024));
    await writeFile(file, await zip.generateAsync({ type: "nodebuffer", compression: big ? "STORE" : "DEFLATE" }));
}

/** The text of an entry read from disk; `undefined` when the entry is missing or the archive is unreadable. */
async function entryText(file, name) {
    try {
        return await (await JSZip.loadAsync(await readFile(file))).file(name)?.async("string");
    } catch {
        return undefined;
    }
}

async function entryTexts(file, names) {
    const result = {};
    for (const name of names) result[name] = await entryText(file, name);
    return result;
}

async function open(ctx, opened, target) {
    const page = await ctx.app.pages.openFile(target);
    opened.push(page.id);
    return page.id;
}

async function openEntry(ctx, opened, target, text) {
    const id = await open(ctx, opened, target);
    await ctx.waitFor(() => content(ctx, id), (value) => value === text, WAIT);
    return id;
}

/** A user edit of the whole text. */
async function type(ctx, id, text) {
    await replacePageContent(ctx, id, text);
    await ctx.waitFor(() => content(ctx, id), (value) => value === text, WAIT);
}

const isModified = (ctx, id) => ctx.call(`pages[${JSON.stringify(id)}].modified`);

const scriptSave = (ctx, id) => ctx.script(
    `const p = app.pages.findPage(${JSON.stringify(id)});
     try { return (await p.save()) ? "saved" : "not saved"; } catch (e) { return "error: " + e.message; }`,
);

/** Returns after every watcher batch caused by an earlier write was handled. */
async function watcherSettled(ctx, opened, root) {
    const sentinel = path.join(root, "sentinel.txt");
    await writeFile(sentinel, "sentinel 0\n");
    const id = await openEntry(ctx, opened, sentinel, "sentinel 0\n");
    await writeFile(sentinel, "sentinel changed\n");
    await ctx.waitFor(() => content(ctx, id), (value) => value === "sentinel changed\n", WAIT);
}

/** One test body with its own folder, page list and cleanup. */
function archiveTest(name, folderName, body, options) {
    return test(name, async (ctx) => {
        const root = await folder(ctx, folderName);
        const opened = [];
        try {
            await body(ctx, root, opened);
        } finally {
            try { await closeOwnedPages(ctx, opened); } catch { /* must not hide the test result */ }
            try { await rm(root, { recursive: true, force: true }); } catch { /* the same */ }
        }
    }, options);
}

/** Holds `fs.promises.copyFile` of one source file in the renderer until it is released. */
const COPY_GATE = `(action, file) => {
    const fs = window.require("fs");
    const norm = (value) => String(value).replaceAll("/", "\\\\").toLowerCase();
    let gate = window.__us2565;
    if (!gate) {
        gate = window.__us2565 = { file: null, waiting: [] };
        const real = fs.promises.copyFile;
        fs.promises.copyFile = async function (source, ...rest) {
            if (gate.file === norm(source)) await new Promise((resolve) => gate.waiting.push(resolve));
            return real.call(this, source, ...rest);
        };
    }
    if (action === "set") gate.file = norm(file);
    if (action === "waiting") return gate.waiting.length;
    if (action === "release") {
        gate.file = null;
        gate.waiting.splice(0).forEach((resolve) => resolve());
    }
    return 0;
}`;

const copyGate = (ctx, action, file = "") => ctx.call("window.screen.evaluate", [COPY_GATE, { args: [action, file] }]);

export default [
    archiveTest("archive save: two entry tabs saved together keep both edits", "two-tabs", async (ctx, root, opened) => {
        const zip = path.join(root, "two.zip");
        await makeZip(zip, { "a.txt": "a old\n", "b.txt": "b old\n" }, { big: true });
        const a = await openEntry(ctx, opened, `${zip}!a.txt`, "a old\n");
        const b = await openEntry(ctx, opened, `${zip}!b.txt`, "b old\n");

        const result = await ctx.script(
            `const a = app.pages.findPage(${JSON.stringify(a)});
             const b = app.pages.findPage(${JSON.stringify(b)});
             a.content = "a new\\n";
             b.content = "b new\\n";
             try { return (await Promise.all([a.save(), b.save()])).join(); } catch (e) { return "error: " + e.message; }`,
        );
        ctx.expect(result).toBe("true,true");
        ctx.expect(await entryTexts(zip, ["a.txt", "b.txt"])).toEqual({ "a.txt": "a new\n", "b.txt": "b new\n" });
        await watcherSettled(ctx, opened, root);
        ctx.expect(await content(ctx, a)).toBe("a new\n");
        ctx.expect(await content(ctx, b)).toBe("b new\n");
    }),

    archiveTest("archive save: script writes and pipe writes at once all stay", "script-writes", async (ctx, root) => {
        const zip = path.join(root, "writes.zip");
        await makeZip(zip, { "keep.txt": "keep\n" }, { big: true });
        const other = zip.replaceAll("\\", "/").toLowerCase();

        const result = await ctx.script(
            `const zip = ${JSON.stringify(zip)};
             const pipe = (name) => io.createPipe(new io.FileProvider(zip), new io.ArchiveTransformer(zip, name));
             try {
                 await Promise.all([
                     app.fs.write(zip + "!one.txt", "1"),
                     app.fs.write(${JSON.stringify(other)} + "!two.txt", "2"),
                     pipe("three.txt").writeText("3"),
                     pipe("four.txt").writeText("4"),
                 ]);
                 return "written";
             } catch (e) { return "error: " + e.message; }`,
        );
        ctx.expect(result).toBe("written");
        ctx.expect(await entryTexts(zip, ["keep.txt", "one.txt", "two.txt", "three.txt", "four.txt"])).toEqual(
            { "keep.txt": "keep\n", "one.txt": "1", "two.txt": "2", "three.txt": "3", "four.txt": "4" });
    }),

    archiveTest("archive save: two windows keep each other's entries", "two-windows", async (ctx, root) => {
        const zip = path.join(root, "windows.zip");
        await makeZip(zip, { "keep.txt": "keep\n" }, { big: true });
        const second = await ctx.call("windows.createTestWindow", []);
        try {
            const start = Date.now() + 5000;
            const code = (prefix) => `
                await new Promise((resolve) => setTimeout(resolve, ${start} - Date.now()));
                try {
                    for (let i = 0; i < 3; i++) await app.fs.write(${JSON.stringify(zip)} + "!${prefix}-" + i + ".txt", "${prefix}" + i);
                    return "written";
                } catch (e) { return "error: " + e.message; }`;
            const [first, other] = await Promise.all([
                ctx.call("windows[0].script.execute", [code("main")], SCRIPT),
                ctx.call(`windows[${second.index}].script.execute`, [code("second")], SCRIPT),
            ]);
            ctx.expect(first.text).toBe("written");
            ctx.expect(other.text).toBe("written");
            ctx.expect(await entryTexts(zip, [
                "main-0.txt", "main-1.txt", "main-2.txt", "second-0.txt", "second-1.txt", "second-2.txt",
            ])).toEqual({
                "main-0.txt": "main0", "main-1.txt": "main1", "main-2.txt": "main2",
                "second-0.txt": "second0", "second-1.txt": "second1", "second-2.txt": "second2",
            });
        } finally {
            await ctx.call("windows.disposeTestWindow", [second.index, second.windowId]);
        }
    }, { requires: ["windows"] }),

    archiveTest("archive save: a held archive is refused and unchanged", "held", async (ctx, root, opened) => {
        const zip = path.join(root, "held.zip");
        await makeZip(zip, { "a.txt": "a old\n" });
        const before = await readFile(zip);
        const id = await openEntry(ctx, opened, `${zip}!a.txt`, "a old\n");
        await type(ctx, id, "a new\n");

        for (const share of ["Read", "ReadWrite"]) {
            const release = await lockFile(zip, share);
            let result;
            try {
                result = await scriptSave(ctx, id);
            } finally {
                await release();
            }
            // save() answers false for a failed write and throws for a refused one; either way nothing is saved.
            ctx.expect(`${share}: ${result === "saved"}`).toBe(`${share}: false`);
            ctx.expect((await readFile(zip)).equals(before)).toBe(true);
            ctx.expect(await isModified(ctx, id)).toBe(true);
            ctx.expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
        }

        await waitForAlert(ctx, "open in another program");
        ctx.expect(await scriptSave(ctx, id)).toBe("saved");
        ctx.expect(await entryText(zip, "a.txt")).toBe("a new\n");
    }, { requires: ["windows"] }),

    archiveTest("archive save: names that are not UTF-8 refuse the save", "names", async (ctx, root) => {
        const zip = path.join(root, "names.zip");
        await makeZip(zip, { "XX.txt": "cp866 name\n" });
        const bytes = await readFile(zip);
        const name = Buffer.from("XX.txt");
        let patched = 0;
        for (let at = bytes.indexOf(name); at !== -1; at = bytes.indexOf(name, at + 1)) {
            bytes.set([0x82, 0xa0], at);
            patched++;
        }
        ctx.expect(patched).toBe(2);
        await writeFile(zip, bytes);

        const result = await ctx.script(
            `try { await app.fs.write(${JSON.stringify(`${zip}!other.txt`)}, "x"); return "written"; }
             catch (e) { return "error: " + e.message; }`,
        );
        ctx.expect(result).toContain("not UTF-8");
        ctx.expect((await readFile(zip)).equals(bytes)).toBe(true);
    }),

    archiveTest("archive save: a change during the save is kept", "changed", async (ctx, root) => {
        const zip = path.join(root, "changed.zip");
        await makeZip(zip, { "a.txt": "a old\n" });
        let writing;
        try {
            await copyGate(ctx, "set", zip);
            writing = ctx.script(
                `try { await app.fs.write(${JSON.stringify(`${zip}!a.txt`)}, "a new\\n"); return "written"; }
                 catch (e) { return "error: " + e.message; }`,
            );
            writing.catch(() => undefined);
            await ctx.waitFor((active) => copyGate(active, "waiting"), (count) => count > 0,
                { timeout: 8000, message: "The save makes a copy of the archive." });
            await makeZip(zip, { "a.txt": "a old\n", "e.txt": "added from outside\n" });
            await copyGate(ctx, "release");
            ctx.expect(await writing).toBe("written");
            ctx.expect(await entryTexts(zip, ["a.txt", "e.txt"]))
                .toEqual({ "a.txt": "a new\n", "e.txt": "added from outside\n" });
        } finally {
            await copyGate(ctx, "release");
        }
    }),

    archiveTest("archive save: hard link and a folder without new files", "links", async (ctx, root, opened) => {
        // Neither can be replaced by a complete new file, and an archive is never written in place.
        const zip = path.join(root, "one.zip");
        const second = path.join(root, "other-name.zip");
        await makeZip(zip, { "a.txt": "a old\n" });
        await link(zip, second);
        const closed = path.join(root, "closed");
        await mkdir(closed);
        const inside = path.join(closed, "two.zip");
        await makeZip(inside, { "a.txt": "a old\n" });

        const refused = async (file, files) => {
            const before = await readFile(file);
            const id = await openEntry(ctx, opened, `${file}!a.txt`, "a old\n");
            await type(ctx, id, "a new\n");
            ctx.expect((await scriptSave(ctx, id)) === "saved").toBe(false);
            for (const name of files) ctx.expect((await readFile(name)).equals(before)).toBe(true);
            ctx.expect(await isModified(ctx, id)).toBe(true);
            ctx.expect((await readdir(path.dirname(file))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
            await waitForAlert(ctx, "cannot be replaced safely");
        };
        await refused(zip, [zip, second]);
        try {
            denyAccess(closed, "(WD)");
            await refused(inside, [inside]);
        } finally {
            restoreAccess(closed);
        }
    }, { requires: ["windows"] }),

    archiveTest("archive entry: stored form, Back and a removed entry", "stored", async (ctx, root, opened) => {
        const zip = path.join(root, "z.zip");
        const other = path.join(root, "other.txt");
        await makeZip(zip, { "a.txt": "a old\n" });
        await writeFile(other, "other\n");
        const id = await openEntry(ctx, opened, `${zip}!a.txt`, "a old\n");

        const pipeOf = (state) => state?.pages.find((page) => page.id === id)?.editors
            .find((editor) => editor.host)?.host.pipe;
        const stored = pipeOf(await ctx.waitFor(() => savedState(ctx), (state) => Boolean(pipeOf(state)), WAIT));
        ctx.expect(stored.provider.type).toBe("file");
        ctx.expect(stored.provider.config.path).toBe(zip);
        ctx.expect(stored.transformers).toEqual([{ type: "archive", config: { archivePath: zip, entryPath: "a.txt" } }]);

        ctx.expect(await ctx.app.pages.navigatePageTo(id, other)).toBe(true);
        await ctx.waitFor(() => content(ctx, id), (value) => value === "other\n", WAIT);
        await ctx.app.pages.showPage(id);
        await pressWindowShortcut(ctx, "Alt+ArrowLeft");
        await ctx.waitFor(() => content(ctx, id), (value) => value === "a old\n", WAIT);

        await type(ctx, id, "a edited\n");
        await pressSave(ctx, id);
        await ctx.waitFor(() => entryText(zip, "a.txt"), (value) => value === "a edited\n", WAIT);
        await ctx.waitFor(() => isModified(ctx, id), (value) => value === false, WAIT);

        await makeZip(zip, { "kept.txt": "kept\n" });
        await ctx.waitFor(() => tabDeleted(ctx, id), Boolean,
            { timeout: 10000, message: "The tab of a removed entry is marked deleted." });
        ctx.expect(await content(ctx, id)).toBe("a edited\n");
    }),

    archiveTest("archive entry: a damaged archive shows an error", "damaged", async (ctx, root, opened) => {
        const bad = path.join(root, "bad.zip");
        await writeFile(bad, randomBytes(4096));
        await open(ctx, opened, bad);
        await ctx.waitFor(() => elementShown(ctx, '[data-name="tree-provider-error"]'), Boolean,
            { timeout: 10000, message: "The archive shows the error panel." });
    }),
];
