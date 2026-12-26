// Windows pre-checks for `file-trash.ts`. `shell.trashItem` deletes a file that is larger than the bin, or when the bin
// is switched off, and resolves; for a name ending in a dot it moves the neighbour without the dot. Such items must
// never reach it, and a check that cannot be made refuses.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { TrashRefusal } from "../../ipc/contracts/files";
import { windowsSystemExecutable } from "../../shared/windows-executable-lookup";

export interface TrashBackend {
    /** Why `input` must not be passed to the OS trash, or undefined. Throws when it cannot tell. */
    refusal(input: string): Promise<TrashRefusal | undefined>;
}

/** The exact Windows capacity limit is not measured, so a file close to it is refused. */
const CAPACITY_MARGIN = 0.95;
/** Capacity assumed when the volume key has no `MaxCapacity`. */
const DEFAULT_CAPACITY_SHARE = 0.05;
const VOLUME_FACTS_TTL_MS = 30_000;
const TOOL_TIMEOUT_MS = 5_000;

const EXPLORER_KEY = "Software\\Microsoft\\Windows\\CurrentVersion";

/** Facts of a drive root, shared by every item of a delete. */
interface VolumeFacts {
    refusal?: TrashRefusal;
    /** Bytes the bin holds; absent when `refusal` is set. */
    capacity?: number;
}

const volumeFacts = new Map<string, { at: number; facts: Promise<VolumeFacts> }>();

/** Stdout of a System32 tool, or undefined for exit code 1 (both tools' "no"). Anything else throws. */
function runTool(fileName: string, args: string[]): Promise<string | undefined> {
    return new Promise((resolve, reject) => {
        execFile(windowsSystemExecutable(fileName), args, { timeout: TOOL_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
            if (!error) resolve(String(stdout));
            else if ((error.code as unknown) === 1 && !error.killed) resolve(undefined);
            else reject(error);
        });
    });
}

function dwordValue(output: string | undefined, name: string): number | undefined {
    if (output === undefined) return undefined;
    const match = new RegExp(`^\\s*${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)\\s*$`, "im").exec(output);
    if (match) return Number.parseInt(match[1], 16);
    if (new RegExp(`^\\s*${name}\\s`, "im").test(output)) throw new Error(`Unreadable registry value ${name}.`);
    return undefined;
}

async function exists(target: string): Promise<boolean> {
    try {
        await fs.promises.lstat(target);
        return true;
    } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
    }
}

async function policyTurnsBinOff(): Promise<boolean> {
    const values = await Promise.all(["HKCU", "HKLM"].map(async hive => dwordValue(
        await runTool("reg.exe", ["query", `${hive}\\${EXPLORER_KEY}\\Policies\\Explorer`, "/v", "NoRecycleFiles"]),
        "NoRecycleFiles",
    )));
    return values.includes(1);
}

async function readVolumeFacts(root: string): Promise<VolumeFacts> {
    // Fails for a mapped network drive and for a `subst` drive.
    const mount = await runTool("mountvol.exe", [root, "/L"]);
    if (mount === undefined) return { refusal: "unsupported-drive" };
    const guid = /Volume(\{[0-9a-f-]+\})/i.exec(mount)?.[1];
    if (!guid) throw new Error("Unreadable volume name.");

    const key = await runTool("reg.exe", ["query", `HKCU\\${EXPLORER_KEY}\\Explorer\\BitBucket\\Volume\\${guid}`]);
    if (key === undefined && !await exists(path.win32.join(root, "$Recycle.Bin"))) return { refusal: "unsupported-drive" };
    if (dwordValue(key, "NukeOnDelete") === 1 || await policyTurnsBinOff()) return { refusal: "bin-disabled" };

    const maxMegabytes = dwordValue(key, "MaxCapacity");
    if (maxMegabytes !== undefined) return { capacity: maxMegabytes * 1024 * 1024 };
    const stats = await fs.promises.statfs(root);
    return { capacity: stats.blocks * stats.bsize * DEFAULT_CAPACITY_SHARE };
}

function volumeFactsOf(root: string): Promise<VolumeFacts> {
    const rootKey = root.toLowerCase();
    const cached = volumeFacts.get(rootKey);
    if (cached && Date.now() - cached.at < VOLUME_FACTS_TTL_MS) return cached.facts;
    const facts = readVolumeFacts(root);
    const entry = { at: Date.now(), facts };
    volumeFacts.set(rootKey, entry);
    facts.catch(() => { if (volumeFacts.get(rootKey) === entry) volumeFacts.delete(rootKey); });
    return facts;
}

/**
 * The path where the item really is when a folder above it is a link, else `input`. The item itself is not
 * resolved: a link is judged where the link is. `undefined` when there is no such folder.
 */
async function realItemPath(input: string): Promise<string | undefined> {
    const resolved = path.win32.resolve(input);
    let parent: string;
    try {
        parent = await fs.promises.realpath(path.win32.dirname(resolved));
    } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        throw error;
    }
    const real = path.win32.join(parent, path.win32.basename(resolved));
    return real.toLowerCase() === resolved.toLowerCase() ? input : real;
}

/**
 * The path is judged as written and, through a link, where it leads: the shell follows a linked folder, maybe to a
 * drive or share without a bin. The written path stays first: a `subst` drive is refused although it leads to a disk.
 */
async function refusal(input: string): Promise<TrashRefusal | undefined> {
    const written = await refusalAt(input);
    if (written) return written;
    const real = await realItemPath(input);
    return real === undefined || real === input ? undefined : refusalAt(real);
}

async function refusalAt(input: string): Promise<TrashRefusal | undefined> {
    if (input.split(/[\\/]/).some(segment => segment !== "." && segment !== ".." && /[. ]$/.test(segment))) {
        return "unsafe-name";
    }
    if (/^[\\/]{2}/.test(input)) return "network";

    const facts = await volumeFactsOf(path.win32.parse(path.win32.resolve(input)).root);
    if (facts.refusal) return facts.refusal;

    let stats: fs.Stats;
    try {
        stats = await fs.promises.lstat(input);
    } catch (error: unknown) {
        // A missing item is the caller's answer, not a refusal.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        throw error;
    }
    // Folders over the capacity are rejected by the shell itself; a single file is destroyed.
    return stats.isFile() && stats.size >= facts.capacity * CAPACITY_MARGIN ? "too-large" : undefined;
}

export function createWindowsTrashBackend(): TrashBackend {
    return { refusal };
}
