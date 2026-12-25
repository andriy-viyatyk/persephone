import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { closeOwnedPages, openTabMenu, clickTabMenuItem, dialogTitle, waitDialog } from "../../helpers/shell-helpers.mjs";
import { profileFolder } from "../../helpers/profile-scan.mjs";

export { closeOwnedPages };

/** `pages["id"].member` for the call tree. */
export const member = (pageId, name) => `pages[${JSON.stringify(pageId)}].${name}`;

export const content = (ctx, pageId) => ctx.callText(member(pageId, "content"), undefined, { maxLength: 100000 });

export const setContent = (ctx, pageId, text) => ctx.set(member(pageId, "content"), text);

export async function cacheFolder(ctx) {
    return path.join(await profileFolder(ctx), "data", "cache");
}

/** Write raw bytes (or UTF-8 text) from the test host and open the file (`entry` opens an archive entry). */
export async function openBytes(ctx, relative, bytes, entry) {
    const file = ctx.fixture(relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    const page = await ctx.app.pages.openFile(entry ? `${file}!${entry}` : file);
    await ctx.waitFor(() => content(ctx, page.id), (text) => text.length > 0);
    return { id: page.id, file };
}

export async function addUntitled(ctx) {
    const page = await ctx.app.pages.addEmptyPage();
    return { id: page.id };
}

/** The saved window state, parsed; `undefined` while it is missing or half written. */
export async function savedState(ctx) {
    const file = await ctx.app.fs.resolveDataPath("openFiles0.json");
    try {
        return JSON.parse(await readFile(file, "utf8"));
    } catch {
        return undefined;
    }
}

/** The id the page's text host keys its cache files by. */
export async function hostId(ctx, pageId) {
    const hostOf = (state) => state?.pages.find((page) => page.id === pageId)?.editors
        .find((editor) => editor.host)?.host.state.id;
    const state = await ctx.waitFor(() => savedState(ctx), (value) => Boolean(hostOf(value)));
    return hostOf(state);
}

export async function waitForSavedModified(ctx, pageIds) {
    await ctx.waitFor(() => savedState(ctx), (state) => pageIds.every((id) =>
        state?.pages.find((page) => page.id === id)?.modified === true));
}

/** Both names a text draft can have: `{id}_draft.txt` now, `{id}.txt` before US-2458. */
export async function draftPaths(ctx, id) {
    const folder = await cacheFolder(ctx);
    return { current: path.join(folder, `${id}_draft.txt`), legacy: path.join(folder, `${id}.txt`) };
}

async function readIfPresent(file) {
    try {
        return await readFile(file);
    } catch {
        return undefined;
    }
}

/** Wait until a draft of either form holds text that `matches` (decoded as UTF-8). */
export async function waitForDraft(ctx, id, matches) {
    const { current, legacy } = await draftPaths(ctx, id);
    return ctx.waitFor(async () => {
        for (const file of [current, legacy]) {
            const bytes = await readIfPresent(file);
            if (bytes && matches(bytes.toString("utf8"))) return { file, text: bytes.toString("utf8") };
        }
        return null;
    }, Boolean);
}

export async function removeDrafts(ctx, id) {
    const { current, legacy } = await draftPaths(ctx, id);
    await rm(current, { recursive: true, force: true });
    await rm(legacy, { recursive: true, force: true });
}

/** Put a directory where the draft must be written, so every write fails. */
export async function blockDraft(ctx, id) {
    const { current, legacy } = await draftPaths(ctx, id);
    await removeDrafts(ctx, id);
    for (const file of [current, legacy]) {
        await mkdir(file, { recursive: true });
        await writeFile(path.join(file, "keep"), "x");
    }
}

export async function exists(file) {
    try {
        await stat(file);
        return true;
    } catch {
        return false;
    }
}

export async function listCacheFiles(ctx, id) {
    const names = await readdir(await cacheFolder(ctx));
    return names.filter((name) => name.startsWith(id));
}

/** The page's content after a restart, move or duplicate: waits for any text, returns what is there. */
export async function restoredContent(ctx, pageId) {
    await ctx.waitFor(async (active) => (await active.app.pages.all).some((page) => page.id === pageId), Boolean);
    try {
        await ctx.waitFor(() => content(ctx, pageId), (text) => text.length > 0, { timeout: 5000 });
    } catch { /* an empty page is a result the caller reports */ }
    return content(ctx, pageId);
}

/** Duplicate through the tab menu; returns the new page id. */
export async function duplicateTab(ctx, pageId) {
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    await openTabMenu(ctx, pageId);
    await clickTabMenuItem(ctx, "page-tab-duplicate");
    const pages = await ctx.waitFor(async (active) => await active.app.pages.all,
        (items) => items.some((page) => !known.has(page.id)));
    return pages.find((page) => !known.has(page.id)).id;
}

/**
 * The index of the secondary window that holds the page. `reopen` opens closed windows while looking (after a
 * restart only the windows that were opened again are running).
 */
export async function windowHolding(ctx, pageId, { reopen = false } = {}) {
    return ctx.waitFor(async (active) => {
        const count = await active.call("windows.count");
        for (let index = 1; index < count + 4; index++) {
            try {
                const status = await active.call(`windows[${index}].status`);
                if (status === "closed" && reopen) await active.call(`windows[${index}].open`, []);
                else if (status !== "open") continue;
                const pages = await active.call(`windows[${index}].pages.all`);
                if (pages.some((page) => page.id === pageId)) return index;
            } catch { /* no such window, or it is still starting */ }
        }
        return null;
    }, (index) => index !== null, { timeout: 15000 });
}

/** "Open in new window" from the tab menu; returns the index of the window that now holds the page. */
export async function moveToNewWindow(ctx, pageId) {
    await openTabMenu(ctx, pageId);
    await clickTabMenuItem(ctx, "page-tab-open-in-new-window");
    return windowHolding(ctx, pageId);
}

/** Wait for an error or warning message that names `text`. */
export const waitForAlert = (ctx, text) => ctx.waitFor(async (active) => await active.app.ui.alerts.list(),
    (alerts) => alerts.some((alert) => alert.message.includes(text)));

/** A string that differs on every run, so an old file can never satisfy or fail a disk scan. */
export const uniqueMarker = (label) => `us2458-${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// ── Encrypted text ───────────────────────────────────────────────────

/** The prefix of the format that the app writes now. */
export const CURRENT_PREFIX = "ENC-v002:";

export const isLocked = (text) => /^ENC-v\d+:/.test(text);

/** A text as 5.0.25 and earlier wrote it, made without the app. */
export function encryptV001(text, password, iv = randomBytes(12)) {
    const key = pbkdf2Sync(password, "saltgggdd@#4d;lj)(hnl23674UU", 100000, 32, "sha256");
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return `ENC-v001:${Buffer.concat([iv, data, cipher.getAuthTag()]).toString("base64")}`;
}

/** An independent reader of the current format; `authenticatePrefix: false` must make it fail. */
export function decryptV002(text, password, { authenticatePrefix = true } = {}) {
    const bytes = Buffer.from(text.slice(CURRENT_PREFIX.length), "base64");
    const key = pbkdf2Sync(password, bytes.subarray(0, 16), 600000, 32, "sha256");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(16, 28));
    if (authenticatePrefix) decipher.setAAD(Buffer.from(CURRENT_PREFIX));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return Buffer.concat([decipher.update(bytes.subarray(28, bytes.length - 16)), decipher.final()]).toString("utf8");
}

/** The plain text of a cipher text of either format, read without the app. */
export function decryptIndependent(text, password) {
    if (text.startsWith(CURRENT_PREFIX)) return decryptV002(text, password);
    const bytes = Buffer.from(text.slice("ENC-v001:".length), "base64");
    const key = pbkdf2Sync(password, "saltgggdd@#4d;lj)(hnl23674UU", 100000, 32, "sha256");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]).toString("utf8");
}

// ── Password dialog ──────────────────────────────────────────────────

/** Fill the password dialog that is opening (its submit button is named `button`) and submit it. */
export async function submitPasswordDialog(ctx, button, password) {
    await ctx.waitFor((active) => active.call("dialogs[0].buttons", undefined, { dialog: true }),
        (buttons) => buttons.includes(button));
    await ctx.call("window.screen.type", ['[data-name="password-dialog-password"] input', password], { dialog: true });
    if (button === "Encrypt") {
        await ctx.call("window.screen.type", ['[data-name="password-dialog-confirm"] input', password], { dialog: true });
    }
    await ctx.call("window.screen.click", ['[data-name="password-submit"]'], { dialog: true });
}

/** Open the page's password dialog, fill it and submit; does not wait for the result. */
export async function answerPasswordDialog(ctx, pageId, button, password) {
    await ctx.app.pages.showPage(pageId);
    await ctx.call(member(pageId, "editor.showEncryptionDialog"), [], { dialog: true });
    await submitPasswordDialog(ctx, button, password);
}

export async function encryptPage(ctx, pageId, password) {
    await answerPasswordDialog(ctx, pageId, "Encrypt", password);
    await ctx.waitFor(() => content(ctx, pageId), (text) => text.startsWith(CURRENT_PREFIX));
}

export async function unlockPage(ctx, pageId, password) {
    await answerPasswordDialog(ctx, pageId, "Decrypt", password);
    await ctx.waitFor(() => content(ctx, pageId), (text) => !isLocked(text));
}

export const encryptText = (ctx, text, password) =>
    ctx.script(`return await app.shell.encryption.encrypt(${JSON.stringify(text)}, ${JSON.stringify(password)});`);

export const decryptText = (ctx, text, password) =>
    ctx.script(`return await app.shell.encryption.decrypt(${JSON.stringify(text)}, ${JSON.stringify(password)});`);

// ── Keys and dialogs ─────────────────────────────────────────────────

const DIALOG_WAIT = { timeout: 10000 };

export async function focusEditor(ctx, id) {
    await ctx.app.pages.showPage(id);
    await ctx.app.window.screen.click('[data-name="page-editor"]');
}

/** Ctrl+S in the page's editor; works while the answer is a dialog. */
export async function pressSave(ctx, id) {
    await focusEditor(ctx, id);
    await ctx.call("window.screen.pressKey", ["Control+S"], { dialog: true });
}

export { dialogTitle, waitDialog };

export const click = (ctx, button) => ctx.call("dialogs[0].click", [button], { dialog: true });

export const waitNoDialog = (ctx) => ctx.waitFor(dialogTitle, (value) => value === null, DIALOG_WAIT);

/** True while the page's tab is marked "file was deleted". */
export const tabDeleted = (ctx, id) => ctx.call("window.screen.evaluate", [
    "(id) => Boolean(document.querySelector(`[data-page-id=\\\"${id}\\\"][data-deleted], [data-page-id=\\\"${id}\\\"] [data-deleted]`))",
    { args: [id] },
], { dialog: true });

export { withSaveDialogAnswer } from "../../helpers/save-dialog.mjs";
