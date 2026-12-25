import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "../../../lib/context.mjs";
import { expectNoMarkersOnDisk, profileFolder, restartWithDiskCheck } from "../../helpers/profile-scan.mjs";
import {
    CURRENT_PREFIX, addUntitled, blockDraft, closeOwnedPages, content, decryptText, draftPaths, duplicateTab, encryptPage,
    encryptText, exists, hostId, isLocked, member, moveToNewWindow, openBytes, removeDrafts, restoredContent, savedState,
    setContent, uniqueMarker, unlockPage, waitForAlert, waitForDraft, waitForSavedModified, windowHolding,
} from "./helpers.mjs";

export const alone = "time";

const require = createRequire(import.meta.url);
const iconv = require("iconv-lite");
const JSZip = require("jszip");

const password = "US-2458 test password";
const root = "us-2458";

// Long enough for the encoding detector to recognize windows-1251.
const cyrillicSource = "Это исходный текст файла в кодировке windows-1251. Он достаточно длинный для определения.\n";
const cyrillicEdit = `${cyrillicSource}Несохранённая правка: привет, мир.\n`;
const utf16Source = "UTF-16 source: Ünïcödé, Ωμέγα, привет.\n";
const utf16Edit = `${utf16Source}Unsaved edit: 漢字 and é.\n`;
const zipSource = "entry source text, łódź\n";
const zipEdit = `${zipSource}unsaved entry edit: żółć\n`;

const cp1251 = (text) => iconv.encode(text, "windows-1251");
const utf16le = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(text, "utf16le")]);

async function zipBytes(text) {
    const zip = new JSZip();
    zip.file("notes.txt", text);
    return zip.generateAsync({ type: "nodebuffer" });
}

/** One page per source kind with an unsaved edit: `{ label, id, file, source, edit }`. */
async function openEditedSources(ctx, folder) {
    const items = [
        { label: "windows-1251", bytes: cp1251(cyrillicSource), name: "cp1251.txt", edit: cyrillicEdit },
        { label: "UTF-16LE", bytes: utf16le(utf16Source), name: "utf16.txt", edit: utf16Edit },
        { label: "ZIP entry", bytes: await zipBytes(zipSource), name: "archive.zip", entry: "notes.txt", edit: zipEdit },
    ];
    for (const item of items) {
        const page = await openBytes(ctx, `${folder}/${item.name}`, item.bytes, item.entry);
        Object.assign(item, page);
        await setContent(ctx, item.id, item.edit);
    }
    return items;
}

/** Collect every wrong page before failing, so one run names all the broken kinds. */
function mismatch(problems, label, actual, expected) {
    if (actual !== expected) problems.push(`${label}: got ${JSON.stringify(actual.slice(0, 60))} (length ${actual.length}), expected length ${expected.length}`);
}

export default [
    test("unsaved edits of windows-1251, UTF-16LE, ZIP-entry and untitled pages survive a restart", async (ctx) => {
        const items = [];
        try {
            items.push(...await openEditedSources(ctx, `${root}/restart`));
            // Short non-ASCII text: nothing to detect an encoding from.
            const untitled = await addUntitled(ctx);
            items.push({ label: "untitled", id: untitled.id, edit: "Ярик é" });
            await setContent(ctx, untitled.id, "Ярик é");
            await waitForSavedModified(ctx, items.map((item) => item.id));
            for (const item of items) await waitForDraft(ctx, await hostId(ctx, item.id), () => true);

            await ctx.restartApp();

            const problems = [];
            for (const item of items) mismatch(problems, item.label, await restoredContent(ctx, item.id), item.edit);
            ctx.expect(problems.join("; ")).toBe("");
        } finally {
            await closeOwnedPages(ctx, items.map((item) => item.id));
        }
    }, { requires: ["launch"] }),

    test("unsaved edits of windows-1251, UTF-16LE and ZIP-entry pages survive Duplicate", async (ctx) => {
        const owned = [];
        try {
            const items = await openEditedSources(ctx, `${root}/duplicate`);
            owned.push(...items.map((item) => item.id));
            const problems = [];
            for (const item of items) {
                const copy = await duplicateTab(ctx, item.id);
                owned.push(copy);
                mismatch(problems, `${item.label} duplicate`, await restoredContent(ctx, copy), item.edit);
                const second = await duplicateTab(ctx, copy);
                owned.push(second);
                mismatch(problems, `${item.label} duplicate of the duplicate`, await restoredContent(ctx, second), item.edit);
            }
            ctx.expect(problems.join("; ")).toBe("");
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("unsaved edits of windows-1251, UTF-16LE and ZIP-entry pages survive a move to another window", async (ctx) => {
        const owned = [];
        const moved = [];
        const problems = [];
        const inWindow = (index, id, name) => `windows[${index}].${member(id, name)}`;
        const read = (index, id) => ctx.waitFor(() => ctx.callText(inWindow(index, id, "content")),
            (value) => value.length > 0);
        // Closing a window keeps its pages; its drafts are flushed on the way out.
        const closeWindow = async (index) => {
            await ctx.call(`windows[${index}].window.close`, []);
            await ctx.waitFor(`windows[${index}].status`, (status) => status !== "open");
        };
        try {
            // Keeps the test window open while the other pages leave it.
            const anchor = await addUntitled(ctx);
            owned.push(anchor.id);
            // With text in it: a window holding only an empty page is forgotten, and a restart needs the test window.
            await setContent(ctx, anchor.id, "anchor\n");
            const items = await openEditedSources(ctx, `${root}/move`);
            owned.push(...items.map((item) => item.id));
            await waitForSavedModified(ctx, items.map((item) => item.id));
            for (const item of items) item.hostId = await hostId(ctx, item.id);
            for (const item of items) {
                const index = await moveToNewWindow(ctx, item.id);
                item.index = index;
                moved.push(item);
                mismatch(problems, `${item.label} moved`, await read(index, item.id), item.edit);
                // The target owns the draft now: what is typed there is what a restart must show.
                item.later = `${item.edit}typed in the new window: é\n`;
                await ctx.set(inWindow(index, item.id, "content"), item.later);
                try {
                    await waitForDraft(ctx, item.hostId, (text) => text === item.later);
                } catch {
                    problems.push(`${item.label}: the draft never held the text typed in the new window`);
                }
            }

            // A restart quits through the test window alone, so the other windows are closed first.
            for (const item of moved) await closeWindow(item.index);
            await ctx.restartApp();

            for (const item of moved) {
                const index = await windowHolding(ctx, item.id, { reopen: true });
                mismatch(problems, `${item.label} after restart`, await read(index, item.id), item.later);
            }
            ctx.expect(problems.join("; ")).toBe("");
        } finally {
            for (const item of moved) {
                try {
                    const index = await windowHolding(ctx, item.id, { reopen: true });
                    // A saved and closed page leaves nothing behind when its window closes.
                    // Plain ASCII first: the typed text does not fit every source encoding, and such a save is refused.
                    try { await ctx.set(inWindow(index, item.id, "content"), "cleanup\n"); } catch { /* reported above */ }
                    try { await ctx.call(inWindow(index, item.id, "editor.saveFile"), []); } catch { /* reported above */ }
                    try { await ctx.call(`windows[${index}].pages.closePage`, [item.id]); } catch { /* still there */ }
                    await closeWindow(index);
                } catch { /* already gone */ }
            }
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["launch"] }),

    test("unlocked encrypted pages, a file and a ZIP entry, survive Duplicate and a move, locked and with their edits", async (ctx) => {
        const owned = [];
        const problems = [];
        const windows = [];
        const expectLockedEdit = async (label, text, edit) => {
            if (!text.startsWith(CURRENT_PREFIX)) problems.push(`${label}: not locked: ${JSON.stringify(text.slice(0, 40))}`);
            else mismatch(problems, label, await decryptText(ctx, text, password), edit);
        };
        const inWindow = (index, id, name) => `windows[${index}].${member(id, name)}`;
        try {
            // Keeps the test window open while the pages leave it.
            const anchor = await addUntitled(ctx);
            owned.push(anchor.id);
            await setContent(ctx, anchor.id, "anchor\n");
            const cipher = await encryptText(ctx, "encrypted source\n", password);
            const items = [
                { label: "file", name: "secret.txt", bytes: cipher },
                { label: "ZIP entry", name: "secret.zip", bytes: await zipBytes(cipher), entry: "notes.txt" },
            ];
            for (const item of items) {
                Object.assign(item, await openBytes(ctx, `${root}/encrypted-move/${item.name}`, item.bytes, item.entry));
                owned.push(item.id);
                await unlockPage(ctx, item.id, password);
                item.edit = `unsaved edit of the ${item.label}: é漢\n`;
                await setContent(ctx, item.id, item.edit);

                const copy = await duplicateTab(ctx, item.id);
                owned.push(copy);
                await expectLockedEdit(`${item.label} duplicate`, await restoredContent(ctx, copy), item.edit);
                ctx.expect(await ctx.app.pages[copy].modified).toBe(true);
                ctx.expect(await content(ctx, item.id)).toBe(item.edit);

                item.index = await moveToNewWindow(ctx, item.id);
                windows.push(item);
                const moved = await ctx.waitFor(() => ctx.callText(inWindow(item.index, item.id, "content")),
                    (value) => value.length > 0);
                await expectLockedEdit(`${item.label} moved`, moved, item.edit);
            }
            ctx.expect(problems.join("; ")).toBe("");
        } finally {
            for (const item of windows) {
                // A saved and closed page leaves nothing behind when its window closes.
                try { await ctx.call(inWindow(item.index, item.id, "editor.saveFile"), []); } catch { /* reported above */ }
                try { await ctx.call(`windows[${item.index}].pages.closePage`, [item.id]); } catch { /* still there */ }
                try {
                    await ctx.call(`windows[${item.index}].window.close`, []);
                    await ctx.waitFor(`windows[${item.index}].status`, (status) => status !== "open");
                } catch { /* already gone */ }
            }
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["launch"] }),

    test("text the user emptied stays empty and modified after a restart", async (ctx) => {
        let page;
        try {
            page = await openBytes(ctx, `${root}/emptied/emptied.txt`, "text the user deletes\n");
            await setContent(ctx, page.id, "");
            await waitForSavedModified(ctx, [page.id]);
            await waitForDraft(ctx, await hostId(ctx, page.id), (text) => text === "");

            await ctx.restartApp();

            ctx.expect(await restoredContent(ctx, page.id)).toBe("");
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally {
            await closeOwnedPages(ctx, [page?.id]);
        }
    }, { requires: ["launch"] }),

    test("drafts: text that never pauses reaches its draft and the session", async (ctx) => {
        let page;
        try {
            const base = "a log that never pauses\n";
            page = await openBytes(ctx, `${root}/stream/stream.txt`, base);
            const id = await hostId(ctx, page.id);
            const { current } = await draftPaths(ctx, id);
            let ticks = 0;
            let largestGap = 0;
            let last;
            let draftFound = false;
            let sessionFound = false;
            const end = Date.now() + 14000;
            while (Date.now() < end && !(draftFound && sessionFound)) {
                await setContent(ctx, page.id, base + "tick\n".repeat(++ticks));
                if (last !== undefined) largestGap = Math.max(largestGap, Date.now() - last);
                last = Date.now();
                await new Promise((resolve) => setTimeout(resolve, 150));
                draftFound ||= (await readFile(current, "utf8").catch(() => "")).includes("tick");
                sessionFound ||= (await savedState(ctx))?.pages.find((item) => item.id === page.id)?.modified === true;
            }
            // A longer gap is a pause, and the run would prove nothing.
            ctx.expect(largestGap < 450).toBe(true);
            ctx.expect(draftFound).toBe(true);
            ctx.expect(sessionFound).toBe(true);
        } finally {
            await closeOwnedPages(ctx, [page?.id]);
        }
    }),

    test("an edit made just before quitting is kept", async (ctx) => {
        let page;
        try {
            page = await openBytes(ctx, `${root}/quit/quit.txt`, "quit source\n");
            const edit = "typed right before quit: é\n";
            await setContent(ctx, page.id, edit);
            await ctx.restartApp();
            ctx.expect(await restoredContent(ctx, page.id)).toBe(edit);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally {
            await closeOwnedPages(ctx, [page?.id]);
        }
    }, { requires: ["launch"] }),

    test("drafts in the old {id}.txt form load with the user's text, are rewritten, and the old file is removed", async (ctx) => {
        const items = [];
        const open = async (label, name, bytes, oldDraft, expected, entry) => {
            const page = await openBytes(ctx, `${root}/old/${name}`, bytes, entry);
            items.push({ label, oldDraft, expected, ...page });
        };
        try {
            const utf8Edit = `${cyrillicSource}черновик в UTF-8\n`;
            await open("UTF-8 draft of a windows-1251 file", "a.txt", cp1251(cyrillicSource), Buffer.from(utf8Edit), utf8Edit);
            await open("windows-1251 draft", "b.txt", cp1251(cyrillicSource), cp1251(cyrillicEdit), cyrillicEdit);
            await open("UTF-16LE draft with BOM", "c.txt", utf16le(utf16Source), utf16le(utf16Edit), utf16Edit);
            await open("plain UTF-8 draft", "d.txt", "plain source\n", Buffer.from("plain draft é\n"), "plain draft é\n");
            const cipher = await encryptText(ctx, "old encrypted draft\n", password);
            await open("ENC draft", "e.txt", "plain source\n", Buffer.from(cipher), cipher);
            await open("ZIP entry draft", "f.zip", await zipBytes(zipSource), Buffer.from(zipEdit), zipEdit, "notes.txt");
            const untitled = await addUntitled(ctx);
            items.push({ label: "untitled draft", id: untitled.id, oldDraft: Buffer.from("старый é"), expected: "старый é" });

            // A crash during the old in-place write leaves an empty draft: that is no draft, not an empty document.
            await open("empty old draft of a file", "g.txt", "source under an empty draft\n", Buffer.alloc(0),
                "source under an empty draft\n");
            items.at(-1).empty = true;
            // Checked first, while its message is still on screen.
            items.unshift(items.pop());
            const emptyUntitled = await addUntitled(ctx);
            items.push({ label: "empty old untitled draft", id: emptyUntitled.id, oldDraft: Buffer.alloc(0), expected: "", empty: true });

            for (const item of items) await setContent(ctx, item.id, `${item.label}: placeholder edit é\n`);
            await waitForSavedModified(ctx, items.map((item) => item.id));
            for (const item of items) {
                item.hostId = await hostId(ctx, item.id);
                await waitForDraft(ctx, item.hostId, (text) => text.length > 0);
            }
            // The app is idle now (every draft written), so shutdown does not overwrite what is planted here.
            for (const item of items) {
                await removeDrafts(ctx, item.hostId);
                await writeFile((await draftPaths(ctx, item.hostId)).legacy, item.oldDraft);
            }

            await ctx.restartApp();

            const problems = [];
            for (const item of items) {
                mismatch(problems, item.label, await restoredContent(ctx, item.id), item.expected);
                const { current, legacy } = await draftPaths(ctx, item.hostId);
                if (item.empty) {
                    if (await ctx.app.pages[item.id].modified) problems.push(`${item.label}: page is modified`);
                    if (await exists(current)) problems.push(`${item.label}: an empty draft was rewritten`);
                    if (item.file) {
                        const alerts = await ctx.app.ui.alerts.list();
                        if (!alerts.some((alert) => alert.message.includes("g.txt"))) problems.push(`${item.label}: no message`);
                        if (await readFile(item.file, "utf8") !== item.expected) problems.push(`${item.label}: source file changed`);
                    }
                    continue;
                }
                try {
                    await ctx.waitFor(async () => await exists(current) && !await exists(legacy), Boolean, { timeout: 5000 });
                    mismatch(problems, `${item.label} new draft file`, await readFile(current, "utf8"), item.expected);
                } catch {
                    problems.push(`${item.label}: new-form draft missing or old file still there`);
                }
            }
            ctx.expect(problems.join("; ")).toBe("");
        } finally {
            await closeOwnedPages(ctx, items.map((item) => item.id));
        }
    }, { requires: ["launch"] }),

    test("a modified page whose draft is missing shows the source text, unmodified", async (ctx) => {
        const owned = [];
        try {
            const source = "the file on disk must survive\n";
            const page = await openBytes(ctx, `${root}/missing/missing.txt`, source);
            const untitled = await addUntitled(ctx);
            owned.push(page.id, untitled.id);
            const ids = [];
            for (const id of owned) await setContent(ctx, id, "an edit whose draft gets lost\n");
            await waitForSavedModified(ctx, owned);
            for (const id of owned) {
                ids.push(await hostId(ctx, id));
                await waitForDraft(ctx, ids.at(-1), (text) => text.length > 0);
            }
            for (const id of ids) await removeDrafts(ctx, id);

            await ctx.restartApp();

            ctx.expect(await restoredContent(ctx, page.id)).toBe(source);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(false);
            ctx.expect(await readFile(page.file, "utf8")).toBe(source);
            ctx.expect((await ctx.app.ui.alerts.list()).some((alert) => alert.message.includes("missing.txt"))).toBe(true);
            ctx.expect(await content(ctx, untitled.id)).toBe("");
            ctx.expect(await ctx.app.pages[untitled.id].modified).toBe(false);
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["launch"] }),

    test("a draft that cannot be read gives the restore-failed page, and Retry loads it", async (ctx) => {
        let page;
        try {
            const source = "source under an unreadable draft\n";
            const edit = "the unsaved edit é\n";
            page = await openBytes(ctx, `${root}/unreadable/unreadable.txt`, source);
            await setContent(ctx, page.id, edit);
            await waitForSavedModified(ctx, [page.id]);
            const id = await hostId(ctx, page.id);
            const draft = await waitForDraft(ctx, id, (text) => text === edit);
            await blockDraft(ctx, id);

            await ctx.restartApp();

            // A page that fails during startup restore stays on the loading shell, which shows the error and Retry.
            const retry = `[data-page-id=${JSON.stringify(page.id)}] [data-name="page-loading-retry"]`;
            const hasRetry = () => ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(retry)}))`);
            await ctx.app.pages.showPage(page.id);
            await ctx.waitFor(hasRetry, Boolean);

            await removeDrafts(ctx, id);
            await writeFile(draft.file, edit);
            await ctx.app.window.screen.click(retry);
            ctx.expect(await restoredContent(ctx, page.id)).toBe(edit);
            ctx.expect(await readFile(page.file, "utf8")).toBe(source);
        } finally {
            await closeOwnedPages(ctx, [page?.id]);
        }
    }, { requires: ["launch"] }),

    test("a failed draft write is reported and retried until it succeeds", async (ctx) => {
        let page;
        try {
            page = await openBytes(ctx, `${root}/write-failure/retried.txt`, "retry source\n");
            const id = await hostId(ctx, page.id);
            await ctx.app.ui.alerts.closeAll();
            await blockDraft(ctx, id);
            await setContent(ctx, page.id, "edit that cannot be written yet é\n");
            await ctx.waitFor(async (active) => await active.app.ui.alerts.list(),
                (alerts) => alerts.some((alert) => alert.message.includes("retried.txt")));
            await removeDrafts(ctx, id);
            await waitForDraft(ctx, id, (text) => text === "edit that cannot be written yet é\n");
        } finally {
            await closeOwnedPages(ctx, [page?.id]);
        }
    }),

    test("Duplicate stops with a message when the draft cannot be written", async (ctx) => {
        const owned = [];
        let id;
        try {
            const page = await openBytes(ctx, `${root}/write-failure/kept.txt`, "kept source\n");
            owned.push(page.id);
            id = await hostId(ctx, page.id);
            await blockDraft(ctx, id);
            await setContent(ctx, page.id, "edit that cannot be copied\n");
            await waitForAlert(ctx, "kept.txt");
            await ctx.app.ui.alerts.closeAll();
            const known = new Set((await ctx.app.pages.all).map((item) => item.id));
            await ctx.call("window.screen.click", [`[data-name="page-tab"][data-page-id="${page.id}"]`, { button: "right" }], { dialog: true });
            await ctx.call("menus[0].click", ["page-tab-duplicate"], { dialog: true });
            await ctx.waitFor(async (active) => await active.app.ui.alerts.list(), (alerts) => alerts.length > 0);
            const after = await ctx.app.pages.all;
            owned.push(...after.filter((item) => !known.has(item.id)).map((item) => item.id));
            ctx.expect(after.filter((item) => !known.has(item.id)).length).toBe(0);
            ctx.expect(await content(ctx, page.id)).toBe("edit that cannot be copied\n");
        } finally {
            if (id) await removeDrafts(ctx, id);
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("one draft that cannot be written does not stop the other tabs' drafts at restart", async (ctx) => {
        const owned = [];
        let id;
        try {
            const blocked = await openBytes(ctx, `${root}/write-failure/blocked.txt`, "blocked source\n");
            const other = await openBytes(ctx, `${root}/write-failure/other.txt`, "other source\n");
            owned.push(blocked.id, other.id);
            id = await hostId(ctx, blocked.id);
            await blockDraft(ctx, id);
            await setContent(ctx, blocked.id, "cannot be written\n");
            // The window state is saved after the draft was tried (and, before this task, ahead of it).
            await waitForSavedModified(ctx, [blocked.id]);
            await setContent(ctx, other.id, "the other tab's edit é\n");

            await ctx.restartApp();

            ctx.expect(await restoredContent(ctx, other.id)).toBe("the other tab's edit é\n");
        } finally {
            if (id) await removeDrafts(ctx, id);
            // The blocked page last: its question would stay in the way of closing the other one.
            await closeOwnedPages(ctx, [...owned].reverse());
            // The blocked page may have restored as the "restore failed" page, which asks before it closes.
            const question = await ctx.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => "");
            if (question) await ctx.call("dialogs[0].click", ["Yes"], { dialog: true });
        }
    }, { requires: ["launch"] }),

    test("text typed into an unlocked encrypted file is never on the disk as plain text", async (ctx) => {
        let page;
        let id;
        const marker = uniqueMarker("secret-file");
        try {
            const cipher = await encryptText(ctx, "encrypted source\n", password);
            page = await openBytes(ctx, `${root}/encrypted/secret.txt`, cipher);
            await unlockPage(ctx, page.id, password);
            id = await hostId(ctx, page.id);
            const profile = await profileFolder(ctx);

            await setContent(ctx, page.id, `${marker}\n`);
            await waitForSavedModified(ctx, [page.id]);
            const draft = await waitForDraft(ctx, id, (text) => text.startsWith(CURRENT_PREFIX));
            ctx.expect(await decryptText(ctx, draft.text, password)).toBe(`${marker}\n`);
            await expectNoMarkersOnDisk(ctx, profile, [marker]);

            // A failed write must not fall back to plain text.
            await blockDraft(ctx, id);
            await setContent(ctx, page.id, `${marker} while the write fails\n`);
            await waitForAlert(ctx, "secret.txt");
            await expectNoMarkersOnDisk(ctx, profile, [marker]);
            await removeDrafts(ctx, id);
            await setContent(ctx, page.id, `${marker} final\n`);

            await restartWithDiskCheck(ctx, profile, [marker]);

            await expectNoMarkersOnDisk(ctx, profile, [marker]);
            const locked = await restoredContent(ctx, page.id);
            ctx.expect(locked.startsWith(CURRENT_PREFIX)).toBe(true);
            ctx.expect(await decryptText(ctx, locked, password)).toBe(`${marker} final\n`);
            ctx.expect(await ctx.app.pages[page.id].editor.encrypted).toBe(true);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally {
            if (id) await removeDrafts(ctx, id);
            await closeOwnedPages(ctx, [page?.id]);
        }
    }, { requires: ["launch"] }),

    test("text typed into an unlocked untitled page is never on the disk as plain text", async (ctx) => {
        let page;
        const marker = uniqueMarker("secret-untitled");
        try {
            page = await addUntitled(ctx);
            await setContent(ctx, page.id, "untitled secret page\n");
            await encryptPage(ctx, page.id, password);
            await unlockPage(ctx, page.id, password);
            const profile = await profileFolder(ctx);
            await setContent(ctx, page.id, `${marker}\n`);
            await waitForSavedModified(ctx, [page.id]);
            const id = await hostId(ctx, page.id);
            // Until the draft holds the typed text: encrypted, or (the defect) plain, which the scan reports.
            await ctx.waitFor(async () => {
                const { text } = await waitForDraft(ctx, id, () => true);
                if (!isLocked(text)) return text.includes(marker);
                return await decryptText(ctx, text, password) === `${marker}\n`;
            }, Boolean);
            await expectNoMarkersOnDisk(ctx, profile, [marker]);

            await restartWithDiskCheck(ctx, profile, [marker]);

            await expectNoMarkersOnDisk(ctx, profile, [marker]);
            const locked = await restoredContent(ctx, page.id);
            ctx.expect(locked.startsWith(CURRENT_PREFIX)).toBe(true);
            ctx.expect(await decryptText(ctx, locked, password)).toBe(`${marker}\n`);
        } finally {
            await closeOwnedPages(ctx, [page?.id]);
        }
    }, { requires: ["launch"] }),

    test("a session-only page writes no draft", async (ctx) => {
        let browser;
        let pageId;
        let ordinary;
        const marker = uniqueMarker("session-only");
        try {
            browser = await ctx.openBrowser(ctx.httpUrl("/browser/downloads/index.html"), { incognito: true });
            const known = new Set((await ctx.app.pages.all).map((item) => item.id));
            // "View Source" of a private page is the ordinary way to get a session-only text page.
            const inPage = (code) => ctx.waitFor((active) => active.script(code), (text) => text === "true");
            const browserId = (await ctx.app.pages.all).find((item) => item.editor === "browser-view").id;
            await ctx.app.pages.showPage(browserId);
            // Menu rows are disabled until the tab knows its address: reopen the menu until the row is enabled.
            await inPage(`
                const row = document.querySelector('[data-name="page-menu"] [data-name="view-source"]');
                const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
                (enabled ? row : document.querySelector('[data-name="page-slot"][data-page-id="${browserId}"] [data-name="toolbar-more"]'))?.click();
                return enabled;`);
            const pages = await ctx.waitFor(async (active) => await active.app.pages.all,
                (items) => items.some((item) => !known.has(item.id)));
            pageId = pages.find((item) => !known.has(item.id)).id;
            await ctx.app.pages.showPage(pageId);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(
                '[data-name="page-tab"][data-page-id="${pageId}"] [data-name="tab-session-only"]'))`)).toBe(true);
            await setContent(ctx, pageId, `${marker}\n`);
            // A later edit of an ordinary page reaching the disk shows the private page had its chance to write.
            ordinary = await openBytes(ctx, `${root}/session-only/ordinary.txt`, "ordinary source\n");
            await setContent(ctx, ordinary.id, "ordinary later edit\n");
            await waitForSavedModified(ctx, [ordinary.id]);
            await waitForDraft(ctx, await hostId(ctx, ordinary.id), (text) => text === "ordinary later edit\n");
            await ctx.app.pages.showPage(pageId);
            ctx.expect(await content(ctx, pageId)).toBe(`${marker}\n`);
            await expectNoMarkersOnDisk(ctx, await profileFolder(ctx), [marker]);
        } finally {
            await closeOwnedPages(ctx, [pageId, ordinary?.id]);
            if (browser) {
                const rest = (await ctx.app.pages.all).filter((item) => item.editor === "browser-view");
                for (const item of rest) await ctx.app.pages.closePage(item.id);
            }
        }
    }, { requires: ["launch"] }),
    test("a session-only link list writes no draft", async (ctx) => {
        let browser;
        let pageId;
        let ordinary;
        const marker = uniqueMarker("session-only-links");
        try {
            browser = await ctx.openBrowser(ctx.httpUrl("/browser/page-tools/resources.html"), { incognito: true });
            await browser.waitFor({ selector: "#resources-ready" });
            const browserId = browser.pageId;
            const known = new Set((await ctx.app.pages.all).map((item) => item.id));
            await ctx.app.pages.showPage(browserId);
            // Menu rows are disabled until the tab knows its address: reopen the menu until the row is enabled.
            await ctx.waitFor((active) => active.script(`
                const row = document.querySelector('[data-name="page-menu"] [data-name="show-resources"]');
                const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
                (enabled ? row : document.querySelector('[data-name="page-slot"][data-page-id="${browserId}"] [data-name="toolbar-more"]'))?.click();
                return enabled;`), (text) => text === "true");
            const pages = await ctx.waitFor(async (active) => await active.app.pages.all,
                (items) => items.some((item) => !known.has(item.id)));
            pageId = pages.find((item) => !known.has(item.id)).id;
            await ctx.app.pages.showPage(pageId);
            const links = { links: [{ id: "m", title: marker, href: "https://example.invalid/", category: "", tags: [] }], state: {} };
            await setContent(ctx, pageId, `${JSON.stringify(links, null, 2)}\n`);
            // A later edit of an ordinary page reaching the disk shows the private page had its chance to write.
            ordinary = await openBytes(ctx, `${root}/session-only-links/ordinary.txt`, "ordinary source\n");
            await setContent(ctx, ordinary.id, "ordinary later edit\n");
            await waitForSavedModified(ctx, [ordinary.id]);
            await waitForDraft(ctx, await hostId(ctx, ordinary.id), (text) => text === "ordinary later edit\n");
            ctx.expect(await content(ctx, pageId)).toContain(marker);
            await expectNoMarkersOnDisk(ctx, await profileFolder(ctx), [marker]);
        } finally {
            await closeOwnedPages(ctx, [pageId, ordinary?.id, browser?.pageId]);
        }
    }, { requires: ["launch"] }),
];
