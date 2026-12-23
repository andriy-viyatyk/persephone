import type { ClipboardFileList } from "../../ipc/clipboard-ipc";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { createLinuxClipboardFilesBackend } from "./clip-service-linux";
import { createWindowsClipboardFilesBackend } from "./clip-service-windows";

/** The OS file clipboard (CF_HDROP on Windows, `text/uri-list` plus the GNOME cut convention on Linux). */
export interface ClipboardFilesBackend {
    readFiles(): Promise<ClipboardFileList>;
    writeFiles(paths: string[], cut: boolean): Promise<boolean>;
}

const backend = selectPlatformBackend<ClipboardFilesBackend>("clipboard.files", {
    win32: createWindowsClipboardFilesBackend,
    linux: createLinuxClipboardFilesBackend,
});

/** Read file clipboard data. On an unsupported platform this rejects with `unsupported-platform`;
 *  callers that need a quiet answer ask the `clipboard.files` feature first. */
export async function readClipboardFiles(): Promise<ClipboardFileList> {
    return backend.readFiles();
}

/** Write file clipboard data; same unsupported behaviour as `readClipboardFiles`. */
export async function writeClipboardFiles(paths: string[], cut: boolean): Promise<boolean> {
    return backend.writeFiles(paths, cut);
}
