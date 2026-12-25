import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";

// The screen snip with the native helper replaced inside the main process of the test app. No call here may
// reach the real helper: it would cover the user's screen or read their clipboard.

const snipButton = '[data-name="header-snip-button"]';

/** `spawn` of the helper starts a small system program instead, chosen by `mode`. */
function installStandIn(ctx) {
    const picture = ctx.fixture("shell/snip/picture.png").replaceAll("/", "\\");
    return inMain(ctx, `
        if (globalThis.__snipStandIn) throw new Error("The helper stand-in is already installed.");
        const childProcess = process.getBuiltinModule("child_process");
        const state = globalThis.__snipStandIn = { spawn: childProcess.spawn, mode: "missing", calls: [] };
        childProcess.spawn = function (file, args, options) {
            if (!/persephone-snip(\\.exe)?$/.test(file) || args?.[0] === "clipboard-watch") {
                return state.spawn.call(this, file, args, options);
            }
            const substitutes = {
                missing: [file + ".missing", []],
                crash: ["cmd.exe", ["/d", "/c", "exit 3"]],
                cancel: ["cmd.exe", ["/d", "/c", "exit 0"]],
                picture: ["cmd.exe", ["/d", "/c", "type", ${JSON.stringify(picture)}]],
                hang: ["ping.exe", ["-n", "60", "127.0.0.1"]],
            };
            const [command, commandArgs] = substitutes[state.mode] ?? ["cmd.exe", ["/d", "/c", "exit 1"]];
            const call = {
                command: args?.[0] ?? "snip",
                windowsHide: options?.windowsHide,
                visible: electron.BrowserWindow.getAllWindows().map((window) => window.isVisible()),
                pid: undefined,
            };
            state.calls.push(call);
            // Never a console window over the user's screen, whatever the app asked for.
            const child = state.spawn.call(this, command, commandArgs, { ...options, windowsHide: true });
            call.pid = child.pid;
            return child;
        };
        if (childProcess.spawn === state.spawn) throw new Error("spawn is not replaced.");
        const mainWindow = openWindows.mainWindow.window;
        if (mainWindow.isMinimized()) mainWindow.restore();
        if (!mainWindow.isVisible()) mainWindow.show();
        return true;
    `);
}

const setMode = (ctx, mode) => inMain(ctx, `globalThis.__snipStandIn.mode = ${JSON.stringify(mode)}; return true;`);
const calls = (ctx) => inMain(ctx, "return globalThis.__snipStandIn.calls;");
const visibility = (ctx) => inMain(ctx, "return electron.BrowserWindow.getAllWindows().map((window) => window.isVisible());");

function alive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

function end(pid) {
    try { if (pid && alive(pid)) process.kill(pid); } catch { /* ended meanwhile */ }
}

async function removeStandIn(ctx) {
    if (!(await inMain(ctx, "return Boolean(globalThis.__snipStandIn);"))) return;
    for (const call of await calls(ctx)) end(call.pid);
    await inMain(ctx, `
        process.getBuiltinModule("child_process").spawn = globalThis.__snipStandIn.spawn;
        delete globalThis.__snipStandIn;
        openWindows.showWindows();
        return true;
    `);
}

export { removeStandIn as afterEach };

/** Start a snip in a renderer script without waiting for it; `snipState` reads how it went. */
const startSnip = (ctx, key) => ctx.script(`
    window.__snipTest ??= {};
    window.__snipTest.${key} = { state: "pending" };
    app.shell.startScreenSnip(true).then(
        (value) => { window.__snipTest.${key} = { state: "done", value }; },
        (error) => { window.__snipTest.${key} = { state: "failed", error: String(error.message) }; },
    );
    return "started";
`);

const snipState = async (ctx, key) => JSON.parse(await ctx.script(`return JSON.stringify(window.__snipTest.${key});`));

const settled = (ctx, key) => ctx.waitFor((c) => snipState(c, key), (value) => value.state !== "pending",
    { timeout: 8000, message: `snip "${key}" ends` });

const toasts = (ctx) => ctx.app.window.screen.evaluate(
    `() => [...document.querySelectorAll('[data-type="notification"]')].map((toast) => toast.textContent).join("\\n")`);

/** The user's way: header button, then "Snip Screen". */
async function snipFromHeader(ctx) {
    await ctx.app.window.screen.click(snipButton);
    const row = `[...document.querySelectorAll('[data-type="header-quick-settings-snip-row"]')]
        .find((button) => button.textContent.includes("Snip Screen"))`;
    await ctx.waitFor((c) => c.app.window.screen.evaluate(`() => Boolean(${row})`), Boolean);
    await ctx.app.window.screen.evaluate(`() => { ${row}.click(); return true; }`);
}

async function rejection(promise) {
    try {
        await promise;
    } catch (error) {
        return error.message;
    }
    return "no error";
}

const appendMarker = (file) => `const mark = (line) => process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(file)}, line + "\\n");`;

export default [
    test("snip reports a missing and a crashed helper and brings the windows back", async (ctx) => {
        await installStandIn(ctx);
        const before = await visibility(ctx);
        ctx.expect(await rejection(ctx.app.shell.startScreenSnip(true))).toContain("could not be started");
        const [first] = await calls(ctx);
        ctx.expect(first.command).toBe("snip");
        ctx.expect(first.windowsHide).toBe(false);
        ctx.expect(first.visible).not.toEqual(before);
        ctx.expect(await visibility(ctx)).toEqual(before);

        await setMode(ctx, "crash");
        ctx.expect(await rejection(ctx.app.shell.startScreenSnip(true))).toContain("exit code 3");
        ctx.expect(await visibility(ctx)).toEqual(before);

        await snipFromHeader(ctx);
        await ctx.waitFor(toasts, (text) => text.includes("Snip failed"), { timeout: 8000 });
        ctx.expect(await visibility(ctx)).toEqual(before);
    }, { requires: ["windows"] }),

    test("a cancelled snip is silent, a second one does nothing", async (ctx) => {
        await installStandIn(ctx);
        await setMode(ctx, "cancel");
        const before = await visibility(ctx);
        const toastsBefore = await toasts(ctx);
        ctx.expect((await ctx.app.shell.startScreenSnip(true)) ?? null).toBe(null);
        await snipFromHeader(ctx);
        await ctx.waitFor(calls, (list) => list.length === 2);
        await ctx.waitFor(visibility, (now) => JSON.stringify(now) === JSON.stringify(before));
        ctx.expect(await toasts(ctx)).toBe(toastsBefore);

        await setMode(ctx, "hang");
        await startSnip(ctx, "first");
        await ctx.waitFor(calls, (list) => list.length === 3);
        await startSnip(ctx, "second");
        const second = await settled(ctx, "second");
        ctx.expect(second.state).toBe("done");
        ctx.expect(second.value ?? null).toBe(null);
        const running = await calls(ctx);
        ctx.expect(running.length).toBe(3);
        // The second call leaves the windows to the first one.
        ctx.expect(await visibility(ctx)).not.toEqual(before);
        end(running[2].pid);
        ctx.expect((await settled(ctx, "first")).state).toBe("failed");
        ctx.expect(await visibility(ctx)).toEqual(before);

        await setMode(ctx, "picture");
        ctx.expect(await ctx.app.shell.startScreenSnip(true)).toContain("data:image/png");
    }, { requires: ["windows"] }),

    test("a helper that hangs is killed at its limit", async (ctx) => {
        await installStandIn(ctx);
        // Proves that the stand-in is what the app starts, before the clipboard is asked for.
        await setMode(ctx, "cancel");
        await ctx.app.shell.startScreenSnip(false);
        ctx.expect((await calls(ctx)).length).toBe(1);

        await setMode(ctx, "hang");
        await ctx.script(`
            window.__snipTest = { read: { state: "pending" } };
            const { ipcRenderer } = require("electron");
            const id = "us2635-read";
            const listener = (_event, reply) => {
                if (reply.id !== id) return;
                ipcRenderer.removeListener("endpoint-reply", listener);
                window.__snipTest.read = { state: "done", value: reply.result };
            };
            ipcRenderer.on("endpoint-reply", listener);
            ipcRenderer.send("clipboardReadFilePaths", [], id);
            return "sent";
        `);
        const started = Date.now();
        const read = await settled(ctx, "read");
        ctx.expect(Date.now() - started > 3000).toBe(true);
        ctx.expect(read.value).toEqual({ paths: [], dropEffect: "none" });
        const call = (await calls(ctx))[1];
        ctx.expect(call.command).toBe("clipboard-read");
        ctx.expect(call.windowsHide).toBe(true);
        await ctx.waitFor(() => alive(call.pid), (running) => !running);
    }, { requires: ["windows"] }),

    test("a quit during a snip ends the helper and shows the windows", async (ctx) => {
        const marker = ctx.fixture("us-2635-snip/quit.txt");
        fs.mkdirSync(path.dirname(marker), { recursive: true });
        fs.rmSync(marker, { force: true });
        const read = () => fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").split("\n").filter(Boolean) : [];
        let pid;
        let stillRunning;
        let atQuit;
        try {
            await installStandIn(ctx);
            await setMode(ctx, "hang");
            // Runs after the app's own listener. The delayed disposer keeps the app up while the harness asks.
            await inMain(ctx, `${appendMarker(marker)}
                const mainWindow = openWindows.mainWindow.window;
                electron.app.on("before-quit", () => mark(JSON.stringify({
                    visible: mainWindow.isVisible(), pid: globalThis.__snipStandIn.calls.at(-1).pid,
                })));
                torService.shutdown = () => new Promise((resolve) => setTimeout(resolve, 4000));
                return true;`);
            await startSnip(ctx, "quit");
            await ctx.waitFor(calls, (list) => list.length === 1);
            pid = (await calls(ctx))[0].pid;
            await inMain(ctx, "setTimeout(() => electron.app.quit(), 200); return true;");
            atQuit = JSON.parse((await ctx.waitFor(read, (lines) => lines.length > 0))[0]);
        } finally {
            try {
                await ctx.restartApp(() => { stillRunning = pid !== undefined && alive(pid); });
            } finally {
                end(pid);
            }
        }
        ctx.expect(atQuit).toEqual({ visible: true, pid });
        ctx.expect(stillRunning).toBe(false);
    }, { requires: ["launch", "windows"] }),
];
