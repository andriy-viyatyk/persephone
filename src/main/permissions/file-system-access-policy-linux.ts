import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { FileAccessRoots, SensitiveFolders } from "./file-system-access-policy";

let rootLibraryEntries: string[] | undefined;

function absoluteEnvironmentPath(value: string | undefined): string | undefined {
    return value && path.isAbsolute(value) ? value : undefined;
}

function rootLibraries(): string[] {
    if (!rootLibraryEntries) {
        const names = new Set(["lib", "lib32", "lib64", "libx32"]);
        try {
            for (const name of fs.readdirSync("/")) {
                if (name.startsWith("lib")) names.add(name);
            }
        } catch { /* Keep the fixed system library paths when root cannot be read. */ }
        rootLibraryEntries = [...names].map((name) => path.join("/", name));
    }
    return rootLibraryEntries;
}

function definedPaths(values: Array<string | undefined>): string[] {
    return values.filter((value): value is string => !!value && path.isAbsolute(value));
}

function sensitiveFolders(): SensitiveFolders {
    const home = app.getPath("home");
    const configHome = absoluteEnvironmentPath(process.env.XDG_CONFIG_HOME) ?? path.join(home, ".config");
    const dataHome = absoluteEnvironmentPath(process.env.XDG_DATA_HOME) ?? path.join(home, ".local", "share");
    const rootEntries = [
        "/etc", "/usr", "/bin", "/sbin", "/boot", "/dev", "/proc", "/sys", "/var", "/root", "/run", "/snap",
        ...rootLibraries(),
    ];

    return {
        blockAll: definedPaths([
            app.getPath("appData"),
            configHome,
            path.join(dataHome, "keyrings"),
            path.join(home, ".local", "share", "keyrings"),
            app.getPath("userData"),
            path.dirname(app.getPath("exe")),
            ...rootEntries,
            path.join(home, ".ssh"),
            path.join(home, ".gnupg"),
            path.join(home, ".mozilla"),
            path.join(home, ".pki"),
        ]),
        // The engine refuses the filesystem root itself.
        blockSelf: definedPaths([home]),
    };
}

export const linuxFileAccessRoots: FileAccessRoots = {
    precheck: (filePath) => path.isAbsolute(filePath),
    sensitiveFolders,
};
