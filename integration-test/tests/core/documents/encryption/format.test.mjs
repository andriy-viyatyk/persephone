import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { test } from "../../../../lib/context.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../../../browser/helpers.mjs";
import {
    CURRENT_PREFIX, answerPasswordDialog, click, closeOwnedPages, content, decryptIndependent, decryptV002, draftPaths,
    encryptText, encryptV001, hostId, isLocked, member, openBytes, pressSave, removeDrafts, restoredContent,
    setContent, submitPasswordDialog, unlockPage, waitDialog, waitForAlert, waitForDraft, waitForSavedModified,
    waitNoDialog,
} from "../helpers.mjs";

// US-2654: new encryptions are ENC-v002, every ENC-v001 text stays readable. Texts and passwords are made up.
const PASSWORD = "US-2654 first password";
const NEW_PASSWORD = "US-2654 second password";
const PLAIN = "made-up private content\n";
const EDITED = "made-up edited content\n";

const WRONG = "Wrong password, or the encrypted text was changed or cut off.";
const DAMAGED = "The encrypted text is damaged or incomplete. No password can open it.";
const NEWER = "This text was encrypted by a newer Persephone. Update Persephone to open it.";

const WAIT = { timeout: 20000 };
const SCRIPT = { timeout: 60000 };

const fixtures = async () =>
    JSON.parse(await readFile(new URL("../../../../fixtures/encryption/v001.json", import.meta.url), "utf8"));
const fixtureCase = async (name) => (await fixtures()).cases.find((item) => item.name === name);

const disk = (file) => readFile(file, "utf8");
const modified = (ctx, id) => ctx.call(member(id, "modified"));
const dialogCount = (ctx) => ctx.call("dialogs.count", undefined, { dialog: true });

/** Run `body` with an empty folder and a list of the pages to close afterwards. */
async function withFolder(ctx, name, body) {
    const root = ctx.fixture(`us-2654/${name}`);
    const opened = [];
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    try {
        await body(root, opened);
    } finally {
        await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
        await closeOwnedPages(ctx, opened);
        await rm(root, { recursive: true, force: true });
    }
}

/** Write a text file and open it. */
async function openText(ctx, opened, root, name, text) {
    const { id, file } = await openBytes(ctx, path.relative(ctx.fixture("."), path.join(root, name)), text);
    opened.push(id);
    return { id, file };
}

async function reopen(ctx, opened, id, file) {
    await closeOwnedPages(ctx, [id]);
    const page = await ctx.app.pages.openFile(file);
    opened.push(page.id);
    await ctx.waitFor(() => content(ctx, page.id), (text) => text.length > 0);
    return page.id;
}

/** Wait until the file holds the current format, and return its text. */
const waitForCurrent = (ctx, file) => ctx.waitFor(() => disk(file), (text) => text.startsWith(CURRENT_PREFIX), WAIT);

const bytesOf = (cipher) => Buffer.from(cipher.slice(cipher.indexOf(":") + 1), "base64");
const withBytes = (prefix, bytes) => `${prefix}${bytes.toString("base64")}`;
const flipped = (cipher, index) => {
    const bytes = bytesOf(cipher);
    bytes[index] ^= 1;
    return withBytes(cipher.slice(0, cipher.indexOf(":") + 1), bytes);
};
const cut = (cipher, length) => withBytes(cipher.slice(0, cipher.indexOf(":") + 1), bytesOf(cipher).subarray(0, length));

export default [
    test("every old v001 text decrypts, also the inner layer and the large one", async (ctx) => {
        await withFolder(ctx, "fixtures", async (root) => {
            const data = await fixtures();
            const cases = data.cases.map(({ cipher, password }) => ({ cipher, password }));
            const results = JSON.parse(await ctx.script(`
                const out = [];
                for (const item of ${JSON.stringify(cases)}) out.push(await app.shell.encryption.decrypt(item.cipher, item.password));
                return JSON.stringify(out);
            `, SCRIPT));
            for (const [index, item] of data.cases.entries()) ctx.expect(results[index]).toBe(item.text);

            const layers = results[data.cases.findIndex((item) => item.name.startsWith("two layers"))];
            const inner = JSON.parse(await ctx.script(`return JSON.stringify(await app.shell.encryption.decrypt(
                ${JSON.stringify(layers)}, ${JSON.stringify(data.innerPassword)}));`));
            ctx.expect(inner).toBe(data.innerText);

            const { password, line, repeat, iv, cipherLength, cipherSha256 } = data.large;
            const plain = line.repeat(repeat);
            const cipher = encryptV001(plain, password, Buffer.from(iv, "base64"));
            ctx.expect(cipher.length).toBe(cipherLength);
            ctx.expect(createHash("sha256").update(cipher).digest("hex")).toBe(cipherSha256);
            const file = path.join(root, "large.txt");
            await writeFile(file, cipher);
            const large = JSON.parse(await ctx.script(`
                const text = await app.shell.encryption.decrypt(await app.fs.read(${JSON.stringify(file)}), ${JSON.stringify(password)});
                return JSON.stringify({ length: text.length, hash: require("crypto").createHash("sha256").update(text).digest("hex") });
            `, SCRIPT));
            ctx.expect(large).toEqual({ length: plain.length, hash: createHash("sha256").update(plain).digest("hex") });
        });
    }),

    test("two encryptions differ in salt and IV, and an independent reader opens v002", async (ctx) => {
        const first = await encryptText(ctx, PLAIN, PASSWORD);
        const second = await encryptText(ctx, PLAIN, PASSWORD);
        ctx.expect(first.slice(0, CURRENT_PREFIX.length)).toBe(CURRENT_PREFIX);
        ctx.expect(second.slice(0, CURRENT_PREFIX.length)).toBe(CURRENT_PREFIX);
        const a = bytesOf(first);
        const b = bytesOf(second);
        ctx.expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
        ctx.expect(a.subarray(16, 28).equals(b.subarray(16, 28))).toBe(false);
        ctx.expect(decryptV002(first, PASSWORD)).toBe(PLAIN);
        ctx.expect(decryptV002(second, PASSWORD)).toBe(PLAIN);
        let refused = false;
        try { decryptV002(first, PASSWORD, { authenticatePrefix: false }); } catch { refused = true; }
        ctx.expect(refused).toBe(true);
    }),

    test("a v001 file stays byte for byte until a save, and a save writes v002", async (ctx) => {
        await withFolder(ctx, "until-save", async (root, opened) => {
            const item = await fixtureCase("plain ASCII");
            const { id, file } = await openText(ctx, opened, root, "note.txt", item.cipher);
            await unlockPage(ctx, id, item.password);
            await ctx.call(member(id, "editor.encryptWithCurrentPassword"), []);
            const locked = await ctx.waitFor(() => content(ctx, id), isLocked);
            ctx.expect(locked.slice(0, CURRENT_PREFIX.length)).toBe(CURRENT_PREFIX);
            await unlockPage(ctx, id, item.password);
            ctx.expect(await modified(ctx, id)).toBe(false);
            ctx.expect(await disk(file)).toBe(item.cipher);

            await ctx.restartApp();
            ctx.expect(await restoredContent(ctx, id)).toBe(item.cipher);
            ctx.expect(await modified(ctx, id)).toBe(false);

            await unlockPage(ctx, id, item.password);
            await setContent(ctx, id, EDITED);
            await pressSave(ctx, id);
            const saved = await waitForCurrent(ctx, file);
            ctx.expect(decryptV002(saved, item.password)).toBe(EDITED);
            await ctx.waitFor((active) => active.call(member(id, "modified")), (value) => value === false, WAIT);
            ctx.expect(await dialogCount(ctx)).toBe(0);

            const next = await reopen(ctx, opened, id, file);
            await unlockPage(ctx, next, item.password);
            ctx.expect(await content(ctx, next)).toBe(EDITED);
            ctx.expect(await disk(file)).toBe(saved);
        });
    }, { requires: ["launch"] }),

    test("saving an unlocked v001 file without an edit writes v002", async (ctx) => {
        await withFolder(ctx, "save-unedited", async (root, opened) => {
            const item = await fixtureCase("JSON");
            const { id, file } = await openText(ctx, opened, root, "data.json", item.cipher);
            await unlockPage(ctx, id, item.password);
            ctx.expect(await modified(ctx, id)).toBe(false);
            await pressSave(ctx, id);
            const saved = await waitForCurrent(ctx, file);
            ctx.expect(decryptV002(saved, item.password)).toBe(item.text);
            ctx.expect(await dialogCount(ctx)).toBe(0);
            ctx.expect(await modified(ctx, id)).toBe(false);
        });
    }),

    test("a v001 draft of an unlocked page is restored after an update and unlocks", async (ctx) => {
        await withFolder(ctx, "old-draft", async (root, opened) => {
            const { id } = await openText(ctx, opened, root, "note.txt", "plain source\n");
            const draftText = "unsaved draft text é漢\n";
            await setContent(ctx, id, draftText);
            await waitForSavedModified(ctx, [id]);
            const host = await hostId(ctx, id);
            await waitForDraft(ctx, host, (text) => text === draftText);
            const cipher = encryptV001(draftText, PASSWORD);
            try {
                await removeDrafts(ctx, host);
                await writeFile((await draftPaths(ctx, host)).legacy, cipher);
                await ctx.restartApp();
                ctx.expect(await restoredContent(ctx, id)).toBe(cipher);
                await unlockPage(ctx, id, PASSWORD);
                ctx.expect(await content(ctx, id)).toBe(draftText);
                ctx.expect(await modified(ctx, id)).toBe(true);
            } finally {
                await removeDrafts(ctx, host);
            }
        });
    }, { requires: ["launch"] }),

    test("decrypt says which fault it is: password or change, damage, newer format", async (ctx) => {
        const item = await fixtureCase("JSON");
        const v001 = item.cipher;
        const v002 = await encryptText(ctx, item.text, item.password);
        const body = (cipher) => cipher.slice(cipher.indexOf(":") + 1);
        const tagAt = bytesOf(v002).length - 1;
        const table = [
            [v001, "a wrong password", WRONG],
            [v002, "a wrong password", WRONG],
            [`${CURRENT_PREFIX}${body(v001)}`, item.password, WRONG],
            [`ENC-v001:${body(v002)}`, item.password, WRONG],
            [flipped(v002, 0), item.password, WRONG],
            [flipped(v002, 16), item.password, WRONG],
            [flipped(v002, 28), item.password, WRONG],
            [flipped(v002, tagAt), item.password, WRONG],
            [cut(v001, 60), item.password, WRONG],
            [cut(v002, 60), item.password, WRONG],
            [`${CURRENT_PREFIX}!!!!`, item.password, DAMAGED],
            ["ENC-v001:!!!!", item.password, DAMAGED],
            [cut(v002, 40), item.password, DAMAGED],
            [cut(v001, 20), item.password, DAMAGED],
            [`ENC-v003:${body(v002)}`, item.password, NEWER],
        ];
        for (const [cipher, password, message] of table) {
            await ctx.expect.rejects(() => ctx.callText("shell.encryption.decrypt", [cipher, password]), { message });
        }
    }),

    test("a refused unlock shows the reason and leaves page and file unchanged", async (ctx) => {
        await withFolder(ctx, "refused", async (root, opened) => {
            const item = await fixtureCase("plain ASCII");
            const cases = [
                { name: "wrong.txt", cipher: item.cipher, password: "not the password", message: WRONG },
                { name: "damaged.txt", cipher: `${CURRENT_PREFIX}!!!!`, password: item.password, message: DAMAGED },
                { name: "newer.txt", cipher: `ENC-v003:${item.cipher.slice(9)}`, password: item.password, message: NEWER },
            ];
            for (const { name, cipher, password, message } of cases) {
                const { id, file } = await openText(ctx, opened, root, name, cipher);
                await answerPasswordDialog(ctx, id, "Decrypt", password);
                await waitForAlert(ctx, message);
                ctx.expect(await ctx.call(member(id, "editor.encrypted"))).toBe(true);
                ctx.expect(await modified(ctx, id)).toBe(false);
                ctx.expect(await content(ctx, id)).toBe(cipher);
                ctx.expect(await disk(file)).toBe(cipher);
            }
        });
    }),

    test("two layers of v001 and v002, either way round, are rescued by the guide's steps", async (ctx) => {
        await withFolder(ctx, "layers", async (root, opened) => {
            const files = [
                { name: "current-inside.txt", cipher: encryptV001(await encryptText(ctx, PLAIN, NEW_PASSWORD), PASSWORD) },
                { name: "current-outside.txt", cipher: await encryptText(ctx, encryptV001(PLAIN, NEW_PASSWORD), PASSWORD) },
            ];
            for (const { name, cipher } of files) {
                const { id, file } = await openText(ctx, opened, root, name, cipher);
                await answerPasswordDialog(ctx, id, "Decrypt", PASSWORD);
                await ctx.waitFor(() => content(ctx, id), (text) => isLocked(text) && text !== cipher);
                await ctx.call(member(id, "editor.makeUnencrypted"), []);
                await unlockPage(ctx, id, NEW_PASSWORD);
                ctx.expect(await content(ctx, id)).toBe(PLAIN);
                await pressSave(ctx, id);
                // One of the files already starts with the current prefix before the save.
                const saved = await ctx.waitFor(() => disk(file),
                    (text) => text !== cipher && text.startsWith(CURRENT_PREFIX), WAIT);
                ctx.expect(decryptV002(saved, NEW_PASSWORD)).toBe(PLAIN);
            }
        });
    }),

    test("an encrypted archive entry in v001 is v002 after its save", async (ctx) => {
        await withFolder(ctx, "entry", async (root, opened) => {
            const zip = new JSZip();
            zip.file("notes.txt", encryptV001(PLAIN, PASSWORD));
            const file = path.join(root, "box.zip");
            const { id } = await openBytes(ctx, path.relative(ctx.fixture("."), file),
                await zip.generateAsync({ type: "nodebuffer" }), "notes.txt");
            opened.push(id);
            await unlockPage(ctx, id, PASSWORD);
            await setContent(ctx, id, EDITED);
            await pressSave(ctx, id);
            const entry = await ctx.waitFor(() => ctx.callText("fs.read", [`${file}!notes.txt`]),
                (text) => text.startsWith(CURRENT_PREFIX), WAIT);
            ctx.expect(decryptV002(entry, PASSWORD)).toBe(EDITED);
        });
    }),

    test("v001 board variables open and are v002 after a change", async (ctx) => {
        await withFolder(ctx, "board-vars", async (root) => {
            const file = path.join(root, "vars.env.json");
            const vars = { us2654: { default: { OLD: "made-up old value" } } };
            await writeFile(file, encryptV001(JSON.stringify(vars, null, 4), PASSWORD));
            const previous = await ctx.app.settings.get("board-vars.file");
            try {
                await ctx.app.settings.set("board-vars.file", file);
                await ctx.call("boardVars.set", ["us2654", "ADDED", "made-up new value"], { dialog: true });
                await submitPasswordDialog(ctx, "Decrypt", PASSWORD);
                const saved = await waitForCurrent(ctx, file);
                ctx.expect(JSON.parse(decryptV002(saved, PASSWORD)).us2654.default)
                    .toEqual({ OLD: "made-up old value", ADDED: "made-up new value" });
            } finally {
                await ctx.app.settings.set("board-vars.file", previous ?? "");
            }
        });
    }),

    test("edits made while a save and a draft write run are all kept", async (ctx) => {
        await withFolder(ctx, "busy", async (root, opened) => {
            const { id, file } = await openText(ctx, opened, root, "note.txt", encryptV001(PLAIN, PASSWORD));
            await unlockPage(ctx, id, PASSWORD);
            const host = await hostId(ctx, id);
            for (let step = 1; step <= 3; step++) await setContent(ctx, id, `edit ${step}\n`);
            const saving = ctx.call(member(id, "editor.saveFile"), []);
            // A failure is reported below, when the result is awaited.
            saving.catch(() => {});
            for (let step = 4; step <= 6; step++) await setContent(ctx, id, `edit ${step}\n`);
            const last = "the last edit é漢\n";
            await setContent(ctx, id, last);
            await saving;

            const { current } = await draftPaths(ctx, host);
            await ctx.waitFor(async () => {
                try {
                    return decryptIndependent(await disk(current), PASSWORD) === last;
                } catch {
                    return !(await modified(ctx, id));
                }
            }, Boolean, WAIT);
            await pressSave(ctx, id);
            await ctx.waitFor(async () => {
                try { return decryptIndependent(await disk(file), PASSWORD) === last; } catch { return false; }
            }, Boolean, WAIT);
            await ctx.waitFor((active) => active.call(member(id, "modified")), (value) => value === false, WAIT);
            ctx.expect(await content(ctx, id)).toBe(last);
            ctx.expect(await dialogCount(ctx)).toBe(0);
        });
    }),

    test("v001 bookmarks open and are v002 after a new bookmark", async (ctx) => {
        await withFolder(ctx, "bookmarks", async (root) => {
            const file = path.join(root, "bookmarks.link.json");
            await writeFile(file, encryptV001('{"links":[],"state":{}}', PASSWORD));
            const previous = await ctx.app.settings.get("browser-default-bookmarks-file");
            const url = fixturePage(ctx, "profiles", "bookmark.html");
            let page;
            try {
                await ctx.app.settings.set("browser-default-bookmarks-file", file);
                page = await openBrowserPage(ctx, url);
                await page.editor.waitFor({ selector: "#ready" });
                await activatePage(ctx, page.id);
                await ctx.call("window.screen.click", ['[data-name="url-bookmark-toggle"]'], { dialog: true });
                await submitPasswordDialog(ctx, "Decrypt", PASSWORD);
                await waitDialog(ctx, "Add Bookmark");
                await click(ctx, "Save");
                await waitNoDialog(ctx);
                const saved = await waitForCurrent(ctx, file);
                ctx.expect(JSON.parse(decryptV002(saved, PASSWORD)).links.map((link) => link.href)).toEqual([url]);
            } finally {
                await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
                if (page) await closeBrowserPage(ctx, page);
                await ctx.app.settings.set("browser-default-bookmarks-file", previous ?? "");
            }
        });
    }),
];
