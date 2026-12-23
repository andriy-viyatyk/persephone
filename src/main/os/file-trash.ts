// The one owner of "move a local path to the Recycle Bin (Trash), or say why not". Used by the renderer endpoint
// `moveToTrash` and by the board bridge `trashFile`. Nothing here ever deletes permanently on purpose.

import fs from "node:fs";
import path from "node:path";
import { shell } from "electron";
import type { TrashOutcome, TrashRefusal } from "../../ipc/contracts/files";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { errMessage } from "../../shared/utils";
import { createWindowsTrashBackend, type TrashBackend } from "./file-trash-windows";
import { pathWatchService } from "./path-watch-service";
import { testInstanceTrash } from "../test-mode/trash";

/** The OS call cannot be cancelled and a large folder takes long; after this the caller is told "no answer". */
const ANSWER_TIMEOUT_MS = 60_000;

/** English reasons for errors and logs; the Explorer's UI texts are catalog messages. */
export const trashRefusalText: Record<TrashRefusal, string> = {
    "network": "The file is on a network location, which has no Recycle Bin.",
    "unsupported-drive": "This drive has no Recycle Bin.",
    "bin-disabled": "The Recycle Bin is turned off.",
    "too-large": "The file is too large for the Recycle Bin.",
    "unsafe-name": "A name in the path ends with a dot or a space.",
    "check-failed": "Persephone could not check whether the Recycle Bin can take the file.",
    "failed": "The file could not be moved to the Recycle Bin.",
};

/** The OS trash of Linux and macOS rejects what it cannot take, so nothing is checked beforehand. */
const noRefusalBackend = (): TrashBackend => ({ refusal: async () => undefined });

const backend = selectPlatformBackend<TrashBackend>("files.trash", {
    win32: createWindowsTrashBackend,
    linux: noRefusalBackend,
    darwin: noRefusalBackend,
});

async function isMissing(target: string): Promise<boolean> {
    try {
        await fs.promises.lstat(target);
        return false;
    } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return true;
        throw error;
    }
}

/** Why `input` must not be given to the OS, checked on the string as received (before any normalization). */
async function preCheck(input: string): Promise<TrashOutcome | undefined> {
    try {
        const reason = await backend.refusal(input);
        // A refused item may sit where `lstat` fails (an unreachable share); the refusal still stands.
        if (await isMissing(input).catch((error: unknown) => { if (reason) return false; throw error; })) {
            return { status: "missing" };
        }
        return reason ? { status: "unavailable", reason } : undefined;
    } catch (error: unknown) {
        console.warn(`Recycle Bin check failed: ${errMessage(error)}`);
        return { status: "unavailable", reason: "check-failed", detail: errMessage(error) };
    }
}

async function trashWithTimeout(target: string): Promise<TrashOutcome> {
    let timer: NodeJS.Timeout | undefined;
    const answer = shell.trashItem(target).then(
        (): TrashOutcome => ({ status: "moved" }),
        (error: unknown): TrashOutcome => ({ status: "unavailable", reason: "failed", detail: errMessage(error) }),
    );
    const timeout = new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), ANSWER_TIMEOUT_MS);
    });
    try {
        const outcome = await Promise.race([answer, timeout]);
        if (outcome) return outcome;
        return await isMissing(target) ? { status: "moved" } : { status: "no-answer" };
    } finally {
        clearTimeout(timer);
    }
}

export async function trashPath(input: string): Promise<TrashOutcome> {
    const refused = await preCheck(input);
    if (refused) return refused;

    let finish: ((removed: boolean) => void) | undefined;
    let outcome: TrashOutcome = { status: "unavailable", reason: "failed" };
    try {
        const target = path.resolve(input);
        finish = await pathWatchService.releaseWatchersInside(target);
        outcome = await testInstanceTrash(target) ? { status: "moved" } : await trashWithTimeout(target);
    } catch (error: unknown) {
        outcome = { status: "unavailable", reason: "failed", detail: errMessage(error) };
    } finally {
        finish?.(outcome.status === "moved");
    }
    return outcome;
}
