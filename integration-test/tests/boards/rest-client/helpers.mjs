import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { closeBoardPage } from "../../helpers/boards.mjs";

export function request(id, name, collection, method, url, options = {}) {
    return {
        id,
        name,
        collection,
        method,
        url,
        headers: options.headers ?? [],
        body: options.body ?? "",
        bodyType: options.bodyType ?? "none",
        bodyLanguage: options.bodyLanguage ?? "plaintext",
        formData: options.formData ?? [],
        binaryFilePath: options.binaryFilePath ?? "",
        formDataEntries: options.formDataEntries ?? [],
    };
}

export function collectionText(requests) {
    return `${JSON.stringify({ type: "rest-client", requests }, null, 2)}\n`;
}

export async function openRestClient(ctx, path) {
    const opened = await ctx.app.pages.openFile(ctx.fixture(path));
    if (!opened?.id) throw new Error(`Could not open REST Client fixture: ${path}`);
    return opened.id;
}

export async function waitForRestClient(ctx, pageId) {
    await ctx.waitFor(`pages[${JSON.stringify(pageId)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
    const model = await ctx.waitFor(
        async (active) => {
            try {
                const editorApp = active.app.pages[pageId].editor.app;
                const id = await editorApp.id;
                const requests = await editorApp.requests;
                return id === "rest-client" && Array.isArray(requests) ? { id, requests } : null;
            } catch {
                return null;
            }
        },
        (value) => value !== null,
        { timeout: 15000 },
    );
    return model;
}

export async function closePage(ctx, pageId) {
    await closeBoardPage(ctx, pageId);
}

/**
 * A server that records what arrives. `bytes` is the body as received, `body` the same as UTF-8 text.
 * `handler(entry, response)` answers; `hold()` keeps the answers back until the returned function is called.
 */
export async function loopback(handler = (entry, res) => res.end("ok")) {
    const received = [];
    let gate;
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", async () => {
            const bytes = Buffer.concat(chunks);
            const entry = { method: req.method, url: req.url, raw: req.rawHeaders, headers: req.headers, bytes, body: bytes.toString("utf8") };
            received.push(entry);
            await gate;
            handler(entry, res);
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        received,
        origin: `http://127.0.0.1:${server.address().port}`,
        hold() {
            let release;
            gate = new Promise((resolve) => { release = resolve; });
            return () => { gate = undefined; release(); };
        },
        close: () => { server.closeAllConnections(); server.close(); },
    };
}

export const PANEL = "board-secondary:requests";

/** The two frames of an open REST Client page. */
export async function frames(ctx, id) {
    const URL_INPUT = '[data-name="url-input"]';
    const ROW = '[data-name="request-tree-item"]';
    const editor = ctx.handle(ctx.app.pages[id].editor);
    const main = (await editor.tabs)[0].id;
    const inMain = async (expression) => { await editor.switchTab(main); return editor.evaluate(expression); };
    const inPanel = async (expression) => { await editor.switchTab(PANEL); return editor.evaluate(expression); };
    const urlValue = () => inMain(`() => document.querySelector('${URL_INPUT}')?.value ?? null`);
    const waitForUrlField = (expected) => ctx.waitFor(urlValue,
        (value) => (expected === undefined ? value !== null : value === expected), { timeout: 10000 });
    const typeUrl = async (url) => { await editor.switchTab(main); await editor.type(URL_INPUT, url); };
    const save = async () => {
        await editor.switchTab(main);
        await editor.click(URL_INPUT);
        await editor.pressKey("Control+s");
    };
    /** Only the rows in view are in the page; the tests that count them have few. */
    const rowNames = () => inPanel(`() => [...document.querySelectorAll('${ROW}')].map(row => row.querySelector('.pk-list-label').textContent)`);
    const waitForRows = (predicate) => ctx.waitFor(rowNames, predicate, { timeout: 10000 });
    return { editor, main, inMain, inPanel, waitForUrlField, typeUrl, save, rowNames, waitForRows };
}

/** Opens a fresh copy of a collection, runs `run` with its frames and closes the page. */
export async function withCollection(ctx, name, text, run, prefix = "us2555") {
    const relative = `boards/rest-client/${prefix}-${name}`;
    const file = ctx.fixture(relative);
    await ctx.app.fs.write(file, text);
    let id;
    try {
        id = await openRestClient(ctx, relative);
        await waitForRestClient(ctx, id);
        const ui = await frames(ctx, id);
        await run({ id, file, ...ui });
    } finally {
        await closeUnsavedPage(ctx, id);
    }
}

export async function readCollection(file) {
    try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; }
}

export const waitForCollection = (ctx, file, predicate) => ctx.waitFor(
    () => readCollection(file), (data) => Boolean(data?.requests) && predicate(data), { timeout: 10000 },
);

/** A shell that reads the command as its typed input, without the user's profile, history or proxy. */
function typeIntoShell(file, args, input, cwd, env) {
    return new Promise((resolve, reject) => {
        const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
        const timer = setTimeout(() => {
            if (process.platform === "win32") {
                execFile(path.join(process.env.SystemRoot, "System32", "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"]);
            } else child.kill("SIGKILL");
            reject(new Error("the shell did not finish"));
        }, 20000);
        child.on("error", reject);
        child.on("close", () => { clearTimeout(timer); resolve(); });
        child.stdin.on("error", () => {});
        child.stdin.end(input);
    });
}

const shellEnv = (cwd) => Object.assign(
    Object.fromEntries(Object.entries(process.env).filter(([key]) => !/proxy/i.test(key))),
    // No .curlrc and no history of the user.
    { CURL_HOME: cwd, HOME: cwd, USERPROFILE: cwd, APPDATA: cwd },
);

/** Its own cmd.exe in command-line mode, with the system curl. */
export function typeIntoCmd(command, cwd) {
    const env = Object.fromEntries(Object.entries(shellEnv(cwd)).filter(([key]) => !/^path$/i.test(key)));
    const system = path.join(process.env.SystemRoot, "System32");
    env.Path = system;
    return typeIntoShell(path.join(system, "cmd.exe"), ["/d", "/q"], `${command.replace(/\n/g, "\r\n")}\r\nexit\r\n`, cwd, env);
}

/** bash, or the bash of Git on Windows (found from `git --exec-path`: <Git>/mingw64/libexec/git-core). */
export async function typeIntoBash(command, cwd) {
    let bash = "bash";
    if (process.platform === "win32") {
        const execPath = await new Promise((resolve, reject) => execFile("git", ["--exec-path"], (error, out) => (error ? reject(error) : resolve(out.trim()))));
        bash = path.join(execPath, "..", "..", "..", "bin", "bash.exe");
    }
    // Git Bash would otherwise rewrite arguments that look like a path.
    const env = { ...shellEnv(cwd), MSYS_NO_PATHCONV: "1", MSYS2_ARG_CONV_EXCL: "*", HISTFILE: "" };
    return typeIntoShell(bash, ["--noprofile", "--norc"], `${command}\nexit\n`, cwd, env);
}

/** What a paste into the URL field does, without the system clipboard. */
export function pasteIntoUrl(editor, text) {
    return editor.evaluate(`() => {
        const data = new DataTransfer();
        data.setData("text", ${JSON.stringify(text)});
        document.querySelector('[data-name="url-input"]').dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }`);
}

/** Closes a page that may ask about unsaved changes. */
export async function closeUnsavedPage(ctx, id) {
    if (!id) return;
    const DIALOG = { dialog: true };
    try {
        await ctx.call("pages.closePage", [id], DIALOG);
        // A write that is still delayed marks the page as modified only now, so look for the question.
        const state = await ctx.waitFor(async (active) => {
            const buttons = await active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null);
            if (Array.isArray(buttons) && buttons.includes("Don't Save")) return "asks";
            const pages = await active.call("pages.all", undefined, DIALOG);
            return pages.some((page) => page.id === id) ? null : "closed";
        }, Boolean, { timeout: 10000, dialog: true });
        if (state === "asks") await ctx.call("dialogs[0].click", ["Don't Save"], DIALOG);
    } catch { /* Cleanup must not hide the test result. */ }
}
