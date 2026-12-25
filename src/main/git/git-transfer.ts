import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { codedError } from "../../shared/coded-error";
import { GIT_CANCELLED, GIT_STALLED, GIT_TIMED_OUT } from "../../shared/git-transfer-error";
import { processTree } from "../os/process-tree";
import { catalogGitLaunch } from "./git-binary";
import { outputText } from "./git-output";

export interface GitTransferOptions {
    noLazyFetch: boolean;
    indexFile?: string;
    input?: string | Buffer;
    signal?: AbortSignal;
    deadlineMs?: number;
    silenceMs?: number;
    /** A Git folder: its growing `objects/pack/tmp_*` files count as progress while Git prints nothing. */
    watchDirectory?: string;
    maxOutputBytes: number;
}

const SILENCE_CHECK_MS = 5000;
/** After a kill, the streams are dropped when `close` still has not come. */
const CLOSE_AFTER_KILL_MS = 10_000;
const MAX_ERROR_OUTPUT_CHARS = 256 * 1024;

/** Arguments that would let a command start another program; simple-git refuses them on the other commands. */
function assertNoProgramArguments(args: string[]): void {
    for (let index = 0; index < args.length; index += 1) {
        const value = args[index];
        if (/^--(upload-pack|receive-pack|exec)(=|$)/i.test(value)
            || (value === "-c" && /^protocol\./i.test(args[index + 1] ?? "")) || /^-cprotocol\./i.test(value)) {
            throw new Error(`Unsafe Git argument: ${value}`);
        }
    }
}

async function temporaryPackSize(gitDirectory: string): Promise<number> {
    const folder = path.join(gitDirectory, "objects", "pack");
    const names = await fs.readdir(folder).catch((): string[] => []);
    let size = 0;
    for (const name of names) {
        if (!name.startsWith("tmp_")) continue;
        size += (await fs.stat(path.join(folder, name)).catch((): undefined => undefined))?.size ?? 0;
    }
    return size;
}

/**
 * One Git command that a limit or a signal can end. It runs without simple-git, whose abort kills only the
 * launcher process on Windows; here the whole tree is killed and the call ends after `close`.
 * `args` holds everything after the catalog configuration.
 */
export async function runGitTransfer(cwd: string, args: string[], options: GitTransferOptions): Promise<string> {
    assertNoProgramArguments(args);
    const launch = await catalogGitLaunch(options);
    const { signal } = options;
    signal?.throwIfAborted();
    return new Promise<string>((resolve, reject) => {
        const child = spawn(launch.executable, [...launch.config, ...args], {
            cwd, env: launch.environment, windowsHide: true, ...processTree.spawnOptions(),
        });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let outputBytes = 0;
        let failure: Error | undefined;
        let lastProgress = Date.now();
        let packSize = 0;
        let closeGuard: NodeJS.Timeout | undefined;
        let settled = false;

        const stop = (reason: Error): void => {
            if (failure || settled) return;
            failure = reason;
            processTree.killTree(child);
            closeGuard = setTimeout(() => {
                child.stdout.destroy();
                child.stderr.destroy();
                finish(null);
            }, CLOSE_AFTER_KILL_MS);
        };
        const onData = (chunks: Buffer[]) => (chunk: Buffer): void => {
            lastProgress = Date.now();
            chunks.push(chunk);
            outputBytes += chunk.length;
            if (outputBytes > options.maxOutputBytes) stop(new Error(`Git output exceeded the ${options.maxOutputBytes} byte limit.`));
        };
        const onAbort = (): void => stop(codedError(GIT_CANCELLED, "The operation was cancelled."));

        const deadline = options.deadlineMs === undefined ? undefined
            : setTimeout(() => stop(codedError(GIT_TIMED_OUT, "Git did not finish within its time limit.")), options.deadlineMs);
        const { silenceMs, watchDirectory } = options;
        let checking = false;
        const silence = silenceMs === undefined ? undefined : setInterval(async () => {
            if (checking) return;
            checking = true;
            const size = watchDirectory ? await temporaryPackSize(watchDirectory) : 0;
            checking = false;
            if (size !== packSize) { packSize = size; lastProgress = Date.now(); }
            else if (Date.now() - lastProgress >= silenceMs) {
                stop(codedError(GIT_STALLED, "The download stopped: the server sent nothing for a long time."));
            }
        }, Math.min(SILENCE_CHECK_MS, silenceMs));

        function finish(exitCode: number | null): void {
            if (settled) return;
            settled = true;
            clearTimeout(deadline);
            clearInterval(silence);
            clearTimeout(closeGuard);
            signal?.removeEventListener("abort", onAbort);
            const output = () => outputText(MAX_ERROR_OUTPUT_CHARS, stderr, stdout);
            if (failure) reject(Object.assign(failure, { gitOutput: output() }));
            else if (exitCode === 0) resolve(Buffer.concat(stdout).toString("utf8"));
            else {
                const text = output();
                reject(Object.assign(new Error(text || `Git failed with exit code ${exitCode}.`), { gitOutput: text }));
            }
        }

        signal?.addEventListener("abort", onAbort);
        child.stdout.on("data", onData(stdout));
        child.stderr.on("data", onData(stderr));
        child.stdin.on("error", () => { /* Git ended before it read its input; the exit code tells why. */ });
        child.stdin.end(options.input);
        child.once("error", (error) => { failure ??= error; finish(null); });
        child.once("close", finish);
    });
}
