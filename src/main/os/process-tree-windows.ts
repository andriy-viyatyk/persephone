import { spawn } from "node:child_process";
import { windowsSystemExecutable } from "../../shared/windows-executable-lookup";
import type { KillableProcess, ProcessTreeBackend } from "./process-tree";

function killOne(child: KillableProcess): void {
    try { child.kill(); } catch { /* already dead */ }
}

export function createWindowsProcessTree(): ProcessTreeBackend {
    return {
        spawnOptions: () => ({}),
        // `child.kill()` ends only the direct child (`cmd.exe`, `cmd/git.exe`); the programs under it keep running
        // and keep the stdio pipes open. So taskkill runs first, while the tree can still be walked from the parent.
        killTree(child) {
            if (child.pid === undefined) { killOne(child); return; }
            try {
                spawn(windowsSystemExecutable("taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true })
                    .on("error", () => killOne(child));
            } catch {
                killOne(child);
            }
        },
    };
}
