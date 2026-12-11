import { BoardScope } from "./BoardScope";
import type { BoardFrameSessionId } from "../../shared/board/board-ids";

/**
 * Lifetime of one board frame (one `BoardBridgeConnection`). It ends when the connection is disposed; the scope table on
 * `BoardScope` lists what lives here. `frameSessionId` is the per-frame id.
 */
export class BoardConnectionScope extends BoardScope {
    public constructor(public readonly frameSessionId: BoardFrameSessionId) {
        super(`board-connection ${frameSessionId}`);
    }
}
