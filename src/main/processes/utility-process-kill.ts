import type { UtilityProcess } from "electron";

/**
 * `kill()` does nothing before the child has spawned, so `kill` then runs on spawn.
 *
 * Only for a child that has not exited: `pid` is undefined after the exit too. Every caller tracks the exit itself and
 * checks it first.
 */
export function killWhenSpawned(child: UtilityProcess, kill: () => void = () => { child.kill(); }): void {
    if (child.pid === undefined) child.once("spawn", kill);
    else kill();
}
