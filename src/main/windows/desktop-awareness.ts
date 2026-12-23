import { powerMonitor, type BrowserWindow } from "electron";
import { openWindows } from "./open-windows";
import { unseenMode } from "./unseen-mode";
import { isLinux } from "../../shared/platform";
import { watchLinuxSessionLock } from "./desktop-awareness-linux";
import { virtualDesktopManager } from "./virtual-desktop-manager";
import { getPlatformFeature } from "../../shared/platform-features";
import { errMessage } from "../../shared/utils";

/** Idle threshold passed to getSystemIdleState; only its "locked" answer is used. */
const IDLE_THRESHOLD_SECONDS = 60;

interface VirtualDesktopVisibilityProbe {
    isOnCurrentDesktop(window: BrowserWindow): boolean;
}

function createProductionDesktopProbe(): VirtualDesktopVisibilityProbe | undefined {
    if (!getPlatformFeature("desktop.virtualPlacement").available) return undefined;
    return {
        isOnCurrentDesktop: (window) => {
            try {
                return virtualDesktopManager.isOnCurrentDesktop(window);
            } catch (error) {
                console.warn(`[test-desktop] Visibility probe failed; using lock/minimized/shown fallback: ${errMessage(error)}`);
                return true;
            }
        },
    };
}

/** Owns the process-wide session lock state and derives each window's desktop visibility live. */
export class DesktopAwarenessService {
    private lockedValue = false;
    private started = false;
    private virtualDesktopProbe: VirtualDesktopVisibilityProbe | undefined;
    private stopLinuxWatch: (() => void) | undefined;

    private readonly onLockScreen = (): void => this.setLocked(true);
    private readonly onUnlockScreen = (): void => this.setLocked(false);

    get locked(): boolean {
        return this.lockedValue;
    }

    private sampleLocked(): boolean {
        return powerMonitor.getSystemIdleState(IDLE_THRESHOLD_SECONDS) === "locked";
    }

    start(): void {
        if (this.started) return;
        this.started = true;
        this.virtualDesktopProbe = createProductionDesktopProbe();
        this.lockedValue = this.sampleLocked();
        if (isLinux) {
            this.stopLinuxWatch = watchLinuxSessionLock(() => this.sampleLocked(), (locked) => this.setLocked(locked));
            return;
        }
        powerMonitor.on("lock-screen", this.onLockScreen);
        powerMonitor.on("unlock-screen", this.onUnlockScreen);
    }

    dispose(): void {
        if (this.started) {
            this.stopLinuxWatch?.();
            this.stopLinuxWatch = undefined;
            powerMonitor.removeListener("lock-screen", this.onLockScreen);
            powerMonitor.removeListener("unlock-screen", this.onUnlockScreen);
        }
        this.virtualDesktopProbe = undefined;
        this.started = false;
    }

    /** Without a probe (feature unavailable), visibility covers lock, minimized, and shown state only. */
    isDesktopVisible(window: BrowserWindow | undefined): boolean {
        if (!window || window.isDestroyed() || this.lockedValue || window.isMinimized() || !window.isVisible()) {
            return false;
        }
        return this.virtualDesktopProbe?.isOnCurrentDesktop(window) ?? true;
    }

    isDesktopVisibleForIndex(index: number): boolean {
        const window = openWindows.findWindowDataByIndex(index)?.window?.window;
        return this.isDesktopVisible(window);
    }

    private setLocked(locked: boolean): void {
        if (this.lockedValue === locked) return;
        this.lockedValue = locked;
        openWindows.send("eSessionLockChanged", {
            locked,
            unseenModeEnabled: unseenMode.enabled,
            text: this.getLockMessage(locked, unseenMode.enabled),
        });
    }

    private getLockMessage(locked: boolean, unseenModeEnabled: boolean): string {
        if (locked) {
            return "Session locked; without unseen mode, animation frames stop (and anything waiting for them) and timers slow to about 1 s. "
                + "OS clipboard, native file dialogs, real OS focus, and global hotkeys remain unavailable in every mode. "
                + `main.unseenMode.enabled is ${unseenModeEnabled}; call main.unseenMode.enable with args: [] to keep frames and timers running.`;
        }
        return "Session unlocked; main.session.locked is false, desktopVisible still depends on the window's minimized/virtual-desktop state, "
            + "and Linux workspace visibility is not detected. "
            + `main.unseenMode.enabled remains ${unseenModeEnabled}.`;
    }
}

export const desktopAwareness = new DesktopAwarenessService();
