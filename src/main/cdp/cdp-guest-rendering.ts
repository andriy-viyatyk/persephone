/**
 * A minimized window draws nothing, and then input on a browser guest waits seconds for each step and a wheel or a
 * `role=` query is never answered. For the time of an automation operation in a minimized window the guest is not
 * throttled. No other window state is touched. The page sees itself visible meanwhile, so an operation that only reads
 * it as it is (`evaluate`) wakes nothing.
 */
import { BrowserWindow, type WebContents } from "electron";

/** The operations that run on one key, and the guests that they took out of throttling. */
interface IRenderingHold { count: number; unthrottled: Set<WebContents> }

const holds = new Map<string, IRenderingHold>();

/**
 * Every call is paired with one `releaseGuestRendering`, also when the window is not minimized, or when the operation
 * wakes no guest (`contents` is undefined).
 */
export function holdGuestRendering(key: string, contents: WebContents | undefined, host: WebContents): void {
    const hold = holds.get(key) ?? { count: 0, unthrottled: new Set<WebContents>() };
    holds.set(key, hold);
    hold.count++;
    if (!contents || contents.isDestroyed() || !BrowserWindow.fromWebContents(host)?.isMinimized()) return;
    // Unthrottled already (another operation, unseen mode): nothing to give back.
    if (contents.backgroundThrottling === false) return;
    contents.setBackgroundThrottling(false);
    hold.unthrottled.add(contents);
}

export function releaseGuestRendering(key: string): void {
    const hold = holds.get(key);
    if (!hold || --hold.count > 0) return;
    holds.delete(key);
    for (const contents of hold.unthrottled) {
        if (!contents.isDestroyed()) contents.setBackgroundThrottling(true);
    }
}
