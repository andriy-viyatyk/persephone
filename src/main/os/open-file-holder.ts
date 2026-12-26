import { selectPlatformBackend } from "../../shared/platform-backend";
import { createLinuxOpenFiles } from "./open-file-holder-linux";
import { createWindowsOpenFiles } from "./open-file-holder-windows";

export type OpenFileRemoval = "removed" | "open" | "absent";

export interface OpenFilesBackend {
    /** Remove `file` unless a process has it open. */
    removeIfNotOpen(file: string): Promise<OpenFileRemoval>;
}

export const openFiles = selectPlatformBackend<OpenFilesBackend>("process.openFiles", {
    win32: createWindowsOpenFiles,
    linux: createLinuxOpenFiles,
});
