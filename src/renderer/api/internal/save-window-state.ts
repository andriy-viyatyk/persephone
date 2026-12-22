import { pages } from "../pages";
import { windowRecording } from "../window-recording";
import { appWindow } from "../window";

/** A draft write longer than this tells main to stop its 2 s "renderer does not answer" timer. */
const SLOW_SAVE_MS = 1000;
/** The longest the window waits for its pages before it closes anyway. */
const SAVE_LIMIT_MS = 30_000;

/** Save page state in the same order used before shutdown. */
export async function saveWindowStateForShutdown(): Promise<void> {
    if (windowRecording.state.status === "recording" || windowRecording.state.status === "paused") {
        await windowRecording.stop("window-close");
    } else if (windowRecording.state.status === "ready") {
        await windowRecording.cancel();
    }
    if (appWindow.isEphemeral) return;
    const slow = setTimeout(() => appWindow.resolveWindowClose("prompting"), SLOW_SAVE_MS);
    let limit: ReturnType<typeof setTimeout> | undefined;
    try {
        const saved = Promise.allSettled(pages.state.get().pages.map((page) => page.saveState()));
        const results = await Promise.race([
            saved,
            new Promise<never>((_, reject) => {
                limit = setTimeout(() => reject(new Error("Saving unsaved changes timed out.")), SAVE_LIMIT_MS);
            }),
        ]).finally(() => clearTimeout(limit));
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
    } finally {
        clearTimeout(slow);
        // Written also after a failure; no second flush, so a hung write cannot hang this.
        await pages.persistence.writeState();
    }
}
