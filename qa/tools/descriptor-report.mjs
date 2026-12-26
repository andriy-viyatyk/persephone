// Descriptor size report (EPIC-224): the text an agent reads through `call`, measured over MCP.
//
//   node qa/tools/descriptor-report.mjs <outBase>     (MCP_URL defaults to http://127.0.0.1:7865/mcp)
//
// Walks the live tree with `$describe` over one MCP session, records each kind once (first
// instance reached) and writes:
//   <outBase>.json  totals, per-kind sizes, duplicate member lines, entry text sizes
//   <outBase>.txt   the server instructions, the `call` tool description, the bare overview, and
//                   `$help` of every kind — the full agent-visible text, for before/after diffs
//
// Reads only: children are side-effect free by contract and only members flagged `node` are
// followed. Board and web-page models (`.editor.app`) and board capability providers are out of
// scope (their authors own that text), and so is `.grouped`: a grouped page lists its partner, which
// lists it again. Reaching the node limit, or any error, fails the run. Open a browser page, a board, a grid and other editors first
// so their kinds are reached.
import { writeFileSync } from "node:fs";

const url = process.env.MCP_URL ?? "http://127.0.0.1:7865/mcp";
const outBase = process.argv[2] ?? "descriptor-report";
const MAX_NODES = 900;
const MAX_CHILDREN = 15;
const SEEDS = ["", "pages", "page", "windows", "main", "guides"];

let session;
let nextId = 1;

async function rpc(method, params, notify = false) {
    const id = notify ? undefined : nextId++;
    const response = await fetch(url, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(session ? { "mcp-session-id": session } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(id ? { id } : {}) }),
    });
    session = response.headers.get("mcp-session-id") ?? session;
    const text = await response.text();
    if (notify) return null;
    const line = text.split("\n").find(entry => entry.startsWith("data:"));
    return JSON.parse(line ? line.slice(5) : text);
}

async function call(path, extra = {}) {
    const response = await rpc("tools/call", { name: "call", arguments: { ...(path ? { path } : {}), hints: "never", maxLength: 200000, ...extra } });
    const texts = (response.result?.content ?? []).filter(content => content.type === "text").map(content => content.text);
    return { isError: !!response.result?.isError || !!response.error, texts };
}

function parse(text) {
    try { return JSON.parse(text); } catch { return undefined; }
}

function memberLine(member) {
    const name = member.kind === "method" ? (member.signature || `${member.name}()`) : member.name;
    const flags = [];
    if (member.writable) flags.push("writable");
    if (member.caution) flags.push(`CAUTION: ${member.caution}`);
    return `  ${name} — ${member.summary}${flags.length ? ` [${flags.join("; ")}]` : ""}`;
}

const outOfScope = path => /\.app(\.|\[|$)/.test(path) || /\.providers\[/.test(path) || /\.grouped(?=\.|\[|$)/.test(path);

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "descriptor-report", version: "1" } });
await rpc("notifications/initialized", {}, true);
const instructions = init.result?.instructions ?? "";
const tools = await rpc("tools/list", {});
const callTool = (tools.result?.tools ?? []).find(tool => tool.name === "call");
const toolDescription = callTool?.description ?? "";
const toolSchema = JSON.stringify(callTool?.inputSchema ?? {});
const overviewCall = await rpc("tools/call", { name: "call", arguments: {} });
const overviewText = (overviewCall.result?.content ?? []).filter(c => c.type === "text").map(c => c.text).join("\n");

const kinds = new Map();
const queued = new Set(SEEDS);
const queue = [...SEEDS];
const errors = [];
let visited = 0;

while (queue.length && visited < MAX_NODES) {
    const path = queue.shift();
    visited++;
    const response = await call(path ? `${path}.$describe` : "$describe");
    // Attention notes (an open dialog, for example) arrive as extra text blocks before the result.
    const description = response.texts.map(parse).find(value => value && typeof value === "object" && value.kind);
    if (!description?.kind) {
        const message = response.texts.join(" ").slice(0, 200);
        if (!message.includes("has no AiVision descriptor")) errors.push(`${path}: ${message}`);
        continue;
    }
    if (description.kind === "method") continue;
    const members = description.members ?? [];
    const children = description.children ?? [];

    if (!kinds.has(description.kind)) {
        const help = await call(path ? `${path}.$help` : "$help");
        const lines = members.map(memberLine);
        const helpText = help.texts.filter(text => !text.startsWith("Attention:") && !text.startsWith("--- events")).join("\n");
        // Children as an agent sees them: the block `$help` prints (capped by the host), not the
        // complete `$describe` list.
        const childBlock = helpText.match(/\nchildren \(live\):\n[\s\S]*$/)?.[0] ?? "";
        kinds.set(description.kind, {
            kind: description.kind,
            path,
            summary: (description.summary ?? "").length,
            overview: (description.overview ?? "").length,
            body: (description.help ?? "").length,
            members: members.length,
            memberChars: lines.reduce((sum, line) => sum + line.length + 1, 0),
            longestMember: Math.max(0, ...lines.map(line => line.length)),
            cautions: members.filter(member => member.caution).length,
            cautionChars: members.reduce((sum, member) => sum + (member.caution ? member.caution.length + 11 : 0), 0),
            children: children.length,
            childChars: childBlock.length,
            lines,
            helpText,
        });
    }

    for (const child of children.slice(0, MAX_CHILDREN)) {
        if (queued.has(child.path) || child.restricted || outOfScope(child.path)) continue;
        queued.add(child.path);
        queue.push(child.path);
    }
    for (const member of members) {
        if (member.kind !== "property" || !member.node) continue;
        const childPath = path ? `${path}.${member.name}` : member.name;
        if (queued.has(childPath) || outOfScope(childPath)) continue;
        queued.add(childPath);
        queue.push(childPath);
    }
}

const notWalked = queue.length;
const rows = [...kinds.values()];
const lineOwners = new Map();
for (const row of rows) {
    for (const line of new Set(row.lines)) {
        const owners = lineOwners.get(line) ?? [];
        owners.push(row.kind);
        lineOwners.set(line, owners);
    }
}
const duplicates = [...lineOwners.entries()]
    .filter(([, owners]) => owners.length > 1)
    .map(([line, owners]) => ({ chars: line.length, count: owners.length, wasted: line.length * (owners.length - 1), line: line.trim().slice(0, 120), owners }))
    .sort((a, b) => b.wasted - a.wasted);

const total = key => rows.reduce((sum, row) => sum + row[key], 0);
const totals = {
    kinds: rows.length,
    summary: total("summary"),
    overview: total("overview"),
    body: total("body"),
    memberChars: total("memberChars"),
    members: total("members"),
    cautions: total("cautions"),
    cautionChars: total("cautionChars"),
    childChars: total("childChars"),
    duplicateWaste: duplicates.reduce((sum, entry) => sum + entry.wasted, 0),
};
totals.membersPlusBody = totals.memberChars + totals.body + totals.overview;
const entry = {
    instructions: instructions.length,
    toolDescription: toolDescription.length,
    toolSchema: toolSchema.length,
    bareOverview: overviewText.length,
};

const report = {
    generated: new Date().toISOString(),
    totals,
    entry,
    kinds: rows
        .map(({ lines, helpText, ...row }) => ({ ...row, firstHint: row.summary + row.childChars + row.memberChars + 60 }))
        .sort((a, b) => (b.memberChars + b.body) - (a.memberChars + a.body)),
    duplicates: duplicates.slice(0, 100),
    errors,
    notWalked,
};

const dump = [
    `===== (server instructions)\n${instructions}\n`,
    `===== (call tool description)\n${toolDescription}\n`,
    `===== (bare overview: call with no path)\n${overviewText}\n`,
    ...rows
        .sort((a, b) => a.kind.localeCompare(b.kind))
        .map(row => `===== ${row.kind}  (${row.path || "(root)"})\n${row.helpText}\n`),
].join("\n");

writeFileSync(`${outBase}.json`, JSON.stringify(report, null, 2));
writeFileSync(`${outBase}.txt`, dump);
console.log(JSON.stringify({ visited, totals, entry, errors: errors.length, kinds: rows.map(row => row.kind).sort().join(" ") }, null, 1));
if (notWalked) console.error(`STOPPED at ${MAX_NODES} nodes with ${notWalked} paths left, such as ${queue.slice(0, 3).join(" , ")}`);
for (const error of errors) console.error(error);
if (notWalked || errors.length) process.exitCode = 1;
