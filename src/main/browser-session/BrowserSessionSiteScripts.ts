import { codedError } from "../../shared/coded-error";
import { browserSessions } from "./BrowserSessionService";

/** Per-session site-script readers: the session renderer pulls the text from here on every injection. */
class BrowserSessionSiteScripts {
    private readonly readers = new Map<string, () => Promise<string>>();

    constructor() {
        browserSessions.subscribe((event) => {
            if (event.type === "close") this.readers.delete(event.state.id);
        });
    }

    /** Remembers how to read this session's script, then asks the session renderer to attach it on every declared host. */
    async attach(ownerId: string, sessionId: string, name: string, readSource: () => Promise<string>): Promise<void> {
        this.readers.set(sessionId, readSource);   // a reader exists before the renderer can ask for it
        try {
            await browserSessions.requestPage(ownerId, sessionId, "browserSessionAttachScript", {
                hosts: browserSessions.get(ownerId, sessionId).hosts,
                name,
            });
        } catch (error: unknown) {
            this.readers.delete(sessionId);
            throw error;
        }
    }

    /** The endpoint's answer; not-found for a session without a script. */
    read(sessionId: string): Promise<string> {
        const reader = this.readers.get(sessionId);
        if (!reader) return Promise.reject(codedError("not-found", "This browser session has no site script."));
        return reader();
    }
}

export const browserSessionSiteScripts = new BrowserSessionSiteScripts();
