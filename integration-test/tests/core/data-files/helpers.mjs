// Shared steps of the data-file tests. Every file lives in the isolated test profile.
import fs from "node:fs";
import path from "node:path";

export async function dataFolder(ctx) {
    return path.join((await ctx.app.main.runtime.paths).userData, "data");
}

/** Names of the kept copies of `fileName` in `folder`. */
export function keptCopies(folder, fileName) {
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder).filter((name) => name.startsWith(`${fileName}.`) && name.endsWith(".bad"));
}

export function removeKeptCopies(folder, fileName) {
    for (const name of keptCopies(folder, fileName)) fs.rmSync(path.join(folder, name), { force: true });
}

export const keptContents = (folder, fileName) =>
    keptCopies(folder, fileName).map((name) => fs.readFileSync(path.join(folder, name), "utf8"));

/** `ctx.waitFor` that returns the last value instead of throwing, so one assertion can report every difference. */
export async function settle(ctx, read, done, timeout = 8000) {
    let last;
    try {
        await ctx.waitFor(async (active) => { last = await read(active); return last; }, done, { timeout });
    } catch { /* The caller asserts on the last value. */ }
    return last;
}

export const alertMessages = async (ctx) => (await ctx.app.ui.alerts.list()).map((alert) => alert.message);

export async function closeAlerts(ctx) {
    try { await ctx.app.ui.alerts.closeAll(); } catch { /* cleanup */ }
}

/** The text of a file, or "" when it is missing. */
export const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

/** A file the app wrote as JSON with full-line comments; `undefined` when it is missing or does not parse. */
export function readJson(file) {
    try {
        return JSON.parse(readText(file).split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n"));
    } catch {
        return undefined;
    }
}
