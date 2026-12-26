/**
 * Best-effort human-readable message for an unknown catch value.
 *
 * Deliberately does NOT rely on `instanceof Error`: errors that cross the
 * main↔renderer IPC boundary (and MCP JSON-RPC replies) arrive as plain objects
 * that still carry a `message` string, so a prototype check alone would render
 * them as "[object Object]".
 *
 * `fallback` covers the cases with nothing readable to show — a thrown
 * `undefined`, an empty message, or an object that stringifies to nothing useful.
 */
export function errMessage(e: unknown, fallback = "Unexpected error"): string {
    if (typeof e === "string") return e.trim() || fallback;
    const message = (e as { message?: unknown } | null | undefined)?.message;
    if (typeof message === "string" && message.trim()) return message;
    if (e === null || e === undefined) return fallback;
    const text = String(e);
    return text && text !== "[object Object]" ? text : fallback;
}

/** `text` without Electron's "Error invoking remote method '…': Error: " framing, wherever it stands. */
export function stripIpcFraming(text: string): string {
    return text.replace(/Error invoking remote method '[^']*': (?:Error: )?/g, "");
}

/** `errMessage` of a rejected `ipcRenderer.invoke`, without that framing. */
export function ipcErrorMessage(e: unknown): string {
    return stripIpcFraming(errMessage(e));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object";
}

/** A non-array object record (the wire and host-input shape check; `isRecord` above also accepts arrays). */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A real `Uint8Array` (not a Buffer-like impostor with a mismatched length). */
export function isUint8Array(value: unknown): value is Uint8Array {
    return value instanceof Uint8Array && Number.isInteger(value.byteLength) && value.byteLength === value.length;
}

/** `delay`, shortened so that the action runs at most `maxWait` ms after `since`. */
export function limitedDelay(delay: number, since: number, maxWait: number): number {
    return Math.max(0, Math.min(delay, since + maxWait - Date.now()));
}

/** Join binary chunks (stdout/stderr from a spawned process) into one buffer. */
export function concatChunks(chunks: Uint8Array[]): Uint8Array {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
    }
    return out;
}

export type Debounced<T extends (...args: unknown[]) => void> =
    ((...args: Parameters<T>) => void) & { cancel(): void };

export function debounce<T extends (...args: unknown[]) => void>(
    func: T,
    delay: number,
    canRun?: () => boolean,
    maxWait?: number
): Debounced<T> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    /** The first call that no run of `func` has taken yet. */
    let waitingSince: number | null = null;

    const debounced = ((...args: Parameters<T>) => {
        const run = () => {
            timeoutId = null;
            if (!canRun || canRun()) {
                waitingSince = null;
                func(...args);
                return;
            }
            timeoutId = setTimeout(run, delay);
        };

        if (timeoutId !== null) {
            clearTimeout(timeoutId);
        }
        waitingSince ??= Date.now();
        timeoutId = setTimeout(run, maxWait === undefined ? delay : limitedDelay(delay, waitingSince, maxWait));
    }) as Debounced<T>;

    debounced.cancel = () => {
        waitingSince = null;
        if (timeoutId === null) return;
        clearTimeout(timeoutId);
        timeoutId = null;
    };

    return debounced;
}
