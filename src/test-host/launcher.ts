import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { McpClient, type Timeouts } from "./client.js";
import { buildTestInstanceOptions, isTestInstanceOption, TEST_APP_LOG_FILE, type HostConfiguration } from "../ipc/test-host-protocol.js";
import { errMessage } from "../shared/utils.js";
import { isLinux, isWindows } from "../shared/platform.js";
import { windowsSystemExecutable } from "../shared/windows-executable-lookup.js";
import { normalizeTestFile } from "./test-identity.js";

const MAX_MAIN_OUTPUT_LINE_CHARS = 8_192;

/**
 * Chromium switches of an owned test instance. Both must be on the command line (`app.commandLine.appendSwitch` from
 * the main script is too late), and the app sets no other `--disable-features` (Chromium keeps only one).
 *
 * Keep the app's cookie encryption out of the desktop keyring (US-2429). On Linux Chromium gets its key from GNOME
 * Keyring, both directly (libsecret) and through the xdg Secret portal; a keyring locked by automatic login makes every
 * persistent session wait behind its unlock prompt, so navigations and fetches time out. The test profile is thrown
 * away, so a fixed key is enough: `--password-store=basic` turns off the libsecret route, and disabling the
 * `DbusSecretPortal` feature turns off the portal route, which ignores the password store. Windows and macOS ignore both.
 *
 * `CalculateNativeWinOcclusion` (Windows): with it, a window on another virtual desktop or behind the lock screen counts
 * as covered, and board frames, which run in their own process, get no animation frames, also in unseen mode.
 */
const CHROMIUM_SWITCHES = ["--password-store=basic", "--disable-features=DbusSecretPortal,CalculateNativeWinOcclusion"];

/** Whether the promise settled (resolved or rejected) within the time limit. */
async function settlesWithin(promise: Promise<unknown> | undefined, ms: number): Promise<boolean> {
    if (!promise) return true;
    let timer: NodeJS.Timeout | undefined;
    const settled = promise.then(() => true, () => true);
    const timedOut = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
    try { return await Promise.race([settled, timedOut]); }
    finally { clearTimeout(timer); }
}

/** Force-kill a process and its descendants; best effort. */
function killProcessTree(child: ChildProcess): void {
    if (!child.pid) return;
    if (isWindows) {
        spawn(windowsSystemExecutable("taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).once("error", () => { /* best effort */ });
    } else {
        child.kill("SIGKILL");
    }
}

interface ChildState { process: ChildProcess; exit: Promise<string | number | null>; outputsClosed: Promise<void>; exited?: string | number | null; }
export class TestLauncher {
    child?: ChildState;
    client?: McpClient;
    private mainLogDescriptor?: number;
    constructor(private readonly configuration: HostConfiguration, private readonly timeouts: Timeouts) {}
    private arguments(): string[] {
        const args = this.configuration.packaged ? [] : [this.developmentMain()];
        if (this.configuration.profile) args.push("--profile", this.configuration.profile, "--profile-dir", this.configuration.profileDirectory);
        args.push(...buildTestInstanceOptions({ port: this.configuration.port, logDirectory: this.configuration.logDirectory, desktop: this.configuration.desktop }));
        args.push(...CHROMIUM_SWITCHES);
        return args;
    }
    private developmentMain(): string {
        if (!this.configuration.devMain) throw new Error("Development main bundle path is missing.");
        return this.configuration.devMain;
    }
    /**
     * Linux: the controller's Electron main process sets CHROME_DESKTOP, and this host inherits it. A Persephone
     * started with it inherited dies at once ("Zygote process exited prematurely", SIGTRAP), so it is removed.
     * Verified in WSL Ubuntu 26.04 (US-2203); Windows keeps the inherited environment unchanged.
     */
    private appEnvironment(): NodeJS.ProcessEnv | undefined {
        if (!isLinux) return undefined;
        const environment = { ...process.env };
        delete environment.CHROME_DESKTOP;
        return environment;
    }
    async start(): Promise<McpClient> {
        if (this.configuration.attach) {
            this.client = new McpClient(`http://127.0.0.1:${this.configuration.port}/mcp`, this.timeouts);
            await this.client.connect();
            if (this.configuration.profileDirectory) await this.verifyAttachedProfile(this.client);
            return this.client;
        }
        if (this.configuration.logDirectory && this.mainLogDescriptor === undefined) {
            this.mainLogDescriptor = fs.openSync(path.join(this.configuration.logDirectory, TEST_APP_LOG_FILE), "a");
        }
        // Not windowsHide: on Windows it hides the app's first window (SW_HIDE in its startup info),
        // and tests run against a real, visible window.
        // `detached` for --keep-open: on Windows libuv puts non-detached children in a job object that
        // kills them when this host exits, so a retained app would die with the run.
        const environment = this.appEnvironment();
        const childProcess = spawn(this.configuration.executable, this.arguments(), { cwd: this.configuration.cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: false, detached: this.configuration.keepOpen, ...(environment ? { env: environment } : {}) });
        let startupStderr = "";
        // No setEncoding: pipeOutput reads the same stream as bytes.
        const startupDecoder = new StringDecoder("utf8");
        childProcess.stderr?.on("data", (chunk: Buffer | string) => {
            startupStderr = `${startupStderr}${typeof chunk === "string" ? chunk : startupDecoder.write(chunk)}`.slice(-8_192);
        });
        const outputsClosed = new Promise<void>((resolve) => {
            let openStreams = 2;
            const streamClosed = (): void => { openStreams -= 1; if (openStreams === 0) resolve(); };
            this.pipeOutput(childProcess.stdout, "stdout", this.configuration.reporter === "json-lines" ? process.stderr : process.stdout, streamClosed);
            this.pipeOutput(childProcess.stderr, "stderr", process.stderr, streamClosed);
        });
        const state: ChildState = { process: childProcess, exit: Promise.resolve(null), outputsClosed };
        state.exit = new Promise<string | number | null>((resolve, reject) => {
            childProcess.once("error", reject);
            childProcess.once("exit", (code, signal) => { state.exited = code ?? signal ?? 1; resolve(state.exited); });
        });
        this.child = state;
        this.client = new McpClient(`http://127.0.0.1:${this.configuration.port}/mcp`, this.timeouts, state);
        try {
            await Promise.race([
                this.client.connect(),
                state.exit.then((code) => { throw new Error(`Owned test app exited before MCP connected (code ${code}).${startupStderr.trim() ? ` Startup stderr: ${startupStderr.trim()}` : ""}`); }),
            ]);
            return this.client;
        } catch (error) {
            const message = errMessage(error);
            if (state.exited !== undefined && startupStderr.trim() && !message.includes("Startup stderr:")) {
                throw new Error(`${message} Startup stderr: ${startupStderr.trim()}`, { cause: error });
            }
            throw error;
        }
    }
    async stop(): Promise<void> {
        const state = this.child; this.child = undefined;
        // Close through the app first so it saves the profile's session state; killing is the fallback.
        if (state && state.exited === undefined && this.client) {
            try { await this.client.call("window.close", [], { timeout: Math.min(this.timeouts.shutdown, this.timeouts.request) }); }
            catch { /* Best-effort; the bounded kill below still runs. */ }
        }
        // Every wait below is bounded: a stop that never returns hangs an unattended run.
        await settlesWithin(this.client?.close(), this.timeouts.shutdown); this.client = undefined;
        if (!state) return;
        if (state.exited === undefined) {
            await settlesWithin(state.exit, this.timeouts.shutdown);
            if (state.exited === undefined) {
                state.process.kill();
                await settlesWithin(state.exit, this.timeouts.shutdown);
            }
            // On Windows kill() ends only the main process; Electron's helper processes can survive it.
            if (state.exited === undefined) {
                killProcessTree(state.process);
                await settlesWithin(state.exit, this.timeouts.shutdown);
            }
            if (state.exited === undefined) process.stderr.write(`[persephone-test] The app (pid ${state.process.pid}) did not exit after being killed; continuing.\n`);
        }
        // The output pipes close only when every process holding them exits, and a surviving helper
        // process holds them open. Stop reading them rather than wait for it.
        if (!await settlesWithin(state.outputsClosed, this.timeouts.shutdown)) {
            state.process.stdout?.destroy();
            state.process.stderr?.destroy();
            await settlesWithin(state.outputsClosed, this.timeouts.shutdown);
        }
    }

    async retain(): Promise<{ pid: number; url: string } | undefined> {
        const state = this.child;
        if (!state || state.exited !== undefined || !state.process.pid) return undefined;
        this.child = undefined;
        await this.client?.close();
        this.client = undefined;
        state.process.stdout?.destroy();
        state.process.stderr?.destroy();
        state.process.unref();
        return { pid: state.process.pid, url: `http://127.0.0.1:${this.configuration.port}/mcp` };
    }

    close(): void {
        if (this.mainLogDescriptor === undefined) return;
        fs.closeSync(this.mainLogDescriptor);
        this.mainLogDescriptor = undefined;
    }

    private pipeOutput(stream: NodeJS.ReadableStream | null, name: "stdout" | "stderr", destination: NodeJS.WriteStream, onClosed: () => void): void {
        if (!stream) { onClosed(); return; }
        const decoder = new StringDecoder("utf8");
        let pending = "";
        const emitLine = (message: string): void => {
            const truncated = message.length > MAX_MAIN_OUTPUT_LINE_CHARS;
            const record = { at: new Date().toISOString(), stream: name, message: truncated ? message.slice(0, MAX_MAIN_OUTPUT_LINE_CHARS) : message, ...(truncated ? { truncated: true } : {}) };
            if (this.mainLogDescriptor !== undefined) fs.writeSync(this.mainLogDescriptor, `${JSON.stringify(record)}\n`, undefined, "utf8");
        };
        stream.on("data", (chunk: Buffer | string) => {
            destination.write(chunk);
            const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
            pending += text;
            let newline = pending.indexOf("\n");
            while (newline !== -1) {
                const line = pending.slice(0, newline).replace(/\r$/, "");
                emitLine(line);
                pending = pending.slice(newline + 1);
                newline = pending.indexOf("\n");
            }
        });
        stream.once("close", () => {
            pending += decoder.end();
            if (pending.length) emitLine(pending);
            onClosed();
        });
    }
    /** `whileStopped` runs between the stop and the start. The app is started again even when it throws. */
    async restart(whileStopped?: () => void | Promise<void>): Promise<McpClient> {
        await this.stop();
        let failure: { error: unknown } | undefined;
        try { await whileStopped?.(); }
        catch (error) { failure = { error }; }
        const client = await this.start();
        if (failure) throw failure.error;
        return client;
    }
    /** Start a second instance on this run's profile and resolve its exit code. A second instance
     *  normally hands its arguments to the running app and exits 0. */
    async launchSecondInstance(args: string[] = []): Promise<number> {
        if (args.some((argument) => argument === "--profile" || argument.startsWith("--profile=") || argument === "--profile-dir" || argument.startsWith("--profile-dir="))) throw new Error("launchSecondInstance does not allow profile overrides.");
        if (args.some(isTestInstanceOption)) throw new Error("launchSecondInstance does not allow internal test-instance options.");
        const childArgs = this.configuration.packaged ? [] : [this.developmentMain()];
        if (this.configuration.profile) childArgs.push("--profile", this.configuration.profile, "--profile-dir", this.configuration.profileDirectory);
        childArgs.push(...args);
        const environment = this.appEnvironment();
        const child = spawn(this.configuration.executable, childArgs, { cwd: this.configuration.cwd, stdio: "ignore", windowsHide: true, ...(environment ? { env: environment } : {}) });
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { child.kill(); reject(new Error(`Second instance did not exit within ${this.timeouts.secondInstance} ms.`)); }, this.timeouts.secondInstance);
            child.once("error", (error) => { clearTimeout(timer); reject(error); });
            child.once("exit", (code, signal) => {
                clearTimeout(timer);
                if (signal) reject(new Error(`Second instance exited from signal ${signal}.`));
                else if (!Number.isInteger(code)) reject(new Error("Second instance did not return an exit code."));
                else resolve(code as number); // Number.isInteger above rules out null.
            });
        });
    }

    private async verifyAttachedProfile(client: McpClient): Promise<void> {
        let canonical: string;
        try { canonical = await fs.promises.realpath(this.configuration.profileDirectory); }
        catch (error) { await client.close(); throw new Error(`Cannot resolve requested profile directory: ${errMessage(error)}`, { cause: error }); }
        try {
            const paths = await client.call("main.runtime.paths");
            const userData = paths && typeof paths === "object" && "userData" in paths && typeof paths.userData === "string" ? paths.userData : undefined;
            const connectedDirectory = userData ? await fs.promises.realpath(userData) : undefined;
            if (!connectedDirectory || normalizeTestFile(connectedDirectory) !== normalizeTestFile(canonical)) throw new Error(`Connected app profile identity did not match ${canonical}.`);
        } catch (error) {
            await client.close();
            throw new Error(`Cannot verify attached profile identity: ${errMessage(error)}`, { cause: error });
        }
    }
}
