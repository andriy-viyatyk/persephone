import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "../../../lib/context.mjs";
import { subscribe, withTerminal } from "../../helpers/terminal-board.mjs";

// Every shell of this file gets a stand-in home by environment, so the user's profile, history and policy stay
// untouched. Each test checks that the home took effect before it starts the shell.

const BASH = "C:/Program Files/Git/bin/bash.exe";
const BASH_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../assets/terminal-integration/bash.sh")
    .replaceAll("\\", "/");
const PROMPT_END = "\u001b]133;B\u0007";

/** A custom prompt that shows `$?`, and a custom Enter handler that counts. */
const PROFILE = [
    "$global:EnterCount = 0",
    'function global:prompt { $q = $?; "P[$q]> " }',
    "Set-PSReadLineKeyHandler -Key Enter -ScriptBlock { $global:EnterCount++; [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine() }",
    "",
].join("\r\n");

const BASHRC = [
    "set -u -e",
    "trap 'echo \"TRAP<$?>\"' ERR",
    "PROMPT_COMMAND='_s=$?; echo \"UPC<$_s>\"; PS1=\"$ \"'",
    "",
].join("\n");

const inside = (folder, value) => path.resolve(value).toLowerCase().startsWith(path.resolve(folder).toLowerCase() + path.sep);

async function emptyHome(ctx, name) {
    const home = ctx.fixture(`us-2602/${name}`);
    await rm(home, { recursive: true, force: true });
    await mkdir(home, { recursive: true });
    return home;
}

async function powershellHome(ctx, name, policy) {
    const home = await emptyHome(ctx, name);
    // `$PROFILE` is empty when the Documents folder does not exist.
    for (const folder of ["Documents/WindowsPowerShell", "AppData/Roaming", "AppData/Local"]) {
        await mkdir(path.join(home, folder), { recursive: true });
    }
    await writeFile(path.join(home, "Documents/WindowsPowerShell/profile.ps1"), PROFILE);
    const env = {
        USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"),
        PSExecutionPolicyPreference: policy,
    };
    // Before a shell loads any profile: the profile and history paths must be the stand-in's.
    const paths = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
        "$PROFILE.CurrentUserAllHosts; $PROFILE.CurrentUserCurrentHost; Import-Module PSReadLine; (Get-PSReadLineOption).HistorySavePath"],
    { env: { ...process.env, ...env, PSExecutionPolicyPreference: "RemoteSigned" }, encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
    ctx.expect(paths.length).toBe(3);
    ctx.expect(paths.filter((value) => !inside(home, value))).toEqual([]);
    return env;
}

/** The terminal's output as the shell sent it. */
const rawOutput = (page) => page.editor.evaluate(`() => window.messages.filter((m) => m.type === "output").map((m) => m.data).join("")`);
/** The same without escape sequences. */
const plain = (raw) => raw
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -\/]*[@-~]/g, "")
    .replace(/\u001b[=>]/g, "");
const prompts = (raw) => raw.split(PROMPT_END).length - 1;
const lastMatch = (text, pattern) => text.match(pattern)?.at(-1) ?? null;

/** Waits until no output arrives between two polls. */
async function settled(ctx, page) {
    let previous = -1;
    await ctx.waitFor(async () => {
        const length = (await rawOutput(page)).length;
        const quiet = length === previous;
        previous = length;
        return quiet;
    }, (value) => value === true, { timeout: 20000 });
}

/** Waits for the first prompt. A shell without markers, or an ended one, is judged by the test's assertions. */
async function firstPrompt(ctx, page) {
    await subscribe(page);
    await ctx.waitFor(
        () => page.editor.evaluate(`() => ({
            ready: window.messages.some((m) => m.type === "output" && m.data.includes(${JSON.stringify(PROMPT_END)})),
            ended: window.messages.some((m) => m.type === "exit"),
        })`),
        (value) => value.ready || value.ended,
        { timeout: 12000 },
    ).catch(() => undefined);
    await settled(ctx, page);
    const opened = await page.editor.evaluate("() => window.messages.find((m) => m.type === 'opened') ?? null");
    return { opened, raw: await rawOutput(page) };
}

/** Types one line, waits for the next prompt and returns the output of this command. */
async function typeLine(ctx, page, text) {
    const before = await rawOutput(page);
    await page.editor.evaluate(`() => { window.channel.send({ type: "input", data: ${JSON.stringify(`${text}\r`)} }); }`);
    await ctx.waitFor(() => rawOutput(page), (raw) => prompts(raw) > prompts(before), { timeout: 20000 });
    await settled(ctx, page);
    return plain((await rawOutput(page)).slice(before.length));
}

const statusMarks = (raw) => [...raw.matchAll(/\u001b\]133;D;(\d+)\u0007/g)].map((match) => Number(match[1]));

const powershellOptions = (env) => ({ shell: "powershell", cols: 200, rows: 24, env });

function shellTest(name, run, requires = ["launch", "windows"]) {
    return test(name, run, { requires });
}

export default [
    shellTest("PowerShell integration keeps the user's prompt, exit code, Enter key and history", async (ctx) => {
        const env = await powershellHome(ctx, "keep", "RemoteSigned");
        await withTerminal(ctx, powershellOptions(env), async (page) => {
            const { opened } = await firstPrompt(ctx, page);
            const profile = await typeLine(ctx, page, '"PF<$PROFILE>"');
            ctx.expect(profile.replace(/[\r\n]/g, "").toLowerCase()).toContain(`pf<${env.USERPROFILE.toLowerCase()}`);
            const history = await typeLine(ctx, page, '"H<$(@(Get-History).Count)>"');
            const failed = await typeLine(ctx, page, "cmd /c exit 3");
            const status = await typeLine(ctx, page, '"R<$?|$LASTEXITCODE|$($Error.Count)>"');
            for (const line of ["Get-Item C:\\nope-us2602", "cmd /c exit 3", "cmd /c exit 3", "cmd /c exit 0"]) {
                await typeLine(ctx, page, line);
            }
            const enter = await typeLine(ctx, page, '"E<$($global:EnterCount -gt 0)>"');
            ctx.expect({
                shellIntegration: opened?.shellIntegration,
                history: lastMatch(history, /H<\d+>/g),
                status: lastMatch(status, /R<(?:True|False)\|\d*\|\d+>/g),
                prompt: lastMatch(failed, /P\[(?:True|False)\]/g),
                enter: lastMatch(enter, /E<(?:True|False)>/g),
                marks: statusMarks(await rawOutput(page)),
            }).toEqual({
                shellIntegration: true,
                history: "H<1>",
                status: "R<False|3|0>",
                prompt: "P[False]",
                enter: "E<True>",
                marks: [0, 0, 3, 0, 1, 3, 3, 0, 0],
            });
        });
    }),

    // Under Restricted the profile is not loaded, so its prompt is not asserted.
    shellTest("PowerShell integration works under a Restricted policy", async (ctx) => {
        const env = await powershellHome(ctx, "restricted", "Restricted");
        await withTerminal(ctx, powershellOptions(env), async (page) => {
            const { opened, raw } = await firstPrompt(ctx, page);
            ctx.expect({
                scriptRefused: plain(raw).replace(/[\r\n]/g, "").includes("powershell.ps1 cannot be loaded"),
                shellIntegration: opened?.shellIntegration,
            }).toEqual({ scriptRefused: false, shellIntegration: true });
            const profile = await typeLine(ctx, page, '"PF<$PROFILE>"');
            ctx.expect(profile.replace(/[\r\n]/g, "").toLowerCase()).toContain(`pf<${env.USERPROFILE.toLowerCase()}`);
            await typeLine(ctx, page, "cmd /c exit 3");
            const status = await typeLine(ctx, page, '"R<$?|$LASTEXITCODE>"');
            ctx.expect(lastMatch(status, /R<(?:True|False)\|\d*>/g)).toBe("R<False|3>");
            ctx.expect(statusMarks(await rawOutput(page))).toContain(3);
        });
    }),

    // Bash has no integration entry on Windows, so the test starts Git Bash itself with the bundled script.
    shellTest("Bash integration lets the user's PROMPT_COMMAND see the status", async (ctx) => {
        const home = await emptyHome(ctx, "bash");
        await writeFile(path.join(home, ".bashrc"), BASHRC);
        const env = { HOME: home.replaceAll("\\", "/"), HISTFILE: `${home.replaceAll("\\", "/")}/.bash_history` };
        const seen = execFileSync(BASH, ["--norc", "--noprofile", "-c", 'cygpath -m "$HOME"'], { env: { ...process.env, ...env }, encoding: "utf8" }).trim();
        ctx.expect(path.resolve(seen).toLowerCase()).toBe(path.resolve(home).toLowerCase());
        await withTerminal(ctx, { shell: BASH, args: ["--rcfile", BASH_SCRIPT], cols: 200, rows: 24, env }, async (page) => {
            const start = await firstPrompt(ctx, page);
            ctx.expect({
                unboundVariable: plain(start.raw).includes("unbound variable"),
                prompt: prompts(start.raw) > 0,
            }).toEqual({ unboundVariable: false, prompt: true });
            const first = await typeLine(ctx, page, "[ 1 = 2 ] && echo x");
            const second = await typeLine(ctx, page, 'echo "ALIVE<$?>"');
            const raw = await rawOutput(page);
            ctx.expect({
                userPromptCommand: lastMatch(first, /UPC<\d+>/g),
                alive: lastMatch(second, /ALIVE<\d+>/g),
                trap: plain(raw).includes("TRAP<"),
                unboundVariable: plain(raw).includes("unbound variable"),
                commandStart: raw.includes("\u001b]133;C\u0007"),
            }).toEqual({ userPromptCommand: "UPC<1>", alive: "ALIVE<1>", trap: false, unboundVariable: false, commandStart: true });
        });
    }, ["launch", "windows", "git"]),
];
