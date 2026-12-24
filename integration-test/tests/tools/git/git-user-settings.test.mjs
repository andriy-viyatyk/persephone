import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { createRepository, gitIn, waitForToast, withGitTree, writeIn } from "./helpers.mjs";

/** The user's Git settings: the programs Git connects with, and the display settings that must not change a parser. */

const VARIABLES = ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_DIR"];

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });
const click = (ctx, selector) => ctx.call("window.screen.click", [selector], { dialog: true });
const slashes = (file) => file.replaceAll("\\", "/");
const quoted = (file) => `"${slashes(file)}"`;

function commitAll(git, message) {
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
}

/** Remove the variables from the test host, which the started app inherits, and say how to put them back. */
function takeVariables() {
    const taken = Object.entries(process.env).filter(([key]) => VARIABLES.includes(key.toUpperCase()));
    for (const [key] of taken) delete process.env[key];
    return taken;
}

function clearVariables() {
    for (const key of Object.keys(process.env)) {
        if (VARIABLES.includes(key.toUpperCase())) delete process.env[key];
    }
}

/** Run with an app that was started with these variables. The test host keeps them only while it starts the app. */
async function withConnectionEnvironment(ctx, variables, run) {
    const saved = takeVariables();
    try {
        await ctx.restartApp(() => Object.assign(process.env, variables));
        clearVariables();
        await run();
    } finally {
        clearVariables();
        for (const [key, value] of saved) process.env[key] = value;
        await ctx.restartApp();
        // The runner's cleanup waits only briefly, so return when the new window answers.
        await ctx.waitFor((active) => active.app.pages.all, Boolean, { timeout: 60000 });
    }
}

/** A program that records that it ran: the marker file is the proof. */
function recorder(file, marker, exitCode = 0) {
    writeIn(path.dirname(file), path.basename(file),
        `#!/bin/sh\n: > ${quoted(marker)}\necho x\nexit ${exitCode}\n`);
    chmodSync(file, 0o755);
    return file;
}

function connectionRepository(ctx, folder, remoteUrl) {
    const repository = createRepository(ctx, folder);
    const git = gitIn(repository);
    writeIn(repository, "notes.txt", "notes\n");
    commitAll(git, "commit initial");
    git("remote", "add", "origin", remoteUrl);
    return { repository, git };
}

const SSH_REMOTE = "ssh://example.invalid/repo.git";

/** An HTTP remote that always asks for a user name and a password. */
async function withPasswordServer(run) {
    const server = createServer((_request, response) => {
        response.writeHead(401, { "WWW-Authenticate": "Basic realm=\"ui-test\"", Connection: "close" });
        response.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        return await run(`http://127.0.0.1:${server.address().port}/repo.git`);
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
}

function httpRepository(ctx, folder, url) {
    const created = connectionRepository(ctx, folder, url);
    // The machine's configuration may start a credential window.
    created.git("config", "credential.helper", "");
    created.git("config", "http.proxy", "");
    return created;
}

/** Fetch as a user, and return the text of the toast that reports the failure. Every fetch here fails. */
async function fetchAll(ctx) {
    await ctx.waitFor((active) => evaluate(active,
        `() => { const button = document.querySelectorAll('[data-name="git-tree-pull"] button')[1]; return Boolean(button) && !button.disabled && button.getAttribute('data-disabled') === null; }`),
    Boolean, { timeout: 15000 });
    await click(ctx, '[data-name="git-tree-pull"] button >> nth=1');
    await ctx.app.window.screen.click('[data-name="git-tree-pull-menu"] [data-name="fetch-all"]');
    const toast = await waitForToast(ctx, /\S/);
    for (const alert of await ctx.call("ui.alerts.list", [], { dialog: true })) {
        await ctx.call("ui.alerts.close", [alert.key], { dialog: true }).catch(() => undefined);
    }
    return toast;
}

/** A commit with a signature block that no key made: enough for Git to print a signature line in the log. */
function commitSigned(repository, git, message) {
    git("add", "-A");
    const tree = git("write-tree").trim();
    const parent = git("rev-parse", "HEAD").trim();
    const who = "Persephone UI Test <uitest@example.invalid> 1700000000 +0000";
    const commit = [
        `tree ${tree}`,
        `parent ${parent}`,
        `author ${who}`,
        `committer ${who}`,
        "gpgsig -----BEGIN SSH SIGNATURE-----",
        " U1NIU0lHAAAAAQ==",
        " -----END SSH SIGNATURE-----",
        "",
        message,
        "",
    ].join("\n");
    const hash = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"],
        { cwd: repository, input: commit, encoding: "utf8" }).trim();
    git("update-ref", "refs/heads/main", hash);
}

export default [
    test("Git history reads a signed commit whatever the log settings say", async (ctx) => {
        const repository = createRepository(ctx, "us-2583/log");
        const git = gitIn(repository);
        const file = writeIn(repository, "notes.txt", "first text\n");
        commitAll(git, "commit initial");
        writeIn(repository, "other.txt", "other\n");
        commitAll(git, "café");
        writeIn(repository, "notes.txt", "second text\n");
        commitSigned(repository, git, "commit signed");
        git("config", "log.showSignature", "true");
        git("config", "log.showRoot", "false");
        git("config", "i18n.logOutputEncoding", "ISO-8859-1");

        await withGitTree(ctx, repository, async () => {
            await ctx.app.window.screen.waitFor({ text: "commit signed", timeout: 15000 });
            await ctx.app.window.screen.waitFor({ text: "café", timeout: 5000 });

            await click(ctx, 'text="commit signed"');
            await click(ctx, '[data-name="git-tree-bottom-tab-select"] >> text="Diff"');
            await ctx.waitFor((active) => evaluate(active,
                "() => document.querySelector('[data-name=\"commit-diff-files\"]')?.textContent ?? ''"),
            (text) => text.includes("notes.txt"), { message: "the signed commit lists its file", timeout: 10000 });

            const filePage = await ctx.app.pages.openFile(file);
            await ctx.handle(ctx.app.pages[filePage.id]).editorSwitches.switchTo("file-diff");
            await ctx.waitFor((active) => active.app.pages[filePage.id].editor.id, (id) => id === "file-diff");
            await click(ctx, '[data-name="file-diff-picker-to"]');
            await ctx.waitFor((active) => evaluate(active,
                "() => document.querySelector('[data-name=\"file-diff-picker-to-popover\"]')?.textContent ?? ''"),
            (text) => text.includes("commit initial"),
            { message: "the file history lists the first commit", timeout: 15000 });
            await click(ctx, '[data-name="file-diff-picker-to"]');
        });
    }, { requires: ["git"] }),

    test("Fetch uses GIT_SSH and SSH_ASKPASS from the environment", async (ctx) => {
        const base = ctx.fixture("us-2583/ssh-program");
        rmSync(base, { recursive: true, force: true });
        const marker = (name) => path.join(base, `${name}.ran`);
        const fromEnvironment = recorder(path.join(base, "ssh-environment"), marker("ssh-environment"), 1);
        const fromRepository = recorder(path.join(base, "ssh-repository"), marker("ssh-repository"), 1);
        const askpass = recorder(path.join(base, "askpass-environment"), marker("askpass-environment"));
        const ssh = connectionRepository(ctx, "us-2583/ssh-program/ssh", SSH_REMOTE);

        await withPasswordServer(async (url) => {
            const http = httpRepository(ctx, "us-2583/ssh-program/http", url);
            await withConnectionEnvironment(ctx, { GIT_SSH: fromEnvironment, SSH_ASKPASS: askpass }, async () => {
                await withGitTree(ctx, ssh.repository, async () => {
                    await fetchAll(ctx);
                    ctx.expect(existsSync(marker("ssh-environment"))).toBe(true);

                    // The repository's core.sshCommand is stronger than GIT_SSH.
                    rmSync(marker("ssh-environment"), { force: true });
                    ssh.git("config", "core.sshCommand", quoted(fromRepository));
                    await fetchAll(ctx);
                    ctx.expect(existsSync(marker("ssh-repository"))).toBe(true);
                    ctx.expect(existsSync(marker("ssh-environment"))).toBe(false);
                });
                await withGitTree(ctx, http.repository, async () => {
                    await fetchAll(ctx);
                    ctx.expect(existsSync(marker("askpass-environment"))).toBe(true);
                });
            });
        });
    }, { requires: ["git", "launch"] }),

    test("Fetch uses GIT_SSH_COMMAND and GIT_ASKPASS over the repository settings", async (ctx) => {
        const base = ctx.fixture("us-2583/ssh-command");
        rmSync(base, { recursive: true, force: true });
        const marker = (name) => path.join(base, `${name}.ran`);
        const sshEnvironment = recorder(path.join(base, "ssh-environment"), marker("ssh-environment"), 1);
        const sshRepository = recorder(path.join(base, "ssh-repository"), marker("ssh-repository"), 1);
        const askEnvironment = recorder(path.join(base, "askpass-environment"), marker("askpass-environment"));
        const askRepository = recorder(path.join(base, "askpass-repository"), marker("askpass-repository"));
        const ssh = connectionRepository(ctx, "us-2583/ssh-command/ssh", SSH_REMOTE);
        ssh.git("config", "core.sshCommand", quoted(sshRepository));
        // Windows does not tell the spellings apart.
        const commandKey = process.platform === "win32" ? "Git_Ssh_Command" : "GIT_SSH_COMMAND";

        await withPasswordServer(async (url) => {
            const http = httpRepository(ctx, "us-2583/ssh-command/http", url);
            http.git("config", "core.askPass", slashes(askRepository));
            await withConnectionEnvironment(ctx, {
                [commandKey]: quoted(sshEnvironment),
                GIT_ASKPASS: askEnvironment,
                GIT_DIR: path.join(base, "no-such-folder"),
            }, async () => {
                await withGitTree(ctx, ssh.repository, async () => {
                    // GIT_DIR stays dropped: the history is this repository's.
                    await ctx.app.window.screen.waitFor({ text: "commit initial", timeout: 15000 });
                    await fetchAll(ctx);
                    ctx.expect(existsSync(marker("ssh-environment"))).toBe(true);
                    ctx.expect(existsSync(marker("ssh-repository"))).toBe(false);
                });
                await withGitTree(ctx, http.repository, async () => {
                    await fetchAll(ctx);
                    ctx.expect(existsSync(marker("askpass-environment"))).toBe(true);
                    ctx.expect(existsSync(marker("askpass-repository"))).toBe(false);
                });
            });
        });
    }, { requires: ["git", "launch"] }),

    test("A relative connection program is not used", async (ctx) => {
        const base = ctx.fixture("us-2583/relative");
        rmSync(base, { recursive: true, force: true });
        const marker = (name) => path.join(base, `${name}.ran`);
        const sshFallback = recorder(path.join(base, "ssh-fallback"), marker("ssh-fallback"), 1);
        const askFallback = recorder(path.join(base, "askpass-fallback"), marker("askpass-fallback"));
        const ssh = connectionRepository(ctx, "us-2583/relative/ssh", SSH_REMOTE);
        ssh.git("config", "core.sshCommand", quoted(sshFallback));
        recorder(path.join(ssh.repository, "tools", "ssh"), marker("ssh-relative"), 1);

        await withPasswordServer(async (url) => {
            const http = httpRepository(ctx, "us-2583/relative/http", url);
            http.git("config", "core.askPass", slashes(askFallback));
            recorder(path.join(http.repository, "tools", "ask"), marker("askpass-relative"));
            await withConnectionEnvironment(ctx, { GIT_SSH_COMMAND: "tools/ssh", GIT_ASKPASS: "tools/ask" }, async () => {
                await withGitTree(ctx, ssh.repository, async () => {
                    await fetchAll(ctx);
                    ctx.expect(existsSync(marker("ssh-fallback"))).toBe(true);
                    ctx.expect(existsSync(marker("ssh-relative"))).toBe(false);
                });
                await withGitTree(ctx, http.repository, async () => {
                    await fetchAll(ctx);
                    ctx.expect(existsSync(marker("askpass-fallback"))).toBe(true);
                    ctx.expect(existsSync(marker("askpass-relative"))).toBe(false);
                });
            });
        });
    }, { requires: ["git", "launch"] }),

    test("A failed connection program is not quoted in the error", async (ctx) => {
        const base = ctx.fixture("us-2583/missing");
        rmSync(base, { recursive: true, force: true });
        const missing = path.join(base, "private-us2583", "no-such-ssh.exe");
        const ssh = connectionRepository(ctx, "us-2583/missing/ssh", SSH_REMOTE);

        await withConnectionEnvironment(ctx, { GIT_SSH: missing }, async () => {
            await withGitTree(ctx, ssh.repository, async () => {
                const toast = await fetchAll(ctx);
                ctx.expect(toast).toContain("$GIT_SSH");
                ctx.expect(toast).not.toContain("private-us2583");
            });
        });
    }, { requires: ["git", "launch"] }),
];
