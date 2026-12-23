import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closePage } from "../../editors/helpers.mjs";

/** Shared steps for the working-copy Git tests. Repositories live below the test profile's work folder. */

// The test's own git commands must not depend on the machine's global configuration.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };

export function gitIn(folder) {
    return (...args) => execFileSync("git", args, { cwd: folder, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function createRepository(ctx, folder) {
    const repository = ctx.fixture(folder);
    rmSync(repository, { recursive: true, force: true });
    mkdirSync(repository, { recursive: true });
    const git = gitIn(repository);
    git("init", "--quiet", "-b", "main");
    git("config", "user.name", "Persephone UI Test");
    git("config", "user.email", "uitest@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.autocrlf", "false");
    git("config", "core.hooksPath", ".git/hooks");
    return repository;
}

export function writeIn(folder, name, text) {
    const file = path.join(folder, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
}

/**
 * A long synchronous git setup blocks the test host past the app's HTTP keep-alive time. Let the event loop read the
 * closed connection before the next call, or that call fails with "fetch failed".
 */
async function readPendingSocketEvents() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setImmediate(resolve));
}

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });
const screenClick = (ctx, selector, options) =>
    ctx.call("window.screen.click", options ? [selector, options] : [selector], { dialog: true });

const isShown = (ctx, selector) => evaluate(ctx,
    `() => Array.from(document.querySelectorAll(${JSON.stringify(selector)})).some((element) => element.getClientRects().length > 0)`);

async function closeAlerts(ctx) {
    for (const alert of await ctx.call("ui.alerts.list", [], { dialog: true })) {
        await ctx.call("ui.alerts.close", [alert.key], { dialog: true }).catch(() => undefined);
    }
}

async function closeMenusAndDialogs(ctx) {
    await ctx.call("menus[0].close", [], { dialog: true }).catch(() => undefined);
    await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => undefined);
}

/** Open the repository's Git Tree, run the steps, then close what was opened and restore "git.enabled". */
export async function withGitTree(ctx, repository, run) {
    await readPendingSocketEvents();
    // The app closes an idle connection after 5 seconds. When the setup took about that long, the first call can
    // still go out on the closing one. It only reads, so it is safe to send again.
    const readSetting = () => ctx.app.settings.get("git.enabled");
    const previous = await readSetting().catch((error) => {
        if (!String(error?.message).includes("fetch failed")) throw error;
        return readSetting();
    });
    const before = new Set((await ctx.app.pages.all).map((page) => page.id));
    let failed = false;
    try {
        await closeAlerts(ctx);
        if (!previous) await ctx.app.settings.set("git.enabled", true);
        const page = await ctx.app.pages.openFolder(path.join(repository, ".git"));
        await ctx.waitFor(
            (active) => active.app.pages[page.id].editor.id,
            (id) => id === "git-tree",
            { timeout: 15000 },
        );
        await ctx.waitFor(
            (active) => active.app.pages[page.id].editor.repoRoot,
            (root) => root === repository,
            { timeout: 15000 },
        );
        return await run(page);
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try {
            await closeMenusAndDialogs(ctx);
            await closeAlerts(ctx);
            for (const page of await ctx.app.pages.all) {
                if (!before.has(page.id)) await closePage(ctx, page.id);
            }
        } catch (error) {
            // Cleanup must not hide the test failure.
            if (!failed) throw error;
        } finally {
            await ctx.app.settings.set("git.enabled", previous);
        }
    }
}

export async function showChanges(ctx, page) {
    await ctx.waitFor((active) => active.app.pages[page.id].editor.id, (id) => id === "git-tree");
    await ctx.waitFor((active) => isShown(active, '[data-name="git-changes"]'), Boolean, { timeout: 15000 });
}

/** `list` is "unstaged" or "staged"; `itemId` is "stage-files", "unstage-files" or "reset-files". */
export async function changeRowAction(ctx, list, name, itemId) {
    const row = `[data-name="git-changes-${list}"] >> text=${JSON.stringify(name)}`;
    await ctx.waitFor((active) => evaluate(active,
        `() => (document.querySelector('[data-name="git-changes-${list}"]')?.textContent ?? '').includes(${JSON.stringify(name)})`),
    Boolean, { timeout: 15000 });
    await screenClick(ctx, row, { button: "right" });
    await ctx.waitFor(
        (active) => active.call("menus[0].items", undefined, { dialog: true }).catch(() => []),
        (items) => items.some((item) => item.id === itemId),
    );
    await ctx.call("menus[0].click", [itemId], { dialog: true });
}

const dialogTitle = (ctx) => ctx.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => "");

export async function confirmReset(ctx) {
    await ctx.waitFor((active) => dialogTitle(active), (title) => title === "Reset changes");
    const message = await ctx.callText("dialogs[0].message", undefined, { dialog: true });
    await ctx.call("dialogs[0].click", ["Reset"], { dialog: true });
    return message;
}

export async function openCommitDialog(ctx) {
    await ctx.waitFor((active) => evaluate(active,
        `() => { const button = document.querySelector('[data-name="git-commit"]'); return Boolean(button) && !button.disabled && button.getAttribute('data-disabled') === null; }`),
    Boolean, { timeout: 15000 });
    await screenClick(ctx, '[data-name="git-commit"]');
    await ctx.waitFor((active) => isShown(active, '[data-name="commit-dialog"]'), Boolean);
}

export async function fillCommit(ctx, { message, branch }) {
    if (branch !== undefined) {
        await ctx.call("window.screen.type", ['[data-name="commit-branch"] input', branch], { dialog: true });
    }
    if (message !== undefined) {
        await ctx.call("window.screen.type", ['[data-name="commit-message"]', message], { dialog: true });
    }
}

/** Returns after the commit (and the push) finished. A failed commit leaves the dialog open. */
export async function pressCommit(ctx, { push = false } = {}) {
    await ctx.call("dialogs[0].click", [push ? "Commit & Push" : "Commit"], { dialog: true, timeout: 60000 });
}

/** The text of the first toast that contains the string or matches the expression. */
export async function waitForToast(ctx, textOrRegExp) {
    const matches = (message) => typeof textOrRegExp === "string" ? message.includes(textOrRegExp) : textOrRegExp.test(message);
    return ctx.waitFor(
        async (active) => (await active.call("ui.alerts.list", [], { dialog: true })).find((alert) => matches(alert.message))?.message ?? null,
        (message) => message !== null,
        { timeout: 20000, dialog: true },
    );
}

/** Wait on the Changes panel's lists; `predicate` gets `{ staged, unstaged }`. */
export async function waitForChanges(ctx, page, predicate) {
    const read = async (list) => ctx.call(`pages[${JSON.stringify(page.id)}].panels.git.${list}`, undefined, { dialog: true });
    return ctx.waitFor(
        async () => {
            try {
                return { staged: await read("staged"), unstaged: await read("unstaged") };
            } catch {
                return null; // the panel is not rendered yet
            }
        },
        (changes) => changes !== null && predicate(changes),
        { timeout: 15000 },
    );
}
