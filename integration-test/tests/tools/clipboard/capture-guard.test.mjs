import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "../../../lib/context.mjs";
import { closePage } from "../../editors/helpers.mjs";
import { inMain } from "../../helpers/main-script.mjs";

// The tests that write the OS clipboard keep its content in the main process of the test app and write it back.
// The content is never returned to the test, and failure messages carry booleans only.

const run = promisify(execFile);
const EXCLUDE_TYPE = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';
const HUB_ID = "tools-hub-page";
const HEALTH_BADGE = '() => Boolean(document.querySelector(\'[data-name="clipboard-health"]\'))';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function madeUpText(label) {
    return `capture guard ${label} ${Date.now()} ${Math.random().toString(36).slice(2, 8)}`;
}

function powershell(script) {
    return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Sta", "-Command", script], { windowsHide: true });
}

async function findWatcher(ctx) {
    const mainPid = await inMain(ctx, "return process.pid;");
    const { stdout } = await powershell(
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${Number(mainPid)} AND Name='persephone-snip.exe'" | `
        + "Where-Object { $_.CommandLine -like '*clipboard-watch*' } | ForEach-Object { $_.ProcessId }",
    );
    const pids = stdout.split(/\s+/).filter(Boolean).map(Number);
    return pids.length === 1 ? pids[0] : 0;
}

async function setSuspended(pid, suspended) {
    await powershell(
        "$nt = Add-Type -Namespace CaptureGuard -Name Nt -PassThru -MemberDefinition '"
        + '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(System.IntPtr h); '
        + '[DllImport("ntdll.dll")] public static extern int NtResumeProcess(System.IntPtr h);'
        + `'; $p = Get-Process -Id ${Number(pid)}; $null = $nt::${suspended ? "NtSuspendProcess" : "NtResumeProcess"}($p.Handle)`,
    );
}

/** Copy from a program that renders the text only when it is asked for it, and that keeps running for a while. */
function copyLateRendered(text) {
    return powershell(
        "Add-Type -AssemblyName System.Windows.Forms; "
        + `$data = New-Object System.Windows.Forms.DataObject; $data.SetText('${text}'); `
        + "[System.Windows.Forms.Clipboard]::SetDataObject($data, $false); "
        + "$end = [DateTime]::Now.AddSeconds(6); "
        + "while ([DateTime]::Now -lt $end) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 }",
    );
}

function saveClipboard(ctx) {
    return inMain(ctx, `
        const data = {};
        for (const item of await electron.clipboard.read()) {
            for (const type of item.types) {
                try { data[type] = await item.getType(type); } catch {}
            }
        }
        globalThis.__captureGuardSaved = data;
        globalThis.__captureGuardRead = electron.clipboard.read;
        return true;
    `);
}

function restoreClipboard(ctx) {
    return inMain(ctx, `
        const data = globalThis.__captureGuardSaved;
        if (!data) return false;
        electron.clipboard.read = globalThis.__captureGuardRead;
        const write = (entries) => electron.clipboard.write([new electron.ClipboardItem({
            ...Object.fromEntries(entries),
            ${JSON.stringify(EXCLUDE_TYPE)}: new Blob(["1"]),
        })]);
        const entries = Object.entries(data);
        if (!entries.length) {
            await electron.clipboard.clear();
        } else {
            try {
                await write(entries);
            } catch {
                await write(entries.filter(([type]) => ["text/plain", "text/html", "image/png"].includes(type)));
            }
        }
        delete globalThis.__captureGuardSaved;
        return true;
    `);
}

function writeText(ctx, text) {
    return inMain(ctx, `await electron.clipboard.writeText(${JSON.stringify(text)}); return true;`);
}

async function enableHistory(ctx) {
    await ctx.app.settings.set("clipboard.enabled", true);
    await ctx.waitFor((c) => c.app.settings.get("clipboard.enabled"), (enabled) => enabled === true);
    await ctx.waitFor(async (c) => (await findWatcher(c)) !== 0, Boolean, { timeout: 30000 });
    await sleep(1000);
    await ctx.app.clipboard.clear();
}

/** Which of the given texts the history holds, as booleans in the same order. */
async function stored(ctx, texts) {
    const previews = (await ctx.app.clipboard.items).map((item) => item.preview);
    return texts.map((text) => previews.includes(text));
}

async function openClipboardPanel(ctx) {
    await ctx.app.pages.showToolsHubPage({ tab: "editors" });
    await ctx.waitFor((c) => c.app.pages.all, (pages) => pages.some((page) => page.id === HUB_ID));
    await ctx.app.window.screen.click('text="Clipboard"');
    await ctx.waitFor(
        (c) => c.app.window.screen.evaluate('() => Boolean(document.querySelector(\'[data-name="clipboard-history"]\'))'),
        Boolean,
    );
}

async function cleanup(ctx, initialPageIds) {
    try {
        await ctx.app.settings.set("clipboard.enabled", true);
        await ctx.waitFor((c) => c.app.settings.get("clipboard.enabled"), (enabled) => enabled === true);
        await ctx.app.clipboard.clear();
        await ctx.app.settings.set("clipboard.enabled", false);
    } catch {
        // Keep the test's own result.
    }
    try {
        for (const page of await ctx.app.pages.all) {
            if (!initialPageIds.has(page.id)) await closePage(ctx, page.id);
        }
    } catch {
        // Keep the test's own result.
    }
}

async function pageIds(ctx) {
    return new Set((await ctx.app.pages.all).map((page) => page.id));
}

const options = { requires: ["desktop", "windows"] };

export default [
    test("Capture guard: a copy replaced by a marked copy is not stored", async (ctx) => {
        const initialPageIds = await pageIds(ctx);
        const [first, second, secret, last] = ["first", "second", "secret", "late"].map(madeUpText);
        let owner;
        try {
            await enableHistory(ctx);
            await saveClipboard(ctx);
            // The first read of the service finds the clipboard replaced twice, the second time by a marked copy.
            await inMain(ctx, `
                globalThis.__captureGuardReplaced = false;
                const original = globalThis.__captureGuardRead;
                electron.clipboard.read = async (...args) => {
                    electron.clipboard.read = original;
                    await electron.clipboard.writeText(${JSON.stringify(second)});
                    await new Promise((resolve) => setTimeout(resolve, 500));
                    await electron.clipboard.write([new electron.ClipboardItem({
                        "text/plain": new Blob([${JSON.stringify(secret)}], { type: "text/plain" }),
                        ${JSON.stringify(EXCLUDE_TYPE)}: new Blob(["1"]),
                    })]);
                    globalThis.__captureGuardReplaced = true;
                    return original.apply(electron.clipboard, args);
                };
                return true;
            `);
            await writeText(ctx, first);
            await ctx.waitFor((c) => inMain(c, "return globalThis.__captureGuardReplaced === true;"), Boolean);
            // The last copy is an ordinary one, rendered late: it must still be stored.
            owner = copyLateRendered(last);
            owner.catch(() => {});
            await ctx.waitFor(async (c) => (await stored(c, [last]))[0], Boolean);
            ctx.expect(await stored(ctx, [first, second, secret])).toEqual([false, false, false]);
        } finally {
            await owner?.catch(() => {});
            await restoreClipboard(ctx);
            await cleanup(ctx, initialPageIds);
        }
    }, options),

    test("Capture guard: switching history off drops the running capture", async (ctx) => {
        const initialPageIds = await pageIds(ctx);
        const text = madeUpText("switched-off");
        try {
            await enableHistory(ctx);
            await saveClipboard(ctx);
            await inMain(ctx, `
                globalThis.__captureGuardEntered = false;
                const gate = new Promise((resolve) => { globalThis.__captureGuardRelease = resolve; });
                const original = globalThis.__captureGuardRead;
                electron.clipboard.read = async (...args) => {
                    electron.clipboard.read = original;
                    globalThis.__captureGuardEntered = true;
                    await gate;
                    return original.apply(electron.clipboard, args);
                };
                return true;
            `);
            await writeText(ctx, text);
            await ctx.waitFor((c) => inMain(c, "return globalThis.__captureGuardEntered === true;"), Boolean);
            await ctx.app.settings.set("clipboard.enabled", false);
            await sleep(1000);
            await inMain(ctx, "globalThis.__captureGuardRelease(); return true;");
            await sleep(1000);
            await ctx.app.settings.set("clipboard.enabled", true);
            await ctx.waitFor((c) => c.app.settings.get("clipboard.enabled"), (enabled) => enabled === true);
            await sleep(1000);
            ctx.expect(await stored(ctx, [text])).toEqual([false]);
        } finally {
            await inMain(ctx, "globalThis.__captureGuardRelease?.(); return true;");
            await restoreClipboard(ctx);
            await cleanup(ctx, initialPageIds);
        }
    }, options),

    test("Capture guard: a watcher that does not answer is reported, and recovery clears it", async (ctx) => {
        const initialPageIds = await pageIds(ctx);
        let pid = 0;
        try {
            await enableHistory(ctx);
            await openClipboardPanel(ctx);
            await sleep(2000);
            ctx.expect(await ctx.app.window.screen.evaluate(HEALTH_BADGE)).toBe(false);
            pid = await findWatcher(ctx);
            ctx.expect(pid > 0).toBe(true);
            await setSuspended(pid, true);
            try {
                await ctx.waitFor((c) => c.app.window.screen.evaluate(HEALTH_BADGE), Boolean, { timeout: 10000 });
            } finally {
                await setSuspended(pid, false);
            }
            await ctx.waitFor((c) => c.app.window.screen.evaluate(HEALTH_BADGE), (shown) => shown === false);
        } finally {
            await cleanup(ctx, initialPageIds);
        }
    }, options),

    test("Capture guard: a blocked main process is not a missing answer", async (ctx) => {
        const initialPageIds = await pageIds(ctx);
        try {
            await enableHistory(ctx);
            await openClipboardPanel(ctx);
            await inMain(ctx, `
                const send = openWindows.send;
                globalThis.__captureGuardSend = send;
                globalThis.__captureGuardHealth = [];
                openWindows.send = (name, data) => {
                    if (name === "eClipboardStatusChanged") globalThis.__captureGuardHealth.push(data.health);
                    return send(name, data);
                };
                return true;
            `);
            await sleep(2000);
            await inMain(ctx, "const end = Date.now() + 5000; while (Date.now() < end) {} return true;");
            await sleep(2000);
            const errors = await inMain(ctx, "return globalThis.__captureGuardHealth.filter((health) => health === 'error').length;");
            ctx.expect(errors).toBe(0);
        } finally {
            await inMain(ctx, "if (globalThis.__captureGuardSend) openWindows.send = globalThis.__captureGuardSend; return true;");
            await cleanup(ctx, initialPageIds);
        }
    }, options),
];
