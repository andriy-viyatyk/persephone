import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { denyAccess, restoreAccess } from "../../../helpers/deny-access.mjs";

const ZIP_ID = "us2095-versioned";

// Own file: without the fix the main process stops on its JavaScript error dialog.
export default [
    test("a board download that cannot write its file fails with a message and the app keeps working", async (ctx) => {
        const downloads = path.join(path.dirname(ctx.fixture(".")), "data", "boards-downloads");
        const dir = ctx.fixture("boards/catalog-work/us2475-download-denied");
        const root = path.join(dir, ZIP_ID);
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            await mkdir(downloads, { recursive: true });
            denyAccess(downloads, "(WD)");
            let errorText = "";
            try { await ctx.app.boards.downloadPublished(ZIP_ID, { dir }); } catch (error) { errorText = String(error); }
            ctx.expect(errorText).toMatch(/EPERM|EACCES|not permitted|denied/i);
            ctx.expect(await ctx.app.fs.exists(root)).toBe(false);

            restoreAccess(downloads);
            ctx.expect(await ctx.app.boards.downloadPublished(ZIP_ID, { dir })).toBe(root);
        } finally {
            restoreAccess(downloads);
            try {
                const reply = await ctx.call("boards.uninstallBoard", [ZIP_ID], { dialog: true });
                if (reply?.pending) await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            } catch { /* not installed */ }
            await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
    }, { requires: ["launch", "windows"] }),
];
