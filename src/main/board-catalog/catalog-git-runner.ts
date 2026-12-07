import { catalogGit } from "../git-binary";
import { errMessage } from "../../shared/utils";

export interface CatalogGitTarget {
    repo: string;
    root: string;
    index: string;
}

export interface CatalogGitRunOptions {
    noLazyFetch: boolean;
    input?: string | Buffer;
    deadlineMs?: number;
}

const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_OUTPUT_BYTES = 256 * 1024;
export const CATALOG_FETCH_DEADLINE_MS = 120_000;
export const CATALOG_PUSH_DEADLINE_MS = 300_000;

/** Run bounded Git plumbing against a catalog repository and a mapped board root. */
export async function runCatalogGit(target: CatalogGitTarget, args: string[], options: CatalogGitRunOptions): Promise<string> {
    const controller = new AbortController();
    const deadline = options.deadlineMs === undefined ? undefined : setTimeout(() => controller.abort(), options.deadlineMs);
    let outputBytes = 0;
    let exceeded = false;
    let outputTail = "";
    try {
        const git = await catalogGit(target.repo, {
            indexFile: target.index,
            noLazyFetch: options.noLazyFetch,
            abort: controller.signal,
            ...(options.input === undefined ? {} : { input: () => options.input }),
        });
        git.outputHandler((_command, stdout, stderr) => {
            const count = (chunk: Buffer | string): void => {
                outputBytes += Buffer.byteLength(chunk);
                outputTail = `${outputTail}${chunk.toString()}`.slice(-MAX_ERROR_OUTPUT_BYTES);
                if (outputBytes > MAX_GIT_OUTPUT_BYTES && !exceeded) {
                    exceeded = true;
                    controller.abort();
                }
            };
            stdout.on("data", count);
            stderr.on("data", count);
        });
        return await git.raw([`--git-dir=${target.repo}`, `--work-tree=${target.root}`, ...args]);
    } catch (error) {
        if (exceeded) throw new Error(`Git output exceeded the ${MAX_GIT_OUTPUT_BYTES} byte limit.`, { cause: error });
        const failure = new Error(errMessage(error), { cause: error }) as Error & { gitOutput: string };
        failure.gitOutput = outputTail;
        throw failure;
    } finally {
        if (deadline !== undefined) clearTimeout(deadline);
    }
}

export function catalogGitErrorOutput(error: unknown): string {
    if (typeof error === "object" && error !== null && "gitOutput" in error && typeof error.gitOutput === "string") {
        return error.gitOutput;
    }
    return errMessage(error);
}

