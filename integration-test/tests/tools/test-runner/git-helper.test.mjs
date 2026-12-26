import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { git } from "../../helpers/git-catalog.mjs";

const CONFIG_VARIABLES = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"];

export default [
    test("test git commands ignore the user's global and system configuration", async (ctx) => {
        const root = ctx.fixture("git-helper");
        const hooks = path.join(root, "hooks");
        const repository = path.join(root, "repository");
        await rm(root, { recursive: true, force: true });
        await mkdir(hooks, { recursive: true });
        await writeFile(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        // A made-up configuration that breaks a commit; only these environment variables name it.
        const poison = path.join(root, "poison.gitconfig");
        await writeFile(poison, `[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = no-such-program\n[core]\n\thooksPath = ${hooks.replaceAll("\\", "/")}\n`);
        const previous = CONFIG_VARIABLES.map((name) => [name, process.env[name]]);
        try {
            for (const name of CONFIG_VARIABLES) process.env[name] = poison;
            git(["init", "--quiet", repository]);
            git(["commit", "--quiet", "--allow-empty", "-m", "x"], { cwd: repository });
            ctx.expect(git(["log", "-1", "--format=%an"], { cwd: repository })).toBe("Persephone UI Test");
        } finally {
            for (const [name, value] of previous) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
        }
    }, { requires: ["git"] }),
];
