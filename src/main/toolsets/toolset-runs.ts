/** A tool process runs only while its toolset is registered and not being removed. */
import type { IpcMainEvent } from "electron";
import { RunnerChannel, TOOLSET_NOT_REGISTERED, type RunnerStartMsg } from "../../ipc/runner-channels";
import * as commandRunner from "../processes/command-runner";
import { toolsetKey, toolsetTrustService } from "./toolset-trust-service";

/** Folders whose files are being removed, with the number of holders. */
const held = new Map<string, number>();

function mayRun(root: string): boolean {
    return toolsetTrustService.isRegistered(root) && !held.has(toolsetKey(root));
}

/**
 * Start a renderer job. It must not await: the job's stdin follows the start message, and a removal processed after
 * it has to find the job.
 */
export function startRendererJob(event: IpcMainEvent, msg: RunnerStartMsg): void {
    const root = msg.toolsetRoot;
    if (root !== undefined && !mayRun(root)) {
        const reason = toolsetTrustService.isRegistered(root) ? "is being removed" : "is not registered";
        event.sender.send(RunnerChannel.error, { jobId: msg.jobId, code: TOOLSET_NOT_REGISTERED,
            message: `The toolset at "${root}" ${reason}, so the tool was not started.` });
        return;
    }
    commandRunner.start(event, msg);
}

/** Stop the folder's tools and start none until the returned release is called. */
export async function holdToolsetRuns(root: string): Promise<() => void> {
    const key = toolsetKey(root);
    held.set(key, (held.get(key) ?? 0) + 1);
    const release = (): void => {
        const left = (held.get(key) ?? 1) - 1;
        if (left) held.set(key, left);
        else held.delete(key);
    };
    try {
        await commandRunner.stopToolsetJobs((jobRoot) => toolsetKey(jobRoot) === key,
            (jobRoot) => `The toolset at "${jobRoot}" is being removed, so the tool was stopped.`);
    } catch (error) {
        release();
        throw error;
    }
    return release;
}

// Jobs of all windows live in main, so an unregistration in one window stops them all.
toolsetTrustService.onChange(() => {
    void commandRunner.stopToolsetJobs((root) => !toolsetTrustService.isRegistered(root),
        (root) => `The toolset at "${root}" was unregistered while the tool ran, so the tool was stopped.`);
});
