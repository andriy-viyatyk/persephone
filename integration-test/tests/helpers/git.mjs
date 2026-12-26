import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Git for the tests' own commands: nothing of the user's or the system's configuration applies. */

const IDENTITY = { name: "Persephone UI Test", email: "uitest@example.invalid" };

/** This process's environment without any `GIT_*` variable, plus the fixed test settings and `extra`. */
export function testGitEnv(extra = {}) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
    return {
        ...env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_EDITOR: "true",
        GIT_SEQUENCE_EDITOR: "true",
        GIT_AUTHOR_NAME: IDENTITY.name,
        GIT_AUTHOR_EMAIL: IDENTITY.email,
        GIT_COMMITTER_NAME: IDENTITY.name,
        GIT_COMMITTER_EMAIL: IDENTITY.email,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "init.defaultBranch",
        GIT_CONFIG_VALUE_0: "main",
        ...extra,
    };
}

/** Run git and return its output as written; `options.env` adds to the test environment. */
export function git(args, options = {}) {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options, env: testGitEnv(options.env) });
}

/** `git` without blocking the test host. Use it for a chain of commands. */
export async function gitAsync(args, options = {}) {
    return (await execFileAsync("git", args, { encoding: "utf8", ...options, env: testGitEnv(options.env) })).stdout;
}
