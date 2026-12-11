import { BoardScope } from "./BoardScope";
import type { BoardOwnerId } from "../../shared/board/board-ids";

/**
 * Lifetime of one board editor, which survives frame reloads and window moves. Created and released only by
 * `BoardOwnerLifetime`; never hold a reference past `release` (a late `add` runs immediately). The scope table is on `BoardScope`.
 */
export class BoardOwnerScope extends BoardScope {
    public constructor(public readonly ownerId: BoardOwnerId) {
        super(`board-owner ${ownerId}`);
    }
}
