/**
 * Main-process streaming command runner — the engine behind
 * `app.proc.execute()` and the Board `persephone.execute()` API use this runner.
 * The Board `persephone.executeNode()` utility process uses the same runner.
 *
 * Spawns a child process from a command-line string and streams its
 * stdout / stderr / exit / error back to the caller, keyed by `jobId`. The
 * caller can write to stdin and kill the process by the same `jobId`. Board Node scripts run
 * in an Electron utility process through `startNodeJobTo`. Modeled on the async-worker host
 * (`worker-host.ts`): a `Map<jobId, …>` registry.
 *
 * The transport is abstracted behind a {@link JobSink} so
 * one spawn/stream/tree-kill engine serves two callers:
 *  • the renderer `app` API + scripts, over IPC (`event.sender.send`) — a
 *    `WebContents`-backed sink wired in the command-runner registrar;
 *  • a Board, over its per-board `MessagePort` — a port-backed sink supplied by
 *    `board-bridge.ts` (the board iframe has no `WebContents` of its own).
 *
 * Boards are sandboxed (no Node), so the spawn must live here in main; every
 * front-end reaches this single owner, which keeps the process registry and ends
 * every process tree through one shared kill helper.
 */
import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import path from "node:path";
import { IpcMainEvent, UtilityProcess, WebContents, utilityProcess } from "electron";
import { killWhenSpawned } from "./utility-process-kill";
import {
    RunnerChannel,
    RunnerJobMsg,
    RunnerKillMsg,
    RunnerStartMsg,
    RunnerStdinMsg,
    TOOLSET_NOT_REGISTERED,
} from "../../ipc/runner-channels";
import { errMessage } from "../../shared/utils";
import { NODE_SCRIPT_END_STDIN_KIND, NODE_SCRIPT_MARKER, NODE_SCRIPT_STDIN_KIND, type NodeScriptHostMessage } from "../../ipc/node-script-host-protocol";
import { getNodeHostEntryPath } from "../core/utils";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { boardProcessEnvironment } from "../board/board-process-environment";
import { isLinux } from "../../shared/platform";
import { processTree } from "../os/process-tree";
import { parseLinuxDirectCommand } from "./command-line-linux";

/** Coalesce stdout/stderr bursts into one message per ~tick to cut message count. */
const COALESCE_MS = 16;

/**
 * A destination for a job's stream messages — abstracts the transport (IPC
 * `WebContents` vs. a board `MessagePort`). `id` groups jobs by owner for reaping
 * (a `WebContents` id stringified, or a board id).
 */
export interface JobSink {
    readonly id: string;
    send(channel: RunnerChannel, payload: unknown): void;
}

interface Job {
    proc: JobProcess;
    sink: JobSink;
    /** The spawned command line — surfaced by `getJobsBySinkIds`. */
    command: string;
    /** Optional caller-chosen job name (`opts.name`) — the re-association key
     * for a board's surviving jobs. */
    name?: string;
    stdoutBuf: Buffer[];
    stderrBuf: Buffer[];
    flushTimer: ReturnType<typeof setTimeout> | null;
    /** Set for a tool of a toolset, so that it can be stopped with it. */
    toolsetRoot?: string;
    /** It was told to stop and has not ended yet. */
    stopped?: boolean;
    /** Run when the job is gone. */
    closed?: Array<() => void>;
}

/** The process behind a job: a spawned child, or a board Node script in a utility process. */
interface JobProcess {
    readonly pid: number | undefined;
    writeStdin(data: string | Uint8Array): void;
    endStdin(): void;
    kill(signal?: string): void;
}

/** Live jobs keyed by jobId (mirrors worker-host's `activeWorkers`). */
const activeJobs = new Map<string, Job>();

/** jobIds grouped by their owning sink id — for reaping on close/crash/dispose. */
const jobsBySink = new Map<string, Set<string>>();

/** Per-WebContents reap wiring (so we attach lifecycle listeners exactly once).
 *  Only the IPC sink uses this; the board sink is reaped explicitly by the bridge. */
const senderReapers = new Map<number, { wc: WebContents; stop: () => void }>();

/** Build a sink that streams to a `WebContents` over IPC (tolerates a destroyed
 *  sender — window/webview closed). */
function webContentsSink(sender: WebContents): JobSink {
    return {
        id: String(sender.id),
        send(channel, payload) {
            try {
                if (!sender.isDestroyed()) sender.send(channel, payload);
            } catch {
                // sender gone — ignore
            }
        },
    };
}

/** Kill a job and its whole process tree; with `shell: true` the tracked child is only the shell. */
function treeKill(proc: JobProcess, signal?: string): void {
    processTree.killTree(proc, (signal as NodeJS.Signals) || "SIGTERM");
}

function indexJob(jobId: string, sinkId: string): void {
    let set = jobsBySink.get(sinkId);
    if (!set) {
        set = new Set();
        jobsBySink.set(sinkId, set);
    }
    set.add(jobId);
}

/**
 * Reap every job owned by a sink whose owner is gone (window/webview destroyed or
 * crashed, or a board disposed). Public so the board bridge can reap a board's jobs
 * by its board id on dispose.
 */
export function reapJobsBySinkId(sinkId: string): void {
    const set = jobsBySink.get(sinkId);
    if (set) {
        for (const jobId of [...set]) {
            const job = activeJobs.get(jobId);
            if (job) treeKill(job.proc);
            cleanup(jobId); // owner is gone — nobody will receive `exit`
        }
        jobsBySink.delete(sinkId);
    }
}

/** Reap a WebContents sink and detach its lifecycle listeners. */
function reapSender(senderId: number): void {
    const entry = senderReapers.get(senderId);
    if (entry) {
        entry.stop();
        senderReapers.delete(senderId);
    }
    reapJobsBySinkId(String(senderId));
}

/** Attach destroyed / crash / reload reaping to a WebContents sink exactly once. */
function wireSenderReaping(sender: WebContents): void {
    if (senderReapers.has(sender.id)) return;
    const reap = () => reapSender(sender.id);
    const stop = onWebContentsGone(sender, reap);
    senderReapers.set(sender.id, { wc: sender, stop });
}

function flush(jobId: string): void {
    const job = activeJobs.get(jobId);
    if (!job) return;
    if (job.flushTimer) {
        clearTimeout(job.flushTimer);
        job.flushTimer = null;
    }
    if (job.stdoutBuf.length) {
        const chunk = Buffer.concat(job.stdoutBuf);
        job.stdoutBuf = [];
        job.sink.send(RunnerChannel.stdout, { jobId, chunk });
    }
    if (job.stderrBuf.length) {
        const chunk = Buffer.concat(job.stderrBuf);
        job.stderrBuf = [];
        job.sink.send(RunnerChannel.stderr, { jobId, chunk });
    }
}

function scheduleFlush(jobId: string): void {
    const job = activeJobs.get(jobId);
    if (!job || job.flushTimer) return;
    job.flushTimer = setTimeout(() => flush(jobId), COALESCE_MS);
}

function cleanup(jobId: string): void {
    const job = activeJobs.get(jobId);
    if (job?.flushTimer) clearTimeout(job.flushTimer);
    if (job) {
        const set = jobsBySink.get(job.sink.id);
        if (set) {
            set.delete(jobId);
            if (!set.size) jobsBySink.delete(job.sink.id);
        }
    }
    activeJobs.delete(jobId);
    for (const closed of job?.closed ?? []) closed();
}

/**
 * Spawn a child and stream it to `sink`. The transport-agnostic core shared by the
 * IPC and board-port callers. `RunnerStartMsg.opts.cwd` defaults are the caller's
 * responsibility (the board bridge fills the board folder).
 */
export function startJobTo(sink: JobSink, msg: RunnerStartMsg, boardRoot?: string): void {
    const { jobId, command, opts } = msg;
    const baseEnvironment = { ...process.env, ...(opts?.env ?? {}) };

    let proc: ChildProcessWithoutNullStreams;
    try {
        const directCommand = isLinux && opts?.shell === false && msg.args === undefined
            ? parseLinuxDirectCommand(command)
            : undefined;
        proc = spawn(directCommand?.[0] ?? command, directCommand ? directCommand.slice(1) : msg.args ?? [], {
            shell: opts?.shell ?? true,
            cwd: opts?.cwd,
            env: boardRoot ? boardProcessEnvironment(baseEnvironment, boardRoot) : baseEnvironment,
            windowsHide: true,
            // What treeKill() needs to reach every descendant. We never unref(): the job stays tracked.
            ...processTree.spawnOptions(),
        });
    } catch (err) {
        // Synchronous spawn failure (e.g. bad cwd).
        sink.send(RunnerChannel.error, {
            jobId,
            message: errMessage(err),
        });
        return;
    }

    const jobProcess: JobProcess = {
        get pid() { return proc.pid; },
        writeStdin: (data) => { proc.stdin.write(data); },
        endStdin: () => { proc.stdin.end(); },
        kill: (signal) => { proc.kill((signal as NodeJS.Signals) || undefined); },
    };

    const job: Job = {
        proc: jobProcess,
        sink,
        command,
        name: opts?.name,
        stdoutBuf: [],
        stderrBuf: [],
        flushTimer: null,
        toolsetRoot: msg.toolsetRoot,
    };
    activeJobs.set(jobId, job);
    indexJob(jobId, sink.id);

    proc.stdout.on("data", (data: Buffer) => {
        job.stdoutBuf.push(data);
        scheduleFlush(jobId);
    });
    proc.stderr.on("data", (data: Buffer) => {
        job.stderrBuf.push(data);
        scheduleFlush(jobId);
    });
    // Writing to stdin after the child exits emits EPIPE — swallow it.
    proc.stdin.on("error", () => {});

    proc.on("error", (err: Error) => {
        // Async spawn failure (e.g. ENOENT).
        sink.send(RunnerChannel.error, { jobId, message: err.message });
        cleanup(jobId);
    });

    proc.on("close", (code, signal) => {
        flush(jobId); // emit any buffered output before the exit event
        sink.send(RunnerChannel.exit, { jobId, code, signal });
        cleanup(jobId);
    });
}

const NODE_SCRIPT_HOST = "node-script-host.mjs";

/**
 * Run a board's Node script (`persephone.executeNode`) in an Electron utility process: the
 * packaged app locks the RunAsNode fuse, so the app binary can no longer be spawned as Node
 *. Same sink protocol as startJobTo; signal is always null.
 */
export function startNodeJobTo(sink: JobSink, msg: RunnerStartMsg, boardRoot: string): void {
    const { jobId, command: script, opts } = msg;
    const baseEnvironment = { ...process.env, ...(opts?.env ?? {}), NODE_NO_WARNINGS: "1" };
    let child: UtilityProcess;
    try {
        child = utilityProcess.fork(getNodeHostEntryPath(NODE_SCRIPT_HOST, "node-script-host"), [NODE_SCRIPT_MARKER, script, ...(msg.args ?? [])], {
            cwd: opts?.cwd,
            env: boardProcessEnvironment(baseEnvironment, boardRoot),
            stdio: "pipe",
            serviceName: `Persephone board script: ${path.basename(script)}`,
        });
    } catch (err) {
        sink.send(RunnerChannel.error, { jobId, message: errMessage(err) });
        return;
    }
    let exited = false;
    child.once("exit", () => { exited = true; });
    // Messages posted before the host starts may be lost, so stdin waits for "spawn".
    let spawned = false;
    const pending: NodeScriptHostMessage[] = [];
    const post = (message: NodeScriptHostMessage): void => {
        if (spawned) child.postMessage(message);
        else pending.push(message);
    };
    child.once("spawn", () => {
        spawned = true;
        for (const message of pending.splice(0)) child.postMessage(message);
    });
    const jobProcess: JobProcess = {
        get pid() { return child.pid; },
        writeStdin: (data) => post({ kind: NODE_SCRIPT_STDIN_KIND, data }),
        endStdin: () => post({ kind: NODE_SCRIPT_END_STDIN_KIND }),
        kill: () => { if (!exited) killWhenSpawned(child); },
    };
    const job: Job = {
        proc: jobProcess,
        sink,
        command: script,
        name: opts?.name,
        stdoutBuf: [],
        stderrBuf: [],
        flushTimer: null,
    };
    activeJobs.set(jobId, job);
    indexJob(jobId, sink.id);

    child.stdout?.on("data", (data: Buffer) => {
        job.stdoutBuf.push(data);
        scheduleFlush(jobId);
    });
    child.stderr?.on("data", (data: Buffer) => {
        job.stderrBuf.push(data);
        scheduleFlush(jobId);
    });
    child.on("exit", (code) => {
        // A utility process's stdout never emits "end"; all output arrives before "exit".
        setImmediate(() => {
            flush(jobId);
            sink.send(RunnerChannel.exit, { jobId, code, signal: null });
            cleanup(jobId);
        });
    });
}

/** Write to a job's stdin (no-op if the job/child is gone). */
export function writeJobStdin(jobId: string, data: string | Uint8Array): void {
    const job = activeJobs.get(jobId);
    if (!job) return;
    try {
        job.proc.writeStdin(data);
    } catch {
        // child stdin already closed — ignore
    }
}

/** Close a job's stdin. */
export function endJobStdin(jobId: string): void {
    const job = activeJobs.get(jobId);
    if (!job) return;
    try {
        job.proc.endStdin();
    } catch {
        // already closed — ignore
    }
}

/** A live job's identity, as returned by {@link getJobsBySinkIds}. */
export interface JobInfo {
    jobId: string;
    command: string;
    name?: string;
}

/** List the live jobs owned by any of `sinkIds` (a board owner's current + kept
 *  sinks). Read-only — used by the board bridge's `getJobs` RPC. */
export function getJobsBySinkIds(sinkIds: Iterable<string>): JobInfo[] {
    const result: JobInfo[] = [];
    for (const sinkId of sinkIds) {
        const set = jobsBySink.get(sinkId);
        if (!set) continue;
        for (const jobId of set) {
            const job = activeJobs.get(jobId);
            if (job) result.push({ jobId, command: job.command, name: job.name });
        }
    }
    return result;
}

/** Tree-kill a job's child. The normal close→exit→cleanup path then runs. */
export function killJob(jobId: string, signal?: string): void {
    const job = activeJobs.get(jobId);
    if (!job) return;
    treeKill(job.proc, signal);
    // Do not cleanup here — taskkill/group-kill closes the child's stdio,
    // so proc.on("close") fires and runs the normal exit + cleanup path.
}

/** The longest wait for stopped tools to end: one may ignore the signal or keep a pipe open. */
const STOP_WAIT_MS = 5_000;

/** Stop the tools of the matching toolsets, telling their callers why. Resolves when they are gone. */
export async function stopToolsetJobs(matches: (root: string) => boolean, message: (root: string) => string): Promise<void> {
    const ended: Promise<void>[] = [];
    for (const [jobId, job] of activeJobs) {
        const root = job.toolsetRoot;
        if (root === undefined || !matches(root)) continue;
        ended.push(new Promise<void>((resolve) => { (job.closed ??= []).push(resolve); }));
        if (job.stopped) continue;
        job.stopped = true;
        flush(jobId);
        job.sink.send(RunnerChannel.error, { jobId, message: message(root), code: TOOLSET_NOT_REGISTERED });
        killJob(jobId);
    }
    if (!ended.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        Promise.all(ended),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, STOP_WAIT_MS); }),
    ]);
    clearTimeout(timer);
}

/**
 * Start a renderer-owned command job while preserving its sender for stream replies.
 * Boards do NOT use these channels — they route runner messages over their port
 * via `startJobTo`/`writeJobStdin`/… (see `board-bridge.ts`).
 */
export function start(event: IpcMainEvent, msg: RunnerStartMsg): void {
    wireSenderReaping(event.sender);
    startJobTo(webContentsSink(event.sender), msg);
}

export function writeStdin(msg: RunnerStdinMsg): void {
    writeJobStdin(msg.jobId, msg.data);
}

export function endStdin(msg: RunnerJobMsg): void {
    endJobStdin(msg.jobId);
}

export function kill(msg: RunnerKillMsg): void {
    killJob(msg.jobId, msg.signal);
}

/** Kill every in-flight child. Run by the quit disposers (main-services.ts). */
export function killAllCommands(): void {
    for (const job of activeJobs.values()) {
        if (job.flushTimer) clearTimeout(job.flushTimer);
        treeKill(job.proc);
    }
    activeJobs.clear();
    jobsBySink.clear();
    senderReapers.clear();
}
