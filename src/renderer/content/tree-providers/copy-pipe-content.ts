import type { IContentPipe } from "../../api/types/io.pipe";
import type { IProviderWrite } from "../../api/types/io.provider";
import { MAX_BOARD_PIPE_CHUNK_BYTES, MAX_BUFFERED_PIPE_BYTES } from "../../../shared/board-pipe-constants";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { checkSignal } from "./tree-transfer-model";

export interface CopyPipeContentOptions {
    signal?: AbortSignal;
    /** Called with the byte count of each chunk written to a write session, and once with the full length after the buffered write. */
    onBytes?: (bytes: number) => void;
}

/**
 * Copy the bytes of one pipe into another. The caller owns both pipes (opens and disposes them).
 * Refuses transformed pipes, validates the source size, streams in ranges when the source can,
 * and aborts the write session on any failure.
 */
export async function copyPipeContent(
    sourcePipe: IContentPipe,
    targetPipe: IContentPipe,
    options: CopyPipeContentOptions = {},
): Promise<void> {
    const { signal, onBytes } = options;
    let session: IProviderWrite | undefined;
    let committed = false;
    let failure: unknown;
    let cleanupFailure: unknown;
    const bufferedChunks: Buffer[] = [];
    let bufferedLength = 0;
    try {
        if (sourcePipe.transformers.length || targetPipe.transformers.length) {
            throw new Error(t("dialogs.treeTransferTransformedPipeUnsupported"));
        }
        if (!targetPipe.provider.beginWrite && !targetPipe.provider.writeBinary) {
            throw new Error(t("dialogs.treeTransferWriteUnsupported"));
        }
        if (!sourcePipe.provider.stat) throw new Error(t("dialogs.treeTransferSourceSizeUnavailable"));
        const stat = await sourcePipe.stat({ signal });
        if (!stat?.exists || typeof stat.size !== "number"
            || !Number.isSafeInteger(stat.size) || stat.size < 0) {
            throw new Error(t("dialogs.treeTransferSourceSizeUnavailable"));
        }
        const size = stat.size;
        if (size > MAX_BUFFERED_PIPE_BYTES && !sourcePipe.provider.createReadStream) {
            throw new Error(t("dialogs.treeTransferBufferedLimit", { limit: MAX_BUFFERED_PIPE_BYTES }));
        }
        checkSignal(signal);
        session = await targetPipe.provider.beginWrite?.({ signal });
        const write = async (chunk: Buffer): Promise<void> => {
            checkSignal(signal);
            if (session) await session.write(chunk);
            else {
                bufferedLength += chunk.byteLength;
                if (bufferedLength > MAX_BUFFERED_PIPE_BYTES) {
                    throw new Error(t("dialogs.treeTransferBufferedLimit", { limit: MAX_BUFFERED_PIPE_BYTES }));
                }
                bufferedChunks.push(chunk);
            }
            if (session) onBytes?.(chunk.byteLength);
        };
        if (sourcePipe.provider.createReadStream) {
            let offset = 0;
            while (offset < size) {
                checkSignal(signal);
                const length = Math.min(MAX_BOARD_PIPE_CHUNK_BYTES, size - offset);
                const stream = sourcePipe.provider.createReadStream({ start: offset, end: offset + length - 1 }, { signal }) as NodeJS.ReadableStream & AsyncIterable<Uint8Array>;
                const destroy = (): void => { (stream as NodeJS.ReadableStream & { destroy?: (error?: Error) => void }).destroy?.(); };
                signal?.addEventListener("abort", destroy, { once: true });
                let rangeBytes = 0;
                try {
                    for await (const chunk of stream) {
                        const bytes = Buffer.from(chunk);
                        rangeBytes += bytes.byteLength;
                        if (rangeBytes > length) throw new Error(t("dialogs.treeTransferRangeTooLarge"));
                        await write(bytes);
                    }
                } finally { signal?.removeEventListener("abort", destroy); }
                if (rangeBytes !== length) throw new Error(t("dialogs.treeTransferRangeIncomplete"));
                offset += rangeBytes;
            }
            const finalStat = await sourcePipe.stat({ signal });
            if (!finalStat?.exists || finalStat.size !== size) throw new Error(t("dialogs.treeTransferSourceChanged"));
        } else {
            if (size > MAX_BUFFERED_PIPE_BYTES) throw new Error(t("dialogs.treeTransferBufferedLimit", { limit: MAX_BUFFERED_PIPE_BYTES }));
            const bytes = await sourcePipe.readBinary({ signal });
            if (bytes.byteLength !== size || bytes.byteLength > MAX_BUFFERED_PIPE_BYTES) throw new Error(t("dialogs.treeTransferSourceChanged"));
            await write(bytes);
        }
        checkSignal(signal);
        if (session) await session.commit();
        else {
            await targetPipe.writeBinary(Buffer.concat(bufferedChunks, bufferedLength));
            onBytes?.(bufferedLength);
            checkSignal(signal);
        }
        committed = true;
    } catch (error: unknown) {
        failure = error;
    } finally {
        if (session && !committed) {
            try { await session.abort(); } catch (error: unknown) { cleanupFailure = error; }
        }
    }
    if (failure && cleanupFailure) {
        throw new Error(t("dialogs.treeTransferWriteCleanupAlsoFailed", {
            error: errMessage(failure), cleanupError: errMessage(cleanupFailure),
        }), { cause: failure });
    }
    if (failure) throw failure;
    if (cleanupFailure) throw new Error(t("dialogs.treeTransferWriteCleanupFailed", { error: errMessage(cleanupFailure) }), { cause: cleanupFailure });
}
