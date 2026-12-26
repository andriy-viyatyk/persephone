import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";

const folder = "us-2495-lifecycle";

/** Keep the named windows from answering a quit: they never get `eBeforeQuit`. */
const swallowBeforeQuit = `const swallow = (openWindow) => {
    const send = openWindow.send;
    openWindow.send = (name, data) => { if (name !== "eBeforeQuit") send.call(openWindow, name, data); };
};`;

const restoreSend = "openWindows.windows.forEach((record) => { if (record.window) delete record.window.send; }); return true;";

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function markerFile(ctx, name) {
    const file = ctx.fixture(`${folder}/${name}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.rmSync(file, { force: true });
    return file;
}

const readMarker = (file) => fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];

/** Main-process source that appends one line to the marker file. */
const appendMarker = (file) => `const mark = (line) => process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(file)}, line + "\\n");`;

export default [
    test("a cancelled quit holds a second launch and keeps close-to-tray working", async (ctx) => {
        const filePath = ctx.fixture(`${folder}/held.txt`);
        await ctx.app.fs.write(filePath, "Opened after the cancel.\n");
        const isOpen = async () => (await ctx.app.pages.all).some((page) => page.filePath === filePath);
        try {
            await inMain(ctx, `${swallowBeforeQuit}
                const openWindow = openWindows.mainWindow;
                const browserWindow = openWindow.window;
                swallow(openWindow);
                electron.app.quit();
                await new Promise((resolve) => setTimeout(resolve, 500));
                openWindows.resolveWindowClose(browserWindow, { outcome: "prompting" });
                return true;`);

            ctx.expect(await ctx.launchSecondInstance([filePath])).toBe(0);
            await pause(1000);
            ctx.expect(await isOpen()).toBe(false);

            await inMain(ctx, `openWindows.resolveWindowClose(openWindows.mainWindow.window, { outcome: "cancel" }); return true;`);
            await ctx.waitFor(isOpen, Boolean);

            const visible = await inMain(ctx, `const browserWindow = openWindows.mainWindow.window;
                await openWindows.setCanQuit(browserWindow, false);
                return browserWindow.isDestroyed() ? "destroyed" : browserWindow.isVisible();`);
            ctx.expect(visible).toBe(false);
            await inMain(ctx, "openWindows.showWindows(); return true;");
        } finally {
            try { await inMain(ctx, restoreSend); } catch { /* the app may be gone */ }
            await ctx.restartApp();
        }
    }, { requires: ["launch"] }),

    test("a window that answers after a cancelled quit stays open", async (ctx) => {
        let index;
        try {
            index = await ctx.app.window.openNew();
            await ctx.waitFor(`windows[${index}].pages.all`, (pages) => Array.isArray(pages), { timeout: 15000, retryErrors: true });

            const alive = await inMain(ctx, `${swallowBeforeQuit}
                const first = openWindows.mainWindow;
                const second = openWindows.findWindowDataByIndex(${JSON.stringify(index)}).window;
                const firstWindow = first.window;
                const secondWindow = second.window;
                swallow(first);
                swallow(second);
                electron.app.quit();
                await new Promise((resolve) => setTimeout(resolve, 500));
                openWindows.resolveWindowClose(firstWindow, { outcome: "prompting" });
                openWindows.resolveWindowClose(secondWindow, { outcome: "cancel" });
                openWindows.resolveWindowClose(firstWindow, { outcome: "close", canQuit: true });
                await new Promise((resolve) => setTimeout(resolve, 500));
                return [!firstWindow.isDestroyed(), !secondWindow.isDestroyed()];`);
            ctx.expect(alive).toEqual([true, true]);
        } finally {
            try {
                await inMain(ctx, `${restoreSend.replace(" return true;", "")}
                    openWindows.findWindowDataByIndex(${JSON.stringify(index)})?.window?.close();
                    return true;`);
            } catch { /* the app may be gone */ }
            await ctx.restartApp();
        }
    }, { requires: ["launch", "windows"] }),

    test("quit runs each disposer once, waits for it and survives a throwing one", async (ctx) => {
        const marker = markerFile(ctx, "disposers.txt");
        let lines;
        await inMain(ctx, `${appendMarker(marker)}
            process.on("uncaughtException", () => {});
            torService.shutdown = () => { mark("tor"); throw new Error("Made-up disposal failure."); };
            downloadService.dispose = () => new Promise((resolve) => setTimeout(() => { mark("download"); resolve(); }, 1500));
            return true;`);
        await ctx.restartApp(() => { lines = readMarker(marker); });
        ctx.expect(lines).toEqual(["tor", "download"]);
    }, { requires: ["launch"] }),

    test("a launch during the quit creates no window", async (ctx) => {
        const marker = markerFile(ctx, "quitting.txt");
        let lines;
        try {
            await inMain(ctx, `${appendMarker(marker)}
                torService.shutdown = () => { mark("holding"); return new Promise((resolve) => setTimeout(resolve, 4000)); };
                electron.app.on("browser-window-created", () => mark("window"));
                setTimeout(() => electron.app.quit(), 200);
                return true;`);
            await ctx.waitFor(() => readMarker(marker), (found) => found.includes("holding"));
            ctx.expect(await ctx.launchSecondInstance()).toBe(0);
        } finally {
            await ctx.restartApp(() => { lines = readMarker(marker); });
        }
        ctx.expect(lines).toEqual(["holding"]);
    }, { requires: ["launch"] }),

    test("the last window keeps its name over a restart", async (ctx) => {
        try {
            await ctx.set("windows[0].name", "lifecycle-name");
            await ctx.restartApp();
            ctx.expect(await ctx.call("windows[0].name")).toBe("lifecycle-name");
        } finally {
            await ctx.set("windows[0].name", null);
        }
    }, { requires: ["launch"] }),
];
