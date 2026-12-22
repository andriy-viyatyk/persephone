import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

const ARM_DELAY_MS = 3500; // longer than the 2 s automation window of the arming call
const BOX_TIMEOUT_MS = 10000;
const DIALOG = { dialog: true };

// Presses OK on the native box. Only a visible #32770 window with this title that belongs to the
// test instance's main process is ever touched.
const PRESS_OK_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class UiTestBox {
    delegate bool EnumProc(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    public static bool Matches(IntPtr window, string title, uint processId) {
        uint owner;
        GetWindowThreadProcessId(window, out owner);
        if (owner != processId || !IsWindowVisible(window)) return false;
        var name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        var text = new StringBuilder(1024);
        GetWindowText(window, text, text.Capacity);
        return name.ToString() == "#32770" && text.ToString() == title;
    }
    public static IntPtr[] Find(string title, uint processId) {
        var found = new List<IntPtr>();
        EnumWindows((window, param) => { if (Matches(window, title, processId)) found.Add(window); return true; }, IntPtr.Zero);
        return found.ToArray();
    }
    public static void Press(IntPtr window, string title, uint processId, uint message, int button) {
        if (Matches(window, title, processId)) PostMessage(window, message, new IntPtr(button), IntPtr.Zero);
    }
}
'@
$title = $env:UITEST_BOX_TITLE
$owner = [uint32]$env:UITEST_BOX_PID
$boxes = @([UiTestBox]::Find($title, $owner))
if ($boxes.Count -ne 1) { throw "Expected one native box titled '$title' in process $owner, found $($boxes.Count)." }
$box = $boxes[0]
# WM_COMMAND IDOK, then TDM_CLICK_BUTTON for Electron's first custom button.
foreach ($attempt in @(@(0x0111, 1), @(0x0466, 100))) {
    [UiTestBox]::Press($box, $title, $owner, $attempt[0], $attempt[1])
    Start-Sleep -Milliseconds 700
    if (-not [UiTestBox]::Matches($box, $title, $owner)) { exit 0 }
}
throw "The native box titled '$title' did not close."
`;

async function mainProcessId(ctx) {
    const snapshot = await ctx.app.main.runtime.processes;
    const main = snapshot.processes.find((entry) => entry.type === "Browser");
    if (!Number.isInteger(main?.pid) || main.pid <= 0) throw new Error("The test app did not report its main process id.");
    return main.pid;
}

async function pressOk(title, processId) {
    await promisify(execFile)("powershell.exe",
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(PRESS_OK_SCRIPT, "utf16le").toString("base64")],
        { env: { ...process.env, UITEST_BOX_TITLE: title, UITEST_BOX_PID: String(processId) }, windowsHide: true, timeout: 30000 });
}

const boxOpen = (ctx) => ctx.call("windows[0].nativeDialog.open", undefined, DIALOG);
const waitForBox = (ctx, open) => ctx.waitFor("windows[0].nativeDialog.open", (value) => value === open,
    { dialog: true, timeout: BOX_TIMEOUT_MS });
const dismissBox = (ctx) => ctx.call("windows[0].nativeDialog.dismiss", [], DIALOG);

/** The page's dialog records. `dialogs()` is passive: it neither answers a dialog nor renews the automation window. */
async function records(ctx, page) {
    return (await ctx.app.withOptions(DIALOG).pages[page.id].editor.dialogs()).dialogs;
}

const waitForRecords = (ctx, page, predicate) => ctx.waitFor(() => records(ctx, page), predicate, { timeout: BOX_TIMEOUT_MS });
const resultText = (page) => page.editor.evaluate("document.querySelector('#result').textContent");

async function captureError(operation) {
    try { await operation(); }
    catch (error) { return error; }
    return undefined;
}

async function withFixturePage(ctx, run) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "dialogs-user.html"));
    try {
        await run(page);
    } finally {
        try {
            for (let attempt = 0; attempt < 3 && await boxOpen(ctx); attempt += 1) await dismissBox(ctx);
            await ctx.app.withOptions(DIALOG).pages[page.id].editor.dialogs({ policy: "dismiss" });
        } catch { /* cleanup must not hide the test's own error */ }
        await closeBrowserPage(ctx, page);
    }
}

const options = { requires: ["windows", "launch"] };

export default [
    test("a confirm the user accepts does not block the next automation call", async (ctx) => {
        const processId = await mainProcessId(ctx);
        await withFixturePage(ctx, async (page) => {
            await page.editor.evaluate(`armConfirm(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            await pressOk(new URL(fixturePage(ctx, "automation", "dialogs-user.html")).origin, processId);
            await waitForBox(ctx, false);
            ctx.expect(await resultText(page)).toBe("true");
            ctx.expect((await records(ctx, page)).at(-1).disposition).toBe("accepted");
        });
    }, options),

    test("a confirm the user dismisses under the manual policy does not block the tab", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            await page.editor.dialogs({ policy: "manual" });
            await page.editor.evaluate(`armConfirm(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            await dismissBox(ctx);
            await waitForBox(ctx, false);
            ctx.expect(await resultText(page)).toBe("false");
            ctx.expect((await records(ctx, page)).at(-1).disposition).toBe("dismissed");
            ctx.expect(await page.editor.snapshot()).toContain("was dismissed");
            const error = await captureError(() => page.editor.handleDialog(true));
            ctx.expect(error?.message).toContain("No pending JavaScript dialog");
        });
    }, options),

    test("automation answers dialogs under accept, dismiss and manual and the next call works", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            for (const [policy, result] of [["accept", "true"], ["dismiss", "false"]]) {
                await page.editor.dialogs({ policy });
                await page.editor.click("#confirm");
                ctx.expect(await resultText(page)).toBe(result);
            }
            await page.editor.dialogs({ policy: "manual" });
            const click = page.editor.click("#confirm");
            await waitForRecords(ctx, page, (value) => value.at(-1)?.disposition === "pending");
            await page.editor.handleDialog(true);
            await click;
            ctx.expect(await resultText(page)).toBe("true");
            ctx.expect((await records(ctx, page)).at(-1).disposition).toBe("accepted");
        });
    }, options),

    test("a second dialog the guard answers itself does not stay pending", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            await page.editor.evaluate(`armTwo(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            const open = await waitForRecords(ctx, page, (value) => value.length === 2 && value[1].disposition !== "pending");
            ctx.expect(open.map((record) => record.disposition)).toEqual(["pending", "dismissed"]);
            for (let attempt = 0; attempt < 3 && await boxOpen(ctx); attempt += 1) await dismissBox(ctx);
            await waitForBox(ctx, false);
            ctx.expect(await page.editor.evaluate("1 + 1")).toBe(2);
            ctx.expect((await records(ctx, page)).map((record) => record.disposition)).toEqual(["dismissed", "dismissed"]);
        });
    }, options),

    // A reload does not cancel the box of a waiting page; a commit in another process (cross-site) does.
    test("going back to another site while the box is open closes the record", async (ctx) => {
        await withFixturePage(ctx, async (page) => {
            const url = fixturePage(ctx, "automation", "dialogs-user.html");
            for (const target of [url.replace("//127.0.0.1", "//localhost"), url]) {
                await page.editor.navigate(target);
                await ctx.waitFor(() => page.editor.evaluate("`${location.origin} ${typeof armConfirm}`"),
                    (value) => value === `${new URL(target).origin} function`, { timeout: BOX_TIMEOUT_MS });
            }
            await page.editor.evaluate(`armConfirm(${ARM_DELAY_MS})`);
            await waitForBox(ctx, true);
            await ctx.call("window.screen.click", ['[data-name="toolbar-back"]'], DIALOG);
            await waitForBox(ctx, false);
            await waitForRecords(ctx, page, (value) => value.at(-1)?.disposition === "dismissed");
            ctx.expect(await resultText(page)).toBe("");
        });
    }, options),
];
