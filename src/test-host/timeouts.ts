import type { Timeouts } from "./client.js";

/** Base timeouts at `--timeout-scale 1`, in ms. `createHostTimeouts` scales every one; nothing in the host adds its own fallback. */
const HOST_BASE_TIMEOUTS = {
    /** The app's MCP server must accept a connection (McpClient.connect deadline); also a test file's baseline page read, the first renderer read after a launch. */
    startup: 30_000,
    /** One MCP call, and the failure-bundle diagnostics reads; equal to the app's default bridge window (DEFAULT_BRIDGE_TIMEOUT_MS). */
    request: 30_000,
    /** ctx.waitFor / expect.poll and the ctx.openBrowser navigation when no timeout is given; equals the automation default wait. */
    wait: 10_000,
    /** Interval between polls of ctx.waitFor / expect.poll and between attention-read retries. */
    poll: 200,
    /** Reading the page list and removing init scripts while closing pages after a test or file (best effort, must not stall the run). */
    cleanup: 3_000,
    /** Each stage of stopping the app (close the client, wait for exit, wait for output streams). */
    shutdown: 5_000,
    /** One failure screenshot. */
    screenshot: 5_000,
    /** launchSecondInstance: a second instance hands its arguments to the running app and exits. */
    secondInstance: 15_000,
} as const;

// Waits the host does not scale: a human answering a prompt, protocol slack, a fixed retry cap.
/** How often the runner asks again while the user has not answered a page-adoption consent prompt. */
export const ADOPTION_POLL_INTERVAL_MS = 500;
/** How long the runner waits for that answer before the test fails; a person answers, so it is not scaled. */
export const ADOPTION_PROMPT_TIMEOUT_MS = 120_000;
/** ctx.openBrowser: the call deadline is the navigation timeout plus this, so the navigation's own error arrives first. */
export const NAVIGATION_CALL_SLACK_MS = 1_000;
/** A follow-up `script.result` asks the app to answer this long before the call's own deadline. */
export const PENDING_FOLLOW_MARGIN_MS = 1_000;
/** How long a failed request waits to learn whether the app has exited. */
export const APP_EXIT_SETTLE_MS = 1_000;
/** McpClient.connect retry delay is `min(poll, this)`: a high --timeout-scale must not slow connection retries. */
export const CONNECT_RETRY_MAX_MS = 200;

export function createHostTimeouts(scale = 1): Timeouts {
    if (!Number.isFinite(scale) || scale <= 0) throw new TypeError("--timeout-scale must be a positive finite number.");
    const scaled = (key: keyof typeof HOST_BASE_TIMEOUTS): number => scaleTimeout(HOST_BASE_TIMEOUTS[key], scale);
    return { startup: scaled("startup"), request: scaled("request"), wait: scaled("wait"), poll: scaled("poll"), cleanup: scaled("cleanup"), shutdown: scaled("shutdown"), screenshot: scaled("screenshot"), secondInstance: scaled("secondInstance"), scale };
}

export function scaleTimeout(milliseconds: number, scale: number): number {
    if (milliseconds === 0) return 0;
    return Math.min(2_147_483_647, Math.max(1, Math.round(milliseconds * scale)));
}
