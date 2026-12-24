import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { test } from "../../../lib/context.mjs";
import { clickTabMenuItem, openTabMenu, pressWindowShortcut, replacePageContent } from "../../helpers/shell-helpers.mjs";
import {
    closeOwnedPages, content, dialogTitle, openBytes, pressSave, savedState, tabDeleted, withSaveDialogAnswer,
} from "./helpers.mjs";

// US-2540: a text document's pipe, path, tab title and source link name the same source.

const WAIT = { timeout: 10000 };

async function folder(ctx, name) {
    const root = ctx.fixture(`us-2540/${name}`);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    return root;
}

const disk = (file) => readFile(file, "utf8");

const pageInfo = async (ctx, id) => (await ctx.app.pages.all).find((page) => page.id === id);

const waitTitle = (ctx, id, title) => ctx.waitFor(
    (active) => pageInfo(active, id), (page) => page?.title === title,
    { ...WAIT, message: `Expected the tab title "${title}".` },
);

const waitPath = (ctx, id, file) => ctx.waitFor(
    (active) => active.app.pages[id].filePath, (value) => value === file,
    { ...WAIT, message: `Expected the page to show ${path.basename(file)}.` },
);

async function navigate(ctx, id, file, text) {
    ctx.expect(await ctx.app.pages.navigatePageTo(id, file)).toBe(true);
    await waitPath(ctx, id, file);
    await ctx.waitFor(() => content(ctx, id), (value) => value === text, WAIT);
}

/** A user edit of the whole text. */
async function type(ctx, id, text) {
    await replacePageContent(ctx, id, text);
    await ctx.waitFor(() => content(ctx, id), (value) => value === text, WAIT);
}

async function goBack(ctx, id) {
    await ctx.app.pages.showPage(id);
    await pressWindowShortcut(ctx, "Alt+ArrowLeft");
}

async function renameTab(ctx, id, name) {
    await openTabMenu(ctx, id);
    await clickTabMenuItem(ctx, "rename");
    await ctx.waitFor(dialogTitle, (title) => title === "Rename File", WAIT);
    await ctx.call("window.screen.type", ['[data-name="input-dialog-input"] input', name], { dialog: true });
    await ctx.call("dialogs[0].click", ["Rename"], { dialog: true });
}

async function saveAndWait(ctx, id, file, text) {
    await pressSave(ctx, id);
    await ctx.waitFor(() => disk(file), (value) => value === text, WAIT);
}

export default [
    test("source change: Back after Save As shows the new file", async (ctx) => {
        const root = await folder(ctx, "save-as");
        const a = path.join(root, "a.txt");
        const b = path.join(root, "b.txt");
        const c = path.join(root, "c.txt");
        const owned = [];
        try {
            await writeFile(c, "text of c\n");
            const { id } = await openBytes(ctx, "us-2540/save-as/a.txt", "original a\n");
            owned.push(id);
            await type(ctx, id, "typed before Save As\n");
            await withSaveDialogAnswer(ctx, b, async () => {
                await openTabMenu(ctx, id);
                await clickTabMenuItem(ctx, "save-as");
                await waitTitle(ctx, id, "b.txt");
            });
            await ctx.waitFor(() => disk(b), (value) => value === "typed before Save As\n", WAIT);
            await navigate(ctx, id, c, "text of c\n");

            await goBack(ctx, id);
            await waitPath(ctx, id, b);
            await ctx.waitFor(() => content(ctx, id), (value) => value.length > 0, WAIT);
            ctx.expect(await content(ctx, id)).toBe("typed before Save As\n");

            await type(ctx, id, "edited after Back\n");
            await saveAndWait(ctx, id, b, "edited after Back\n");
            ctx.expect(await disk(a)).toBe("original a\n");
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("source change: Back after a tab rename opens the renamed file", async (ctx) => {
        const root = await folder(ctx, "rename");
        const a = path.join(root, "a.txt");
        const b = path.join(root, "b.txt");
        const c = path.join(root, "c.txt");
        const owned = [];
        try {
            await writeFile(c, "text of c\n");
            const { id } = await openBytes(ctx, "us-2540/rename/a.txt", "text of a\n");
            owned.push(id);
            await renameTab(ctx, id, "b.txt");
            await waitTitle(ctx, id, "b.txt");
            await navigate(ctx, id, c, "text of c\n");

            await goBack(ctx, id);
            await waitPath(ctx, id, b);
            await ctx.waitFor(
                async () => (await content(ctx, id)).length > 0 || await tabDeleted(ctx, id), Boolean, WAIT,
            );
            ctx.expect(await content(ctx, id)).toBe("text of a\n");
            ctx.expect(await tabDeleted(ctx, id)).toBe(false);

            await type(ctx, id, "edited after Back\n");
            await saveAndWait(ctx, id, b, "edited after Back\n");
            ctx.expect(await ctx.app.fs.exists(a)).toBe(false);
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("source change: a renamed archive entry keeps its archive and stays editable", async (ctx) => {
        await folder(ctx, "zip");
        const owned = [];
        try {
            const zip = new JSZip();
            zip.file("old.txt", "entry text\n");
            const { id, file: archive } = await openBytes(
                ctx, "us-2540/zip/entries.zip", await zip.generateAsync({ type: "nodebuffer" }), "old.txt",
            );
            owned.push(id);
            await renameTab(ctx, id, "new.txt");
            await ctx.waitFor(
                (active) => pageInfo(active, id), (page) => page?.title !== "old.txt",
                { ...WAIT, message: "Expected the tab to be renamed." },
            );
            ctx.expect((await pageInfo(ctx, id)).title).toBe("new.txt");
            ctx.expect(await ctx.app.pages[id].filePath).toBe(`${archive}!new.txt`);

            await type(ctx, id, "entry edited\n");
            await pressSave(ctx, id);
            const entry = async () => (await JSZip.loadAsync(await readFile(archive))).file("new.txt")?.async("string");
            await ctx.waitFor(
                async () => ({ title: await dialogTitle(ctx), text: await entry().catch(() => undefined) }),
                (value) => value.title !== null || value.text === "entry edited\n",
                WAIT,
            );
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            ctx.expect(await entry()).toBe("entry edited\n");
        } finally {
            if (await dialogTitle(ctx) !== null) await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("source change: a stale history entry from an older version opens the file it names", async (ctx) => {
        const root = await folder(ctx, "stale");
        const a = path.join(root, "a.txt");
        const b = path.join(root, "b.txt");
        const other = path.join(root, "other.txt");
        const owned = [];
        try {
            await writeFile(b, "text of b\n");
            await writeFile(other, "text of other\n");
            const { id } = await openBytes(ctx, "us-2540/stale/a.txt", "text of a\n");
            owned.push(id);
            await navigate(ctx, id, b, "text of b\n");
            const stateFile = await ctx.app.fs.resolveDataPath("openFiles0.json");
            const entryOf = (state) => state?.pages.find((page) => page.id === id)?.historyBack?.at(-1);
            await ctx.waitFor(
                () => savedState(ctx), (state) => Boolean(entryOf(state)?.sourceLink?.pipeDescriptor?.provider?.config?.path),
                WAIT,
            );

            let rewritten = false;
            await ctx.restartApp(() => {
                const state = JSON.parse(readFileSync(stateFile, "utf8"));
                const link = entryOf(state)?.sourceLink;
                if (!link?.pipeDescriptor) return;
                link.pipeDescriptor.provider.config.path = other;
                link.href = other;
                writeFileSync(stateFile, JSON.stringify(state));
                rewritten = true;
            });
            ctx.expect(rewritten).toBe(true);

            await ctx.waitFor(async (active) => (await active.app.pages.all).some((page) => page.id === id), Boolean);
            await waitPath(ctx, id, b);
            await goBack(ctx, id);
            await waitPath(ctx, id, a);
            await ctx.waitFor(() => content(ctx, id), (value) => value.length > 0, WAIT);
            ctx.expect(await content(ctx, id)).toBe("text of a\n");
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["launch"] }),
];
