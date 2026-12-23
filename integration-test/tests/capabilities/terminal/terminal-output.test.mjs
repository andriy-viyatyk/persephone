import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "capabilities-terminal/drain-board";

/** Waits for one line of input, prints a marker and exits at once. */
const ANSWER_SCRIPT = "process.stdout.write('US2504-READY\\r\\n');"
    + "process.stdin.once('data', () => process.stdout.write('US2504-MARKER\\r\\n', () => process.exit(0)));";

/** Prints more separate chunks than one channel window holds, then a marker and a flag file. */
const chattyScript = (flag) => "let i = 0; const timer = setInterval(() => {"
    + "process.stdout.write('line ' + (++i) + '\\r\\n'); if (i < 400) return; clearInterval(timer);"
    + `process.stdout.write('US2504-END\\r\\n', () => { require('fs').writeFileSync(${JSON.stringify(flag)}, 'done'); process.exit(0); });`
    + "}, 20);";

async function withTerminal(ctx, script, run) {
    const root = fixtureBoard(ctx, BOARD);
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        // Node is the shell: a console program, unlike the Electron binary that runs the tests.
        const options = {
            shell: execFileSync("where.exe", ["node.exe"], { encoding: "utf8" }).split(/\r?\n/)[0], args: ["-e", script],
            cols: 80, rows: 24, shellIntegration: false,
        };
        await page.editor.evaluate(`async () => {
            window.terminal = await window.persephone.getCapability("terminal", { version: 1 });
            window.channel = await window.terminal.open(${JSON.stringify(options)});
            window.messages = [];
        }`);
        await run(page);
    } finally {
        if (page?.editor) {
            try { await page.editor.evaluate("() => window.channel?.close()"); } catch { /* Already closed. */ }
        }
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

const subscribe = (page) => page.editor.evaluate("() => { window.channel.onMessage((message) => window.messages.push(message)); }");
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

async function flagFile(ctx) {
    const folder = ctx.fixture("us-2504");
    await mkdir(folder, { recursive: true });
    const flag = path.join(folder, "printed.flag");
    await rm(flag, { force: true });
    return flag;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function terminalTest(name, run) {
    return test(name, run, { requires: ["launch", "windows"] });
}

export default [
    terminalTest("output printed while the consumer paused arrives before exit", async (ctx) => {
        await withTerminal(ctx, ANSWER_SCRIPT, async (page) => {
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
        await withTerminal(ctx, chattyScript(flag), async (page) => {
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
        await withTerminal(ctx, chattyScript(flag), async (page) => {
            const count = () => page.editor.evaluate("async () => (await window.terminal.sessions()).sessions.length");
            ctx.expect(await count()).toBe(1);
            await flagWritten(ctx, flag);
            await ctx.waitFor(count, (value) => value === 0, { timeout: 20000 });
        });
    }),
];
