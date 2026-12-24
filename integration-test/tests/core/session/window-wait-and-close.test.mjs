import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";

const folder = "window-wait-and-close";

async function fixtureFile(ctx, name, content) {
    const filePath = ctx.fixture(`${folder}/${name}`);
    await ctx.app.fs.write(filePath, content);
    return filePath;
}

const isFileOpen = (ctx, filePath) => async () =>
    (await ctx.app.pages.all).some((page) => page.filePath === filePath);

const readText = (file) => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";

/** Main-process statements: hide the normal windows, then crash the renderer of the main one. */
const hideAndCrash = `openWindows.hideWindows();
    const contents = openWindows.mainWindow.window.webContents;
    const gone = new Promise((resolve) => contents.once("render-process-gone", resolve));
    contents.forcefullyCrashRenderer();
    await gone;`;

export default [
    test("waiting and closing: a window hidden while its tabs restore finishes restoring", async (ctx) => {
        const body = "Content served after the window was hidden.";
        const held = [];
        let holding = false;
        const server = createServer((_request, response) => {
            response.setHeader("content-type", "text/plain");
            if (holding) held.push(response);
            else response.end(body);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const url = `http://127.0.0.1:${server.address().port}/held.txt`;
        const release = () => {
            holding = false;
            for (const response of held.splice(0)) response.end(body);
        };
        try {
            await ctx.app.pages.openUrl(url);
            await ctx.waitFor(() => ctx.app.pages.all, (pages) => pages.some((page) => page.title === "held.txt"));
            const stateFile = await ctx.app.fs.resolveDataPath("openFiles0.json");
            await ctx.waitFor(() => readText(stateFile), (text) => text.includes(url));

            holding = true;
            await inMain(ctx, "openWindows.mainWindow.window.webContents.reload(); return true;");
            await ctx.waitFor(() => held.length, (count) => count > 0);

            await inMain(ctx, `const browserWindow = openWindows.mainWindow.window;
                globalThis.originalSetCanQuit = openWindows.setCanQuit;
                openWindows.setCanQuit = (target) => globalThis.originalSetCanQuit(target, false);
                browserWindow.close();
                while (browserWindow.isVisible()) await new Promise((resolve) => setTimeout(resolve, 50));
                return true;`);
            release();
            await inMain(ctx, "openWindows.mainWindow.window.show(); return true;");

            const restored = async () => {
                const page = (await ctx.app.pages.all).find((candidate) => candidate.title === "held.txt");
                return page ? ctx.call(`pages[${JSON.stringify(page.id)}].content`) : undefined;
            };
            await ctx.waitFor(restored, (content) => content === body, { retryErrors: true });

            const filePath = await fixtureFile(ctx, "after-hide.txt", "Opened after the window was hidden.\n");
            ctx.expect(await ctx.launchSecondInstance([filePath])).toBe(0);
            await ctx.waitFor(isFileOpen(ctx, filePath), Boolean, { retryErrors: true });
        } finally {
            release();
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
            try {
                await inMain(ctx, "if (globalThis.originalSetCanQuit) openWindows.setCanQuit = globalThis.originalSetCanQuit; return true;");
            } catch { /* the app may be gone */ }
            await ctx.restartApp();
        }
    }, { requires: ["launch"] }),

    test("waiting and closing: a window that is still finishing a recording is not destroyed", async (ctx) => {
        const recordingsDir = await ctx.app.fs.resolveDataPath("recordings");
        const completed = () => (fs.existsSync(recordingsDir) ? fs.readdirSync(recordingsDir) : [])
            .filter((name) => /^persephone-recording-[0-9a-f-]{36}\.(?:mp4|webm)$/i.test(name));
        const before = new Set(completed());
        let added = [];
        try {
            await ctx.app.window.screen.recording.start({ region: "window", openPlayer: false });
            await ctx.waitFor(() => ctx.app.window.screen.recording.state, (state) => state.status === "recording");
            await ctx.app.window.screen.evaluate(`() => {
                const renderer = window.electron.ipcRenderer;
                const send = renderer.sendMessage.bind(renderer);
                renderer.sendMessage = (channel, ...args) => {
                    if (channel === "finalizeWindowRecording") setTimeout(() => send(channel, ...args), 3500);
                    else send(channel, ...args);
                };
            }`);
            await ctx.restartApp(() => { added = completed().filter((name) => !before.has(name)); });
            ctx.expect(added.length).toBe(1);
        } finally {
            for (const name of completed()) {
                if (!before.has(name)) fs.rmSync(path.join(recordingsDir, name), { force: true });
            }
        }
    }, { requires: ["launch"] }),

    test("waiting and closing: a call to a window that crashed before it was ready fails", async (ctx) => {
        let index;
        try {
            index = await inMain(ctx, `const data = openWindows.createWindow();
                const contents = data.window.window.webContents;
                await new Promise((resolve) => contents.once("did-navigate", resolve));
                const gone = new Promise((resolve) => contents.once("render-process-gone", resolve));
                contents.forcefullyCrashRenderer();
                await gone;
                return data.index;`);
            let message = "";
            try { await ctx.call(`windows[${index}].pages.all`, undefined, { timeout: 10000 }); }
            catch (error) { message = String(error.message ?? error); }
            ctx.expect(message).toContain("renderer is gone");
        } finally {
            try {
                await inMain(ctx, `openWindows.findWindowDataByIndex(${JSON.stringify(index)})?.window?.close(); return true;`);
            } catch { /* the app may be gone */ }
            await ctx.restartApp();
        }
    }, { requires: ["launch", "windows"] }),

    test("waiting and closing: a launch with a file reaches a window whose renderer crashed", async (ctx) => {
        try {
            const filePath = await fixtureFile(ctx, "after-crash.txt", "Opened in the reloaded window.\n");
            await inMain(ctx, `const contents = openWindows.mainWindow.window.webContents;
                const gone = new Promise((resolve) => contents.once("render-process-gone", resolve));
                contents.forcefullyCrashRenderer();
                await gone;
                return true;`);
            ctx.expect(await ctx.launchSecondInstance([filePath])).toBe(0);
            await ctx.waitFor(isFileOpen(ctx, filePath), Boolean, { retryErrors: true });
        } finally {
            await ctx.restartApp();
        }
    }, { requires: ["launch"] }),

    test("waiting and closing: a window that crashed while hidden works again when it is shown", async (ctx) => {
        try {
            const filePath = await fixtureFile(ctx, "kept-over-crash.txt", "Made-up text.\n");
            ctx.expect(await ctx.launchSecondInstance([filePath])).toBe(0);
            await ctx.waitFor(isFileOpen(ctx, filePath), Boolean, { retryErrors: true });
            const stateFile = await ctx.app.fs.resolveDataPath("openFiles0.json");
            await ctx.waitFor(() => readText(stateFile), (text) => text.includes("kept-over-crash.txt"));

            // A second launch without inputs.
            await inMain(ctx, `${hideAndCrash} return true;`);
            ctx.expect(await ctx.launchSecondInstance()).toBe(0);
            await ctx.waitFor(isFileOpen(ctx, filePath), Boolean, { retryErrors: true });

            // The tray "Show", in one script: no call of the renderer runs between the crash and the reveal.
            const visible = await inMain(ctx, `${hideAndCrash}
                openWindows.showWindows();
                await openWindows.waitUntilReady(openWindows.mainWindow.index, { timeoutMs: 20000 });
                return openWindows.mainWindow.window.isVisible();`);
            ctx.expect(visible).toBe(true);
            await ctx.waitFor(isFileOpen(ctx, filePath), Boolean, { retryErrors: true });
        } finally {
            await ctx.restartApp();
        }
    }, { requires: ["launch"] }),
];
