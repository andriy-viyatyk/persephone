import { BOARD_INCOMPATIBLE, BOARD_LOCAL_CHANGES, BOARD_TARGET_MOVED } from "../../../shared/board/board-checkout";
import { BOARD_GIT_IDENTITY_MISSING, BOARD_ID_TAKEN, BOARD_PUBLISH_CONFLICT, BOARD_PUSH_REFUSED, BOARD_PUSH_REJECTED } from "../../../shared/board/board-publish";
import { isCoded } from "../../../shared/coded-error";
import type { MessageKey } from "../../../shared/i18n/en";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { CATALOG_RELEASE_TAG_CONFLICT } from "../../../shared/catalog/catalog-publish";

const GIT_BOARD_ERROR_KEYS: ReadonlyMap<string, MessageKey> = new Map<string, MessageKey>([
    [BOARD_LOCAL_CHANGES, "board.gitTrackedChanges"],
    [BOARD_INCOMPATIBLE, "board.gitIncompatibleTarget"],
    [BOARD_TARGET_MOVED, "board.gitTargetMoved"],
    [BOARD_ID_TAKEN, "board.publishBoardIdTaken"],
    [BOARD_PUBLISH_CONFLICT, "board.publishConflictError"],
    [BOARD_PUSH_REJECTED, "board.publishPushRejected"],
    [BOARD_PUSH_REFUSED, "board.publishPushRefused"],
    [BOARD_GIT_IDENTITY_MISSING, "board.publishIdentityMissing"],
    [CATALOG_RELEASE_TAG_CONFLICT, "board.publishReleaseTagConflict"],
]);

/** Translated text for a known checkout/publish error code; `undefined` for anything else. */
export function knownGitBoardErrorMessage(error: unknown): string | undefined {
    const key = isCoded(error) ? GIT_BOARD_ERROR_KEYS.get(error.code) : undefined;
    return key ? t(key) : undefined;
}

/** Known code text, else the error's own message, else `t(fallbackKey)` (each caller keeps its own fallback). */
export function gitBoardErrorMessage(error: unknown, fallbackKey: MessageKey): string {
    return knownGitBoardErrorMessage(error) ?? errMessage(error, t(fallbackKey));
}
