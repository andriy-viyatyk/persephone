import { MAX_BOARD_PIPE_CHUNK_BYTES } from "../../../shared/board-pipe-constants";
import { ProviderOperationError } from "./provider-operation-error";

/** The one chunk rule for every `IProviderWrite`: a Buffer of at most 1 MiB. */
export function assertProviderWriteChunk(chunk: unknown): asserts chunk is Buffer {
    if (!Buffer.isBuffer(chunk) || chunk.byteLength > MAX_BOARD_PIPE_CHUNK_BYTES) {
        throw new ProviderOperationError("provider-payload-too-large", "Provider write chunk must be a Buffer of at most 1 MiB.");
    }
}
