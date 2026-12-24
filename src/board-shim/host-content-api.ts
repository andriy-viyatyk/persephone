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

    const setContent = (content: string): void => {
        hostContent = content;
        hostContentReady.settle(undefined);
        try { hostFrame.emit("content.set", { content }); } catch { /* parent gone */ }
    };

    const flushOnce = async () => {
        const text = await flushCallbacks.at(-1)?.callback();
        // Posted before the response. Unchanged text would only mark the document modified.
        if (typeof text === "string" && text !== hostContent) setContent(text);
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
                    return hostContentReady.get().then(() => hostContent);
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
        /** The host forgets a frame's registrations when the frame has loaded. */
        replayFlushHandler(): void {
            if (flushCallbacks.length) announce();
        },
        init(data: BoardPortInitMsg): void {
            if (data.contentHost) hostEnabled = true;
            pipePageId = typeof data.pageId === "string" ? data.pageId : undefined;
            pipeUrlEnabled = data.pipeUrlEnabled === true;
        },
    };
}
