import { screen, type BrowserWindow } from "electron";
import { appStateStore } from "../storage/app-state-store";
import { BoardRoot } from "../../shared/board/board-root";
import { boardWindowStateKey } from "../board/board-root-hashes";
import { windowPlatformPolicy } from "./window-platform-policy";

/** The persisted window bounds; the shape is stored in `appState.json` (older versions: `config.json`) and must not change. */
export interface WindowBounds {
    width: number;
    height: number;
    x?: number;
    y?: number;
}

const DEFAULT_SIZE = { width: 1024, height: 680 };
/** Where a dropped tab's window starts relative to the cursor: centered horizontally, 16 px below. */
const DROP_OFFSET_Y = 16;

function isWindowBounds(value: unknown): value is WindowBounds {
    if (value === null || typeof value !== "object") return false;
    const { width, height, x, y } = value as Record<string, unknown>;
    const isSize = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0;
    const isPosition = (n: unknown) => n === undefined || Number.isFinite(n);
    return isSize(width) && isSize(height) && isPosition(x) && isPosition(y);
}

/** Moves and shrinks bounds so the window stays reachable on the current display layout. */
export function fitToDisplay(bounds: WindowBounds): WindowBounds {
    if (bounds.x === undefined || bounds.y === undefined) {
        return bounds;
    }

    const displays = screen.getAllDisplays();
    const headerHeight = 40;
    const minVisibleArea = 100;

    // Find which display the window is on (based on center point)
    const centerX = bounds.x + Math.floor(bounds.width / 2);
    const centerY = bounds.y + Math.floor(bounds.height / 2);

    let targetDisplay = displays.find((display) => {
        const { x, y, width, height } = display.bounds;
        return (
            centerX >= x &&
            centerX < x + width &&
            centerY >= y &&
            centerY < y + height
        );
    });

    // If center is not on any display, use primary display
    if (!targetDisplay) {
        targetDisplay = screen.getPrimaryDisplay();
    }

    const {
        x: displayX,
        y: displayY,
        width: displayWidth,
        height: displayHeight,
    } = targetDisplay.workArea;

    let newX = bounds.x;
    let newY = bounds.y;
    let newWidth = bounds.width;
    let newHeight = bounds.height;

    // If window is too large for the display, shrink it to fit
    if (newWidth > displayWidth) {
        newWidth = displayWidth;
        newX = displayX;
    }
    if (newHeight > displayHeight) {
        newHeight = displayHeight;
        newY = displayY;
    }

    // Ensure header is visible (top of window must be below top of work area)
    if (newY < displayY) {
        newY = displayY;
    }

    // Ensure header doesn't go below the bottom of the screen
    if (newY + headerHeight > displayY + displayHeight) {
        newY = displayY + displayHeight - headerHeight;
    }

    // Ensure enough of the window is visible horizontally (left side)
    if (newX + minVisibleArea > displayX + displayWidth) {
        newX = displayX + displayWidth - minVisibleArea;
    }

    // Ensure enough of the window is visible horizontally (right side)
    if (newX + newWidth < displayX + minVisibleArea) {
        newX = displayX + minVisibleArea - newWidth;
    }

    return {
        x: newX,
        y: newY,
        width: newWidth,
        height: newHeight,
    };
}

/** How one window gets, keeps and re-validates its size and position (the Linux policy is applied here only). */
export class WindowGeometry {
    private readonly storeKey: string;

    constructor(boardRoot?: string) {
        this.storeKey = boardRoot ? boardWindowStateKey(BoardRoot.from(boardRoot)) : "windowState";
    }

    /** The bounds the window opens with: saved bounds, a drop position when one is given, fitted to the displays. */
    initialBounds(position?: { x: number; y: number }): WindowBounds {
        const bounds = this.read();
        if (!windowPlatformPolicy.useWindowPosition) return bounds;
        if (position) {
            bounds.x = position.x - Math.floor(bounds.width / 2);
            bounds.y = position.y - DROP_OFFSET_Y;
        }
        return fitToDisplay(bounds);
    }

    /** `BrowserWindow` constructor options for these bounds; no position where the policy does not use one. */
    windowOptions(bounds: WindowBounds): { width: number; height: number; x?: number; y?: number } {
        return {
            width: bounds.width,
            height: bounds.height,
            ...(windowPlatformPolicy.useWindowPosition ? { x: bounds.x, y: bounds.y } : {}),
        };
    }

    /** Defers the first show to `ready-to-show` where the policy says so; pairs with `showIfNotDeferred`. */
    deferShowUntilReady(window: BrowserWindow, bounds: WindowBounds): void {
        if (!windowPlatformPolicy.waitForReadyToShow) return;
        window.once("ready-to-show", () => {
            if (window.isDestroyed()) return;
            window.setSize(bounds.width, bounds.height);
            window.show();
        });
    }

    /** Shows now where `deferShowUntilReady` did not defer. Call after the renderer document starts loading. */
    showIfNotDeferred(window: BrowserWindow): void {
        if (!windowPlatformPolicy.waitForReadyToShow) window.show();
    }

    /** Re-checks a live window against the current display layout (VM disconnect, dock/undock). */
    refit(window: BrowserWindow): void {
        if (!windowPlatformPolicy.useWindowPosition) return;
        const current = window.getBounds();
        const fixed = fitToDisplay(current);
        if (fixed.x !== current.x || fixed.y !== current.y || fixed.width !== current.width || fixed.height !== current.height) {
            window.setBounds(fixed);
        }
    }

    /** Persists the window's bounds; skips maximized and fullscreen windows. */
    save(window: BrowserWindow | null | undefined): void {
        // A fullscreen window (a video in a browser page) has the display's size; saving it
        // would restore the next launch as a screen-sized ordinary window.
        if (!window || window.isDestroyed() || window.isMaximized() || window.isFullScreen()) return;
        const bounds = window.getBounds();
        if (windowPlatformPolicy.saveWindowPosition) {
            appStateStore.set(this.storeKey, { width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y });
        } else {
            // Linux applies size only: keep any earlier x/y in the store, never write a new position.
            const previous = this.read();
            appStateStore.set(this.storeKey, { ...previous, width: bounds.width, height: bounds.height });
        }
    }

    /** A stored value with a wrong shape must not reach `BrowserWindow`, which throws on it. */
    private read(): WindowBounds {
        const stored = appStateStore.get<unknown>(this.storeKey);
        return isWindowBounds(stored) ? stored : { ...DEFAULT_SIZE };
    }
}
