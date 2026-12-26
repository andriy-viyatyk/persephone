// A loopback smart-HTTP Git server for one bare fixture repository, with modes that stand for a bad line,
// and the Git processes that belong to a fixture.
import { execFile, execFileSync, spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { git, sourceUrl } from "./git-catalog.mjs";
import { testGitEnv } from "./git.mjs";

const run = promisify(execFile);
const TRICKLE = { minimumBytes: 200_000, chunks: 7, gapMs: 4000 };

function uploadPack(bare, args, protocol, input) {
    return new Promise((resolve, reject) => {
        const env = testGitEnv(protocol ? { GIT_PROTOCOL: protocol } : {});
        const child = spawn("git", ["upload-pack", "--stateless-rpc", ...args, bare], { env, windowsHide: true });
        const chunks = [];
        child.stdout.on("data", (chunk) => chunks.push(chunk));
        child.stderr.resume();
        child.once("error", reject);
        child.once("close", () => resolve(Buffer.concat(chunks)));
        child.stdin.on("error", () => {});
        child.stdin.end(input);
    });
}

/**
 * Serve `bare`. `mode`:
 * - `ok`: every request is answered;
 * - `silent`: requests are accepted and nothing is sent;
 * - `silent-post`: the ref list is answered (`GET info/refs` and `command=ls-refs`), a request for objects is not;
 * - `trickle`: a large answer arrives in 7 parts, 4 s apart.
 */
export async function startGitHttp(bare, slug) {
    const sockets = new Set();
    const timers = new Set();
    const state = { mode: "ok", unanswered: 0, trickled: 0 };
    const send = async (response, type, body) => {
        response.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
        if (state.mode !== "trickle" || body.length < TRICKLE.minimumBytes) { response.end(body); return; }
        state.trickled += 1;
        const size = Math.ceil(body.length / TRICKLE.chunks);
        for (let start = 0; start < body.length && !response.destroyed; start += size) {
            if (start) await new Promise((resolve) => { const timer = setTimeout(() => { timers.delete(timer); resolve(); }, TRICKLE.gapMs); timers.add(timer); });
            if (!response.destroyed) response.write(body.subarray(start, start + size));
        }
        response.end();
    };
    const handle = async (request, response) => {
        const protocol = request.headers["git-protocol"];
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        let body = Buffer.concat(chunks);
        if (request.headers["content-encoding"] === "gzip") body = gunzipSync(body);
        const refs = request.method === "GET" && request.url.includes("/info/refs");
        const objects = !refs && !body.includes("command=ls-refs");
        if (state.mode === "silent" || (state.mode === "silent-post" && objects)) { state.unanswered += 1; return; }
        if (refs) {
            const service = "# service=git-upload-pack\n";
            const head = `${(service.length + 4).toString(16).padStart(4, "0")}${service}0000`;
            const advertised = await uploadPack(bare, ["--advertise-refs"], protocol);
            await send(response, "application/x-git-upload-pack-advertisement", Buffer.concat([Buffer.from(head), advertised]));
        } else {
            await send(response, "application/x-git-upload-pack-result", await uploadPack(bare, [], protocol, body));
        }
    };
    const server = http.createServer((request, response) => { void handle(request, response).catch(() => response.destroy()); });
    server.requestTimeout = 0;
    server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = `127.0.0.1:${server.address().port}`;
    let routedConfig;
    const section = `url.http://${address}/${slug}.git`;
    return {
        /** The text that the command line of a Git process of this server's client holds. */
        address,
        set mode(value) { state.mode = value; },
        get unanswered() { return state.unanswered; },
        get trickled() { return state.trickled; },
        get open() { return sockets.size; },
        /** Send the fixture URL of `slug` here; the longer prefix wins over the runner's rule. */
        route(ctx) {
            routedConfig = path.join(path.dirname(ctx.fixture(".")), "test-gitconfig");
            git(["config", "--file", routedConfig, `${section}.insteadOf`, sourceUrl(slug)]);
        },
        async close() {
            if (routedConfig) {
                try { git(["config", "--file", routedConfig, "--remove-section", section]); } catch { /* already removed */ }
                routedConfig = undefined;
            }
            for (const timer of timers) clearTimeout(timer);
            for (const socket of sockets) socket.destroy();
            if (server.listening) await new Promise((resolve) => server.close(resolve));
        },
    };
}

async function allGitProcesses() {
    if (process.platform === "win32") {
        const { stdout } = await run("powershell.exe", ["-NoProfile", "-Command",
            "ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter \"Name like 'git%'\" | Select-Object ProcessId,ParentProcessId,CommandLine)"],
        { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        return JSON.parse(stdout.trim() || "[]").map((item) => ({ pid: item.ProcessId, parent: item.ParentProcessId, command: item.CommandLine ?? "" }));
    }
    const { stdout } = await run("ps", ["-eo", "pid=,ppid=,args="], { maxBuffer: 16 * 1024 * 1024 });
    return stdout.split("\n").map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter((match) => match && /(^|\/)git/.test(match[3]))
        .map((match) => ({ pid: Number(match[1]), parent: Number(match[2]), command: match[3] }));
}

/** The app's Git processes whose command line, or that of a Git parent or child, holds one of `markers`. */
export async function gitProcesses(markers) {
    // `upload-pack` is this test's own server.
    const processes = (await allGitProcesses()).filter((item) => !item.command.includes("upload-pack --stateless-rpc"));
    const wanted = markers.map((marker) => marker.toLowerCase());
    const found = new Set(processes.filter((item) => wanted.some((marker) => item.command.toLowerCase().includes(marker))).map((item) => item.pid));
    for (let size = -1; size !== found.size;) {
        size = found.size;
        for (const item of processes) {
            if (found.has(item.parent)) found.add(item.pid);
            if (found.has(item.pid) && processes.some((other) => other.pid === item.parent)) found.add(item.parent);
        }
    }
    return processes.filter((item) => found.has(item.pid));
}

/** `true` when no such process is left within the limit. */
export async function gitProcessesGone(ctx, markers, timeout = 10000) {
    try { await ctx.waitFor(() => gitProcesses(markers), (list) => list.length === 0, { timeout }); }
    catch { /* The caller asserts on the result. */ }
    return (await gitProcesses(markers)).length === 0;
}

/** Cleanup: end what is still there, by process id, and say so. */
export async function endGitProcesses(ctx, markers) {
    if (await gitProcessesGone(ctx, markers)) return;
    for (const item of await gitProcesses(markers)) {
        ctx.log?.(`Ending left Git process ${item.pid}: ${item.command}`);
        try {
            if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(item.pid), "/F"], { stdio: "ignore", windowsHide: true });
            else process.kill(item.pid, "SIGKILL");
        } catch { /* it has ended meanwhile */ }
    }
}
