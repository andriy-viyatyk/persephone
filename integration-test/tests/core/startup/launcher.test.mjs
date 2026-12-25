import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PROFILE_NAME } from "../../../lib/config.mjs";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";

export const alone = "time";

// Safety: the launcher is only ever run as a copy in a fixture folder, next to no persephone.exe or a stub,
// and every call names a throwaway or the test profile. Nothing here reaches the default profile.

const builtLauncher = fileURLToPath(new URL("../../../../launcher/target/release/persephone-launcher.exe", import.meta.url));
const folder = "us-2634-launcher";
const otherProfile = `${PROFILE_NAME}-l${process.pid}`;
const requires = { requires: ["windows", "launch"] };
const windowsOnly = { requires: ["windows"] };

const pipePath = (profile) => `\\\\.\\pipe\\persephone-${os.userInfo().username}-${profile}`;
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** A fresh work folder for one test. */
function workFolder(ctx, name) {
    const dir = ctx.fixture(`${folder}/${name}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function writeFile(dir, name, content = `${name}\n`) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
}

function copyLauncher(dir) {
    if (!fs.existsSync(builtLauncher)) throw new Error("No launcher build: run cargo build --release in launcher/.");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin, { recursive: true });
    const exe = path.join(bin, "persephone-launcher.exe");
    fs.copyFileSync(builtLauncher, exe);
    return exe;
}

/** The profile options of a call: the running test app, or a throwaway profile inside the work folder. */
async function testAppOptions(ctx) {
    return ["--profile", PROFILE_NAME, "--profile-dir", (await ctx.app.main.runtime.paths).userData];
}

const throwawayOptions = (dir) => ["--profile", otherProfile, "--profile-dir", path.join(dir, "profile")];

/** The only way the launcher is started: a profile is always named. */
function runLauncher(exe, profileOptions, args, cwd) {
    if (profileOptions[0] !== "--profile" || !new RegExp(`^${PROFILE_NAME}(-l\\d+)?$`).test(profileOptions[1])) throw new Error("No test profile.");
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const child = spawn(exe, [...profileOptions, ...args], { cwd, stdio: "ignore" });
        const timer = setTimeout(() => child.kill(), 20_000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", (code) => { clearTimeout(timer); resolve({ code, duration: Date.now() - started }); });
    });
}

/** A stand-in for the app on the throwaway profile's pipe; `received` collects the bytes of every connection. */
async function fakeApp(onData, run) {
    const received = [];
    const sockets = new Set();
    const server = net.createServer((socket) => {
        sockets.add(socket);
        const index = received.push(Buffer.alloc(0)) - 1;
        socket.on("error", () => {});
        socket.on("data", (data) => {
            received[index] = Buffer.concat([received[index], data]);
            onData(received[index], socket);
        });
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(pipePath(otherProfile), resolve); });
    try {
        return await run(received);
    } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
    }
}

const closeAtEnd = (data, socket) => { if (data.includes("END\n")) socket.end(); };

/** A persephone.exe next to the launcher copy that writes its folder and arguments to started.txt. */
function buildStub(exe) {
    const bin = path.dirname(exe);
    const source = writeFile(bin, "stub.rs", `
fn main() {
    let dir = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    let mut lines = vec![std::env::current_dir().unwrap().to_string_lossy().into_owned()];
    lines.extend(std::env::args_os().skip(1).map(|arg| arg.to_string_lossy().into_owned()));
    std::fs::write(dir.join("started.tmp"), lines.join("\\n")).unwrap();
    std::fs::rename(dir.join("started.tmp"), dir.join("started.txt")).unwrap();
}
`);
    execFileSync("rustc", ["--edition", "2021", "-o", path.join(bin, "persephone.exe"), source], { cwd: bin, stdio: "pipe" });
    return path.join(bin, "started.txt");
}

async function readStarted(ctx, marker) {
    await ctx.waitFor(() => fs.existsSync(marker), Boolean, { timeout: 5000 });
    const [cwd, ...args] = fs.readFileSync(marker, "utf8").split("\n");
    return { cwd, args };
}

const pageByPath = async (ctx, filePath) =>
    (await ctx.app.pages.all).find((page) => page.filePath?.toLowerCase() === filePath.toLowerCase());

const waitForPage = (ctx, filePath) => ctx.waitFor(() => pageByPath(ctx, filePath), Boolean, { timeout: 10_000 });

/** Run a test body and close every page that it added. */
async function closingNewPages(ctx, run) {
    const before = new Set((await ctx.app.pages.all).map((page) => page.id));
    const added = async () => (await ctx.app.pages.all).filter((page) => !before.has(page.id));
    try {
        await run(added);
    } finally {
        for (const page of await added()) await ctx.app.pages.closePage(page.id);
    }
}

/** Write one request to the test app's pipe and collect what comes back until the connection ends. */
async function pipeRequest(text) {
    const socket = net.connect(pipePath(PROFILE_NAME));
    const chunks = [];
    socket.on("data", (data) => chunks.push(data));
    await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    const closed = new Promise((resolve) => socket.once("close", resolve));
    socket.on("error", () => {});
    socket.write(text);
    return { socket, closed, answer: () => Buffer.concat(chunks).toString("utf8") };
}

async function exchange(text) {
    const request = await pipeRequest(text);
    const timer = setTimeout(() => request.socket.destroy(), 10_000);
    await request.closed;
    clearTimeout(timer);
    return request.answer();
}

const argsLine = (cwd, args) => `ARGS ${JSON.stringify({ cwd, args })}\nEND\n`;

export default [
    test("launcher: a file: address opens in the running app", async (ctx) => {
        const dir = workFolder(ctx, "file-url");
        const file = writeFile(dir, "address.txt");
        const exe = copyLauncher(dir);
        await closingNewPages(ctx, async () => {
            ctx.expect((await runLauncher(exe, await testAppOptions(ctx), [pathToFileURL(file).href], dir)).code).toBe(0);
            await waitForPage(ctx, file);
        });
    }, requires),

    test("launcher: a relative file in a share folder opens", async (ctx) => {
        const dir = workFolder(ctx, "share");
        writeFile(dir, "unc.txt");
        const exe = copyLauncher(dir);
        const share = `\\\\localhost\\${dir[0]}$${dir.slice(2)}`;
        await closingNewPages(ctx, async () => {
            ctx.expect((await runLauncher(exe, await testAppOptions(ctx), ["unc.txt"], share)).code).toBe(0);
            await waitForPage(ctx, `${share}\\unc.txt`);
        });
    }, requires),

    test("launcher: relative names and diff open in the running app", async (ctx) => {
        const dir = workFolder(ctx, "names");
        const dash = writeFile(dir, "-dash.txt");
        const first = writeFile(dir, "a.txt");
        const second = writeFile(dir, "b.txt");
        const exe = copyLauncher(dir);
        await closingNewPages(ctx, async () => {
            const options = await testAppOptions(ctx);
            await runLauncher(exe, options, ["-dash.txt"], dir);
            await waitForPage(ctx, dash);
            await runLauncher(exe, options, ["diff", "a.txt", "b.txt"], dir);
            await waitForPage(ctx, first);
            await waitForPage(ctx, second);
            const pairs = await ctx.waitFor((active) => active.app.pages.compare.pairs, (value) => value.length === 1);
            ctx.expect(pairs.length).toBe(1);
            await ctx.app.pages.compare.exit((await pageByPath(ctx, first)).id);
        });
    }, requires),

    test("launcher: an ARGS line is answered and a bad one refused", async (ctx) => {
        const dir = workFolder(ctx, "raw");
        const relative = writeFile(dir, "raw.txt");
        const long = writeFile(dir, "long.txt");
        await closingNewPages(ctx, async (added) => {
            ctx.expect(await exchange(argsLine(dir, ["raw.txt"]))).toBe("OK\n");
            await waitForPage(ctx, relative);
            ctx.expect(await exchange(argsLine(dir, [`\\\\?\\${long}`]))).toBe("OK\n");
            await waitForPage(ctx, long);
            ctx.expect((await pageByPath(ctx, long)).filePath.startsWith("\\\\?\\")).toBe(false);

            const count = (await added()).length;
            for (const bad of ["ARGS not-json", `ARGS ${JSON.stringify({ cwd: 5, args: ["raw.txt"] })}`,
                `ARGS ${JSON.stringify({ cwd: dir, args: [5] })}`]) {
                ctx.expect(await exchange(`${bad}\nEND\n`)).toBe("");
            }
            // A line above the limit ends the connection.
            ctx.expect(await exchange(`ARGS ${"x".repeat(600 * 1024)}`)).toBe("");
            await pause(500);
            ctx.expect((await added()).length).toBe(count);
        });
    }, requires),

    test("launcher: an ARGS line during a held quit is answered after the cancel", async (ctx) => {
        const dir = workFolder(ctx, "quit");
        const file = writeFile(dir, "held.txt");
        let request;
        try {
            await inMain(ctx, `const openWindow = openWindows.mainWindow;
                const browserWindow = openWindow.window;
                const send = openWindow.send;
                openWindow.send = (name, data) => { if (name !== "eBeforeQuit") send.call(openWindow, name, data); };
                electron.app.quit();
                await new Promise((resolve) => setTimeout(resolve, 500));
                openWindows.resolveWindowClose(browserWindow, { outcome: "prompting" });
                return true;`);

            request = await pipeRequest(argsLine(dir, ["held.txt"]));
            let ended = false;
            void request.closed.then(() => { ended = true; });
            await pause(1000);
            ctx.expect(request.answer()).toBe("");
            ctx.expect(ended).toBe(false);
            ctx.expect(Boolean(await pageByPath(ctx, file))).toBe(false);

            await inMain(ctx, `openWindows.resolveWindowClose(openWindows.mainWindow.window, { outcome: "cancel" }); return true;`);
            await waitForPage(ctx, file);
            await request.closed;
            ctx.expect(request.answer()).toBe("OK\n");
        } finally {
            request?.socket.destroy();
            try {
                await inMain(ctx, "openWindows.windows.forEach((record) => { if (record.window) delete record.window.send; }); return true;");
            } catch { /* the app may be gone */ }
            await ctx.restartApp();
        }
    }, requires),

    test("launcher: an old app gets the arguments through persephone.exe", async (ctx) => {
        const dir = workFolder(ctx, "old-app");
        const exe = copyLauncher(dir);
        const marker = buildStub(exe);
        const name = "Тест.txt";
        await fakeApp(closeAtEnd, async () => {
            const options = throwawayOptions(dir);
            await runLauncher(exe, options, ["notes.txt", "--board", "x", "-dash", "/docs/a", name], dir);
            const started = await readStarted(ctx, marker);
            ctx.expect(started.cwd.toLowerCase()).toBe(dir.toLowerCase());
            ctx.expect(started.args).toEqual(["notes.txt", "--board=x", ".\\-dash", "\\docs/a", name,
                `--profile=${otherProfile}`, `--profile-dir=${options[3]}`]);
        });
    }, windowsOnly),

    test("launcher: a busy app is not started a second time", async (ctx) => {
        const dir = workFolder(ctx, "busy");
        const exe = copyLauncher(dir);
        const marker = buildStub(exe);
        const name = "Тест 'q'.txt";
        await fakeApp(() => {}, async (received) => {
            const { code, duration } = await runLauncher(exe, throwawayOptions(dir), [name], dir);
            ctx.expect(code).toBe(0);
            ctx.expect(duration > 4000 && duration < 10_000).toBe(true);
            await pause(500);
            ctx.expect(fs.existsSync(marker)).toBe(false);
            const bytes = received[0];
            ctx.expect(bytes.every((byte) => byte < 0x80)).toBe(true);
            const [line, end] = bytes.toString("ascii").split("\n");
            ctx.expect(end).toBe("END");
            ctx.expect(line.startsWith("ARGS ")).toBe(true);
            ctx.expect(JSON.parse(line.slice(5))).toEqual({ cwd: dir, args: [name] });
        });
    }, windowsOnly),

    test("launcher: without an app the arguments are passed as typed", async (ctx) => {
        const dir = workFolder(ctx, "no-app");
        const exe = copyLauncher(dir);
        const marker = buildStub(exe);
        const options = throwawayOptions(dir);
        await runLauncher(exe, options, ["sub/../typed.txt"], dir);
        const started = await readStarted(ctx, marker);
        ctx.expect(started.args).toEqual(["sub/../typed.txt", `--profile=${otherProfile}`, `--profile-dir=${options[3]}`]);
    }, windowsOnly),
];
