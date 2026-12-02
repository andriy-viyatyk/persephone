import { TOneState } from "../../core/state/state";
import type { BrowserSessionEvent, BrowserSessionState } from "../../../shared/browser-session/browser-session-types";
import { browserSessions } from "../browser-sessions";

export interface BrowserSessionsStoreState {
    sessions: readonly BrowserSessionState[];
}

/** Mirrors the main-process browser-session service in this window: the initial list, then the events. */
export class BrowserSessionsStore {
    readonly state = new TOneState<BrowserSessionsStoreState>({ sessions: [] });

    /** Subscribes first, buffers events until the list arrives, then replays them. Returns the unsubscribe. */
    start(): () => void {
        const buffered: BrowserSessionEvent[] = [];
        let ready = false;
        const off = browserSessions.onEvent((event) => {
            if (ready) this.apply(event);
            else buffered.push(event);
        });
        void browserSessions.user.list().then(
            (list) => {
                this.state.update((draft) => { draft.sessions = list; });
                ready = true;
                for (const event of buffered.splice(0)) this.apply(event);
            },
            () => { ready = true; },
        );
        return off;
    }

    private apply(event: BrowserSessionEvent): void {
        const id = event.state.id;
        this.state.update((draft) => {
            if (event.type === "close") {
                draft.sessions = draft.sessions.filter((session) => session.id !== id);
            } else if (draft.sessions.some((session) => session.id === id)) {
                draft.sessions = draft.sessions.map((session) => (session.id === id ? event.state : session));
            } else {
                draft.sessions = [...draft.sessions, event.state];
            }
        });
    }
}

export const browserSessionsStore = new BrowserSessionsStore();
