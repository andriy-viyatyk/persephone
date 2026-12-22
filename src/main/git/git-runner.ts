import { StringDecoder } from "node:string_decoder";
import type { SimpleGit } from "simple-git";
import { catalogGit } from "../git-binary";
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

async function execute<T>(
    cwd: string,
    indexFile: string | undefined,
    options: GitRunOptions,
    binary: boolean,
    invoke: (git: SimpleGit) => Promise<T>,
): Promise<T> {
    const limit = options.maxOutputBytes ?? MAX_GIT_OUTPUT_BYTES;
    const controller = new AbortController();
    const deadline = options.deadlineMs === undefined ? undefined : setTimeout(() => controller.abort(), options.deadlineMs);
    let outputBytes = 0;
    let exceeded = false;
    let outputTail = "";
    try {
        const git = await catalogGit(cwd, {
            ...(indexFile === undefined ? {} : { indexFile }),
            noLazyFetch: options.noLazyFetch,
            abort: controller.signal,
            ...(options.input === undefined ? {} : { input: () => options.input }),
        });
        git.outputHandler((_command, stdout, stderr) => {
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

/** Bounded Git against a repository; the mapped (work tree + index) and bare (repo only) cases are one function. */
export function runGit(target: GitTarget, args: string[], options: GitRunOptions): Promise<string> {
    const globals = [`--git-dir=${target.repo}`, ...(target.root === undefined ? [] : [`--work-tree=${target.root}`])];
    return execute(target.repo, target.index, options, false, (git) => git.raw([...globals, ...args]));
}

/** Bounded Git with no --git-dir: `clone` from the parent folder, `config --global`, `init --bare`. `directory` is the cwd and must exist. */
export function runGitInDirectory(directory: string, args: string[], options: GitRunOptions): Promise<string> {
    return execute(directory, undefined, options, false, (git) => git.raw(args));
}

/**
 * `git cat-file <catFileArgs>` returning raw bytes (for `--batch`). `repoDirectory` is a bare repository and the
 * cwd: simple-git prepends `cat-file`, so `--git-dir` cannot go first and Git discovers the repository instead.
 * The bytes are never decoded here, so callers can detect non-UTF-8 content.
 */
export function runGitCatFileBinary(repoDirectory: string, catFileArgs: string[], options: GitRunOptions): Promise<Buffer> {
    return execute(repoDirectory, undefined, options, true, async (git) => Buffer.from(await git.binaryCatFile(catFileArgs) as Buffer));
}

export function gitErrorOutput(error: unknown): string {
    if (typeof error === "object" && error !== null && "gitOutput" in error && typeof error.gitOutput === "string") {
        return error.gitOutput;
    }
    return errMessage(error);
}
