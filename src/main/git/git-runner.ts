import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { SimpleGit } from "simple-git";
import { redactConnectionValues } from "./connection-environment";
import { catalogGit, workingCopyGit } from "./git-binary";
import { errMessage } from "../../shared/utils";

export interface GitTarget {
    /** `--git-dir`; also the process cwd. */
    repo: string;
    /** `--work-tree`; omit for a bare repository. */
    root?: string;
    /** `GIT_INDEX_FILE`; omit when the command needs no index. */
    index?: string;
}

export interface GitRunOptions {
    noLazyFetch: boolean;
    input?: string | Buffer;
    deadlineMs?: number;
    /** Output cap in bytes; defaults to `MAX_GIT_OUTPUT_BYTES`. */
    maxOutputBytes?: number;
}

const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_OUTPUT_BYTES = 256 * 1024;
export const GIT_FETCH_DEADLINE_MS = 120_000;
export const GIT_PUSH_DEADLINE_MS = 300_000;
export const GIT_NETWORK_DEADLINE_MS = 30 * 60_000;

/** Deadline, abort, output cap (only a finite one) and error wrapping around one Git call. */
async function execute<T>(
    open: (abort: AbortSignal) => Promise<SimpleGit>,
    limits: Pick<GitRunOptions, "deadlineMs" | "maxOutputBytes">,
    binary: boolean,
    invoke: (git: SimpleGit) => Promise<T>,
): Promise<T> {
    const limit = limits.maxOutputBytes ?? MAX_GIT_OUTPUT_BYTES;
    const controller = new AbortController();
    const deadline = limits.deadlineMs === undefined ? undefined : setTimeout(() => controller.abort(), limits.deadlineMs);
    let outputBytes = 0;
    let exceeded = false;
    let outputTail = "";
    try {
        const git = await open(controller.signal);
        if (limit !== Number.POSITIVE_INFINITY) git.outputHandler((_command, stdout, stderr) => {
            // Not setEncoding: simple-git reads these streams as bytes.
            const stdoutDecoder = new StringDecoder("utf8");
            const stderrDecoder = new StringDecoder("utf8");
            const count = (chunk: Buffer | string, keepTail: boolean, decoder: StringDecoder): void => {
                outputBytes += Buffer.byteLength(chunk);
                // A binary stdout is not text, so it never enters the error tail; stderr always does.
                if (keepTail) outputTail = `${outputTail}${typeof chunk === "string" ? chunk : decoder.write(chunk)}`.slice(-MAX_ERROR_OUTPUT_BYTES);
                if (outputBytes > limit && !exceeded) {
                    exceeded = true;
                    controller.abort();
                }
            };
            stdout.on("data", (chunk: Buffer | string) => count(chunk, !binary, stdoutDecoder));
            stderr.on("data", (chunk: Buffer | string) => count(chunk, true, stderrDecoder));
        });
        return await invoke(git);
    } catch (error) {
        if (exceeded) throw new Error(`Git output exceeded the ${limit} byte limit.`, { cause: error });
        const failure = new Error(errMessage(error), { cause: error }) as Error & { gitOutput: string };
        failure.gitOutput = outputTail;
        throw failure;
    } finally {
        if (deadline !== undefined) clearTimeout(deadline);
    }
}

/** A catalog instance for `execute`. */
function catalog(cwd: string, indexFile: string | undefined, options: GitRunOptions): (abort: AbortSignal) => Promise<SimpleGit> {
    return (abort) => catalogGit(cwd, {
        ...(indexFile === undefined ? {} : { indexFile }),
        noLazyFetch: options.noLazyFetch,
        abort,
        ...(options.input === undefined ? {} : { input: () => options.input }),
    });
}

/** Bounded Git against a repository; the mapped (work tree + index) and bare (repo only) cases are one function. */
export function runGit(target: GitTarget, args: string[], options: GitRunOptions): Promise<string> {
    const globals = [`--git-dir=${target.repo}`, ...(target.root === undefined ? [] : [`--work-tree=${target.root}`])];
    return execute(catalog(target.repo, target.index, options), options, false, (git) => git.raw([...globals, ...args]));
}

/** Bounded Git with no --git-dir: `clone` from the parent folder, `config --global`, `init --bare`. `directory` is the cwd and must exist. */
export function runGitInDirectory(directory: string, args: string[], options: GitRunOptions): Promise<string> {
    return execute(catalog(directory, undefined, options), options, false, (git) => git.raw(args));
}

/**
 * `git cat-file <catFileArgs>` returning raw bytes (for `--batch`). `repoDirectory` is a bare repository and the
 * cwd: simple-git prepends `cat-file`, so `--git-dir` cannot go first and Git discovers the repository instead.
 * The bytes are never decoded here, so callers can detect non-UTF-8 content.
 */
export function runGitCatFileBinary(repoDirectory: string, catFileArgs: string[], options: GitRunOptions): Promise<Buffer> {
    return execute(catalog(repoDirectory, undefined, options), options, true, async (git) => Buffer.from(await git.binaryCatFile(catFileArgs) as Buffer));
}

export function gitErrorOutput(error: unknown): string {
    if (typeof error === "object" && error !== null && "gitOutput" in error && typeof error.gitOutput === "string") {
        return error.gitOutput;
    }
    return errMessage(error);
}

/** A failed working-copy command. The message is never empty. */
export class GitFailure extends Error {
    constructor(message: string, readonly exitCode: number | undefined) {
        super(message);
    }
}

export interface WorkingCopyOptions {
    /** false: a read (GIT_OPTIONAL_LOCKS=0). true: may change the repository (no editor). */
    mutating: boolean;
    /** fetch, pull, push only: bounded by a deadline. */
    network?: boolean;
}

const MAX_FAILURE_TEXT = 64 * 1024;
/** The user's display settings that would change what the parsers read. */
const FIXED_OUTPUT = ["-c", "log.showSignature=false", "-c", "log.showRoot=true", "-c", "i18n.logOutputEncoding=UTF-8"];

/** stderr then stdout, with the progress text before each `\r` dropped. */
function outputText(...streams: Buffer[][]): string {
    return streams
        .map((chunks) => Buffer.concat(chunks).toString("utf8"))
        .join("\n")
        .split("\n")
        .map((line) => {
            const complete = line.replace(/\r$/, "");
            return complete.slice(complete.lastIndexOf("\r") + 1);
        })
        .join("\n")
        .trim()
        .slice(-MAX_FAILURE_TEXT);
}

/** The Git command in `args`, after the global options. */
function commandName(args: string[]): string {
    let index = 0;
    while (args[index]?.startsWith("-")) index += args[index] === "-c" ? 2 : 1;
    return args[index] ?? "";
}

/**
 * Run Git in a working copy. Success is exit code 0 and nothing else; anything else throws `GitFailure`.
 * There is no output cap: a long history or a large blob must not start to fail.
 */
export async function runWorkingCopy(dir: string, args: string[], options: WorkingCopyOptions): Promise<string> {
    let result: { exitCode: number | null; stdOut: Buffer[]; stdErr: Buffer[] } | undefined;
    let signal: AbortSignal | undefined;
    try {
        return await execute(async (abort) => {
            signal = abort;
            const git = await workingCopyGit(dir, {
                abort,
                completion: { onClose: true, onExit: 2000 },
                // simple-git alone ignores a failure without stderr. The facts are kept here because it
                // wraps a thrown error and drops its fields.
                errors: (error, taskResult) => {
                    result = taskResult;
                    return taskResult.exitCode === 0 ? error : Buffer.from("git failed");
                },
            });
            if (options.mutating) {
                git.env("GIT_EDITOR", ":");
                git.env("GIT_SEQUENCE_EDITOR", ":");
            } else {
                git.env("GIT_OPTIONAL_LOCKS", "0");
            }
            return git;
        }, {
            maxOutputBytes: Number.POSITIVE_INFINITY,
            ...(options.network ? { deadlineMs: GIT_NETWORK_DEADLINE_MS } : {}),
        }, false, (git) => git.raw([...FIXED_OUTPUT, ...args]));
    } catch (error) {
        const command = `git ${commandName(args)}`;
        if (signal?.aborted) {
            throw new GitFailure(`${command} did not finish within ${GIT_NETWORK_DEADLINE_MS / 60_000} minutes and was stopped. `
                + "A file .git/index.lock may be left behind.", undefined);
        }
        const exitCode = typeof result?.exitCode === "number" ? result.exitCode : undefined;
        const silent = exitCode === undefined ? `${command} failed.` : `${command} failed with exit code ${exitCode}.`;
        const output = result ? outputText(result.stdErr, result.stdOut) : "";
        throw new GitFailure(redactConnectionValues(output || (result ? silent : errMessage(error))), exitCode);
    }
}

/** For a command whose exit code `code` is a normal "no": undefined then, the output otherwise. */
export async function acceptExit(code: number, run: Promise<string>): Promise<string | undefined> {
    try {
        return await run;
    } catch (error) {
        if (error instanceof GitFailure && error.exitCode === code) return undefined;
        throw error;
    }
}

/** `--literal-pathspecs <command> -- <paths>`. Throws for a list or a name that could mean something else. */
export function withPaths(command: string[], paths: string[]): string[] {
    // `clean --` alone deletes every untracked file and `reset --` alone unstages everything.
    if (!paths.length) throw new Error("No repository paths were given.");
    for (const name of paths) {
        const escapes = name.split(/[\\/]/).some((segment) => segment === "." || segment === "..");
        if (!name || escapes || path.isAbsolute(name) || name.includes("\0")) {
            throw new Error(`Invalid repository path: "${name}"`);
        }
    }
    return ["--literal-pathspecs", ...command, "--", ...paths];
}
