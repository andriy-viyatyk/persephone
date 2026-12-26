/** Applies the result of the latest request only. No cache, no queue. */
export class LatestRequest {
    private current = 0;

    /** Drops every request still running. A later `run` works again. */
    cancel(): void { this.current++; }

    /** Without `onError`, a failure of the current request rejects the returned promise. */
    async run<T>(load: () => T | Promise<T>, apply: (value: T) => void, onError?: (error: unknown) => void): Promise<void> {
        const request = ++this.current;
        let value: T;
        try {
            value = await load();
        } catch (error) {
            if (request !== this.current) return;
            if (!onError) throw error;
            onError(error);
            return;
        }
        if (request === this.current) apply(value);
    }
}
