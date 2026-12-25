import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { samePath } from "../../helpers/path-comparison.mjs";

export const DIALOG = { dialog: true };

export const PERMISSIONS = Object.fromEntries(["execute", "service", "fileSystem", "openExternal", "appScripting",
    "network", "clipboardRead", "camera", "microphone", "computerAudio", "geolocation", "notifications", "themes"]
    .map((name) => [name, false]));

export const manifestText = (id, version = "1.0.0") => JSON.stringify({
    schemaVersion: 1, id, name: id, version, minBridgeVersion: "1.30.0", permissions: PERMISSIONS,
}, null, 2);

export function recordsFile(ctx) {
    return path.join(path.dirname(ctx.fixture(".")), "data", "installedBoards.json");
}

export async function installedRecords(ctx) {
    return JSON.parse(await readFile(recordsFile(ctx), "utf8").catch(() => "[]"));
}

export async function installedRecord(ctx, id) {
    return (await installedRecords(ctx)).find((entry) => entry.id === id);
}

/** Change the record file as an interruption or an older version leaves it; `change` returns the new list. */
export async function editRecords(ctx, change) {
    await writeFile(recordsFile(ctx), JSON.stringify(change(await installedRecords(ctx)), null, 2), "utf8");
}

export async function installedListing(ctx, id) {
    return (await ctx.app.boards.list()).find((entry) => entry.installed?.id === id);
}

/** Wait for a dialog with a `wanted` button and resolve to its buttons. */
export async function waitForDialogButtons(ctx, wanted = "Cancel") {
    return ctx.waitFor(
        (active) => active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
        (buttons) => Array.isArray(buttons) && buttons.includes(wanted),
        { timeout: 30000 },
    );
}

/** Start the uninstall of `id` and resolve to the question it asks. */
export async function askUninstall(ctx, id) {
    const reply = await ctx.call("boards.uninstallBoard", [id], DIALOG);
    ctx.expect(reply?.pending).toBe(true);
    const buttons = await waitForDialogButtons(ctx);
    const message = await ctx.callText("dialogs[0].message", undefined, DIALOG);
    return { buttons, message };
}

export async function answer(ctx, button) {
    await ctx.call("dialogs[0].click", [button], DIALOG);
}

export async function waitForNoRecord(ctx, id) {
    await ctx.waitFor(() => installedRecord(ctx, id), (record) => record === undefined, { timeout: 30000 });
}

export async function uninstall(ctx, id) {
    const reply = await ctx.call("boards.uninstallBoard", [id], DIALOG);
    ctx.expect(reply?.pending).toBe(true);
    await waitForDialogButtons(ctx, "Delete");
    await answer(ctx, "Delete");
    await ctx.waitFor((active) => active.app.boards.list(),
        (boards) => !boards.some((board) => board.installed?.id === id), { timeout: 30000 });
}

/** Cleanup only: never hides the test result. `dir` is a folder this test made. */
export async function cleanupBoard(ctx, id, dir) {
    try { await ctx.call("dialogs[0].click", ["Cancel"], DIALOG); } catch { /* no dialog is open */ }
    try {
        const record = await installedRecord(ctx, id);
        if (record && samePath(path.dirname(record.root), dir)) {
            const reply = await ctx.call("boards.uninstallBoard", [id], DIALOG);
            if (reply?.pending) {
                const buttons = await waitForDialogButtons(ctx);
                await answer(ctx, ["Delete", "Uninstall and delete the folder", "Remove"].find((button) => buttons.includes(button)));
                await waitForNoRecord(ctx, id);
            }
        }
    } catch { /* the profile reset is the final cleanup */ }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}
