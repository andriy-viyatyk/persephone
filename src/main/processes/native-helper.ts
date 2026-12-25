// The one-shot calls of the native helper, persephone-snip: where it is, how long a call may take and how it ended.

import { spawn, type ChildProcess } from "child_process";
import { app } from "electron";
import path from "path";
import { processTree } from "../os/process-tree";
import { helperExecutableName } from "../../shared/platform";
import { errMessage } from "../../shared/utils";

/** An 8K monitor as raw RGB is about 100 MB; a PNG of it is smaller. */
const MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

/** Packaged: beside persephone.exe; dev: the local cargo release build. */
export function getNativeHelperPath(): string {
    if (app.isPackaged) {
        return path.join(path.dirname(process.execPath), helperExecutableName("persephone-snip"));
    }
    return path.join(__dirname, "../../snip-tool/target/release", helperExecutableName("persephone-snip"));
}

export interface NativeHelperOptions {
    stdin?: string;
    /** No limit when absent (the snip, which waits for the user). */
    timeoutMs?: number;
    /** Nothing about the call is logged and stderr is discarded (sign-in data). */
    quiet?: boolean;
    signal?: AbortSignal;
    /** The helper shows its own windows (the snip overlay). */
    showWindow?: boolean;
}

export type NativeHelperResult =
    | { kind: "exited"; code: number | null; stdout: Buffer; stdinError?: Error }
    | { kind: "not-started"; errorCode: string }
    | { kind: "timed-out" }
    /** The app quits or the caller's `signal` was aborted. */
    | { kind: "stopped" }
    | { kind: "output-limit" };

const liveCalls = new Set<() => void>();
let closed = false;

/** English detail for a result that is not a clean exit; `undefined` for exit 0 and for "stopped". */
export function nativeHelperProblem(result: NativeHelperResult): string | undefined {
    switch (result.kind) {
        case "not-started": return `persephone-snip could not be started (${result.errorCode})`;
        case "timed-out": return "persephone-snip did not answer in time";
        case "output-limit": return "persephone-snip returned too much data";
        case "stopped": return undefined;
        case "exited":
            if (result.code === 0) return undefined;
            return result.code === null
                ? "persephone-snip was ended"
                : `persephone-snip ended with exit code ${result.code}`;
    }
}

/** Only the error code: Node puts the arguments into `spawnargs` and into some messages. */
function notStarted(error: unknown): NativeHelperResult {
    return { kind: "not-started", errorCode: (error as NodeJS.ErrnoException).code ?? "UNKNOWN" };
}

/** Run the helper once. Never rejects. */
export function runNativeHelper(
    args: readonly string[],
    options: NativeHelperOptions = {},
): Promise<NativeHelperResult> {
    const { stdin, timeoutMs, quiet, signal, showWindow } = options;
    if (closed || signal?.aborted) return Promise.resolve({ kind: "stopped" });
    const command = args[0] ?? "snip";

    return new Promise((resolve) => {
        let child: ChildProcess | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stdinError: Error | undefined;
        let settled = false;

        const settle = (result: NativeHelperResult): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            liveCalls.delete(stop);
            const failed = result.kind === "not-started" || result.kind === "timed-out" || result.kind === "output-limit";
            if (!quiet && failed) console.warn(`[native-helper] ${command}: ${nativeHelperProblem(result)}`);
            resolve(result);
        };
        const end = (result: NativeHelperResult): void => {
            if (settled) return;
            if (child) processTree.killTree(child, "SIGKILL");
            settle(result);
        };
        const stop = (): void => end({ kind: "stopped" });

        try {
            child = spawn(getNativeHelperPath(), [...args], {
                ...processTree.spawnOptions(),
                windowsHide: !showWindow,
                stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", quiet ? "ignore" : "pipe"],
            });
        } catch (error: unknown) {
            settle(notStarted(error));
            return;
        }
        liveCalls.add(stop);
        signal?.addEventListener("abort", stop);
        if (timeoutMs !== undefined) timer = setTimeout(() => end({ kind: "timed-out" }), timeoutMs);

        const chunks: Buffer[] = [];
        let size = 0;
        child.stdout?.on("error", () => undefined);
        child.stdout?.on("data", (chunk: Buffer) => {
            if (settled) return;
            size += chunk.length;
            if (size > MAX_OUTPUT_BYTES) end({ kind: "output-limit" });
            else chunks.push(chunk);
        });
        child.stderr?.on("error", () => undefined);
        child.stderr?.on("data", (chunk: Buffer) => {
            console.error(`[native-helper] ${command}: ${chunk.toString("utf8").trim()}`);
        });
        child.on("error", (error) => {
            // With a process id it started; a later error (a failed kill) changes nothing.
            if (child?.pid === undefined) settle(notStarted(error));
        });
        child.on("close", (code) => settle({ kind: "exited", code, stdout: Buffer.concat(chunks), stdinError }));
        if (stdin !== undefined && child.stdin) {
            // EPIPE when the child ended early; `close` settles.
            child.stdin.on("error", (error) => {
                stdinError = error;
                if (!quiet) console.warn(`[native-helper] ${command}: ${errMessage(error)}`);
            });
            child.stdin.end(stdin, "utf8");
        }
    });
}

/** End every running call and refuse new ones: the app is exiting. */
export function stopNativeHelpers(): void {
    closed = true;
    for (const stop of [...liveCalls]) stop();
}
