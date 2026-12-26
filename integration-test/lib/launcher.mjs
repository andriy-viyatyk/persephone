import { spawn } from "node:child_process";
import { access, constants, cp, lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import os from "node:os";
import electronPath from "electron";
import { isLinux, isWindows } from "../../src/shared/platform.ts";
import { profileSocketName } from "../../src/shared/profile-socket.ts";
import { describeDevServer, findRunningDevServer } from "../../scripts/lib/dev-build-guard.mjs";
import { buildTestInstanceOptions, CHROMIUM_SWITCHES } from "../../src/ipc/test-host-protocol.ts";
import {
    createWorker, DEV_MAIN_PATH, DEV_MARKER_PATH, FIXTURE_ROOT, mcpUrl, REPOSITORY_ROOT,
    RUNNER_ROOT, SEED_ROOT, PROD_BUILD_BLOCKED_MESSAGE, RESTART_DEV_NOTICE,
} from "./config.mjs";
import { McpClient, raceTimeout } from "./client.mjs";

function isLoopback(hostname) {
    return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(hostname.toLowerCase());
}

function listenProbe(port) {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => server.close((error) => error ? reject(error) : resolve()));
    });
}

export async function assertPortsFree(ports) {
    for (const port of ports) {
        try {
            await listenProbe(port);
        } catch {
            throw new Error(`Integration test port ${port} is occupied. Close the process using it before running the suite.`);
        }
    }
}

/** The ports that a worker's app listens on: all of the worker's ports without those of its fixture server. */
export function appPorts(worker) {
    const { mcp, video, mneme, tor } = worker.ports;
    return [mcp, video, mneme, tor];
}

function probePipe(pipePath, timeout, profileName, profileRoot) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(pipePath);
        const timer = setTimeout(() => {
            socket.destroy();
            reject(new Error(`The ${profileName} profile endpoint probe timed out: ${pipePath}`));
        }, timeout);
        socket.once("connect", () => {
            clearTimeout(timer);
            socket.end();
            reject(new Error(`An existing ${profileName} instance owns the profile. Close it before resetting ${profileRoot}.`));
        });
        socket.once("error", (error) => {
            clearTimeout(timer);
            if (error.code === "ENOENT" || error.code === "ECONNREFUSED") resolve();
            else reject(new Error(`Could not safely probe the ${profileName} profile endpoint: ${error.message}`));
        });
    });
}

export async function verifyDevTarget(timeouts) {
    let marker;
    try {
        marker = JSON.parse(await readFile(DEV_MARKER_PATH, "utf8"));
        const url = new URL(marker.url);
        if (!new Set(["http:", "https:"]).has(url.protocol) || !isLoopback(url.hostname)) throw new Error("marker URL must be HTTP(S) loopback");
        if (!Number.isInteger(marker.pid) || marker.pid <= 0) throw new Error("marker PID is invalid");
        if (typeof marker.startedAt !== "string" || Number.isNaN(Date.parse(marker.startedAt)) || new Date(marker.startedAt).toISOString() !== marker.startedAt) {
            throw new Error("marker start time is invalid");
        }
        process.kill(marker.pid, 0);
        const response = await raceTimeout(fetch(url, { signal: AbortSignal.timeout(timeouts.devProbe) }), timeouts.devProbe,
            "dev server probe timed out");
        if (!response.ok) throw new Error(`dev server returned HTTP ${response.status}`);
        const mainBundle = await readFile(DEV_MAIN_PATH, "utf8");
        if (!mainBundle.includes(marker.url)) throw new Error("the dev bundle was replaced (a production build?) — restart npm start");
        return marker;
    } catch (error) {
        if (error.message === "the dev bundle was replaced (a production build?) — restart npm start") throw error;
        throw new Error(`Cannot verify the active dev target (${error.message}). Start npm start first.`);
    }
}

export async function validateExecutable(appPath) {
    const resolved = path.resolve(appPath);
    const executableName = path.basename(resolved);
    if (!isWindows && !isLinux) throw new Error(`Packaged integration runs are not supported on ${process.platform}.`);
    const validName = isWindows
        ? executableName.toLowerCase() === "persephone.exe"
        : executableName === "persephone";
    if (!validName) {
        const expectedName = isWindows ? "persephone.exe" : "persephone";
        throw new Error(`Expected a Persephone executable named ${expectedName}. Check the sibling path: ${path.join(path.dirname(resolved), expectedName)}`);
    }
    try {
        const info = await stat(resolved);
        if (!info.isFile()) throw new Error("not a regular file");
        await access(resolved, isLinux ? constants.X_OK : constants.R_OK);
    } catch (error) {
        const requirement = isLinux ? "execute" : "read";
        const expectedName = isWindows ? "persephone.exe" : "persephone";
        throw new Error(`Cannot ${requirement} Persephone executable at ${resolved}: ${error.message}. Check the sibling path: ${path.join(path.dirname(resolved), expectedName)}`);
    }
    return resolved;
}

export async function packagedTestCommand(appPath, testFolder, productArgs) {
    if (isWindows) {
        const executable = path.join(path.dirname(appPath), "persephone-test.exe");
        await access(executable);
        return { executable, args: [testFolder, ...productArgs] };
    }
    if (isLinux) return { executable: appPath, args: ["--test", testFolder, ...productArgs] };
    throw new Error(`Packaged integration runs are not supported on ${process.platform}.`);
}

export async function assertProductionBuildAllowed() {
    const running = await findRunningDevServer(REPOSITORY_ROOT);
    if (running) throw new Error(`${PROD_BUILD_BLOCKED_MESSAGE} (${describeDevServer(running)})`);
}

export async function buildProduction({ signal } = {}) {
    await assertProductionBuildAllowed();
    const childProcess = spawn(process.execPath, [path.join(REPOSITORY_ROOT, "scripts", "build-prod.mjs")], {
        cwd: REPOSITORY_ROOT,
        stdio: "inherit",
        ...(signal ? { signal } : {}),
    });
    let started = false;
    const onSpawn = () => { started = true; };
    childProcess.once("spawn", onSpawn);
    try {
        await new Promise((resolve, reject) => {
            childProcess.once("spawn", resolve);
            childProcess.once("error", reject);
        });
        const result = await new Promise((resolve, reject) => {
            childProcess.once("error", reject);
            childProcess.once("exit", (code, processSignal) => resolve({ code, signal: processSignal }));
        });
        if (signal?.aborted) throw new Error("Production build interrupted.");
        if (result.code !== 0) throw new Error(`Production build failed with ${result.signal ? `signal ${result.signal}` : `exit code ${result.code}`}.`);
    } catch (error) {
        if (started && childProcess.exitCode === null && childProcess.signalCode === null) childProcess.kill();
        if (started && childProcess.exitCode === null && childProcess.signalCode === null) {
            await new Promise((resolve) => childProcess.once("exit", resolve));
        }
        if (signal?.aborted) throw new Error("Production build interrupted.");
        throw error;
    } finally {
        childProcess.off("spawn", onSpawn);
        if (started) console.log(RESTART_DEV_NOTICE);
    }
}

/** Reset the worker's profile. `ports`: what must be free before the reset. A between-modules reset passes the app
 *  ports only, because the runner's own fixture HTTP server is still listening. */
export async function prepareProfile(timeouts, { worker, ports = Object.values(worker.ports) }) {
    const { profileName } = worker;
    const resolved = path.resolve(worker.profileRoot);
    if (!resolved.startsWith(`${RUNNER_ROOT}${path.sep}`)) throw new Error("Resolved test profile escaped integration-test.");
    try {
        const info = await lstat(resolved);
        if (info.isSymbolicLink() || info.isJunction?.()) throw new Error("Refusing to reset a symlink or junction at the test profile path.");
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    await assertPortsFree(ports);
    if (isWindows) {
        const pipePath = `\\\\.\\pipe\\persephone-${os.userInfo().username}-${profileName}`;
        await probePipe(pipePath, timeouts.devProbe, profileName, resolved);
    } else if (isLinux) {
        const runtimeDirectory = process.env.XDG_RUNTIME_DIR;
        if (!runtimeDirectory?.trim()) throw new Error("XDG_RUNTIME_DIR must be set to a non-empty directory before resetting the integration test profile.");
        await probePipe(path.join(runtimeDirectory, profileSocketName(profileName)), timeouts.devProbe, profileName, resolved);
    }
    await rm(resolved, { recursive: true, force: true });
    await cp(SEED_ROOT, resolved, { recursive: true });
    await writeWorkerPorts(resolved, worker);
    await mkdir(path.join(resolved, "work"), { recursive: true });
    await refreshFixtures(resolved);
    return resolved;
}

/** The seed names the ports of worker 1; the copy gets the ports of its worker. */
async function writeWorkerPorts(profilePath, { ports }) {
    const file = path.join(profilePath, "data", "appSettings.json");
    const settings = JSON.parse(await readFile(file, "utf8"));
    Object.assign(settings, { "mcp.port": ports.mcp, "video-stream.port": ports.video, "mneme.port": ports.mneme, "tor.socks-port": ports.tor });
    await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

export async function refreshFixtures(profilePath) {
    const workRoot = path.join(profilePath, "work");
    await mkdir(workRoot, { recursive: true });
    await cp(FIXTURE_ROOT, workRoot, { recursive: true, force: true });
}

function waitForExit(child, timeout) {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
    return raceTimeout(new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal }))), timeout,
        `Timed out waiting for owned Electron child ${child.pid} to exit.`);
}

/**
 * Start the app that `--open` leaves running: a test instance with the arguments of an owned run (`TestLauncher`),
 * on the port of worker 1, which `--attach` and `test:ui:call` use. `writeRecord` saves the keep-open record; any failure before
 * that ends stops the app.
 */
export async function startRetainedApp({ timeouts, target = "dev", appPath, profilePath, env, writeRecord, isInterrupted }) {
    const worker = createWorker(1);
    const url = mcpUrl(worker);
    await assertPortsFree(appPorts(worker));
    const executable = target === "exe" ? appPath : electronPath;
    const args = [
        ...(target === "exe" ? [] : [DEV_MAIN_PATH]),
        "--profile", worker.profileName, "--profile-dir", profilePath,
        ...buildTestInstanceOptions({ port: worker.ports.mcp }),
        ...CHROMIUM_SWITCHES,
    ];
    const child = spawn(executable, args, {
        cwd: REPOSITORY_ROOT,
        env,
        stdio: "ignore",
        windowsHide: false,
        // Own process group: the app must outlive the runner (and npm).
        detached: true,
    });
    const state = { exited: null };
    let resolveExit;
    state.exitPromise = new Promise((resolve) => { resolveExit = resolve; });
    child.once("error", (error) => { state.exited = error.message; resolveExit(state.exited); });
    child.once("exit", (code, signal) => { state.exited = `code ${code ?? "null"}, signal ${signal ?? "none"}`; resolveExit(state.exited); });
    const client = new McpClient(url, timeouts);

    async function stop() {
        if (client.client) {
            try {
                await client.call("window.close", [], { timeout: Math.min(timeouts.shutdown, timeouts.request) });
            } catch {
                // Closing through the owned session is best-effort; bounded child cleanup follows.
            }
        }
        try {
            await waitForExit(child, timeouts.shutdown);
        } catch {
            child.kill();
            await waitForExit(child, timeouts.shutdown);
        }
        await client.close();
    }

    try {
        await new Promise((resolve, reject) => {
            child.once("spawn", resolve);
            child.once("error", reject);
        });
        await client.connect({ deadline: Date.now() + timeouts.startup, childState: state });
        if (isInterrupted()) throw new Error("Open run interrupted.");
        await writeRecord({ pid: child.pid, url, profileDir: path.resolve(profilePath), startedAt: new Date().toISOString() });
    } catch (error) {
        if (child.pid && state.exited === null) await stop();
        await client.close();
        throw error;
    }
    child.unref();
    await client.close();
    return { url, pid: child.pid };
}
