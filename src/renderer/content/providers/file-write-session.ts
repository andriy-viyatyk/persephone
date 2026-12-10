import type { IProviderWrite } from "../../api/types/io.provider";
import { fpBasename, fpDirname, fpJoin } from "../../core/utils/file-path";
import { WriteSessionLifecycle } from "../../../shared/write-session-lifecycle";
import { assertProviderWriteChunk } from "./provider-write-chunk";

const nodefs = require("fs");
const { randomUUID } = require("crypto") as typeof import("crypto");

/** A sibling staging file keeps the old destination intact until rename succeeds. */
export async function createFileWriteSession(
    target: string,
    signal: AbortSignal | undefined,
    onSettled: (session: IProviderWrite) => void,
): Promise<IProviderWrite> {
    if (signal?.aborted) throw new Error("Provider write was cancelled.");
    const temporary = fpJoin(fpDirname(target), `.${fpBasename(target)}.persephone-write-${randomUUID()}.tmp`);
    const handle = await nodefs.promises.open(temporary, "wx");
    const session = new FileWriteSession(target, temporary, handle, signal, onSettled);
    if (signal?.aborted) await session.abort();
    if (signal?.aborted) throw new Error("Provider write was cancelled.");
    return session;
}

class FileWriteSession implements IProviderWrite {
    private position = 0;
    private readonly lifecycle: WriteSessionLifecycle;

    constructor(
        private readonly target: string,
        private readonly temporary: string,
        private readonly handle: { write(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>; close(): Promise<void> },
        private readonly signal: AbortSignal | undefined,
        onSettled: (session: IProviderWrite) => void,
    ) {
        this.lifecycle = new WriteSessionLifecycle({
            signal,
            cleanup: () => this.removeStagedFile(),
            onSettled: () => onSettled(this),
        });
    }

    async write(chunk: Buffer): Promise<void> {
        this.assertIdle("write");
        assertProviderWriteChunk(chunk);
        await this.lifecycle.run(async () => {
            let offset = 0;
            while (offset < chunk.byteLength) {
                this.assertNotCancelled();
                const result = await this.handle.write(chunk, offset, chunk.byteLength - offset, this.position);
                if (result.bytesWritten <= 0) throw new Error("Provider write made no progress.");
                offset += result.bytesWritten;
                this.position += result.bytesWritten;
            }
        });
    }

    async commit(): Promise<void> {
        this.assertIdle("commit");
        await this.lifecycle.commit(async () => {
            this.assertNotCancelled();
            await this.handle.close();
            this.assertNotCancelled();
            await nodefs.promises.rename(this.temporary, this.target);
        });
    }

    abort(): Promise<void> { return this.lifecycle.abort(); }

    private assertIdle(name: string): void {
        if (this.lifecycle.isBusy) throw new Error(`Concurrent provider write ${name} is not allowed.`);
        this.assertNotCancelled();
        if (!this.lifecycle.isOpen) throw new Error("Provider write session has terminated.");
    }

    private assertNotCancelled(): void {
        if (this.signal?.aborted) throw new Error("Provider write was cancelled.");
    }

    private async removeStagedFile(): Promise<void> {
        try { await this.handle.close(); } catch { /* A failed write may already close it. */ }
        await nodefs.promises.unlink(this.temporary).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        });
    }
}
