// Win32 input on the native windows of the test instance. Every script is bound to the process id of the
// test instance's own main process; no window of any other process is ever touched.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const WINDOW_TYPE = `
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
    public static bool Matches(IntPtr window, string className, string title, bool contains, uint processId) {
        uint owner;
        GetWindowThreadProcessId(window, out owner);
        if (owner != processId || !IsWindowVisible(window)) return false;
        var name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        var text = new StringBuilder(1024);
        GetWindowText(window, text, text.Capacity);
        if (name.ToString() != className) return false;
        return contains ? text.ToString().Contains(title) : text.ToString() == title;
    }
    public static IntPtr[] Find(string className, string title, bool contains, uint processId) {
        var found = new List<IntPtr>();
        EnumWindows((window, param) => { if (Matches(window, className, title, contains, processId)) found.Add(window); return true; }, IntPtr.Zero);
        return found.ToArray();
    }
    public static void Press(IntPtr window, string className, string title, bool contains, uint processId, uint message, int button) {
        if (Matches(window, className, title, contains, processId)) PostMessage(window, message, new IntPtr(button), IntPtr.Zero);
    }
}
'@
$title = $env:UITEST_BOX_TITLE
$owner = [uint32]$env:UITEST_BOX_PID

# Waits up to 10 s for the window, then demands exactly one.
function Wait-UiTestWindow($className, $contains) {
    for ($step = 0; $step -lt 50; $step++) {
        $found = @([UiTestBox]::Find($className, $title, $contains, $owner))
        if ($found.Count -gt 0) { break }
        Start-Sleep -Milliseconds 200
    }
    if ($found.Count -ne 1) { throw "Expected one $className window titled '$title' in process $owner, found $($found.Count)." }
    $found[0]
}
`;

const PRESS_SCRIPT = `${WINDOW_TYPE}
$box = Wait-UiTestWindow '#32770' $false
# WM_COMMAND with the standard id, and TDM_CLICK_BUTTON with Electron's custom button id. A "Cancel" label is a
# standard button. A first button with another label is a custom one, and IDOK would close such a box as
# cancelled, so its custom id goes first.
$attempts = if ($env:UITEST_BOX_BUTTON -eq 'second') { @(@(0x0111, 2), @(0x0466, 101)) } else { @(@(0x0466, 100), @(0x0111, 1)) }
foreach ($attempt in $attempts) {
    [UiTestBox]::Press($box, '#32770', $title, $false, $owner, $attempt[0], $attempt[1])
    Start-Sleep -Milliseconds 700
    if (-not [UiTestBox]::Matches($box, '#32770', $title, $false, $owner)) { exit 0 }
}
throw "The native box titled '$title' did not close."
`;

// WM_CLOSE is what the title-bar X sends.
const CLOSE_SCRIPT = `${WINDOW_TYPE}
$window = Wait-UiTestWindow 'Chrome_WidgetWin_1' $true
[UiTestBox]::Press($window, 'Chrome_WidgetWin_1', $title, $true, $owner, 0x0010, 0)
`;

export async function mainProcessId(ctx) {
    const snapshot = await ctx.app.main.runtime.processes;
    const main = snapshot.processes.find((entry) => entry.type === "Browser");
    if (!Number.isInteger(main?.pid) || main.pid <= 0) throw new Error("The test app did not report its main process id.");
    return main.pid;
}

async function runScript(script, title, processId, env = {}) {
    if (!Number.isInteger(processId) || processId <= 0) throw new Error("A test instance process id is required.");
    await promisify(execFile)("powershell.exe",
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
        { env: { ...process.env, ...env, UITEST_BOX_TITLE: title, UITEST_BOX_PID: String(processId) }, windowsHide: true, timeout: 30000 });
}

/** Press the first or second button of the native message box titled `title`. */
export const pressBoxButton = (title, processId, button) => runScript(PRESS_SCRIPT, title, processId, { UITEST_BOX_BUTTON: button });

export const pressOk = (title, processId) => pressBoxButton(title, processId, "first");

/** The title-bar X of the one Persephone window whose title contains `titlePart`. */
export const closeWindowByTitle = (titlePart, processId) => runScript(CLOSE_SCRIPT, titlePart, processId);
