import type { BrowserWindow } from "electron";

/**
 * Windows the web-app test runner created itself (`windows.createTestWindow`, a newly created named test
 * window). Pages there are the run's own: adopting them for test access needs no user prompt.
 */
const runnerWindows = new WeakSet<BrowserWindow>();

export function markRunnerWindow(window: BrowserWindow | undefined): void {
    if (window && !window.isDestroyed()) runnerWindows.add(window);
}

export function isRunnerWindow(window: BrowserWindow | null | undefined): boolean {
    return !!window && runnerWindows.has(window);
}
