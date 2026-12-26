import { runNativeHelper } from "../processes/native-helper";
import type { ClipboardFileList } from "../../ipc/clipboard-ipc";
import type { ClipboardFilesBackend } from "./clip-service";

const EMPTY: ClipboardFileList = { paths: [], dropEffect: "none" };

/** Longest wait for another program: the clipboard's owner can hold it open or render late. */
const CLIPBOARD_LIMIT_MS = 5000;

/** Read Windows file clipboard data through the native helper. */
async function readWindowsClipboardFiles(): Promise<ClipboardFileList> {
    const result = await runNativeHelper(["clipboard-read"], { timeoutMs: CLIPBOARD_LIMIT_MS });
    if (result.kind !== "exited" || result.code !== 0 || result.stdout.length === 0) return EMPTY;
    try {
        const parsed = JSON.parse(result.stdout.toString("utf8"));
        if (Array.isArray(parsed?.paths)) {
            return {
                paths: parsed.paths.filter((p: unknown) => typeof p === "string"),
                dropEffect: parsed.dropEffect === "cut" ? "cut"
                    : parsed.paths.length ? "copy" : "none",
            };
        }
    } catch (err) {
        console.error("clip-tool: bad clipboard-read output:", err);
    }
    return EMPTY;
}

/** Write Windows CF_HDROP data through the native helper. */
async function writeWindowsClipboardFiles(paths: string[], cut: boolean): Promise<boolean> {
    const result = await runNativeHelper(cut ? ["clipboard-write", "--cut"] : ["clipboard-write"], {
        stdin: paths.length ? paths.join("\r\n") + "\r\n" : "",
        timeoutMs: CLIPBOARD_LIMIT_MS,
    });
    return result.kind === "exited" && result.code === 0 && !result.stdinError;
}

export function createWindowsClipboardFilesBackend(): ClipboardFilesBackend {
    return { readFiles: readWindowsClipboardFiles, writeFiles: writeWindowsClipboardFiles };
}
