import { mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import iconv from "iconv-lite";
import JSZip from "jszip";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { expectNoMarkersOnDisk, profileFolder } from "../../helpers/profile-scan.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../../browser/helpers.mjs";

// US-2460: saving and reloading check the document and the file.
//
// A slow read or write is made with a gate on the renderer's `fs.promises`, which FileProvider calls at
// run time. External changes are written by this test process, so the gate never touches them.

const PASSWORD = "US-2460 test password";
const CONFLICT_TITLE = "File Changed on Disk";
const ENCODING_TITLE = "Characters Cannot Be Saved";
const WAIT = { timeout: 10000 };

const pagePath = (id, member) => `pages[${JSON.stringify(id)}].${member}`;

/** A dialog-aware call: works while a dialog is open. */
const dcall = (ctx, apiPath, args) => ctx.call(apiPath, args, { dialog: true });

const content = (ctx, id) => ctx.callText(pagePath(id, "content"), undefined, { dialog: true });
const modified = (ctx, id) => dcall(ctx, pagePath(id, "modified"));
const setContent = (ctx, id, text) => ctx.set(pagePath(id, "content"), text);
const disk = (file) => readFile(file, "utf8");

/** Cleanup step: its failure must not hide the test result. */
async function quiet(step) {
    try { return await step(); } catch { return undefined; }
}

async function folder(ctx, name) {
    const root = ctx.fixture(`us-2460/${name}`);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    return root;
}

// ── Gate on the renderer's file reads and writes ──────────────────────────────

const GATE = `(action, method, file, mode) => {
    const fs = window.require("fs");
    const norm = (value) => String(value).replaceAll("/", "\\\\").toLowerCase();
    let gate = window.__us2460;
    if (!gate) {
        gate = window.__us2460 = { rules: {} };
        for (const name of ["readFile", "writeFile"]) {
            const real = fs.promises[name];
            fs.promises[name] = async function (target, ...rest) {
                const rule = gate.rules[name + ":" + norm(target)];
                if (rule) {
                    if (rule.truncate) {
                        await real.call(this, target, rest[0].subarray(0, rest[0].length >> 1));
                        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
                    }
                    if (rule.fail) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
                    await new Promise((resolve) => rule.waiting.push(resolve));
                }
                return real.call(this, target, ...rest);
            };
        }
        /* A document is saved through a file handle: the same "writeFile" rules apply to opening it for writing. */
        const realOpen = fs.promises.open;
        fs.promises.open = async function (target, flags, ...rest) {
            const rule = flags === "w" ? gate.rules["writeFile:" + norm(target)] : undefined;
            if (rule?.truncate) {
                const handle = await realOpen.call(this, target, flags, ...rest);
                const write = handle.writeFile.bind(handle);
                handle.writeFile = async (data) => {
                    await write(data.subarray(0, data.length >> 1));
                    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
                };
                return handle;
            }
            if (rule) {
                if (rule.fail) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
                await new Promise((resolve) => rule.waiting.push(resolve));
            }
            return realOpen.call(this, target, flags, ...rest);
        };
    }
    const key = method + ":" + norm(file);
    if (action === "set") gate.rules[key] = { fail: mode === "fail", truncate: mode === "truncate", waiting: [] };
    if (action === "waiting") return gate.rules[key]?.waiting.length ?? 0;
    if (action === "release") {
        const rule = gate.rules[key];
        delete gate.rules[key];
        rule?.waiting.forEach((resolve) => resolve());
    }
    if (action === "reset") {
        const rules = Object.values(gate.rules);
        gate.rules = {};
        rules.forEach((rule) => rule.waiting.forEach((resolve) => resolve()));
    }
    return 0;
}`;

const gate = (ctx, action, method = "", file = "", mode = "") =>
    dcall(ctx, "window.screen.evaluate", [GATE, { args: [action, method, file, mode] }]);
const hold = (ctx, method, file) => gate(ctx, "set", method, file);
const failReads = (ctx, file) => gate(ctx, "set", "readFile", file, "fail");
const truncateWrites = (ctx, file) => gate(ctx, "set", "writeFile", file, "truncate");
const release = (ctx, method, file) => gate(ctx, "release", method, file);
const waitHeld = (ctx, method, file) => ctx.waitFor(
    (active) => gate(active, "waiting", method, file), (count) => count > 0, WAIT,
);

// ── Pages, keys and dialogs ───────────────────────────────────────────────────

async function open(ctx, opened, file) {
    const page = await ctx.app.pages.openFile(file);
    opened.push(page.id);
    return page.id;
}

async function focusEditor(ctx, id) {
    await ctx.app.pages.showPage(id);
    await ctx.app.window.screen.click('[data-name="page-editor"]');
}

/** A user edit in the Text editor. */
async function type(ctx, id, text) {
    await focusEditor(ctx, id);
    await ctx.app.window.screen.pressKey("Control+A");
    await ctx.app.pages[id].editor.replaceSelection(text);
    await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === text, WAIT);
}

async function pressSave(ctx, id) {
    await focusEditor(ctx, id);
    await dcall(ctx, "window.screen.pressKey", ["Control+S"]);
}

/** The title of the open dialog, or null. */
async function dialogTitle(ctx) {
    try { return await ctx.callText("dialogs[0].title", undefined, { dialog: true }); }
    catch { return null; }
}
const waitDialog = (ctx, title) => ctx.waitFor(
    dialogTitle, (value) => value === title, { ...WAIT, message: `Expected the "${title}" dialog.` },
);
const click = (ctx, button) => dcall(ctx, "dialogs[0].click", [button]);
const waitNoDialog = (ctx) => ctx.waitFor(dialogTitle, (value) => value === null, WAIT);

/** The question after "Save", when the file on disk is expected to have changed. */
async function askToSave(ctx, id) {
    await pressSave(ctx, id);
    await waitDialog(ctx, CONFLICT_TITLE);
}

/**
 * Returns after every watcher batch caused by an earlier write was handled: a second watched file is
 * changed now, and its own, later batch has reloaded its tab.
 */
async function watcherSettled(ctx, opened, root) {
    const sentinel = path.join(root, "sentinel.txt");
    await writeFile(sentinel, "sentinel 0\n");
    const id = await open(ctx, opened, sentinel);
    await writeFile(sentinel, "sentinel changed\n");
    await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === "sentinel changed\n", WAIT);
}

/** Waits for the tab's "file was deleted" mark: a save while it is set opens the native Save As dialog. */
const waitDeleted = (ctx, id, expected) => ctx.waitFor(
    (active) => dcall(active, "window.screen.evaluate", [
        "(id) => Boolean(document.querySelector(`[data-page-id=\\\"${id}\\\"][data-deleted], [data-page-id=\\\"${id}\\\"] [data-deleted]`))",
        { args: [id] },
    ]),
    (value) => value === expected,
    { ...WAIT, message: `Expected the tab's deleted mark to be ${expected}.` },
);

async function typePassword(ctx, value) {
    await dcall(ctx, "window.screen.type", ['[data-name="password-dialog-password"] input', value]);
    await dcall(ctx, "window.screen.click", ['[data-name="password-submit"]']);
}

async function unlock(ctx, id, password) {
    await ctx.app.pages.showPage(id);
    await dcall(ctx, pagePath(id, "editor.showEncryptionDialog"), []);
    await ctx.waitFor((active) => dcall(active, "dialogs[0].buttons"), (buttons) => buttons.includes("Decrypt"), WAIT);
    await typePassword(ctx, password);
    await ctx.waitFor((active) => active.app.pages[id].editor.decrypted, (value) => value === true, WAIT);
}

const encrypt = (ctx, text) =>
    ctx.script(`return app.shell.encryption.encrypt(${JSON.stringify(text)}, ${JSON.stringify(PASSWORD)});`);

async function cleanup(ctx, opened, root) {
    await quiet(() => gate(ctx, "reset"));
    for (let i = 0; i < 3 && (await dialogTitle(ctx)) !== null; i++) await quiet(() => dcall(ctx, "dialogs[0].cancel", []));
    const pages = (await quiet(async () => ctx.app.pages.all)) ?? [];
    for (const page of pages.filter((entry) => opened.includes(entry.id) || entry.title?.includes("(on disk)"))) {
        await quiet(() => dcall(ctx, "pages.closePage", [page.id]));
        if (await dialogTitle(ctx) !== null) await quiet(() => click(ctx, "Don't Save"));
    }
    await quiet(() => rm(root, { recursive: true, force: true }));
}

/** One test body with its own folder, page list and cleanup. */
function documentTest(name, folderName, body, options) {
    return test(`save-reload: ${name}`, async (ctx) => {
        const root = await folder(ctx, folderName);
        const opened = [];
        try {
            await body(ctx, root, opened);
        } finally {
            await cleanup(ctx, opened, root);
        }
    }, options);
}

/** A tab with unsaved edits over a file that was then changed outside. */
async function conflict(ctx, root, opened, { mine = "my edit\n", theirs = "their change\n" } = {}) {
    const file = path.join(root, "notes.txt");
    await writeFile(file, "original\n");
    const id = await open(ctx, opened, file);
    await type(ctx, id, mine);
    await writeFile(file, theirs);
    return { file, id, mine, theirs };
}

// ── Script saves ──────────────────────────────────────────────────────────────

const scriptSave = (ctx, id, before = "") => ctx.script(
    `const p = app.pages.findPage(${JSON.stringify(id)});
     try { ${before} return (await p.save()) ? "saved" : "not saved"; } catch (e) { return "error: " + e.message; }`,
);

// ── Browser bookmarks ─────────────────────────────────────────────────────────

async function addBookmark(ctx, pageId) {
    await activatePage(ctx, pageId);
    await dcall(ctx, "window.screen.click", ['[data-name="url-bookmark-toggle"]']);
    await waitDialog(ctx, "Add Bookmark");
    await click(ctx, "Save");
    await waitNoDialog(ctx);
}

async function withBookmarks(ctx, root, body) {
    const file = path.join(root, "bookmarks.link.json");
    await writeFile(file, '{"links":[],"state":{}}\n');
    const previous = await ctx.app.settings.get("browser-default-bookmarks-file");
    let page;
    try {
        await ctx.app.settings.set("browser-default-bookmarks-file", file);
        page = await openBrowserPage(ctx, fixturePage(ctx, "profiles", "bookmark.html"));
        await page.editor.waitFor({ selector: "#ready" });
        await body(file, page);
    } finally {
        await quiet(() => gate(ctx, "reset"));
        if (page) await quiet(() => closeBrowserPage(ctx, page));
        await quiet(async () => ctx.app.settings.set("browser-default-bookmarks-file", previous ?? ""));
    }
}

const links = async (file) => {
    try { return JSON.parse(await disk(file)).links; } catch { return []; }
};
const alerts = (ctx) => dcall(ctx, "ui.alerts.list", []);

/** An earlier test can leave the board registered (its page asked about unsaved text), and then no dialog comes. */
async function trustAgain(ctx, board) {
    await untrustBoard(ctx, board);
    await trustFixtureBoard(ctx, board);
}

// ── A provider without stat, registered for the session ──────────────────────

const MEMORY_PROVIDER = `
    const store = globalThis.__us2460mem = { text: "original\\n", listeners: new Set() };
    io.registerProvider("us2460-memory", () => ({
        type: "us2460-memory", displayName: "Memory", sourceUrl: "us2460mem://doc",
        restorable: true, writable: true,
        readBinary: async () => Buffer.from(store.text),
        writeBinary: async (data) => { store.text = data.toString("utf-8"); },
        watch: (callback) => { store.listeners.add(callback); return () => store.listeners.delete(callback); },
        toDescriptor: () => ({ type: "us2460-memory", config: {} }),
    }));
    io.registerScheme("us2460mem", {
        async parse(data, context) { data.url = data.href; await context.handoff(); },
        async resolve(data, context) {
            data.target = "monaco";
            data.pipeDescriptor = { provider: { type: "us2460-memory", config: {} }, transformers: [] };
            data.pipe = context.createPipe(data.pipeDescriptor);
            await context.handoff();
        },
    });
    await app.events.openRawLink.sendAsync(io.createLinkData("us2460mem://doc"));
    return "opened";
`;

/** The source changes (or reports our own write) and its watcher fires. */
const memoryEvent = (ctx, text) => ctx.script(
    `const store = globalThis.__us2460mem;
     ${text === undefined ? "" : `store.text = ${JSON.stringify(text)};`}
     store.listeners.forEach((callback) => callback("change"));
     return store.listeners.size;`,
);
const memoryText = (ctx) => ctx.script("return globalThis.__us2460mem.text;");

export default [
    documentTest("text typed during a slow save stays, stays modified, and closing asks", "slow-save", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "one\n");
        const id = await open(ctx, opened, file);
        await type(ctx, id, "one saved\n");
        await hold(ctx, "writeFile", file);
        await pressSave(ctx, id);
        await waitHeld(ctx, "writeFile", file);
        await setContent(ctx, id, "one saved and more\n");
        await release(ctx, "writeFile", file);
        await ctx.waitFor(() => disk(file), (value) => value === "one saved\n", WAIT);
        await watcherSettled(ctx, opened, root);

        ctx.expect(await content(ctx, id)).toBe("one saved and more\n");
        ctx.expect(await modified(ctx, id)).toBe(true);
        await dcall(ctx, "pages.closePage", [id]);
        await waitDialog(ctx, "Unsaved Changes");
        await click(ctx, "Cancel");
    }),

    documentTest("text typed during a slow reload stays", "slow-reload", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await hold(ctx, "readFile", file);
        await writeFile(file, "changed outside\n");
        await waitHeld(ctx, "readFile", file);
        await setContent(ctx, id, "typed during the reload\n");
        await release(ctx, "readFile", file);
        await watcherSettled(ctx, opened, root);

        ctx.expect(await content(ctx, id)).toBe("typed during the reload\n");
        ctx.expect(await modified(ctx, id)).toBe(true);
    }),

    documentTest("an unmodified tab reloads an external change", "plain-reload", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await writeFile(file, "changed outside\n");
        await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === "changed outside\n", WAIT);
        ctx.expect(await modified(ctx, id)).toBe(false);
    }),

    documentTest("our own save is not reported as an external change", "own-save", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await type(ctx, id, "first save\n");
        await pressSave(ctx, id);
        await ctx.waitFor(() => disk(file), (value) => value === "first save\n", WAIT);
        // A reload caused by our own write would now hang on the gate.
        await hold(ctx, "readFile", file);
        await watcherSettled(ctx, opened, root);
        ctx.expect(await gate(ctx, "waiting", "readFile", file)).toBe(0);
        await release(ctx, "readFile", file);

        await type(ctx, id, "second save\n");
        await pressSave(ctx, id);
        await ctx.waitFor(() => disk(file), (value) => value === "second save\n", WAIT);
        ctx.expect(await dialogTitle(ctx)).toBe(null);
    }),

    documentTest("saving over a changed file asks, focuses Cancel, and a quick Enter changes nothing", "ask", async (ctx, root, opened) => {
        const { file, id, mine, theirs } = await conflict(ctx, root, opened);
        await askToSave(ctx, id);
        ctx.expect(await dcall(ctx, "dialogs[0].buttons")).toEqual(["Overwrite", "Reload", "Compare", "Cancel"]);
        ctx.expect(await dcall(ctx, "window.screen.evaluate", ["() => document.activeElement?.textContent?.trim()"])).toBe("Cancel");
        await dcall(ctx, "window.screen.pressKey", ["Enter"]);
        await waitNoDialog(ctx);
        ctx.expect(await disk(file)).toBe(theirs);
        ctx.expect(await content(ctx, id)).toBe(mine);
        ctx.expect(await modified(ctx, id)).toBe(true);
    }),

    documentTest("Overwrite writes the edits over the changed file", "overwrite", async (ctx, root, opened) => {
        const { file, id, mine } = await conflict(ctx, root, opened);
        await askToSave(ctx, id);
        await click(ctx, "Overwrite");
        await ctx.waitFor(() => disk(file), (value) => value === mine, WAIT);
        await ctx.waitFor((active) => modified(active, id), (value) => value === false, WAIT);
    }),

    documentTest("Reload takes the disk text and Undo brings the edits back", "reload", async (ctx, root, opened) => {
        const { file, id, mine, theirs } = await conflict(ctx, root, opened);
        await askToSave(ctx, id);
        await click(ctx, "Reload");
        await ctx.waitFor((active) => content(active, id), (value) => value === theirs, WAIT);
        ctx.expect(await modified(ctx, id)).toBe(false);
        ctx.expect(await disk(file)).toBe(theirs);
        await focusEditor(ctx, id);
        await ctx.app.window.screen.pressKey("Control+Z");
        await ctx.waitFor((active) => content(active, id), (value) => value === mine, WAIT);
        ctx.expect(await modified(ctx, id)).toBe(true);
    }),

    documentTest("Compare opens the disk version beside the document, and saving asks again", "compare", async (ctx, root, opened) => {
        const { file, id, mine, theirs } = await conflict(ctx, root, opened);
        await askToSave(ctx, id);
        await click(ctx, "Compare");
        const pairs = await ctx.waitFor((active) => active.app.pages.compare.pairs, (value) => value.length === 1, WAIT);
        const diskPage = [pairs[0].leftPageId, pairs[0].rightPageId].find((pageId) => pageId !== id);
        opened.push(diskPage);
        ctx.expect(await content(ctx, diskPage)).toBe(theirs);
        ctx.expect(await content(ctx, id)).toBe(mine);
        ctx.expect(await modified(ctx, id)).toBe(true);
        ctx.expect(await disk(file)).toBe(theirs);
        await ctx.app.pages.compare.exit(id);
        // The two pages stay grouped, so there would be two editors on screen.
        await dcall(ctx, "pages.closePage", [diskPage]);
        await askToSave(ctx, id);
        await click(ctx, "Cancel");
        ctx.expect(await disk(file)).toBe(theirs);
    }),

    documentTest("after a restart with a draft, a changed file still asks", "restart", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await type(ctx, id, "my edit before the restart\n");
        await ctx.restartApp();
        await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === "my edit before the restart\n", WAIT);
        await writeFile(file, "changed outside\n");
        await askToSave(ctx, id);
        await click(ctx, "Cancel");
        ctx.expect(await disk(file)).toBe("changed outside\n");
    }, { requires: ["launch"] }),

    documentTest("a change made just before a restart still asks after it", "restart-closed", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await type(ctx, id, "my edit before the restart\n");
        await writeFile(file, "changed before the restart\n");
        await ctx.restartApp();
        await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === "my edit before the restart\n", WAIT);
        await askToSave(ctx, id);
        await click(ctx, "Cancel");
        ctx.expect(await disk(file)).toBe("changed before the restart\n");
    }, { requires: ["launch"] }),

    documentTest("an unlocked encrypted document asks, and Compare keeps the disk text encrypted in its draft", "encrypted", async (ctx, root, opened) => {
        const file = path.join(root, "secret.txt");
        const markers = ["US2460-MARKER-original", "US2460-MARKER-theirs", "US2460-MARKER-mine"];
        await writeFile(file, await encrypt(ctx, `${markers[0]}\n`));
        const id = await open(ctx, opened, file);
        await unlock(ctx, id, PASSWORD);
        await type(ctx, id, markers[2]);
        const theirs = await encrypt(ctx, `${markers[1]}\n`);
        await writeFile(file, theirs);
        await askToSave(ctx, id);
        await click(ctx, "Compare");
        const pairs = await ctx.waitFor((active) => active.app.pages.compare.pairs, (value) => value.length === 1, WAIT);
        const diskPage = [pairs[0].leftPageId, pairs[0].rightPageId].find((pageId) => pageId !== id);
        opened.push(diskPage);
        ctx.expect(await content(ctx, diskPage)).toBe(`${markers[1]}\n`);
        ctx.expect(await dcall(ctx, pagePath(diskPage, "editor.decrypted"))).toBe(true);
        ctx.expect(await disk(file)).toBe(theirs);
        // A restart writes every draft.
        await ctx.restartApp();
        await expectNoMarkersOnDisk(ctx, await profileFolder(ctx), markers);
    }, { requires: ["launch"] }),

    documentTest("Save in the close question, then Cancel, keeps the tab", "close-save-cancel", async (ctx, root, opened) => {
        const { file, id, mine, theirs } = await conflict(ctx, root, opened);
        await dcall(ctx, "pages.closePage", [id]);
        await waitDialog(ctx, "Unsaved Changes");
        await click(ctx, "Save");
        await waitDialog(ctx, CONFLICT_TITLE);
        await click(ctx, "Cancel");
        await waitNoDialog(ctx);
        ctx.expect((await ctx.app.pages.all).some((page) => page.id === id)).toBe(true);
        ctx.expect(await content(ctx, id)).toBe(mine);
        ctx.expect(await disk(file)).toBe(theirs);
    }),

    documentTest("a file deleted and created again reloads into an unedited tab", "recreate-clean", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await rm(file);
        await waitDeleted(ctx, id, true);
        ctx.expect(await modified(ctx, id)).toBe(true);
        await writeFile(file, "created again\n");
        await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === "created again\n", WAIT);
        ctx.expect(await modified(ctx, id)).toBe(false);
    }),

    documentTest("a file deleted and created again under unsaved edits asks on save", "recreate-edited", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await type(ctx, id, "my edit\n");
        await rm(file);
        await waitDeleted(ctx, id, true);
        await writeFile(file, "created again\n");
        await waitDeleted(ctx, id, false);
        ctx.expect(await content(ctx, id)).toBe("my edit\n");
        await askToSave(ctx, id);
        await click(ctx, "Cancel");
        ctx.expect(await disk(file)).toBe("created again\n");
    }),

    documentTest("a file touched without a content change does not ask", "touched", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        await writeFile(file, "original\n");
        const id = await open(ctx, opened, file);
        await type(ctx, id, "my edit\n");
        const later = new Date(Date.now() + 60000);
        await utimes(file, later, later);
        await watcherSettled(ctx, opened, root);
        await pressSave(ctx, id);
        await ctx.waitFor(() => disk(file), (value) => value === "my edit\n", WAIT);
        ctx.expect(await dialogTitle(ctx)).toBe(null);
    }),

    documentTest("saving one ZIP entry does not make the other ask", "zip", async (ctx, root, opened) => {
        const archive = path.join(root, "two.zip");
        const zip = new JSZip();
        zip.file("a.txt", "entry a\n");
        zip.file("b.txt", "entry b\n");
        await writeFile(archive, await zip.generateAsync({ type: "nodebuffer" }));
        const a = await open(ctx, opened, `${archive}!a.txt`);
        const b = await open(ctx, opened, `${archive}!b.txt`);
        const entry = async (name) => (await JSZip.loadAsync(await readFile(archive))).file(name).async("string");
        await type(ctx, b, "entry b edited\n");
        await type(ctx, a, "entry a edited\n");
        await pressSave(ctx, a);
        await ctx.waitFor((active) => modified(active, a), (value) => value === false, WAIT);
        await watcherSettled(ctx, opened, root);
        await pressSave(ctx, b);
        await ctx.waitFor((active) => modified(active, b), (value) => value === false, WAIT);
        ctx.expect(await dialogTitle(ctx)).toBe(null);
        ctx.expect(await entry("a.txt")).toBe("entry a edited\n");
        ctx.expect(await entry("b.txt")).toBe("entry b edited\n");
    }),

    documentTest("script and call save() of a changed file reject at once and write nothing", "script-reject", async (ctx, root, opened) => {
        const { file, id, theirs } = await conflict(ctx, root, opened);
        const result = await scriptSave(ctx, id);
        ctx.expect(result).toContain("error: Not saved:");
        ctx.expect(result).toContain("changed on disk");
        ctx.expect(result).toContain("app.fs.write");
        let failure = "";
        try { await dcall(ctx, pagePath(id, "save"), []); } catch (error) { failure = String(error.message ?? error); }
        ctx.expect(failure).toContain("changed on disk");
        ctx.expect(await dialogTitle(ctx)).toBe(null);
        ctx.expect(await disk(file)).toBe(theirs);
        ctx.expect(await modified(ctx, id)).toBe(true);
    }),

    documentTest("the two ways the save error offers work", "script-ways", async (ctx, root, opened) => {
        const { file, id, mine } = await conflict(ctx, root, opened);
        const target = JSON.stringify(file);
        ctx.expect(await scriptSave(ctx, id)).toContain("error: Not saved:");
        ctx.expect(await scriptSave(ctx, id, `await app.fs.write(${target}, p.content);`)).toBe("saved");
        ctx.expect(await disk(file)).toBe(mine);

        await setContent(ctx, id, "another edit\n");
        await writeFile(file, "another outside change\n");
        ctx.expect(await scriptSave(ctx, id)).toContain("error: Not saved:");
        ctx.expect(await scriptSave(ctx, id, `p.content = await app.fs.read(${target});`)).toBe("saved");
        ctx.expect(await content(ctx, id)).toBe("another outside change\n");
        ctx.expect(await disk(file)).toBe("another outside change\n");
    }),

    documentTest("characters the encoding cannot hold ask to save as UTF-8", "encoding", async (ctx, root, opened) => {
        const file = path.join(root, "western.txt");
        const sentence = "Le café est très bon, la crème brûlée était délicieuse — à bientôt. Préférez-vous l’été?";
        await ctx.app.fs.write(file, sentence, "windows-1252");
        const bytes = await readFile(file);
        const id = await open(ctx, opened, file);
        const mine = `${sentence} → 🙂`;
        await type(ctx, id, mine);

        ctx.expect(await scriptSave(ctx, id)).toContain("error: Not saved:");
        ctx.expect((await readFile(file)).equals(bytes)).toBe(true);

        await pressSave(ctx, id);
        await waitDialog(ctx, ENCODING_TITLE);
        ctx.expect(await dcall(ctx, "dialogs[0].buttons")).toEqual(["Save as UTF-8", "Cancel"]);
        await click(ctx, "Cancel");
        await waitNoDialog(ctx);
        ctx.expect((await readFile(file)).equals(bytes)).toBe(true);
        ctx.expect(await modified(ctx, id)).toBe(true);

        await pressSave(ctx, id);
        await waitDialog(ctx, ENCODING_TITLE);
        await click(ctx, "Save as UTF-8");
        await ctx.waitFor(() => disk(file), (value) => value === mine, WAIT);
        await ctx.waitFor((active) => modified(active, id), (value) => value === false, WAIT);
    }),

    documentTest("after Encrypt, a changed windows-1251 file reloads with its own encoding", "encrypt-encoding", async (ctx, root, opened) => {
        const file = path.join(root, "cyrillic.txt");
        const first = "Привіт, це звичайний текст у кодуванні Windows. Він потрібен, щоб перевірити перезавантаження файлу.";
        const theirs = "Інший текст з іншої програми: його також записано у кодуванні Windows, і він має читатися правильно.";
        await writeFile(file, iconv.encode(first, "windows-1251"));
        const id = await open(ctx, opened, file);
        ctx.expect(await content(ctx, id)).toBe(first);
        await dcall(ctx, pagePath(id, "editor.showEncryptionDialog"), []);
        await ctx.waitFor((active) => dcall(active, "dialogs[0].buttons"), (buttons) => buttons.includes("Encrypt"), WAIT);
        await dcall(ctx, "window.screen.type", ['[data-name="password-dialog-password"] input', PASSWORD]);
        await dcall(ctx, "window.screen.type", ['[data-name="password-dialog-confirm"] input', PASSWORD]);
        await dcall(ctx, "window.screen.click", ['[data-name="password-submit"]']);
        await ctx.waitFor((active) => active.app.pages[id].editor.encrypted, (value) => value === true, WAIT);
        await writeFile(file, iconv.encode(theirs, "windows-1251"));

        await askToSave(ctx, id);
        await click(ctx, "Reload");
        await ctx.waitFor((active) => content(active, id), (value) => value === theirs, WAIT);
        ctx.expect(await modified(ctx, id)).toBe(false);
        await setContent(ctx, id, `${theirs} Ще.`);
        await pressSave(ctx, id);
        await ctx.waitFor((active) => modified(active, id), (value) => value === false, WAIT);
        ctx.expect((await readFile(file)).equals(iconv.encode(`${theirs} Ще.`, "windows-1251"))).toBe(true);
    }),

    documentTest("a link added in the Link editor is saved by a save made at once", "links-flush", async (ctx, root, opened) => {
        const file = path.join(root, "list.link.json");
        await writeFile(file, '{"links":[],"state":{}}\n');
        const id = await open(ctx, opened, file);
        await ctx.waitFor((active) => active.app.pages[id].editor.id, (value) => value === "link-view", WAIT);
        // One script: the save follows the edit before the editor's own delayed write.
        const result = await ctx.script(
            `const p = app.pages.findPage(${JSON.stringify(id)});
             await p.editor.addLink("https://added.example/", "Added");
             return (await p.save()) ? "saved" : "not saved";`,
        );
        ctx.expect(result).toBe("saved");
        ctx.expect(await disk(file)).toContain("https://added.example/");
        await ctx.waitFor((active) => modified(active, id), (value) => value === false, WAIT);
    }),

    documentTest("a file that could not be read is not overwritten by an empty document", "unreadable", async (ctx, root, opened) => {
        const file = path.join(root, "locked.txt");
        await writeFile(file, "precious text\n");
        await failReads(ctx, file);
        const id = await open(ctx, opened, file);
        await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === "", WAIT);
        await release(ctx, "readFile", file);
        await pressSave(ctx, id);
        await ctx.waitFor(
            async (active) => ({ title: await dialogTitle(active), text: await disk(file) }),
            (value) => value.title !== null || value.text !== "precious text\n",
            WAIT,
        );
        ctx.expect(await disk(file)).toBe("precious text\n");
        ctx.expect(await dialogTitle(ctx)).toBe(CONFLICT_TITLE);
        await click(ctx, "Cancel");
    }),

    documentTest("bookmarks: an external change plus an edit is not overwritten, a toast asks, and later edits save", "bookmarks-conflict", async (ctx, root, opened) => {
        await withBookmarks(ctx, root, async (file, page) => {
            await addBookmark(ctx, page.id);
            await ctx.waitFor(() => links(file), (value) => value.length === 1, WAIT);
            // The reload of the external change is held, so the bookmark is added before it arrives.
            await hold(ctx, "readFile", file);
            const outside = { links: [{ id: "outside", title: "Added outside", href: "https://outside.example/", category: "", tags: [] }], state: {} };
            await writeFile(file, JSON.stringify(outside));
            await waitHeld(ctx, "readFile", file);
            await page.editor.navigateAndWait(fixturePage(ctx, "profiles", "bookmark-default.html"));
            await addBookmark(ctx, page.id);
            // The link editor writes into its host 300 ms later; a watcher round trip is longer than that.
            await watcherSettled(ctx, opened, root);
            await release(ctx, "readFile", file);
            await ctx.waitFor(
                async (active) => ({ alerts: await alerts(active), links: await links(file) }),
                (value) => value.alerts.some((alert) => alert.message.includes("bookmarks.link.json"))
                    || value.links.every((link) => link.id !== "outside"),
                WAIT,
            );
            ctx.expect((await links(file)).map((link) => link.id)).toEqual(["outside"]);

            const toast = (await alerts(ctx)).find((alert) => alert.message.includes("bookmarks.link.json"));
            ctx.expect(Boolean(toast)).toBe(true);
            await dcall(ctx, "window.screen.click", [`text=${JSON.stringify(toast.message)}`]);
            await waitDialog(ctx, CONFLICT_TITLE);
            await click(ctx, "Overwrite");
            await ctx.waitFor(() => links(file), (value) => value.length === 2, WAIT);
            await page.editor.navigateAndWait(fixturePage(ctx, "profiles", "bookmark.html") + "?third");
            await addBookmark(ctx, page.id);
            await ctx.waitFor(() => links(file), (value) => value.length === 3, WAIT);
        });
    }),

    documentTest("bookmarks: an edit made during a slow save is saved too", "bookmarks-slow", async (ctx, root, opened) => {
        await withBookmarks(ctx, root, async (file, page) => {
            await hold(ctx, "writeFile", file);
            await addBookmark(ctx, page.id);
            await waitHeld(ctx, "writeFile", file);
            await page.editor.navigateAndWait(fixturePage(ctx, "profiles", "bookmark-default.html"));
            await addBookmark(ctx, page.id);
            await watcherSettled(ctx, opened, root);
            await release(ctx, "writeFile", file);
            await ctx.waitFor(() => links(file), (value) => value.length === 2, WAIT);
        });
    }),

    documentTest("board variables: an external change of another key survives a set", "board-vars", async (ctx, root, opened) => {
        const file = path.join(root, "vars.env.json");
        await writeFile(file, JSON.stringify({ us2460: { default: { FIRST: "1" } } }));
        const previous = await ctx.app.settings.get("board-vars.file");
        try {
            await ctx.app.settings.set("board-vars.file", file);
            await ctx.script('await app.boardVars.set("us2460", "SECOND", "2"); return "set";');
            await watcherSettled(ctx, opened, root);
            await hold(ctx, "readFile", file);
            const text = JSON.parse(await disk(file));
            text.us2460.default.OUTSIDE = "kept";
            await writeFile(file, JSON.stringify(text));
            await waitHeld(ctx, "readFile", file);
            await ctx.script('window.__us2460Set = "pending"; app.boardVars.set("us2460", "THIRD", "3").then(() => { window.__us2460Set = "done"; }, (e) => { window.__us2460Set = e.message; }); return "started";');
            await release(ctx, "readFile", file);
            await ctx.waitFor(
                (active) => dcall(active, "window.screen.evaluate", ["() => window.__us2460Set"]),
                (value) => value !== "pending",
                WAIT,
            );
            ctx.expect(JSON.parse(await disk(file)).us2460.default).toEqual({ FIRST: "1", SECOND: "2", OUTSIDE: "kept", THIRD: "3" });
        } finally {
            await ctx.app.settings.set("board-vars.file", previous ?? "");
        }
    }),

    documentTest("a board's host.save() asks before it overwrites a changed file", "board-save", async (ctx, root, opened) => {
        const board = fixtureBoard(ctx, "extensions/ext-board");
        const file = path.join(root, "sample.us2094");
        try {
            await trustAgain(ctx, board);
            await writeFile(file, "fixture-original");
            const id = await open(ctx, opened, file);
            await ctx.waitFor(pagePath(id, "editor.frameReady"), (value) => value === true, { timeout: 15000 });
            const editor = ctx.handle(ctx.app.pages[id].editor);
            await editor.waitFor({ selector: "#save-updated" });
            await setContent(ctx, id, "my unsaved text");
            await writeFile(file, "changed outside");
            await dcall(ctx, pagePath(id, "editor.click"), ["#save-updated"]);
            await ctx.waitFor(
                async (active) => ({ title: await dialogTitle(active), text: await disk(file) }),
                (value) => value.title !== null || value.text !== "changed outside",
                WAIT,
            );
            ctx.expect(await disk(file)).toBe("changed outside");
            ctx.expect(await dialogTitle(ctx)).toBe(CONFLICT_TITLE);
            await click(ctx, "Cancel");
        } finally {
            await quiet(() => closeBoardPage(ctx, opened[0]));
            await quiet(() => untrustBoard(ctx, board));
        }
    }),

    documentTest("a write that fails half way keeps the text, and the cut file is not loaded over it", "failed-write", async (ctx, root, opened) => {
        const file = path.join(root, "notes.txt");
        const full = "first line of the document\nsecond line of the document\n";
        await writeFile(file, full);
        const id = await open(ctx, opened, file);
        await truncateWrites(ctx, file);
        await pressSave(ctx, id);
        await ctx.waitFor(() => disk(file), (value) => value.length < full.length, WAIT);
        await gate(ctx, "reset");
        await watcherSettled(ctx, opened, root);

        ctx.expect(await content(ctx, id)).toBe(full);
        ctx.expect(await modified(ctx, id)).toBe(true);
        await pressSave(ctx, id);
        const outcome = await ctx.waitFor(
            async (active) => ({ title: await dialogTitle(active), text: await disk(file) }),
            (value) => value.title !== null || value.text === full,
            WAIT,
        );
        if (outcome.title !== null) await click(ctx, "Overwrite");
        await ctx.waitFor(() => disk(file), (value) => value === full, WAIT);
        await ctx.waitFor((active) => modified(active, id), (value) => value === false, WAIT);
    }),

    documentTest("bookmarks: a bookmark added just before the browser tab closes is saved", "bookmarks-close", async (ctx, root) => {
        await withBookmarks(ctx, root, async (file, page) => {
            await addBookmark(ctx, page.id);
            await closeBrowserPage(ctx, page);
            await ctx.waitFor(() => links(file), (value) => value.length === 1, WAIT);
        });
    }),

    documentTest("a page made with content keeps it over a restart, without a lost-draft message", "added-page", async (ctx, root, opened) => {
        const text = "content given to addEditorPage\n";
        const { id } = await ctx.app.pages.addEditorPage("monaco", "plaintext", "us-2460-added", text);
        opened.push(id);
        const lost = async (active) => (await alerts(active))
            .filter((alert) => alert.message.includes("us-2460-added were not found"));
        ctx.expect(await modified(ctx, id)).toBe(true);
        ctx.expect(await lost(ctx)).toEqual([]);
        await ctx.restartApp();
        await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === text, WAIT);
        ctx.expect(await modified(ctx, id)).toBe(true);
        ctx.expect(await lost(ctx)).toEqual([]);
    }, { requires: ["launch"] }),

    documentTest("a hidden board's host.save() on a changed file shows a toast that asks", "board-hidden", async (ctx, root, opened) => {
        const board = fixtureBoard(ctx, "extensions/ext-board");
        const file = path.join(root, "hidden.us2094");
        try {
            await trustAgain(ctx, board);
            await writeFile(file, "fixture-original");
            const id = await open(ctx, opened, file);
            await ctx.waitFor(pagePath(id, "editor.frameReady"), (value) => value === true, { timeout: 15000 });
            await ctx.handle(ctx.app.pages[id].editor).waitFor({ selector: "#save-updated" });
            await setContent(ctx, id, "my unsaved text");
            await writeFile(file, "changed outside");
            const other = await ctx.app.pages.addEmptyPage();
            opened.push(other.id);
            await ctx.waitFor((active) => active.app.pages.activePage.id, (value) => value === other.id, WAIT);
            await setContent(ctx, id, "save-now");

            const toast = await ctx.waitFor(
                async (active) => (await alerts(active)).find((alert) => alert.message.includes("hidden.us2094")),
                Boolean, WAIT,
            );
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            ctx.expect(await disk(file)).toBe("changed outside");
            await dcall(ctx, "window.screen.click", [`text=${JSON.stringify(toast.message)}`]);
            await waitDialog(ctx, CONFLICT_TITLE);
            await click(ctx, "Cancel");
            ctx.expect(await disk(file)).toBe("changed outside");
        } finally {
            await quiet(() => closeBoardPage(ctx, opened[0]));
            await quiet(() => untrustBoard(ctx, board));
        }
    }),

    documentTest("a board's write into a locked document is ignored", "board-locked", async (ctx, root, opened) => {
        const board = fixtureBoard(ctx, "extensions/ext-board");
        const file = path.join(root, "locked.us2094");
        try {
            await trustAgain(ctx, board);
            const cipher = await encrypt(ctx, "US2460 locked original");
            await writeFile(file, cipher);
            const id = await open(ctx, opened, file);
            await ctx.waitFor(pagePath(id, "editor.frameReady"), (value) => value === true, { timeout: 15000 });
            const editor = ctx.handle(ctx.app.pages[id].editor);
            await editor.waitFor({ selector: "#save-updated" });
            await editor.click("#save-updated");
            // The button writes "fixture-updated", saves, and then reports.
            await editor.waitFor({ text: "saved" });

            ctx.expect(await content(ctx, id)).toBe(cipher);
            ctx.expect(await modified(ctx, id)).toBe(false);
            ctx.expect(await disk(file)).toBe(cipher);
            const cache = path.join(await profileFolder(ctx), "data", "cache");
            const leaked = [];
            for (const name of await readdir(cache).catch(() => [])) {
                const text = await readFile(path.join(cache, name), "utf8").catch(() => "");
                if (text.includes("fixture-updated") || text.includes("US2460 locked original")) leaked.push(name);
            }
            ctx.expect(leaked).toEqual([]);
        } finally {
            await quiet(() => closeBoardPage(ctx, opened[0]));
            await quiet(() => untrustBoard(ctx, board));
        }
    }),

    documentTest("a source without stat: a change under edits asks, its own save does not", "no-stat", async (ctx, root, opened) => {
        ctx.expect(await ctx.script(MEMORY_PROVIDER)).toBe("opened");
        const page = await ctx.waitFor(
            async (active) => (await active.app.pages.all).find((entry) => entry.filePath === "us2460mem://doc"),
            Boolean, WAIT,
        );
        const id = page.id;
        opened.push(id);
        await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === "original\n", WAIT);

        // Our own write is reported while newer text is typed: saving again does not ask.
        await type(ctx, id, "first save\n");
        await pressSave(ctx, id);
        await ctx.waitFor(() => memoryText(ctx), (value) => value === "first save\n", WAIT);
        await type(ctx, id, "second save\n");
        await memoryEvent(ctx);
        await pressSave(ctx, id);
        await ctx.waitFor(() => memoryText(ctx), (value) => value === "second save\n", WAIT);
        ctx.expect(await dialogTitle(ctx)).toBe(null);
        await ctx.waitFor((active) => modified(active, id), (value) => value === false, WAIT);

        await type(ctx, id, "my edit\n");
        await memoryEvent(ctx, "their change\n");
        await askToSave(ctx, id);
        await click(ctx, "Cancel");
        ctx.expect(await memoryText(ctx)).toBe("their change\n");
        ctx.expect(await content(ctx, id)).toBe("my edit\n");
    }),
];
