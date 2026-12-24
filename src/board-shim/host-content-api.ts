import type { BoardPortInitMsg } from "../ipc/board-bridge/frame-protocol";
import { boardPipePagePath } from "../ipc/board-bridge/origin-routes";
import type { HostFrameChannel } from "./board-host-frame-channel";
import { Listeners, SettledValue } from "./primitives";

type FlushCallback = () => string | undefined | void | Promise<string | undefined | void>;

export function createHostContentApi(deps: { hostFrame: HostFrameChannel; whenHandshake: () => Promise<void> }) {
    const { hostFrame, whenHandshake } = deps;
    let hostEnabled = false;
    let hostContent = "";
    let hostLanguage: string | undefined;
    const hostContentReady = new SettledValue<void>();
    const hostChangeListeners = new Listeners<[string, string?]>("persephone.host.onContentChange callback error:");
    let pipePageId: string | undefined;
    let pipeUrlEnabled = false;

    // The last registration wins, as with `onSaveRequest`.
    const flushCallbacks: { callback: FlushCallback }[] = [];
    const announce = () => hostFrame.emit("content.flushHandler", { registered: flushCallbacks.length > 0 });

    /** The text the board's own code last got or gave: what its next write is built on. */
    let seen: string | undefined;
    let writes = 0;
    let flushRunning = false;

    const send = (content: string, base: string | undefined, flushed: boolean): void => {
        hostContent = content;
        seen = content;
        writes++;
        hostContentReady.settle(undefined);
        try {
            hostFrame.emit("content.set", { content, ...(base !== undefined ? { base } : {}), ...(flushed ? { flushed } : {}) });
        } catch { /* parent gone */ }
    };
    const setContent = (content: string): void => send(content, seen, flushRunning);

    const flushOnce = async () => {
        // Taken before the callback: a `host.content` that arrives while it works is not part of its text.
        const before = seen;
        const count = writes;
        // Only what the callback writes at once is its answer: a later `setContent` can be new typing.
        let answer: ReturnType<FlushCallback> | undefined;
        flushRunning = true;
        try { answer = flushCallbacks.at(-1)?.callback(); } finally { flushRunning = false; }
        const text = await answer;
        // Posted before the response. Unchanged text would only mark the document modified.
        if (typeof text === "string" && text !== hostContent) send(text, writes === count ? before : seen, true);
        return {};
    };
    // One run at a time: a later request must not be answered while an earlier callback still holds the text
    // it took. A hung callback holds only the requests of the host's limit; the host then stops asking.
    let flushing: Promise<unknown> = Promise.resolve();
    hostFrame.handle("content.flush", () => {
        const run = flushing.then(flushOnce);
        flushing = run.catch((): void => undefined);
        return run;
    });

    hostFrame.on("host.content", (data) => {
        hostContent = data.content;
        hostLanguage = data.language;
        hostContentReady.settle(undefined);
        // A view that does not listen has not seen this text; its next write is merged.
        if (hostChangeListeners.size) seen = data.content;
        hostChangeListeners.emit(data.content, data.language);
    });

    return {
        api: {
            host: {
                async streamUrl(): Promise<string> {
                    await whenHandshake();
                    if (!pipeUrlEnabled) throw new Error("persephone.host.streamUrl is unavailable on this board");
                    if (!pipePageId) throw new Error("Persephone did not provide a page id for streamUrl()");
                    return new URL(boardPipePagePath(pipePageId), location.origin).toString();
                },
                async getContent(): Promise<string> {
                    await whenHandshake();
                    if (!hostEnabled) throw new Error("persephone.host is available only for content-host boards");
                    return hostContentReady.get().then(() => (seen = hostContent));
                },
                setContent,
                onFlush(callback: FlushCallback): () => void {
                    if (typeof callback !== "function") throw new TypeError("persephone.host.onFlush expects a function.");
                    const entry = { callback };
                    flushCallbacks.push(entry);
                    announce();
                    return () => {
                        const at = flushCallbacks.indexOf(entry);
                        if (at < 0) return;
                        flushCallbacks.splice(at, 1);
                        announce();
                    };
                },
                onContentChange(cb: (content: string, language?: string) => void): () => void { return hostChangeListeners.add(cb); },
                async getLanguage(): Promise<string | undefined> {
                    await whenHandshake();
                    if (!hostEnabled) throw new Error("persephone.host is available only for content-host boards");
                    return hostContentReady.get().then(() => hostLanguage);
                },
                save(): void {
                    try { hostFrame.emit("content.save", {}); } catch { /* parent gone */ }
                },
            },
        },
        init(data: BoardPortInitMsg): void {
            if (data.contentHost) hostEnabled = true;
            pipePageId = typeof data.pageId === "string" ? data.pageId : undefined;
            pipeUrlEnabled = data.pipeUrlEnabled === true;
        },
    };
}
