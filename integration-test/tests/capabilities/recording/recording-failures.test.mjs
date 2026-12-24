import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "../../../lib/context.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { inMain } from "../../helpers/main-script.mjs";

const RECORDING_FILE = /^persephone-recording-[0-9a-f-]{36}\.(?:partial|mp4|webm)$/i;
const PARTIAL_FILE = /^persephone-recording-[0-9a-f-]{36}\.partial$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const LAUNCH = { requires: ["launch"] };

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

function files(folder) {
    return fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => RECORDING_FILE.test(name)) : [];
}

function size(file) {
    try { return fs.statSync(file).size; } catch { return -1; }
}

/** Runs `run` with the recordings folder; cancels a running recording and removes the new files afterwards. */
async function withRecordings(ctx, run, cleanup) {
    const folder = await ctx.app.fs.resolveDataPath("recordings");
    const before = new Set(files(folder));
    const added = () => files(folder).filter((name) => !before.has(name));
    try {
        await run({ folder, added });
    } finally {
        await bestEffort(() => cleanup?.());
        await bestEffort(() => ctx.app.window.screen.recording.cancel());
        for (const name of added()) await bestEffort(() => fs.rmSync(path.join(folder, name), { force: true }));
        await bestEffort(() => ctx.app.ui.alerts.closeAll());
    }
}

/** A still window may give no second chunk: keep something moving in it while it is recorded. */
async function startRecording(ctx, openPlayer = false) {
    await ctx.app.window.screen.evaluate(`() => {
        const box = document.createElement("div");
        box.dataset.name = "us2546-motion";
        box.style.cssText = "position:fixed;left:0;bottom:0;width:40px;height:40px;z-index:2147483647;pointer-events:none;background:currentColor";
        document.body.appendChild(box);
        box.animate([{ transform: "translateX(0)", opacity: 0.2 }, { transform: "translateX(200px)", opacity: 1 }],
            { duration: 700, iterations: Infinity });
    }`);
    await ctx.app.window.screen.recording.start({ region: "window", openPlayer });
}

async function removeMotion(ctx) {
    await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-name="us2546-motion"]')?.remove()`);
}

/** Waits until the running recording has written something and returns its partial file. */
async function waitForPartial(ctx, folder, added) {
    const name = await ctx.waitFor(
        async () => added().find((item) => PARTIAL_FILE.test(item) && size(path.join(folder, item)) > 0) ?? "",
        Boolean, { timeout: 15000 },
    );
    return path.join(folder, name);
}

const videoPages = async (ctx) => (await ctx.app.pages.all).filter((page) => page.editor === "video-view").length;

export default [
    test("a failed chunk stops the recording and keeps the file", async (ctx) => {
        const restoreOpen = () => inMain(ctx, "globalThis.__us2546?.(); delete globalThis.__us2546; return true;");
        await withRecordings(ctx, async () => {
            await ctx.app.ui.alerts.closeAll();
            const videosBefore = await videoPages(ctx);
            await inMain(ctx, `const fs = process.getBuiltinModule("node:fs");
                const open = fs.promises.open;
                globalThis.__us2546 = () => { fs.promises.open = open; };
                fs.promises.open = async (file, ...rest) => {
                    const handle = await open(file, ...rest);
                    if (String(file).endsWith(".partial")) {
                        const write = handle.writeFile.bind(handle);
                        let writes = 0;
                        handle.writeFile = async (data) => {
                            if (++writes > 1) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
                            await write(data);
                        };
                    }
                    return handle;
                };
                return true;`);
            await startRecording(ctx, true);
            const state = await ctx.waitFor(() => ctx.app.window.screen.recording.state,
                (value) => value.status === "idle", { timeout: 20000 });

            ctx.expect(state.last?.stoppedBy).toBe("error");
            ctx.expect(state.last.warning).toContain("ENOSPC");
            ctx.expect(state.last.warning).toContain(state.last.path);
            ctx.expect(size(state.last.path) > 0).toBe(true);
            const alerts = (await ctx.app.ui.alerts.list()).filter((alert) => /record/i.test(alert.message));
            ctx.expect(alerts.map((alert) => alert.message)).toEqual([state.last.warning]);
            ctx.expect(await videoPages(ctx)).toBe(videosBefore);
            ctx.expect(await ctx.app.window.screen.recording.stop()).toEqual(state.last);
        }, async () => {
            await restoreOpen();
            await removeMotion(ctx);
        });
    }, LAUNCH),

    test("a refused rename keeps the partial file", async (ctx) => {
        let release;
        await withRecordings(ctx, async ({ folder, added }) => {
            await startRecording(ctx);
            const partial = await waitForPartial(ctx, folder, added);
            release = await lockFile(partial, "ReadWrite");

            const result = await ctx.app.window.screen.recording.stop();
            ctx.expect(result.path).toBe(partial);
            ctx.expect(result.warning).toContain(partial);

            await release();
            release = undefined;
            await ctx.restartApp();
            ctx.expect(size(partial) > 0).toBe(true);
        }, async () => {
            await release?.();
            await removeMotion(ctx);
        });
    }, { requires: ["launch", "windows"] }),

    test("a reloaded window keeps its recording", async (ctx) => {
        await withRecordings(ctx, async ({ folder, added }) => {
            await startRecording(ctx);
            const partial = await waitForPartial(ctx, folder, added);
            await ctx.app.window.screen.evaluate("() => { window.__beforeReload = true; }");
            // A plain reload skips the save step, as a crash does.
            await inMain(ctx, "openWindows.windows.find((entry) => entry.window).window.window.webContents.reload(); return true;");
            await ctx.waitFor(() => ctx.app.window.screen.evaluate("() => window.__beforeReload !== true"),
                Boolean, { retryErrors: true, timeout: 60000 });

            const id = path.basename(partial, ".partial");
            const kept = () => [".mp4", ".webm"].some((extension) => size(path.join(folder, `${id}${extension}`)) > 0);
            await ctx.waitFor(async () => kept(), Boolean, { timeout: 15000 });
        });
    }, LAUNCH),

    test("start-up cleanup keeps a recent partial file", async (ctx) => {
        await withRecordings(ctx, async ({ folder }) => {
            const partial = () => path.join(folder, `persephone-recording-${randomUUID()}.partial`);
            const recent = partial();
            const old = partial();
            const empty = partial();
            await ctx.restartApp(() => {
                fs.mkdirSync(folder, { recursive: true });
                fs.writeFileSync(recent, "recorded");
                fs.writeFileSync(old, "recorded");
                const eightDaysAgo = new Date(Date.now() - 8 * DAY_MS);
                fs.utimesSync(old, eightDaysAgo, eightDaysAgo);
                fs.writeFileSync(empty, "");
            });
            await ctx.waitFor(async () => !fs.existsSync(old) && !fs.existsSync(empty), Boolean, { timeout: 15000 });
            ctx.expect(fs.existsSync(recent)).toBe(true);
        });
    }, LAUNCH),
];
