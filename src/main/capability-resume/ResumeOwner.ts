/** What the platform hands a capability backend for a call or channel open from a board page. */
export interface ResumeOwner {
    /** Opaque, stable for one page of one board and one provider during one app run. */
    readonly key: string;
    /** Runs once when the page's lifetime ends. Idempotent per `notifierId`; returns an unsubscribe. */
    onReleased(notifierId: string, listener: () => void): () => void;
}
