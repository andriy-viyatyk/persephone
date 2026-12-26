import type { ProcessTreeBackend } from "./process-tree";

export function createLinuxProcessTree(): ProcessTreeBackend {
    return {
        // The child leads its own process group, so one signal reaches every descendant.
        spawnOptions: () => ({ detached: true }),
        killTree(child, signal = "SIGKILL") {
            try {
                if (child.pid === undefined) child.kill(signal);
                else process.kill(-child.pid, signal);
            } catch {
                try { child.kill(signal); } catch { /* already dead */ }
            }
        },
    };
}
