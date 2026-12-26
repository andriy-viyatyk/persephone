import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PROFILE_NAME } from "../../../lib/config.mjs";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { isWindows } from "../../../../src/shared/platform.ts";
import { profileSocketName } from "../../../../src/shared/profile-socket.ts";
import { cutInsideCharacters, writeSplit } from "../../helpers/split-write.mjs";

const testPipePath = () => isWindows
    ? `\\\\.\\pipe\\persephone-${os.userInfo().username}-${PROFILE_NAME}`
    : path.join(process.env.XDG_RUNTIME_DIR, profileSocketName(PROFILE_NAME));

export default [
    test("fresh profile opens a ready window with one default page", async (ctx) => {
        // This is first after the module app starts, so the profile has not yet gained pages from other tests.
        const pages = await ctx.app.pages.all;
        ctx.expect(pages.length).toBe(1);
        ctx.expect(pages[0].title).toBe("untitled");
        ctx.expect(pages[0].editor).toBe("monaco");

        const title = await ctx.app.window.screen.evaluate("() => document.title");
        ctx.expect(title).toBe(`Persephone — ${PROFILE_NAME}`);
        const snapshot = await ctx.callText("window.screen.snapshot", []);
        ctx.expect(snapshot).toContain(`StaticText "— ${PROFILE_NAME}"`);
        ctx.expect(snapshot).toContain('textbox "Editor content"');
    }, { requires: ["launch"] }),

    test("a WebAssembly read outside its memory is an error, not the end of the window", async (ctx) => {
        // A module with one page of memory and `f(address)`, which reads a byte there.
        ctx.expect(await ctx.app.window.screen.evaluate(`() => {
            const code = new Uint8Array([
                0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 6, 1, 0x60, 1, 0x7f, 1, 0x7f, 3, 2, 1, 0, 5, 3, 1, 0, 1,
                7, 5, 1, 1, 0x66, 0, 0, 0x0a, 9, 1, 7, 0, 0x20, 0, 0x2d, 0, 0, 0x0b,
            ]);
            const { f } = new WebAssembly.Instance(new WebAssembly.Module(code)).exports;
            try { return "read " + f(0x7ffffff0); } catch (error) { return error.name; }
        }`)).toBe("RuntimeError");
    }),

    test("second launch with a file opens it in the existing window", async (ctx) => {
        const filePath = ctx.fixture("us-2028/second-instance/file.txt");
        await ctx.app.fs.write(filePath, "Opened by the second launch.\n");

        let openedPage;
        try {
            ctx.expect(await ctx.launchSecondInstance([filePath])).toBe(0);
            const pages = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (currentPages) => currentPages.find((page) => page.title === "file.txt"),
            );
            openedPage = pages.find((page) => page.title === "file.txt");

            ctx.expect(await ctx.app.windows.count).toBe(1);
            ctx.expect(await ctx.callText(`pages[${JSON.stringify(openedPage.id)}].content`)).toBe("Opened by the second launch.\n");
        } finally {
            const page = openedPage ?? (await ctx.app.pages.all).find((entry) => entry.title === "file.txt");
            if (page) await ctx.app.pages.closePage(page.id);
        }
    }, { requires: ["launch"] }),

    test("a second launch opens only the file it names", async (ctx) => {
        const filePath = ctx.fixture("second-launch-only/only.txt");
        await ctx.app.fs.write(filePath, "The only page of this launch.\n");
        const before = new Set((await ctx.app.pages.all).map((page) => page.id));
        const added = (pages) => pages.filter((page) => !before.has(page.id));

        try {
            ctx.expect(await ctx.launchSecondInstance([filePath])).toBe(0);
            const pages = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (currentPages) => added(currentPages).some((page) => page.title === "only.txt"),
            );
            ctx.expect(added(pages).map((page) => page.title).join(", ")).toBe("only.txt");
        } finally {
            for (const page of added(await ctx.app.pages.all)) await ctx.app.pages.closePage(page.id);
        }
    }, { requires: ["launch"] }),

    test("a second launch that cannot be parsed reveals the app", async (ctx) => {
        const pageIds = (await ctx.app.pages.all).map((page) => page.id).join(",");
        // The harness cannot send an invalid profile option: the second process stops at its own parse.
        const emitted = await inMain(ctx, `
            const target = electron.BrowserWindow.getAllWindows().find((w) => w.isVisible());
            target.minimize();
            await new Promise((resolve) => setTimeout(resolve, 500));
            const minimized = target.isMinimized();
            electron.app.emit("second-instance", {}, [process.execPath, "--profile", "bad name!"], process.cwd());
            await new Promise((resolve) => setTimeout(resolve, 500));
            const result = { minimized, stillMinimized: target.isMinimized() };
            if (result.stillMinimized) target.restore();
            return result;
        `);
        ctx.expect(emitted.minimized).toBe(true);
        ctx.expect(emitted.stillMinimized).toBe(false);
        ctx.expect((await ctx.app.pages.all).map((page) => page.id).join(",")).toBe(pageIds);
    }, { requires: ["launch"] }),

    test("second launch without arguments keeps one responsive window", async (ctx) => {
        ctx.expect(await ctx.launchSecondInstance()).toBe(0);
        ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.windows.count, (count) => count === 1)).toBe(1);
        ctx.expect((await ctx.app.pages.all).length > 0).toBe(true);
    }, { requires: ["launch"] }),

    test("a pipe message split inside a character opens the right file", async (ctx) => {
        const name = "Тест 🙂.txt";
        const filePath = ctx.fixture(`us2452-pipe/${name}`);
        await ctx.app.fs.write(filePath, "Opened through the pipe.\n");
        const message = Buffer.from(`OPEN ${filePath}\nEND\n`, "utf8");
        const nameStart = message.indexOf(name, 0, "utf8");
        const cuts = cutInsideCharacters(Buffer.from(name, "utf8"), 5).map((offset) => nameStart + offset);

        const socket = net.connect(testPipePath());
        let openedPage;
        try {
            await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
            await writeSplit(socket, message, cuts);
            const pages = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (currentPages) => currentPages.find((page) => page.filePath === filePath),
            );
            openedPage = pages.find((page) => page.filePath === filePath);
        } finally {
            socket.destroy();
            if (openedPage) await ctx.app.pages.closePage(openedPage.id);
        }
    }, { requires: ["launch"] }),

    test("window maximize and restore state follows each action", async (ctx) => {
        const wasMaximized = await ctx.app.window.isMaximized;
        try {
            if (wasMaximized) {
                await ctx.app.window.restore();
                await ctx.waitFor((activeContext) => activeContext.app.window.isMaximized, (value) => value === false);
            }

            await ctx.app.window.maximize();
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.window.isMaximized, (value) => value === true)).toBe(true);

            await ctx.app.window.restore();
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.window.isMaximized, (value) => value === false)).toBe(false);
        } finally {
            if (wasMaximized) {
                await ctx.app.window.maximize();
                await ctx.waitFor((activeContext) => activeContext.app.window.isMaximized, (value) => value === true);
            }
        }
        // On another virtual desktop (--desktop) a maximized window is never restored: that would activate it.
    }, { requires: ["desktop"] }),

    test("last page can close while the window creates a usable page", async (ctx) => {
        const pagesBefore = await ctx.app.pages.all;
        ctx.expect(pagesBefore.length > 0).toBe(true);
        const closedPageIds = new Set(pagesBefore.map((page) => page.id));
        for (const page of pagesBefore) {
            ctx.expect(await ctx.app.pages.closePage(page.id)).toBe(true);
        }

        const remainingPages = await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => pages.length === 1 && !closedPageIds.has(pages[0].id));
        ctx.expect(remainingPages[0].editor).toBe("monaco");

        const snapshot = await ctx.callText("window.screen.snapshot", []);
        ctx.expect(snapshot).toContain('textbox "Editor content"');
    }),

    test("window size and position survive an app restart", async (ctx) => {
        const bounds = () => ctx.app.window.screen.evaluate("() => ({ x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight })");
        if (await ctx.app.window.isMaximized) {
            await ctx.app.window.restore();
            await ctx.waitFor((activeContext) => activeContext.app.window.isMaximized, (value) => value === false);
        }

        const before = await bounds();
        ctx.expect(before.width > 0 && before.height > 0).toBe(true);
        const paths = await ctx.app.main.runtime.paths;
        const statePath = path.join(paths.userData, "data", "appState.json");
        const readSavedBounds = () => (fs.existsSync(statePath)
            ? JSON.parse(fs.readFileSync(statePath, "utf8")).windowState
            : undefined);
        const savedBefore = await ctx.waitFor(readSavedBounds, (saved) => saved !== undefined);

        await ctx.app.window.screen.evaluate("() => window.resizeTo(900, 600)");
        await ctx.app.window.moveToDisplay("primary", { maximize: false, fullscreen: false });
        const changed = await ctx.waitFor(
            bounds,
            (value) => value.width !== before.width || value.height !== before.height
                || value.x !== before.x || value.y !== before.y,
        );
        ctx.expect(changed.width !== before.width || changed.height !== before.height).toBe(true);
        // Linux saves and restores size only (window-platform-policy.ts): Wayland apps cannot read or set position.
        const restoresPosition = process.platform === "win32";
        if (restoresPosition) ctx.expect(changed.x !== before.x || changed.y !== before.y).toBe(true);
        await ctx.waitFor(
            readSavedBounds,
            (saved) => saved !== undefined && (saved.width !== savedBefore.width || saved.height !== savedBefore.height
                || saved.x !== savedBefore.x || saved.y !== savedBefore.y),
        );

        await ctx.restartApp();
        const after = await ctx.waitFor(bounds, (value) => value.width > 0 && value.height > 0);
        // The app saves DIP bounds; the renderer reads them back through the display scale factor
        // (125% on a typical laptop), which can round a restored edge by 1 px either way.
        for (const key of restoresPosition ? ["x", "y", "width", "height"] : ["width", "height"]) {
            ctx.expect(Math.abs(after[key] - changed[key]) <= 1).toBe(true);
        }
    }, { requires: ["launch"] }),
];
