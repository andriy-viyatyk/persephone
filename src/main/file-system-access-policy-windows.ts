import { app } from "electron";
import path from "node:path";
import type { FileAccessRoots, SensitiveFolders } from "./file-system-access-policy";

const DRIVE_PATH = /^[a-z]:[\\/]/i;

function definedPaths(values: Array<string | undefined>): string[] {
    return values.filter((value): value is string => !!value && path.win32.isAbsolute(value));
}

function sensitiveFolders(): SensitiveFolders {
    const home = app.getPath("home");
    return {
        blockAll: definedPaths([
            app.getPath("appData"),
            app.getPath("userData"),
            process.env.LOCALAPPDATA,
            path.win32.join(home, "AppData"),
            path.dirname(app.getPath("exe")),
            process.env.SystemRoot,
            process.env.windir,
            process.env.ProgramFiles,
            process.env["ProgramFiles(x86)"],
            process.env.ProgramW6432,
            process.env.ProgramData,
            path.win32.join(home, ".ssh"),
        ]),
        blockSelf: definedPaths([home]),
    };
}

export const windowsFileAccessRoots: FileAccessRoots = {
    /** Local drive paths only: refuses UNC, `\\?\`, relative and `C:name` paths before any filesystem call. */
    precheck: (filePath) => DRIVE_PATH.test(filePath),
    sensitiveFolders,
};
