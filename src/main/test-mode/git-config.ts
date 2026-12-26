import fs from "node:fs";
import path from "node:path";
import { applicationProfileDirectory } from "../app/application-profile";
import { isTestInstance } from "./instance-options";

export const TEST_GIT_CONFIG_GLOBAL_ENV = "PERSEPHONE_TEST_GIT_CONFIG_GLOBAL";

/** Return the runner-owned global config only for the profile-owned test config file. */
export function getTestGitConfigGlobal(): string | undefined {
    if (!isTestInstance()) return undefined;
    const value = process.env[TEST_GIT_CONFIG_GLOBAL_ENV];
    const profileDirectory = applicationProfileDirectory();
    if (!value || !profileDirectory || !path.isAbsolute(value)) return undefined;
    const resolved = path.resolve(value);
    if (path.dirname(resolved) !== profileDirectory || path.basename(resolved) !== "test-gitconfig") return undefined;
    try { return fs.lstatSync(resolved).isFile() ? resolved : undefined; }
    catch { return undefined; }
}

/** A shorter limit for a silent download, so that a test does not wait for minutes. */
export function getTestGitSilenceMs(): number | undefined {
    if (!isTestInstance()) return undefined;
    const value = Number(process.env.PERSEPHONE_TEST_GIT_SILENCE_MS);
    return Number.isInteger(value) && value > 0 ? value : undefined;
}
