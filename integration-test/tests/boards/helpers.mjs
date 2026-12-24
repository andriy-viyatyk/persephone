// Shared steps of the board tests that work with the stored trust list.
import fs from "node:fs";
import path from "node:path";
import { closeBoardPage, untrustBoard } from "../helpers/boards.mjs";
import { samePath } from "../helpers/path-comparison.mjs";

export async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

export async function userData(ctx) {
    return (await ctx.app.main.runtime.paths).userData;
}

export function trustFile(data) {
    return path.join(data, "data", "trustedBoards.json");
}

export function readTrust(data) {
    return JSON.parse(fs.readFileSync(trustFile(data), "utf8"));
}

export function trustRecord(data, root) {
    return readTrust(data).boards.find((board) => samePath(board.root, root));
}

/** Edit the trust file while the app is stopped. */
export async function editTrustFile(ctx, change) {
    const data = await userData(ctx);
    await ctx.restartApp(() => {
        const file = trustFile(data);
        const content = fs.existsSync(file) ? readTrust(data) : { version: 1, boards: [] };
        change(content.boards);
        fs.writeFileSync(file, JSON.stringify(content, null, 2));
    });
    return data;
}

export function editRecord(ctx, root, change) {
    return editTrustFile(ctx, (boards) => change(boards.find((board) => samePath(board.root, root))));
}

/** A folder and a file outside the board, stored on the record as if the user had allowed them. */
export async function seedRemembered(ctx, root, dirName) {
    const base = ctx.fixture(dirName);
    fs.mkdirSync(path.join(base, "folder"), { recursive: true });
    fs.writeFileSync(path.join(base, "folder", "a.txt"), "made-up folder content\n");
    fs.writeFileSync(path.join(base, "file.txt"), "made-up file content\n");
    const folder = fs.realpathSync.native(path.join(base, "folder"));
    const file = fs.realpathSync.native(path.join(base, "file.txt"));
    const data = await editRecord(ctx, root, (record) => {
        record.folderGrants = [folder];
        record.fileGrants = [file];
    });
    return { data, folder, file };
}

export function readFromBoard(page, file) {
    return page.editor.evaluate(
        "(file) => (async () => { try { return await window.persephone.readFile(file); } catch (error) { return String(error); } })()",
        { args: [file] },
    );
}

// Link-handler boards: pages are found by board root, without opening anything.
export function isBoardPage(page) {
    return page.editor === "board-view" || page.editor?.startsWith("board-editor:");
}

/** Find the open page of a board by root without opening it: a link handler opens its own page. */
export async function waitForBoardPage(ctx, root) {
    return ctx.waitFor(
        async (active) => {
            for (const page of await active.app.pages.all) {
                if (!isBoardPage(page)) continue;
                const boardRoot = await active.app.pages[page.id].editor.boardRoot;
                if (samePath(boardRoot, root)) return page.id;
            }
            return null;
        },
        (id) => id !== null,
        { timeout: 20000 },
    );
}

export async function closeBoardPages(ctx, root) {
    for (const page of await ctx.app.pages.all) {
        if (!isBoardPage(page)) continue;
        try {
            if (samePath(await ctx.app.pages[page.id].editor.boardRoot, root)) await closeBoardPage(ctx, page.id);
        } catch { /* The page may already be closed. */ }
    }
}

/** Close the board pages of `roots` and remove their trust. */
export async function cleanupBoards(ctx, roots) {
    for (const root of roots) {
        await bestEffort(() => closeBoardPages(ctx, root));
        await bestEffort(() => untrustBoard(ctx, root));
    }
}

/**
 * A board exposes `app` from its own script after its page opens, so a read right after a link
 * opens the page can fail with "app" is not a member. Treat that as nothing recorded yet; any
 * other error still fails the test.
 */
export async function boardList(read) {
    try { return await read(); }
    catch (error) {
        if (String(error?.message).includes('"app" is not a member')) return [];
        throw error;
    }
}

export const receivedBy = (ctx, pageId) => boardList(() => ctx.app.pages[pageId].editor.app.received());
