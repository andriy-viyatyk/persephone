// Loopback stand-ins for Tor tests (US-2479, US-2480): a fake tor executable and a fake SOCKS5 proxy that
// answers every request itself, so what it recorded is exactly what went through it. Nothing leaves the machine.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { profileFolder } from "../../helpers/profile-scan.mjs";

// The app runs `<exe> -f <userData>/tor/torrc`, and `bash -f <file>` runs that file as a script.
const FAKE_TORRC = 'echo "Bootstrapped 100%"\nwhile :; do /usr/bin/sleep 1; done\n';

/** A torrc for `installFakeTor` whose first start fails; a later one starts. The mark is `<torrc>.failed`. */
export const FAIL_ONCE_TORRC = 'if [ ! -f "$0.failed" ]; then : > "$0.failed"; echo "[err] US-2586 injected"; exit 1; fi\n' + FAKE_TORRC;

/** A torrc for `installFakeTor` that connects after a second, as a real Tor never does at once. */
export const SLOW_TORRC = "/usr/bin/sleep 1\n" + FAKE_TORRC;

function fakeTorExecutable() {
    // Git's usr/bin/bash.exe, not bin/bash.exe: that launcher leaves the real bash running when it is killed.
    const executable = process.platform === "win32"
        ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "usr", "bin", "bash.exe")
        : "/bin/bash";
    if (!existsSync(executable)) throw new Error(`The fake Tor needs bash at ${executable} (install Git for Windows).`);
    return executable;
}

async function listen(server) {
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return server.address().port;
}

function closeServer(server, sockets) {
    return new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
    });
}

/** A loopback HTTP server that records every request path in `hits` (query removed). */
export async function startRecordingServer(handler) {
    const hits = [];
    const sockets = new Set();
    const server = createHttpServer((request, response) => {
        hits.push(new URL(request.url, "http://localhost").pathname);
        handler(request, response);
    });
    server.on("connection", (socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
    });
    const port = await listen(server);
    return { port, hits, close: () => closeServer(server, sockets) };
}

/** Parses one SOCKS5 message from `buffer`; undefined until it is complete. */
function parseConnect(buffer) {
    if (buffer.length < 5) return undefined;
    const type = buffer[3];
    const length = type === 1 ? 4 : type === 4 ? 16 : buffer[4] + 1;
    if (buffer.length < 4 + length + 2) return undefined;
    const address = buffer.subarray(4, 4 + length);
    const host = type === 1 ? [...address].join(".")
        : type === 3 ? address.subarray(1).toString("latin1")
        : address.toString("hex").match(/.{4}/g).join(":");
    return { host, port: buffer.readUInt16BE(4 + length) };
}

/**
 * A no-auth SOCKS5 proxy on a loopback port. It connects nowhere: each tunnel is served by `handler`.
 * `targets` holds every CONNECT `{ host, port }`, `hits` every request path.
 */
export async function startFakeSocks(handler) {
    const targets = [];
    const hits = [];
    const sockets = new Set();
    const tunnelled = createHttpServer((request, response) => {
        hits.push(new URL(request.url, "http://localhost").pathname);
        handler(request, response);
    });
    const server = createNetServer((socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        socket.on("error", () => socket.destroy());
        let buffer = Buffer.alloc(0);
        let greeted = false;
        const onData = (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            if (!greeted) {
                if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
                buffer = buffer.subarray(2 + buffer[1]);
                greeted = true;
                socket.write(Buffer.from([5, 0]));
                return;
            }
            const target = parseConnect(buffer);
            if (!target) return;
            targets.push(target);
            socket.removeListener("data", onData);
            // The client sends HTTP only after this reply, so the HTTP server takes the socket first.
            tunnelled.emit("connection", socket);
            socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        };
        socket.on("data", onData);
    });
    const port = await listen(server);
    return { port, targets, hits, close: () => closeServer(server, sockets) };
}

/**
 * Make the app under test start the fake Tor and use `socksPort`. The torrc is written into the isolated test
 * profile before the app would create its own. `restore()` puts the settings and the torrc back.
 */
export async function installFakeTor(ctx, socksPort, torrcText = FAKE_TORRC) {
    const executable = fakeTorExecutable();
    const torrc = path.join(await profileFolder(ctx), "tor", "torrc");
    let previousTorrc;
    try { previousTorrc = await readFile(torrc); } catch { /* none yet */ }
    const previousPath = await ctx.app.settings.get("tor.exe-path");
    const previousPort = await ctx.app.settings.get("tor.socks-port");
    await mkdir(path.dirname(torrc), { recursive: true });
    await writeFile(torrc, torrcText);
    await ctx.app.settings.set("tor.exe-path", executable);
    await ctx.app.settings.set("tor.socks-port", socksPort);
    return {
        torrc,
        async restore() {
            try {
                await ctx.app.settings.set("tor.exe-path", previousPath);
                await ctx.app.settings.set("tor.socks-port", previousPort);
            } finally {
                if (previousTorrc) await writeFile(torrc, previousTorrc);
                else await rm(torrc, { force: true });
            }
        },
    };
}
