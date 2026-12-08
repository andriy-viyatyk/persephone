import fs from "node:fs";
import type { IPty } from "./session-types";
import { isLinux, isWindows } from "../shared/platform";

function sessionMembers(sessionId: number): number[] {
    if (!isLinux) return [];
    const members: number[] = [];
    for (const entry of fs.readdirSync("/proc", { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
        try {
            const stat = fs.readFileSync(`/proc/${entry.name}/stat`, "utf8");
            const end = stat.lastIndexOf(")");
            const fields = stat.slice(end + 2).split(" ");
            if (Number(fields[3]) === sessionId) members.push(Number(entry.name));
        } catch { /* A process may exit while /proc is scanned. */ }
    }
    return members;
}

export async function killPty(pty: IPty): Promise<void> {
    if (isWindows) { pty.kill(); return; }
    const pid = pty.pid;
    try {
        for (const member of sessionMembers(pid)) { try { process.kill(member, "SIGHUP"); } catch { /* It exited. */ } }
        await new Promise((resolve) => setTimeout(resolve, 2000));
        for (const member of sessionMembers(pid)) { try { process.kill(member, "SIGKILL"); } catch { /* It exited. */ } }
    } finally { pty.kill(); }
}
