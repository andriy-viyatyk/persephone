const { ipcRenderer } = require("electron"); // eslint-disable-line @typescript-eslint/no-var-requires
import { BrowserChannel, type PageDialogRecord, type PageEventsSnapshot } from "../../ipc/browser-ipc";

/** A browser tab that an operation of one forwarded run drove. */
export interface IDrivenPage {
    /** CDP registration key of the tab. */
    key: string;
    pageId: string;
    tabId: string;
    isActiveTab(): boolean;
}

/** A dialog that stays for the agent on a driven tab. `message` is text of the web page. */
export interface IWaitingPageDialog {
    page: IDrivenPage;
    type: string;
    message: string;
}

const listeners = new Set<(key: string) => void>();
let listening = false;

/** One IPC listener for the window, not one per call. */
function onPageDialogWaiting(listener: (key: string) => void): () => void {
    if (!listening) {
        listening = true;
        ipcRenderer.on(BrowserChannel.pageDialogWaiting, (_event: unknown, key: string) => {
            for (const each of listeners) each(key);
        });
    }
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** A closed page cannot be read; it has no dialog to report. */
async function readWaitingDialog(key: string): Promise<PageDialogRecord | undefined> {
    try {
        const events: PageEventsSnapshot = await ipcRenderer.invoke(BrowserChannel.getPageEvents, key);
        if (events.policy !== "manual") return undefined;
        return events.dialogs.findLast(dialog => dialog.disposition === "pending" && dialog.type !== "beforeunload");
    } catch {
        return undefined;
    }
}

/** The browser tabs that one forwarded run drove, and whether one of them has a waiting dialog. */
export class PageDialogScope {
    private readonly pages = new Map<string, IDrivenPage>();

    add(page: IDrivenPage): void {
        this.pages.set(page.key, page);
    }

    /**
     * Reports once a dialog of a driven tab that still waits `graceMs` after it was seen: one that waits now, or one
     * that main announces later. Returns the disposer; nothing is reported after it.
     */
    watch(graceMs: number, report: (dialog: IWaitingPageDialog) => void): () => void {
        const timers = new Set<ReturnType<typeof setTimeout>>();
        let done = false;
        const inspect = (key: string): void => {
            if (!this.pages.has(key)) return;
            const timer = setTimeout(() => {
                timers.delete(timer);
                void readWaitingDialog(key).then((dialog) => {
                    const page = this.pages.get(key);
                    if (done || !dialog || !page) return;
                    done = true;
                    report({ page, type: dialog.type, message: dialog.message });
                });
            }, graceMs);
            timers.add(timer);
        };
        const unsubscribe = onPageDialogWaiting(inspect);
        for (const key of this.pages.keys()) inspect(key);
        return () => {
            done = true;
            unsubscribe();
            for (const timer of timers) clearTimeout(timer);
        };
    }
}
