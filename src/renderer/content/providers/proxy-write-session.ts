import type { IProviderWrite } from "../../api/types/io.provider";
import { WriteSessionLifecycle } from "../../../shared/write-session-lifecycle";
import { providerRequest } from "./provider-client";
import { assertProviderWriteChunk } from "./provider-write-chunk";

export async function beginProxyWriteSession(
    boardRoot: string,
    type: string,
    config: Record<string, unknown>,
    signal?: AbortSignal,
    onSettled?: () => void,
): Promise<IProviderWrite> {
    const writeId = `renderer-write-${globalThis.crypto.randomUUID()}`;
    const request = async (
        operation: "writeBegin" | "writeChunk" | "writeCommit" | "writeAbort",
        requestSignal?: AbortSignal,
        data?: Uint8Array,
    ): Promise<void> => {
        await providerRequest(boardRoot,
            { kind: "provider", operation, type, config, writeId, ...(data ? { data } : {}) }, requestSignal);
    };

    try {
        await request("writeBegin", signal);
    } catch (error: unknown) {
        // A timed-out begin may still finish in the host; its ID lets host cleanup find it.
        void request("writeAbort").catch((): undefined => undefined);
        throw error;
    }

    return new ProxyWriteSession(request, signal, onSettled);
}

type ProxyWriteRequest = (operation: "writeBegin" | "writeChunk" | "writeCommit" | "writeAbort", signal?: AbortSignal, data?: Uint8Array) => Promise<void>;

class ProxyWriteSession implements IProviderWrite {
    private readonly lifecycle: WriteSessionLifecycle;

    constructor(
        private readonly request: ProxyWriteRequest,
        private readonly signal?: AbortSignal,
        onSettled?: () => void,
    ) {
        this.lifecycle = new WriteSessionLifecycle({
            signal,
            cleanup: () => this.request("writeAbort"),
            onSettled,
        });
    }

    async write(chunk: Buffer): Promise<void> {
        this.assertOpen();
        assertProviderWriteChunk(chunk);
        await this.lifecycle.run(async () => {
            await this.request("writeChunk", this.signal, new Uint8Array(chunk));
            this.assertSignal();
        });
    }

    async commit(): Promise<void> {
        this.assertOpen();
        await this.lifecycle.commit(() => this.request("writeCommit", this.signal));
    }

    abort(): Promise<void> { return this.lifecycle.abort(); }

    private assertOpen(): void {
        if (!this.lifecycle.isOpen) throw new Error("Provider write session has terminated or is busy.");
        this.assertSignal();
    }

    private assertSignal(): void {
        if (this.signal?.aborted) throw new Error("Provider write was cancelled.");
    }
}
