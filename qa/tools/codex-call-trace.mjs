// Trace the Persephone `call` invocations of one Codex session (EPIC-224 QA scoring).
//
//   node qa/tools/codex-call-trace.mjs <session-id> [--full]
//
// Codex drives MCP tools from a JavaScript `exec` tool (`tools.mcp__persephone__call({...})`), so
// codex-run's log shows no paths. This reads the session rollout under ~/.codex/sessions and
// prints, per exec block, the call argument objects it contains, the characters returned, and the
// totals. `--full` also prints the exec source.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [sessionId, flag] = process.argv.slice(2);
if (!sessionId) {
    console.error("usage: node qa/tools/codex-call-trace.mjs <session-id> [--full]");
    process.exit(2);
}

function findRollout(dir) {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
            const found = findRollout(path);
            if (found) return found;
        } else if (name.includes(sessionId) && name.endsWith(".jsonl")) {
            return path;
        }
    }
    return undefined;
}

const rollout = findRollout(join(homedir(), ".codex", "sessions"));
if (!rollout) {
    console.error(`No rollout for session ${sessionId}`);
    process.exit(1);
}

const entries = readFileSync(rollout, "utf8").trim().split("\n").map(line => JSON.parse(line));
const outputs = new Map();
for (const entry of entries) {
    const payload = entry.payload ?? {};
    if (payload.type === "custom_tool_call_output" || payload.type === "function_call_output") {
        const text = JSON.stringify(payload.output ?? "");
        outputs.set(payload.call_id, text.length);
    }
}

let calls = 0;
let returned = 0;
let execs = 0;
const otherTools = [];
for (const entry of entries) {
    const payload = entry.payload ?? {};
    if (payload.type !== "custom_tool_call" && payload.type !== "function_call") continue;
    const source = typeof payload.input === "string" ? payload.input : String(payload.arguments ?? "");
    const sites = [...source.matchAll(/mcp__persephone__call\(\s*(\{[^;]*?\})\s*\)/gs)].map(match => match[1].replace(/\s+/g, " "));
    const looped = /\b(for|while)\s*\(|\.map\(|Promise\.all/.test(source) && sites.length > 0;
    if (sites.length === 0) {
        otherTools.push(`${payload.name}: ${source.slice(0, 120).replace(/\s+/g, " ")}`);
        continue;
    }
    execs++;
    calls += sites.length;
    const chars = outputs.get(payload.call_id) ?? 0;
    returned += chars;
    console.log(`exec ${execs}: ${sites.length} call site(s)${looped ? " (inside a loop: count is a lower bound)" : ""}, ${chars} chars returned`);
    for (const site of sites) console.log(`  ${site.slice(0, 200)}`);
    if (flag === "--full") console.log(source);
}
console.log(`total: ${calls} call site(s) in ${execs} exec block(s), ${returned} chars returned`);
if (otherTools.length) console.log(`other tool calls (${otherTools.length}):\n  ${otherTools.join("\n  ")}`);
