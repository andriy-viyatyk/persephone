import { errMessage } from "../../../shared/utils";

/** Runs `task` once, alone across windows. An error of the task is thrown; a lock that cannot be requested is skipped. */
export async function underWindowLock<R>(name: string, task: () => Promise<R>): Promise<R> {
    if (!navigator.locks) return task();
    let started = false;
    try {
        return await navigator.locks.request(name, () => { started = true; return task(); }) as R;
    } catch (error) {
        if (started) throw error;
        console.warn(`Could not lock ${name} across windows: ${errMessage(error)}`);
        return task();
    }
}
