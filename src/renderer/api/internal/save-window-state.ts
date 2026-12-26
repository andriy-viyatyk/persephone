import { pages } from "../pages";
import { windowRecording } from "../window/window-recording";
import { appWindow } from "../window/window";
import { flushDataFiles } from "../data-files";
import { errMessage } from "../../../shared/utils";

/** The longest the window waits for its recording and for its pages before it closes anyway. */
const RECORDING_LIMIT_MS = 30_000;
const SAVE_LIMIT_MS = 30_000;

/**
 * Save page state in the same order used before shutdown. `onStep` is called before each step; a close
 * reports it to main, so every step here must be shorter than main's limit for one step.
 */
export async function saveWindowStateForShutdown(onStep: () => void = () => {}): Promise<void> {
    onStep();
    try {
        await endRecording();
    } catch (error: unknown) {
        console.warn("Failed to end the window recording:", errMessage(error));
    }
    try {
        if (!appWindow.isEphemeral) {
            onStep();
            await savePages(onStep);
        }
    } finally {
        // Last: settings and other data files, also of a board window, which has no pages to save.
        onStep();
        await flushDataFiles();
    }
}

async function endRecording(): Promise<void> {
    const { status } = windowRecording.state;
    if (status === "idle") return;
    const ended = status === "ready" ? windowRecording.cancel() : windowRecording.stop("window-close");
    await withLimit(Promise.resolve(ended), RECORDING_LIMIT_MS, "Finishing the recording timed out.");
}

async function savePages(onStep: () => void): Promise<void> {
    try {
        const results = await withLimit(
            Promise.allSettled(pages.state.get().pages.map((page) => page.saveState())),
            SAVE_LIMIT_MS,
            "Saving unsaved changes timed out.",
        );
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
    } finally {
        // Written also after a failure; no second flush, so a hung write cannot hang this.
        onStep();
        await pages.persistence.writeState();
    }
}

async function withLimit<T>(work: Promise<T>, limitMs: number, message: string): Promise<T> {
    let limit: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => {
                limit = setTimeout(() => reject(new Error(message)), limitMs);
            }),
        ]);
    } finally {
        clearTimeout(limit);
    }
}
