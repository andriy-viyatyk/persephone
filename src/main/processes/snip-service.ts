import { nativeImage } from "electron";
import { appLifecycle } from "../app/app-lifecycle";
import { allowForegroundHandover } from "../os/windows-foreground";
import { openWindows } from "../windows/open-windows";
import { getPlatformFeature } from "../../shared/platform-features";
import { nativeHelperProblem, runNativeHelper } from "./native-helper";

let snipRunning = false;
let abortSnip: (() => void) | undefined;
appLifecycle.onQuitStarted(() => abortSnip?.());

/**
 * The PNG data URL of the marked area, or `null` when the user cancels or a snip is already open.
 * Rejects when the capture program fails. With `hideWindows` false ("Snip Persephone") every window
 * stays, so the user can snip Persephone's own content.
 */
export async function startScreenSnip(hideWindows: boolean): Promise<string | null> {
    if (!getPlatformFeature("screen.snip").available) return null;
    // A second snip does nothing and leaves the windows to the first one.
    if (snipRunning || appLifecycle.isQuitting) return null;
    snipRunning = true;
    const abort = new AbortController();
    let restore: (() => void) | undefined;
    const restoreWindows = (): void => {
        const run = restore;
        restore = undefined;
        run?.();
    };
    abortSnip = () => {
        abort.abort();
        restoreWindows();
    };
    try {
        allowForegroundHandover(); // before hiding, while Persephone is still in front
        if (hideWindows) {
            restore = openWindows.hideVisibleWindows();
            // Give Windows time to hide the windows and repaint the desktop.
            await new Promise((r) => setTimeout(r, 200));
        }
        // The runner answers "stopped" when a quit came during the wait.
        const result = await runNativeHelper([], { signal: abort.signal, showWindow: true });
        if (result.kind === "stopped") return null;
        const problem = nativeHelperProblem(result);
        if (problem) throw new Error(`${problem}.`);
        if (result.kind !== "exited" || result.stdout.length === 0) return null; // cancel
        const image = nativeImage.createFromBuffer(result.stdout);
        if (image.isEmpty()) throw new Error("persephone-snip returned no picture.");
        return image.toDataURL();
    } finally {
        restoreWindows();
        snipRunning = false;
        abortSnip = undefined;
    }
}
