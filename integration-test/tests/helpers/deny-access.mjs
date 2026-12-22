import { execFileSync } from "node:child_process";

/** "Everyone" by SID: no account name, and the same on every Windows language. */
const EVERYONE = "*S-1-1-0";

/** Add a deny ACE (Windows only). `rights` is an icacls mask such as "(DE)" or "(CI)(IO)(WD)". */
export function denyAccess(target, rights) {
    execFileSync("icacls", [target, "/deny", `${EVERYONE}:${rights}`], { stdio: "ignore", windowsHide: true });
}

/** Remove the deny ACEs; a target that is already gone is not an error, so this is safe in `finally`. */
export function restoreAccess(target) {
    try { execFileSync("icacls", [target, "/remove:d", EVERYONE], { stdio: "ignore", windowsHide: true }); }
    catch { /* the target is gone */ }
}
