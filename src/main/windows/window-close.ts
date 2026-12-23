import type { WindowCloseResolution } from "../../ipc/api-types";
import type { WindowReadiness } from "./window-readiness";

/** Limits of the close handshake (ms). */
const CLOSE_LIMITS = {
    /** A starting window is asked once it is ready; after this it is asked anyway. */
    startupMs: 30_000,
    /** An asked renderer that does not answer is hung. */
    silenceMs: 2_000,
    /** One saving step, until the next "saving" answer. Longer than every step limit of the renderer. */
    savingStepMs: 40_000,
} as const;

type ClosePhase = "idle" | "starting" | "asked" | "saving" | "prompting";

export interface WindowCloseHost {
    readiness: WindowReadiness;
    /** Send `eBeforeQuit`. */
    ask(): void;
    /** Close the window without its renderer. */
    destroy(): void;
}

/**
 * The close handshake of one window.
 *
 * A renderer that does not answer, and a window without a renderer, are destroyed. That does not go through
 * `openWindows.setCanQuit`, so the close-to-tray setting is not honoured: hiding a frozen window behind the
 * tray icon would look like a working background app until the user clicks it.
 */
export class WindowClose {
    private phase: ClosePhase = "idle";
    private timer: ReturnType<typeof setTimeout> | undefined;
    private startup: AbortController | undefined;

    constructor(private readonly host: WindowCloseHost) {}

    request(): void {
        if (this.phase === "prompting") this.ask();
        else if (this.phase === "idle") {
            if (this.host.readiness.isGone) this.host.destroy();
            else if (this.host.readiness.isReady) this.ask();
            else this.askWhenReady();
        }
    }

    /** The renderer's answer. `true`: the window may now be closed or hidden. */
    answer(outcome: WindowCloseResolution["outcome"]): boolean {
        if (this.phase === "idle" || this.phase === "starting") return false;
        if (outcome === "saving") {
            this.enter("saving");
            this.timer = setTimeout(() => this.host.destroy(), CLOSE_LIMITS.savingStepMs);
            return false;
        }
        if (outcome === "prompting") {
            // The user is being asked: no limit.
            this.enter("prompting");
            return false;
        }
        this.enter("idle");
        return outcome === "close";
    }

    /** The document that was asked is gone; its successor is asked again. */
    documentReplaced(): void {
        if (this.phase !== "idle" && this.phase !== "starting") this.askWhenReady();
    }

    rendererGone(): void {
        if (this.phase !== "idle") this.host.destroy();
    }

    end(): void {
        this.enter("idle");
    }

    private enter(phase: ClosePhase): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        this.startup?.abort();
        this.startup = undefined;
        this.phase = phase;
    }

    private ask(): void {
        this.enter("asked");
        this.timer = setTimeout(() => this.host.destroy(), CLOSE_LIMITS.silenceMs);
        this.host.ask();
    }

    private askWhenReady(): void {
        this.enter("starting");
        const startup = new AbortController();
        this.startup = startup;
        const proceed = (): void => {
            if (startup.signal.aborted) return;
            if (this.host.readiness.isGone) this.host.destroy();
            // A renderer that never reported ready can still save.
            else this.ask();
        };
        this.host.readiness.wait({ timeoutMs: CLOSE_LIMITS.startupMs, signal: startup.signal }).then(proceed, proceed);
    }
}
