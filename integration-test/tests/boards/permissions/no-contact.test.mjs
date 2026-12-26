// A path that names another computer is refused by its spelling, before any file system call or native dialog (US-2596).
// The other computer is the reserved address 192.0.2.1 behind a stand-in (helpers/share-stand-in.mjs); the positive
// tests with a real share use the admin share of this computer, `\\127.0.0.1\C$`, over the test's own work folder.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { HOST, withShareStandIn } from "../../helpers/share-stand-in.mjs";
import { closePagesCreatedSince } from "../../helpers/shell-helpers.mjs";
import { bestEffort } from "../helpers.mjs";

const WINDOWS = { requires: ["windows"] };
const WAIT = { timeout: 15000 };

const SPELLINGS = [
    `\\\\${HOST}\\share\\x.txt`,
    `//${HOST}/share/x.txt`,
    `\\/${HOST}\\share\\x.txt`,
    `/\\${HOST}\\share\\x.txt`,
    `\\\\?\\UNC\\${HOST}\\share\\x.txt`,
    `\\\\.\\UNC\\${HOST}\\share\\x.txt`,
    `\\??\\UNC\\${HOST}\\share\\x.txt`,
    `\\\\${HOST}\\share\\sub\\..\\..\\x.txt`,
];
const URL_SPELLINGS = [`file://${HOST}/share/x.txt`, `  file://${HOST}/share/x.txt`];
const UNCONVERTIBLE = [
    `file:////${HOST}/share/x.txt`,
    `file:///%5C%5C${HOST}%5Cshare`,
    `FILE:/\\\\${HOST}\\share\\x.txt`,
];

const PERMISSIONS = {
    execute: false, service: false, fileSystem: false, openExternal: false, appScripting: false, network: false,
    clipboardRead: false, camera: false, microphone: false, computerAudio: false, geolocation: false,
    notifications: false, themes: false,
};
const EDITOR = {
    fileMasks: ["*.us2596"], editorName: "US-2596 Reader", editorKind: "simple", editorSources: "any", editorPriority: 200,
};

async function writeBoard(root, name, fileSystem, extra = {}) {
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "board-manifest.json"), `${JSON.stringify({
        schemaVersion: 1, name, author: "Persephone test fixture", minBridgeVersion: "1.80.0",
        permissions: { ...PERMISSIONS, fileSystem }, ...extra,
    }, null, 2)}\n`);
    await writeFile(path.join(root, "index.html"), `<!doctype html><meta charset="utf-8"><title>${name}</title><main>${name}</main>\n`);
}

/** A fresh work folder; pages that the test adds are closed, its boards untrusted and the recent list put back. */
async function withCase(ctx, id, body) {
    const base = path.resolve(ctx.fixture(`us2596/${id}`));
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    const roots = [];
    await ctx.app.recent.load();
    const recent = await ctx.app.recent.files;
    await rm(base, { recursive: true, force: true });
    await mkdir(base, { recursive: true });
    const board = async (name, fileSystem, extra, rootOf = (root) => root) => {
        const local = path.join(base, name);
        await writeBoard(local, name, fileSystem, extra);
        const root = rootOf(local);
        roots.push(root);
        await trustFixtureBoard(ctx, root);
        return root;
    };
    const closeNew = () => bestEffort(() => closePagesCreatedSince(ctx, known));
    const standIn = (run, options) => withShareStandIn(ctx, run, { ...options, cleanUp: closeNew });
    try {
        await body({ base, board, standIn });
    } finally {
        await closeNew();
        for (const root of roots) await bestEffort(() => untrustBoard(ctx, root));
        await ctx.app.recent.clear();
        for (const file of [...recent].reverse()) await ctx.app.recent.add(file);
    }
}

async function openOwn(ctx, root) {
    return (await openBoardPage(ctx, root)).editor;
}

/** Run `call` (an expression over `value`) in the board for each value; the code, or the reply, of each. */
function attempt(editor, call, values) {
    return editor.evaluate(`async () => {
        const results = [];
        for (const value of ${JSON.stringify(values)}) {
            try { results.push({ value, reply: (await (${call})) ?? null }); }
            catch (error) {
                const message = String(error?.message ?? error);
                results.push({ value, code: error?.code ?? (message.includes("permission-denied") ? "permission-denied" : message) });
            }
        }
        return results;
    }`);
}

const notRefused = (results, code = "permission-denied") => results
    .filter((result) => result.code !== code)
    .map((result) => `${result.call ?? ""} ${result.value} -> ${result.code ?? JSON.stringify(result.reply)}`);

/** `content.open()` takes only a drive path or one that starts `\\\\` as a file: another form is no link and is never looked at. */
const isNoContentLink = (result) => result.call === "content.open" && !result.value.startsWith("\\\\")
    && result.code === "The link cannot be resolved to content.";

/** The first calls of the list, so that a failure names them. */
const firstOf = (list) => list.slice(0, 6);

const FILE_METHODS = [
    ["getFileAccess", `window.persephone.getFileAccess(value)
        .then((a) => a.read || a.write ? a : Promise.reject(Object.assign(new Error("none"), { code: "permission-denied" })))`],
    ["readFile", "window.persephone.readFile(value)"],
    ["writeFile", `window.persephone.writeFile(value, "us2596")`],
    ["trashFile", "window.persephone.trashFile(value)"],
    ["listFolder", "window.persephone.listFolder(value)"],
    ["watch", "window.persephone.watch(value, () => {})"],
    ["rememberFile", "window.persephone.rememberFile(value)"],
    ["rememberFolder", "window.persephone.rememberFolder(value)"],
    ["openBoard", "window.persephone.openBoard(value)"],
    ["registerTypeScriptProject", "window.persephone.registerTypeScriptProject(value)"],
    ["content.open", "window.persephone.content.open(value)"],
];

/** Open a link collection and click its first link; the pages that the click adds are board pages of `root`. */
async function openFromCollection(ctx, base, root, links, beforeClick) {
    const collection = path.join(base, "list.link.json");
    await writeFile(collection, `${JSON.stringify({
        links: links.map((href, index) => ({ id: `l${index}`, title: `item-${index}`, href, category: "", tags: [] })),
    }, null, 2)}\n`);
    const opened = await ctx.app.pages.openFile(collection);
    await ctx.app.pages[opened.id].editorSwitches.switchTo("link-view");
    const row = `[...document.querySelectorAll('[data-page-id="${opened.id}"] [data-name="link-row"]')]
        .find((item) => item.textContent.includes("item-0"))`;
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => !!${row}`), Boolean, WAIT);
    await beforeClick?.();
    await ctx.app.window.screen.evaluate(`() => { ${row}.click(); }`);
    const id = await ctx.waitFor(async (active) => {
        for (const page of await active.app.pages.all) {
            if (!page.editor?.startsWith("board-editor:")) continue;
            if ((await active.app.pages[page.id].editor.boardRoot).toLowerCase() === root.toLowerCase()) return page.id;
        }
        return null;
    }, Boolean, { ...WAIT, message: "The link did not open in the board editor" });
    await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, WAIT);
    const editor = ctx.handle(ctx.app.pages[id].editor);
    await ctx.waitFor(() => editor.evaluate(`() => !!window.persephone.source.initialSourceContext`), Boolean, WAIT);
    return editor;
}

const loopback = (local) => `\\\\127.0.0.1\\${local[0]}$\\${local.slice(3)}`;

async function assertLoopbackShare(ctx, base) {
    ctx.expect(base.slice(0, 3).toUpperCase()).toBe("C:\\");
    await writeFile(path.join(base, "share.txt"), "share");
    // A machine without the share fails here rather than passing a test that reads nothing.
    ctx.expect(await readFile(loopback(path.join(base, "share.txt")), "utf8")).toBe("share");
}

export default [
    test("no contact: file methods refuse a path on another computer before any file system call", async (ctx) => {
        await withCase(ctx, "methods", async ({ board, standIn }) => {
            const roots = [await board("methods-none", false), await board("methods-board", "board")];
            await standIn(async (share) => {
                const refusals = [];
                const started = Date.now();
                for (const root of roots) {
                    const editor = await openOwn(ctx, root);
                    for (const [call, expression] of FILE_METHODS) {
                        const results = await attempt(editor, expression, SPELLINGS);
                        refusals.push(...results.map((result) => ({ ...result, call })));
                    }
                }
                ctx.expect(Date.now() - started < 60000).toBe(true);
                ctx.expect(firstOf(await share.calls())).toEqual([]);
                ctx.expect(firstOf(notRefused(refusals.filter((result) => !isNoContentLink(result))))).toEqual([]);
            });
        });
    }, WINDOWS),

    test("no contact: openRawLink refuses a share outside the scope", async (ctx) => {
        await withCase(ctx, "raw-link", async ({ board, standIn }) => {
            const root = await board("raw-link", false);
            await standIn(async (share) => {
                const editor = await openOwn(ctx, root);
                const before = (await ctx.app.pages.all).length;
                const results = await attempt(editor, "window.persephone.openRawLink(value)",
                    [...SPELLINGS, ...URL_SPELLINGS, `\\\\${HOST}\\share\\a.zip!x.txt`]);
                ctx.expect(firstOf(await share.calls())).toEqual([]);
                ctx.expect(firstOf(notRefused(results))).toEqual([]);
                ctx.expect((await ctx.app.pages.all).length).toBe(before);
            });
        });
    }, WINDOWS),

    test("no contact: a file link form that cannot be converted contacts nothing", async (ctx) => {
        await withCase(ctx, "unconvertible", async ({ board, standIn }) => {
            const root = await board("unconvertible", false);
            await standIn(async (share) => {
                const editor = await openOwn(ctx, root);
                const results = await attempt(editor, "window.persephone.openRawLink(value)", UNCONVERTIBLE);
                ctx.expect(await share.calls()).toEqual([]);
                ctx.expect(notRefused(results, "invalid-argument")).toEqual([]);
            });
        });
    }, WINDOWS),

    test("no contact: a file dialog does not start on a share outside the scope", async (ctx) => {
        await withCase(ctx, "dialogs", async ({ board, standIn }) => {
            const root = await board("dialogs", "board");
            await standIn(async (share) => {
                const editor = await openOwn(ctx, root);
                const results = [];
                for (const method of ["openFileDialog", "saveFileDialog", "openFolderDialog"]) {
                    results.push(...await attempt(editor, `window.persephone.${method}({ defaultPath: value })`,
                        [`\\\\${HOST}\\share\\x.txt`]));
                }
                ctx.expect(await share.calls()).toEqual([]);
                ctx.expect(notRefused(results)).toEqual([]);
            });
        });
    }, WINDOWS),

    test("no contact: setWorkingFolder does not look at a share", async (ctx) => {
        await withCase(ctx, "working-folder", async ({ board, standIn }) => {
            const root = await board("working-folder", false);
            await standIn(async (share) => {
                const editor = await openOwn(ctx, root);
                const results = await attempt(editor, "window.persephone.setWorkingFolder(value)",
                    [`\\\\${HOST}\\share\\folder`, `//${HOST}/share/folder`]);
                ctx.expect(await share.calls()).toEqual([]);
                ctx.expect(notRefused(results)).toEqual([]);
            });
        });
    }, WINDOWS),

    test("no contact: a context item on a share is not looked at when a board gets its document", async (ctx) => {
        await withCase(ctx, "context", async ({ base, board, standIn }) => {
            const root = await board("context", "board", EDITOR);
            const local = path.join(base, "a.us2596");
            await writeFile(local, "a\n");
            await standIn(async (share) => {
                await openFromCollection(ctx, base, root, [local, `\\\\${HOST}\\share\\b.us2596`], share.forget);
                ctx.expect(firstOf(await share.calls())).toEqual([]);
            });
        });
    }, WINDOWS),

    test("no contact: source.navigate refuses a context item on a share", async (ctx) => {
        await withCase(ctx, "navigate", async ({ base, board, standIn }) => {
            const root = await board("navigate", false, EDITOR);
            const local = path.join(base, "a.us2596");
            const remote = `\\\\${HOST}\\share\\b.us2596`;
            await writeFile(local, "a\n");
            await standIn(async (share) => {
                const editor = await openFromCollection(ctx, base, root, [local, remote]);
                await share.forget();
                // A navigation that is not refused replaces the board frame, so the reply itself may be lost.
                const results = await attempt(editor, "window.persephone.source.navigate(value)", [remote])
                    .catch((error) => [{ value: remote, code: String(error.message) }]);
                ctx.expect(firstOf(await share.calls())).toEqual([]);
                ctx.expect(notRefused(results)).toEqual([]);
            });
        });
    }, WINDOWS),

    test("no contact: tsconfig files on a share are not read", async (ctx) => {
        await withCase(ctx, "tsconfig", async ({ base, board, standIn }) => {
            const root = await board("tsconfig", "board");
            const folder = path.join(root, "project");
            await mkdir(folder, { recursive: true });
            await writeFile(path.join(folder, "tsconfig.json"), `${JSON.stringify({
                compilerOptions: { resolveJsonModule: true }, files: [`//${HOST}/share/a.ts`, "main.ts"],
            })}\n`);
            // Over the limit of a JSON file, so that the load ends with a toast that the test can wait for.
            await writeFile(path.join(folder, "a-big.json"), JSON.stringify({ text: "x".repeat(600 * 1024) }));
            await writeFile(path.join(folder, "main.ts"), "export const value = 1;\n");
            await standIn(async (share) => {
                const editor = await openOwn(ctx, root);
                await editor.evaluate(`async () => await window.persephone.registerTypeScriptProject(${JSON.stringify(folder)})`);
                await ctx.app.pages.openFile(path.join(folder, "main.ts"));
                await ctx.waitFor(async (active) => (await active.app.ui.alerts.list())
                    .some((alert) => alert.message.startsWith("TypeScript project IntelliSense")), Boolean, WAIT);
                ctx.expect(firstOf(await share.calls())).toEqual([]);
            });
        });
    }, WINDOWS),

    test("no contact: a picked share works in both spellings and nothing else on that host does", async (ctx) => {
        await withCase(ctx, "picked", async ({ base, board, standIn }) => {
            const root = await board("picked", "board");
            const shared = path.join(base, "shared");
            await mkdir(path.join(shared, "docs"), { recursive: true });
            await writeFile(path.join(shared, "docs", "x.txt"), "picked\n");
            await writeFile(path.join(shared, "other.txt"), "other\n");
            const canonical = `\\\\${HOST}\\share`;
            const alias = `\\\\${HOST}\\alias`;
            await standIn(async (share) => {
                const editor = await openOwn(ctx, root);
                await share.answerDialog(`${alias}\\docs`);
                await editor.evaluate("async () => await window.persephone.openFolderDialog()");
                const listed = await editor.evaluate(`async () => await window.persephone.listFolder(${JSON.stringify(`${alias}\\docs`)})`);
                ctx.expect(JSON.stringify(listed).includes("x.txt")).toBe(true);
                const read = await attempt(editor, "window.persephone.readFile(value)",
                    [`${canonical}\\docs\\x.txt`, `${alias}\\docs\\x.txt`]);
                ctx.expect(read.map((result) => result.reply ?? result.code)).toEqual(["picked\n", "picked\n"]);
                await share.forget();
                const refused = await attempt(editor, "window.persephone.readFile(value)",
                    [`${canonical}\\other.txt`, `${canonical}\\docs\\..\\other.txt`]);
                ctx.expect(notRefused(refused)).toEqual([]);
                ctx.expect((await share.calls()).filter((call) => call.includes("other.txt"))).toEqual([]);
            }, { mapped: { [canonical]: shared, [alias]: shared } });
        });
    }, WINDOWS),

    test("no contact: a board on a share keeps its own files and links", async (ctx) => {
        await withCase(ctx, "share-board", async ({ base, board }) => {
            await assertLoopbackShare(ctx, base);
            const root = await board("share-board", "board", {}, loopback);
            await writeFile(path.join(base, "share-board", "note.txt"), "own\n");
            const editor = await openOwn(ctx, root);
            const own = await editor.evaluate(`async () => {
                const listed = await window.persephone.listFolder(".");
                const entries = Array.isArray(listed) ? listed : listed.entries;
                const note = entries.find((entry) => entry.name === "note.txt");
                return [await window.persephone.readFile("note.txt"), await window.persephone.readFile(note.path), note.path];
            }`);
            ctx.expect(own.slice(0, 2)).toEqual(["own\n", "own\n"]);
            await editor.evaluate(`async () => await window.persephone.openRawLink(${JSON.stringify(own[2])})`);
            await ctx.waitFor((active) => active.app.pages.all,
                (pages) => pages.some((page) => page.filePath?.toLowerCase() === own[2].toLowerCase()), WAIT);
        });
    }, WINDOWS),

    test("no contact: a document opened from a share can be read and navigated", async (ctx) => {
        await withCase(ctx, "share-document", async ({ base, board }) => {
            await assertLoopbackShare(ctx, base);
            const root = await board("share-document", false, EDITOR);
            const file = path.join(base, "doc.us2596");
            await writeFile(file, "document on the share\n");
            const opened = await ctx.app.pages.openFile(loopback(file));
            await ctx.waitFor(`pages[${JSON.stringify(opened.id)}].editor.frameReady`, (value) => value === true, WAIT);
            ctx.expect((await ctx.app.pages[opened.id].editor.boardRoot).toLowerCase()).toBe(root.toLowerCase());
            const editor = ctx.handle(ctx.app.pages[opened.id].editor);
            const read = await attempt(editor, "window.persephone.readFile(value)", [loopback(file)]);
            ctx.expect(read.map((result) => result.reply ?? result.code)).toEqual(["document on the share\n"]);
            const set = await attempt(editor, "window.persephone.setWorkingFolder(value)", [loopback(base)]);
            ctx.expect(set.map((result) => result.code ?? "set")).toEqual(["set"]);
        });
    }, WINDOWS),
];
