import type { BrowserWindow } from "electron";

/** Focus order of the app windows: a higher rank means focused more recently; a never-focused window has rank 0. */
export class WindowFocusHistory {
    private sequence = 0;
    private readonly ranks = new Map<number, number>();

    track(window: BrowserWindow): void {
        const id = window.id;
        window.on("focus", () => this.ranks.set(id, ++this.sequence));
        window.once("closed", () => this.ranks.delete(id));
    }

    rank(windowId: number): number {
        return this.ranks.get(windowId) ?? 0;
    }
}
