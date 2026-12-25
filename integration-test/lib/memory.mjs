import { execFile as execFileCallback } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import { isLinux, isWindows } from "../../src/shared/platform.ts";

const execFile = promisify(execFileCallback);

/** For one worker: its test app and product runner with their processes. Private memory, measured 2026-12-25 in a run
 *  with two workers: 1100 MB in the middle, 1925 MB at the highest (an idle app alone is about 900 MB). */
export const TEST_APP_MEMORY_BYTES = 2000 * 1024 ** 2;
/** Left free for the user's own programs. */
export const MEMORY_RESERVE_BYTES = 2500 * 1024 ** 2;

/** Free physical memory and, on Windows, the free commit limit. */
export async function readFreeMemory() {
    try {
        if (isWindows) {
            const { stdout } = await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
                "$os = Get-CimInstance Win32_OperatingSystem; \"$($os.FreePhysicalMemory) $($os.FreeVirtualMemory)\""],
            { encoding: "utf8", windowsHide: true, timeout: 15000 });
            const [physical, commit] = stdout.trim().split(/\s+/).map((value) => Number(value) * 1024);
            if (physical > 0 && commit > 0) return { physical, commit };
        } else if (isLinux) {
            const match = (await readFile("/proc/meminfo", "utf8")).match(/^MemAvailable:\s+(\d+) kB/m);
            if (match) return { physical: Number(match[1]) * 1024, commit: undefined };
        }
    } catch {
        // The fallback below is used.
    }
    return { physical: os.freemem(), commit: undefined };
}

const availableOf = ({ physical, commit }) => Math.min(physical, commit ?? physical);

export function workersThatFit(free, requested) {
    return Math.max(1, Math.min(requested, Math.floor((availableOf(free) - MEMORY_RESERVE_BYTES) / TEST_APP_MEMORY_BYTES)));
}

export function hasMemoryForApp(free) {
    return availableOf(free) >= TEST_APP_MEMORY_BYTES + MEMORY_RESERVE_BYTES;
}

const gigabytes = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function describeFreeMemory({ physical, commit }) {
    return `free memory ${gigabytes(physical)}${commit === undefined ? "" : `, free commit ${gigabytes(commit)}`}`;
}
