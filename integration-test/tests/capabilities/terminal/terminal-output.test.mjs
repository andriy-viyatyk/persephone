import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { subscribe, withTerminal } from "../../helpers/terminal-board.mjs";

/** Waits for one line of input, prints a marker and exits at once. */
const ANSWER_SCRIPT = "process.stdout.write('US2504-READY\\r\\n');"
    + "process.stdin.once('data', () => process.stdout.write('US2504-MARKER\\r\\n', () => process.exit(0)));";

/** Prints more separate chunks than one channel window holds, then a marker and a flag file. */
const chattyScript = (flag) => "let i = 0; const timer = setInterval(() => {"
    + "process.stdout.write('line ' + (++i) + '\\r\\n'); if (i < 400) return; clearInterval(timer);"
    + `process.stdout.write('US2504-END\\r\\n', () => { require('fs').writeFileSync(${JSON.stringify(flag)}, 'done'); process.exit(0); });`
    + "}, 20);";

/**
 * Prints 5100 lines of 2000 columns (about 10 MB of screen, more than one channel window holds), writes the flag file,
 * then waits for one line of input, prints `floodLines` lines and a marker, and exits.
 */
const historyScript = (flag, floodLines) => "const line = (tag, i, fill, length) => tag + String(i).padStart(6, '0') + ' ' + fill.repeat(length) + '\\r\\n';"
    + "let history = ''; for (let i = 1; i <= 5100; i++) history += line('H', i, 'h', 1980);"
    + `process.stdout.write(history, () => require('fs').writeFileSync(${JSON.stringify(flag)}, 'done'));`
    + "process.stdin.once('data', () => { let i = 0; const next = () => {"
    + `while (i < ${floodLines}) { if (!process.stdout.write(line('F', ++i, 'f', 100))) { process.stdout.once('drain', next); return; } }`
    + "process.stdout.write('FLOOD-END\\r\\n', () => process.exit(0));"
    + "}; next(); });";

/** Waits for the go file, then prints 150 000 lines (about 16 MB) and a marker, writes the flag file and exits. */
const detachedFloodScript = (go, flag) => "const fs = require('fs'); let i = 0; const next = () => {"
    + "while (i < 150000) { if (!process.stdout.write('D' + String(++i).padStart(6, '0') + ' ' + 'd'.repeat(100) + '\\r\\n')) { process.stdout.once('drain', next); return; } }"
    + `process.stdout.write('FLOOD-END\\r\\n', () => { fs.writeFileSync(${JSON.stringify(flag)}, 'done'); process.exit(0); });`
    + `}; const poll = setInterval(() => { if (!fs.existsSync(${JSON.stringify(go)})) return; clearInterval(poll); next(); }, 100);`;

/** Waits for the go file, then prints a marker and exits. */
const endAfterGoScript = (go) => `const poll = setInterval(() => { if (!require('fs').existsSync(${JSON.stringify(go)})) return; clearInterval(poll);`
    + "process.stdout.write('US2697-END\\r\\n', () => process.exit(0)); }, 100);";

/** Runs `script` in Node as the terminal's shell. */
async function withNodeTerminal(ctx, script, run, size = { cols: 80, rows: 24 }) {
    // Node is the shell: a console program, unlike the Electron binary that runs the tests.
    await withTerminal(ctx, {
        shell: execFileSync("where.exe", ["node.exe"], { encoding: "utf8" }).split(/\r?\n/)[0], args: ["-e", script],
        ...size, shellIntegration: false,
    }, run);
}

const received = (page) => page.editor.evaluate(`() => ({
    output: window.messages.filter((message) => message.type === "output").map((message) => message.data).join(""),
    types: window.messages.map((message) => message.type),
})`);
const exited = (ctx, page) => ctx.waitFor(
    () => received(page),
    (value) => value.types.includes("exit"),
    { timeout: 8000 },
).catch(() => received(page));

async function flagWritten(ctx, flag) {
    await ctx.waitFor(
        async () => readFile(flag, "utf8").catch(() => ""),
        (value) => value === "done",
        { timeout: 30000 },
    );
}

async function flagFile(ctx, name = "us-2504") {
    const folder = ctx.fixture(name);
    await mkdir(folder, { recursive: true });
    const flag = path.join(folder, "printed.flag");
    await rm(flag, { force: true });
    return flag;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sessionCount = (page) => page.editor.evaluate("async () => (await window.terminal.sessions()).sessions.length");

/** Attaches the kept session from the reloaded frame without a message handler: messages wait in the channel. */
async function attachAgain(page, size = { cols: 80, rows: 24 }) {
    await page.editor.evaluate(`async () => {
        window.terminal ??= await window.persephone.getCapability("terminal", { version: 1 });
        const [session] = (await window.terminal.sessions()).sessions;
        window.channel = await window.terminal.attach({ sessionId: session.id, cols: ${size.cols}, rows: ${size.rows} });
        window.messages = [];
    }`);
}

/** Waits until the page's kept session tells that its shell ended. */
async function shellEnded(ctx, page) {
    await ctx.waitFor(
        () => page.editor.evaluate(`async () => {
            window.terminal ??= await window.persephone.getCapability("terminal", { version: 1 });
            return (await window.terminal.sessions()).sessions[0]?.exited !== null;
        }`),
        (value) => value === true,
        { timeout: 30000, message: "the detached session did not report the end of its shell" },
    );
}

async function exitMessage(ctx, page) {
    await ctx.waitFor(
        () => page.editor.evaluate("() => window.messages.some((message) => message.type === 'exit')"),
        (value) => value === true,
        { timeout: 30000, message: "the attached page did not get the exit message" },
    );
}

/** Waits for the exit message and returns what arrived, counted in the page (the output is megabytes). */
async function floodResult(ctx, page) {
    await exitMessage(ctx, page);
    return page.editor.evaluate(`() => {
        const text = window.messages.filter((m) => m.type === "output").map((m) => m.data).join("");
        return {
            history: text.includes("H005100"),
            flood: new Set([...text.matchAll(/F(\\d{6}) f/g)].map((m) => m[1])).size,
            end: text.includes("FLOOD-END"),
            last: window.messages.at(-1)?.type,
        };
    }`);
}

/** The board's terminal size for the tests with a screen of about 10 MB. */
const WIDE = { cols: 2000, rows: 24 };

function terminalTest(name, run) {
    return test(name, run, { requires: ["launch", "windows"] });
}

export default [
    terminalTest("output printed while the consumer paused arrives before exit", async (ctx) => {
        await withNodeTerminal(ctx, ANSWER_SCRIPT, async (page) => {
            await subscribe(page);
            await ctx.waitFor(() => received(page), (value) => value.output.includes("US2504-READY"), { timeout: 10000 });
            await page.editor.evaluate("() => { window.channel.send({ type: 'pause' }); window.channel.send({ type: 'input', data: 'go\\r' }); }");
            // Longer than the second node-pty keeps the held output of an ended process.
            await delay(3000);
            await page.editor.evaluate("() => { try { window.channel.send({ type: 'resume' }); } catch { /* The session ended. */ } }");
            const result = await exited(ctx, page);
            ctx.expect(result.output).toContain("US2504-MARKER");
            ctx.expect(result.types.at(-1)).toBe("exit");
        });
    }),

    terminalTest("a consumer that reads late still gets the end and the exit", async (ctx) => {
        const flag = await flagFile(ctx);
        await withNodeTerminal(ctx, chattyScript(flag), async (page) => {
            await flagWritten(ctx, flag);
            await delay(2000);
            await subscribe(page);
            const result = await exited(ctx, page);
            ctx.expect(result.output).toContain("US2504-END");
            ctx.expect(result.types.at(-1)).toBe("exit");
        });
    }),

    // Guard: passes with and without the drain wait.
    terminalTest("a session whose consumer never reads ends", async (ctx) => {
        const flag = await flagFile(ctx);
        await withNodeTerminal(ctx, chattyScript(flag), async (page) => {
            const count = () => page.editor.evaluate("async () => (await window.terminal.sessions()).sessions.length");
            ctx.expect(await count()).toBe(1);
            await flagWritten(ctx, flag);
            await ctx.waitFor(count, (value) => value === 0, { timeout: 20000 });
        });
    }),

    terminalTest("heavy output while a reloaded page attaches again does not end the shell", async (ctx) => {
        const flag = await flagFile(ctx, "us-2601-attach");
        await withNodeTerminal(ctx, historyScript(flag, 40000), async (page) => {
            await page.editor.reload();
            await flagWritten(ctx, flag);
            await delay(2000); // the history reaches the screen mirror
            await attachAgain(page, WIDE);
            await delay(2000); // the screen is being sent and waits for the consumer
            await page.editor.evaluate("() => { window.channel.send({ type: 'input', data: 'go\\r' }); }");
            await delay(5000);
            ctx.expect(await sessionCount(page)).toBe(1);
            await subscribe(page);
            ctx.expect(await floodResult(ctx, page)).toEqual({ history: true, flood: 40000, end: true, last: "exit" });
        }, WIDE);
    }),

    // Guard: a second attach takes over and the shell ends while the attach holds the output.
    terminalTest("a shell that ends while an attach holds it loses nothing", async (ctx) => {
        const flag = await flagFile(ctx, "us-2601-ended");
        await withNodeTerminal(ctx, historyScript(flag, 10), async (page) => {
            await page.editor.reload();
            await flagWritten(ctx, flag);
            await delay(2000);
            await attachAgain(page, WIDE);
            await attachAgain(page, WIDE);
            await delay(2000);
            await page.editor.evaluate("() => { window.channel.send({ type: 'input', data: 'go\\r' }); }");
            // Longer than the second node-pty keeps the held output of an ended process.
            await delay(3000);
            await subscribe(page);
            ctx.expect(await floodResult(ctx, page)).toEqual({ history: true, flood: 10, end: true, last: "exit" });
        }, WIDE);
    }),

    // Guard: the screen mirror takes a long flood of a detached session.
    terminalTest("a detached session that floods keeps the newest output and its exit", async (ctx) => {
        const flag = await flagFile(ctx, "us-2601-detached");
        const go = path.join(path.dirname(flag), "go.flag");
        await rm(go, { force: true });
        await withNodeTerminal(ctx, detachedFloodScript(go, flag), async (page) => {
            await page.editor.reload();
            await writeFile(go, "go");
            await flagWritten(ctx, flag);
            await shellEnded(ctx, page);
            await attachAgain(page);
            await subscribe(page);
            await exitMessage(ctx, page);
            const result = await received(page);
            ctx.expect(result.output.includes("D150000")).toBe(true);
            ctx.expect(result.output.includes("FLOOD-END")).toBe(true);
            ctx.expect(result.output.includes("D000001")).toBe(false);
            ctx.expect(result.types.at(-1)).toBe("exit");
        });
    }),

    // An ended session sends its screen and exit at once and closes the channel, before the page reads anything.
    terminalTest("a page that reads an attached ended session late still gets its screen and exit", async (ctx) => {
        const go = await flagFile(ctx, "us-2697-ended");
        await withNodeTerminal(ctx, endAfterGoScript(go), async (page) => {
            await page.editor.reload();
            await writeFile(go, "go");
            await shellEnded(ctx, page);
            await attachAgain(page);
            await page.editor.evaluate("() => new Promise((resolve) => { window.channel.onClose(resolve); })");
            await subscribe(page);
            const result = await received(page);
            ctx.expect(result.output).toContain("US2697-END");
            ctx.expect(result.types[0]).toBe("opened");
            ctx.expect(result.types.at(-1)).toBe("exit");
        });
    }),
];
