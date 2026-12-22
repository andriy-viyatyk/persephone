import { test } from "../../../lib/context.mjs";
import { expectNoMarkersOnDisk, profileFolder } from "../../helpers/profile-scan.mjs";

// US-2459: encryption is document state. Every test makes up its own files and passwords.
const PASSWORD = "US-2459 first password";
const NEW_PASSWORD = "US-2459 second password";
const PREFIX = "ENC-v001:";
const PLAIN = "private original content\n";
const EDITED = "private edited content\n";

const DIALOG = { dialog: true };

function pagePath(pageId, path) {
    return `pages[${JSON.stringify(pageId)}].${path}`;
}

/** Call `run` with an isolated folder and a list of the pages to close afterwards. */
async function withFolder(ctx, name, run) {
    const root = ctx.fixture(`us-2459/${name}`);
    const openedIds = new Set();
    try {
        await ctx.app.fs.removeDir(root, true).catch(() => {});
        await ctx.app.fs.mkdir(root);
        await run(root, openedIds);
    } finally {
        await ctx.call("dialogs[0].cancel", [], DIALOG).catch(() => {});
        await closePages(ctx, openedIds);
        await ctx.app.fs.removeDir(root, true).catch(() => {});
    }
}

async function closePage(ctx, pageId) {
    const closed = await ctx.call("pages.closePage", [pageId], DIALOG);
    if (closed?.pending) {
        await ctx.waitFor("dialogs[0].title", (title) => String(title).includes("Unsaved Changes"), DIALOG);
        await ctx.call("dialogs[0].click", ["Don't Save"], DIALOG);
    }
    await ctx.waitFor((active) => active.app.pages.all, (pages) => !pages.some((page) => page.id === pageId));
}

async function closePages(ctx, openedIds) {
    for (const page of await ctx.app.pages.all) {
        if (openedIds.has(page.id)) await closePage(ctx, page.id);
    }
}

async function open(ctx, openedIds, file) {
    const page = await ctx.app.pages.openFile(file);
    openedIds.add(page.id);
    return page.id;
}

async function reopen(ctx, openedIds, pageId, file) {
    await closePage(ctx, pageId);
    openedIds.delete(pageId);
    return open(ctx, openedIds, file);
}

const content = (ctx, pageId) => ctx.callText(pagePath(pageId, "content"));
const diskText = (ctx, file) => ctx.callText("fs.read", [file]);
const encryptText = (ctx, text, password) => ctx.callText("shell.encryption.encrypt", [text, password]);
const decryptText = (ctx, text, password) => ctx.callText("shell.encryption.decrypt", [text, password]);

async function typePassword(ctx, password, confirm) {
    await ctx.call("window.screen.type", ['[data-name="password-dialog-password"] input', password], DIALOG);
    if (confirm) await ctx.call("window.screen.type", ['[data-name="password-dialog-confirm"] input', password], DIALOG);
    await ctx.call("window.screen.click", ['[data-name="password-submit"]'], DIALOG);
    await ctx.waitFor("dialogs.count", (count) => count === 0, DIALOG);
}

/** Encrypt (plain document) or Change Password (unlocked document). */
async function setPassword(ctx, pageId, password) {
    ctx.expect(await ctx.call(pagePath(pageId, "editor.showEncryptionDialog"), [], DIALOG)).toEqual({ pending: true });
    await ctx.waitFor("dialogs.count", (count) => count === 1, DIALOG);
    await typePassword(ctx, password, true);
}

async function submitUnlock(ctx, pageId, password) {
    const icon = `[data-page-id=${JSON.stringify(pageId)}] [data-part="encryption-icon"]`;
    await ctx.call("window.screen.click", [icon], DIALOG);
    await ctx.waitFor("dialogs.count", (count) => count === 1, DIALOG);
    await typePassword(ctx, password, false);
}

async function unlock(ctx, pageId, password) {
    await submitUnlock(ctx, pageId, password);
    await ctx.waitFor((active) => active.app.pages[pageId].editor.decrypted, (value) => value === true);
}

async function lock(ctx, pageId) {
    await ctx.app.pages[pageId].editor.encryptWithCurrentPassword();
    await ctx.waitFor((active) => active.app.pages[pageId].editor.encrypted, (value) => value === true);
}

async function replaceContent(ctx, pageId, text) {
    await ctx.app.pages.showPage(pageId);
    await ctx.app.window.screen.click('[data-name="page-editor"]');
    await ctx.app.window.screen.pressKey("Control+A");
    await ctx.app.pages[pageId].editor.replaceSelection(text);
    await ctx.waitFor((active) => active.app.pages[pageId].modified, (modified) => modified === true);
}

async function save(ctx, pageId) {
    ctx.expect(await ctx.app.pages[pageId].editor.saveFile()).toBe(true);
}

/** A file on disk that is already encrypted with one layer. */
async function writeEncrypted(ctx, file, text, password, encoding) {
    await ctx.app.fs.write(file, await encryptText(ctx, text, password), encoding);
}

// ── A minimal stored ZIP, so the test needs no archive library ────────

function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(entryName, text) {
    const name = Buffer.from(entryName, "utf8");
    const data = Buffer.from(text, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12);
    end.writeUInt32LE(local.length + name.length + data.length, 16);
    return Buffer.concat([local, name, data, central, name, end]);
}

/** Encrypt, save, reopen, unlock, edit with non-ASCII text, save, reopen, unlock. */
async function encodingRoundTrip(ctx, encoding, original, addition) {
    await withFolder(ctx, `encoding-${encoding}`, async (root, openedIds) => {
        const file = `${root}/note.txt`;
        await ctx.app.fs.write(file, original, encoding);
        let pageId = await open(ctx, openedIds, file);
        ctx.expect(await content(ctx, pageId)).toBe(original);

        await setPassword(ctx, pageId, PASSWORD);
        await ctx.waitFor((active) => active.app.pages[pageId].editor.encrypted, (value) => value === true);
        await save(ctx, pageId);
        ctx.expect((await diskText(ctx, file)).startsWith(PREFIX)).toBe(true);

        pageId = await reopen(ctx, openedIds, pageId, file);
        await unlock(ctx, pageId, PASSWORD);
        ctx.expect(await content(ctx, pageId)).toBe(original);
        await replaceContent(ctx, pageId, original + addition);
        await save(ctx, pageId);

        pageId = await reopen(ctx, openedIds, pageId, file);
        await unlock(ctx, pageId, PASSWORD);
        ctx.expect(await content(ctx, pageId)).toBe(original + addition);
    });
}

export default [
    test("Grid view settings of an unlocked document are in no file of the profile", async (ctx) => {
        await withFolder(ctx, "grid-settings", async (root, openedIds) => {
            const file = `${root}/private.json`;
            const column = `us2459Column${Date.now()}`;
            const search = `us2459Search${Date.now()}`;
            await writeEncrypted(ctx, file, JSON.stringify([{ [column]: "value" }]), PASSWORD);
            const pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            await ctx.app.pages[pageId].editorSwitches.switchTo("grid-json");
            await ctx.waitFor((active) => active.app.pages[pageId].editor.rowCount, (count) => count === 1);
            await ctx.app.pages[pageId].editor.setSearch(search);

            // A restart writes the session file.
            await ctx.restartApp();
            await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === pageId));
            await expectNoMarkersOnDisk(ctx, await profileFolder(ctx), [column, search]);
        });
    }, { requires: ["launch"] }),

    test("Lock right after an edit in the Links view keeps the edit", async (ctx) => {
        await withFolder(ctx, "lock-link-edit", async (root, openedIds) => {
            const file = `${root}/private.link.json`;
            await writeEncrypted(ctx, file, JSON.stringify({ links: [], state: {} }), PASSWORD);
            const pageId = await open(ctx, openedIds, file);
            await ctx.app.pages.showPage(pageId);
            // The Links view has no `decrypted` member; watch the content instead.
            await submitUnlock(ctx, pageId, PASSWORD);
            await ctx.waitFor((active) => active.callText(pagePath(pageId, "content")),
                (text) => !text.startsWith(PREFIX));
            if (await ctx.app.pages[pageId].editor.id !== "link-view") {
                await ctx.app.pages[pageId].editorSwitches.switchTo("link-view");
            }
            await ctx.waitFor((active) => active.app.pages[pageId].editor.id, (id) => id === "link-view");

            // Edit and Lock in one task, so the 300 ms write-back cannot have run in between.
            const icon = `[data-page-id=${JSON.stringify(pageId)}] [data-part="encryption-icon"]`;
            await ctx.script(`
                const links = app.pages.findPage(${JSON.stringify(pageId)}).editor;
                links.addLink("https://example.com/us2459", "US-2459 added link");
                document.querySelector(${JSON.stringify(icon)}).click();
                return "locked";
            `);
            await ctx.waitFor((active) => active.callText(pagePath(pageId, "content")),
                (text) => text.startsWith(PREFIX));
            const locked = await content(ctx, pageId);
            ctx.expect(await decryptText(ctx, locked, PASSWORD)).toContain("https://example.com/us2459");
        });
    }),

    test("locking after an unsaved edit keeps the edit, and a save writes it encrypted", async (ctx) => {
        await withFolder(ctx, "lock-keeps-edit", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            const pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            await replaceContent(ctx, pageId, EDITED);

            await lock(ctx, pageId);
            ctx.expect((await content(ctx, pageId)).startsWith(PREFIX)).toBe(true);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(EDITED);
            ctx.expect(await ctx.app.pages[pageId].modified).toBe(true);

            await save(ctx, pageId);
            ctx.expect(await decryptText(ctx, await diskText(ctx, file), PASSWORD)).toBe(EDITED);
        });
    }),

    test("unlocking after a restart shows the unsaved edit, not the disk version", async (ctx) => {
        await withFolder(ctx, "restart-unlocked", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            const before = await diskText(ctx, file);
            const pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            await replaceContent(ctx, pageId, EDITED);

            await ctx.restartApp();
            await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === pageId));
            await ctx.waitFor((active) => active.app.pages[pageId].editor.encrypted, (value) => value === true);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(EDITED);
            ctx.expect(await ctx.app.pages[pageId].modified).toBe(true);
            ctx.expect(await diskText(ctx, file)).toBe(before);
        });
    }, { requires: ["launch"] }),

    test("after Change Password and save only the new password opens the file, in one layer", async (ctx) => {
        await withFolder(ctx, "change-password", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            let pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            await setPassword(ctx, pageId, NEW_PASSWORD);
            await ctx.waitFor((active) => active.app.pages[pageId].modified, (modified) => modified === true);
            await save(ctx, pageId);

            pageId = await reopen(ctx, openedIds, pageId, file);
            await submitUnlock(ctx, pageId, PASSWORD);
            ctx.expect(await ctx.app.pages[pageId].editor.decrypted).toBe(false);
            await unlock(ctx, pageId, NEW_PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(PLAIN);
            ctx.expect(await decryptText(ctx, await diskText(ctx, file), NEW_PASSWORD)).toBe(PLAIN);
        });
    }),

    test("Encrypt does not touch the file before a save", async (ctx) => {
        await withFolder(ctx, "encrypt-no-write", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await ctx.app.fs.write(file, PLAIN);
            const pageId = await open(ctx, openedIds, file);
            await setPassword(ctx, pageId, PASSWORD);
            await ctx.waitFor((active) => active.app.pages[pageId].editor.encrypted, (value) => value === true);
            ctx.expect(await diskText(ctx, file)).toBe(PLAIN);
            ctx.expect(await ctx.app.pages[pageId].modified).toBe(true);
        });
    }),

    test("Change Password does not touch the file before a save and stays unlocked", async (ctx) => {
        await withFolder(ctx, "change-no-write", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            const before = await diskText(ctx, file);
            const pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            await setPassword(ctx, pageId, NEW_PASSWORD);
            await ctx.waitFor((active) => active.app.pages[pageId].modified, (modified) => modified === true);
            ctx.expect(await diskText(ctx, file)).toBe(before);
            ctx.expect(await ctx.app.pages[pageId].editor.decrypted).toBe(true);
            ctx.expect(await content(ctx, pageId)).toBe(PLAIN);
        });
    }),

    test("Make Unencrypted does not touch the file, and a save then writes plain text", async (ctx) => {
        await withFolder(ctx, "make-unencrypted", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            const before = await diskText(ctx, file);
            const pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            await ctx.app.pages[pageId].editor.makeUnencrypted();
            ctx.expect(await diskText(ctx, file)).toBe(before);
            ctx.expect(await ctx.app.pages[pageId].modified).toBe(true);

            await save(ctx, pageId);
            ctx.expect(await diskText(ctx, file)).toBe(PLAIN);
            ctx.expect(await ctx.app.pages[pageId].editor.decrypted).toBe(false);
        });
    }),

    test("a windows-1251 file survives encrypt, save, unlock, edit and save", async (ctx) => {
        await encodingRoundTrip(
            ctx,
            "windows-1251",
            "Это обычный русский текст для проверки кодировки. Он достаточно длинный, чтобы кодировка определилась правильно.\n",
            "Ещё одна строка с новыми словами.\n",
        );
    }),

    test("a UTF-16LE file survives encrypt, save, unlock, edit and save", async (ctx) => {
        await encodingRoundTrip(ctx, "utf-16le", "UTF-16 text: café, Привіт.\n", "Ще один рядок ✓\n");
    }),

    test("a cipher file stored as UTF-16 unlocks", async (ctx) => {
        await withFolder(ctx, "utf16-cipher", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, "Привіт, café\n", PASSWORD, "utf-16le");
            const pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe("Привіт, café\n");
        });
    }),

    test("a cipher file that charset detection reads as UTF-7 unlocks", async (ctx) => {
        await withFolder(ctx, "utf7-lookalike", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            // PLAIN under PASSWORD, with an IV chosen so that the Base64 looks like UTF-7 to jschardet.
            const cipher = `${PREFIX}MVU+Xy1iZfYC+Ae4ecH7UfVgcCmqUReT+ssWoVNe/vyMCWiAflILmQgfSC7VubMZMxx00vQ=`;
            await ctx.app.fs.write(file, cipher);
            const pageId = await open(ctx, openedIds, file);
            ctx.expect(await content(ctx, pageId)).toBe(cipher);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(PLAIN);
        });
    }),

    test("an encrypted ZIP entry keeps edits through lock, unlock and save", async (ctx) => {
        await withFolder(ctx, "zip-entry", async (root, openedIds) => {
            const zip = `${root}/box.zip`;
            const entry = `${zip}!note.txt`;
            const bytes = storedZip("note.txt", await encryptText(ctx, PLAIN, PASSWORD)).toString("base64");
            await ctx.script(`await app.fs.writeBinary(${JSON.stringify(zip)}, Buffer.from(${JSON.stringify(bytes)}, "base64"));`);

            let pageId = await open(ctx, openedIds, entry);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(PLAIN);
            await replaceContent(ctx, pageId, EDITED);
            await lock(ctx, pageId);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(EDITED);
            await save(ctx, pageId);
            ctx.expect(await decryptText(ctx, await diskText(ctx, entry), PASSWORD)).toBe(EDITED);

            pageId = await reopen(ctx, openedIds, pageId, entry);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(EDITED);
        });
    }),

    test("an untitled page can be encrypted, unlocked, edited, locked and unlocked", async (ctx) => {
        await withFolder(ctx, "untitled", async (_root, openedIds) => {
            const page = await ctx.app.pages.addEditorPage("monaco", "plaintext", "us-2459-untitled", PLAIN);
            openedIds.add(page.id);
            await setPassword(ctx, page.id, PASSWORD);
            await ctx.waitFor((active) => active.app.pages[page.id].editor.encrypted, (value) => value === true);
            await unlock(ctx, page.id, PASSWORD);
            ctx.expect(await content(ctx, page.id)).toBe(PLAIN);
            await replaceContent(ctx, page.id, EDITED);
            await lock(ctx, page.id);
            await unlock(ctx, page.id, PASSWORD);
            ctx.expect(await content(ctx, page.id)).toBe(EDITED);
        });
    }),

    test("Save As of an unlocked document writes cipher text", async (ctx) => {
        await withFolder(ctx, "save-as", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            const copy = `${root}/copy.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            const pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);

            // The native Save dialog cannot be driven, so answer its IPC request once, in the renderer.
            await ctx.script(`
                const bridge = window.electron.ipcRenderer;
                const original = bridge.sendMessage;
                window.__us2459Restore = () => { bridge.sendMessage = original; };
                bridge.sendMessage = (channel, args, id) => {
                    if (channel !== "showSaveFileDialog") return original.call(bridge, channel, args, id);
                    bridge.sendMessage = original;
                    setTimeout(() => require("electron").ipcRenderer.emit("endpoint-reply", {}, { id, ok: true, result: ${JSON.stringify(copy)} }), 0);
                };
                return "patched";
            `);
            try {
                ctx.expect(await ctx.app.pages[pageId].editor.saveFile(true)).toBe(true);
            } finally {
                await ctx.script('window.__us2459Restore?.(); delete window.__us2459Restore; return "restored";');
            }

            const written = await diskText(ctx, copy);
            ctx.expect(written.startsWith(PREFIX)).toBe(true);
            ctx.expect(await decryptText(ctx, written, PASSWORD)).toBe(PLAIN);
            ctx.expect(await ctx.app.pages[pageId].editor.decrypted).toBe(true);
        });
    }),

    test("Undo right after unlock does not bring the cipher text back", async (ctx) => {
        await withFolder(ctx, "undo", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            const pageId = await open(ctx, openedIds, file);
            await ctx.app.pages.showPage(pageId);
            await unlock(ctx, pageId, PASSWORD);
            await ctx.waitFor((active) => active.callText(pagePath(pageId, "content")), (text) => text === PLAIN);
            await ctx.app.window.screen.pressKey("Control+z", { target: ".monaco-editor-host-root .monaco-editor" });
            ctx.expect(await content(ctx, pageId)).toBe(PLAIN);
            ctx.expect(await ctx.app.pages[pageId].modified).toBe(false);
        });
    }),

    test("unlocking with a wrong password changes nothing", async (ctx) => {
        await withFolder(ctx, "wrong-password", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            await writeEncrypted(ctx, file, PLAIN, PASSWORD);
            const before = await diskText(ctx, file);
            const pageId = await open(ctx, openedIds, file);
            await submitUnlock(ctx, pageId, NEW_PASSWORD);
            ctx.expect(await ctx.app.pages[pageId].editor.decrypted).toBe(false);
            ctx.expect(await ctx.app.pages[pageId].editor.encrypted).toBe(true);
            ctx.expect(await ctx.app.pages[pageId].modified).toBe(false);
            ctx.expect(await content(ctx, pageId)).toBe(before);
            ctx.expect(await diskText(ctx, file)).toBe(before);
        });
    }),

    test("a file encrypted twice by the old Change Password can be rescued", async (ctx) => {
        await withFolder(ctx, "rescue", async (root, openedIds) => {
            const file = `${root}/private.txt`;
            // What 5.0.26 and earlier wrote: the new password inside, the old password outside.
            await writeEncrypted(ctx, file, await encryptText(ctx, PLAIN, NEW_PASSWORD), PASSWORD);
            let pageId = await open(ctx, openedIds, file);
            await unlock(ctx, pageId, PASSWORD);
            ctx.expect((await content(ctx, pageId)).startsWith(PREFIX)).toBe(true);
            await ctx.app.pages[pageId].editor.makeUnencrypted();
            await unlock(ctx, pageId, NEW_PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(PLAIN);
            await save(ctx, pageId);
            ctx.expect(await decryptText(ctx, await diskText(ctx, file), NEW_PASSWORD)).toBe(PLAIN);

            pageId = await reopen(ctx, openedIds, pageId, file);
            await unlock(ctx, pageId, NEW_PASSWORD);
            ctx.expect(await content(ctx, pageId)).toBe(PLAIN);
        });
    }),
];
