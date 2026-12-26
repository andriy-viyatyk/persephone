/** How long one half of an "enter" waits for the other, and how many halves of each kind are kept. */
const HALF_TTL_MS = 2000;
const MAX_HALVES = 8;

export interface CinemaChild { frame: HTMLIFrameElement; source: Window }

class Halves<T> {
    private readonly entries = new Map<string, { value: T; timer: ReturnType<typeof setTimeout> }>();
    /** Keeps the first value of an id. */
    put(id: string, value: T): void {
        if (this.entries.has(id)) return;
        // the size check means there is a first key
        if (this.entries.size >= MAX_HALVES) this.take(this.entries.keys().next().value as string);
        this.entries.set(id, { value, timer: setTimeout(() => this.entries.delete(id), HALF_TTL_MS) });
    }
    take(id: string): T | undefined {
        const entry = this.entries.get(id);
        if (!entry) return undefined;
        clearTimeout(entry.timer);
        this.entries.delete(id);
        return entry.value;
    }
}

/** A child frame is accepted only when its window message and main's notice carry the same session id. */
export class CinemaEnterPairing {
    private readonly messages = new Halves<CinemaChild>();
    private readonly notices = new Halves<true>();
    constructor(private readonly accept: (child: CinemaChild, sessionId: string) => void) {}
    fromWindow(sessionId: string, child: CinemaChild): void {
        if (this.notices.take(sessionId)) this.accept(child, sessionId);
        else this.messages.put(sessionId, child);
    }
    fromMain(sessionId: string): void {
        const child = this.messages.take(sessionId);
        if (child) this.accept(child, sessionId);
        else this.notices.put(sessionId, true);
    }
    /** The child left before its notice arrived. */
    drop(sessionId: string): void {
        this.messages.take(sessionId);
    }
}
