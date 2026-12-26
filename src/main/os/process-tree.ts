import type { SpawnOptions } from "node:child_process";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { createLinuxProcessTree } from "./process-tree-linux";
import { createWindowsProcessTree } from "./process-tree-windows";

export interface KillableProcess {
    readonly pid?: number | undefined;
    kill(signal?: NodeJS.Signals): unknown;
}

/** The whole process tree of a child that this app started. */
export interface ProcessTreeBackend {
    /** What `spawn` needs so that `killTree` can reach every descendant. */
    spawnOptions(): Pick<SpawnOptions, "detached">;
    /** `signal` has a meaning on Linux only; Windows always ends the tree at once. */
    killTree(child: KillableProcess, signal?: NodeJS.Signals): void;
}

export const processTree = selectPlatformBackend<ProcessTreeBackend>("process.tree", {
    win32: createWindowsProcessTree,
    linux: createLinuxProcessTree,
});
