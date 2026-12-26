// Steps shared by the toolset tests of the `tools` area.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** A tool that writes its pid to `started`, ends when `release` exists or after 20 s, and then writes `finished`. */
export const holdScript = `const fs = require("node:fs");
fs.writeFileSync("started", String(process.pid));
const end = () => { fs.writeFileSync("finished", "1"); process.exit(0); };
setTimeout(end, 20000);
setInterval(() => { if (fs.existsSync("release")) end(); }, 100);
`;

export const holdTool = { name: "hold", description: "Wait for a release file", command: "node hold.cjs" };

export const holdManifest = (name, version) => JSON.stringify({ schemaVersion: 1, name, ...(version ? { version } : {}), description: "Synthetic fixture", tools: [holdTool] });

/** The pid the hold tool of `root` wrote, or 0 while it has not started. */
export const startedPid = (root) => {
    const file = path.join(root, "started");
    return existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
};

export const waitStarted = (ctx, root) => ctx.waitFor(() => startedPid(root), (pid) => pid > 0, { timeout: 30000, message: "the hold tool has started" });

export function processAlive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

/** `true` when the process ended within the limit; the caller asserts, so that cleanup still has its turn. */
export async function processGone(ctx, pid, timeout = 8000) {
    try { await ctx.waitFor(() => processAlive(pid), (alive) => !alive, { timeout }); }
    catch { /* The caller asserts on the result. */ }
    return !processAlive(pid);
}

/** Call a member that asks a question, answer it, and return how the call itself ended. */
export async function answeredCall(ctx, member, args, title, answer) {
    const reply = await ctx._getClient().rawCall(member, args, { timeout: 60000 });
    const runId = reply._meta?.["persephone/pending"]?.runId;
    if (!runId) throw new Error(`${member} did not stop at a question: ${JSON.stringify(reply.content)}`);
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (value) => value === title, { dialog: true });
    await ctx.call("dialogs[0].click", [answer], { dialog: true });
    try { return { value: await ctx.call("script.result", [runId], { timeout: 60000 }) }; }
    catch (error) { return { error: String(error) }; }
}

/** Open a second window and wait until its toolset registry answers. */
export async function openSecondWindow(ctx) {
    const index = await ctx.app.window.openNew();
    await ctx.waitFor((active) => active.call(`windows[${index}].tools.search`, [""]), (result) => Array.isArray(result.tools),
        { timeout: 30000, retryErrors: true, message: "the second window answers tools.search" });
    return index;
}

export async function closeSecondWindow(ctx, index) {
    if (index === undefined) return;
    try { await ctx.call(`windows[${index}].window.close`, []); } catch { /* the window may be gone already */ }
}
