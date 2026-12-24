import { t } from "../../shared/i18n/t";
import { errMessage } from "../../shared/utils";

/** The source cannot be reached yet and will be read later without the user. */
export class SourceWaitingError extends Error {}
/** The drive or share of a file is not there. */
export class SourceUnavailableError extends Error {}

/** Why a document was never read. */
export interface LoadError {
    readonly kind: "waiting" | "error";
    /** Translated; may hold two lines: reason, raw text. */
    readonly message: string;
    readonly retrying: boolean;
}

function reasonOf(error: unknown): string | undefined {
    if (error instanceof SourceUnavailableError) return t("editors.loadErrorDriveAway");
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EBUSY") return t("editors.loadErrorBusy");
    if (code === "EACCES" || code === "EPERM") return t("editors.loadErrorNoAccess");
    if (code === "ERR_FS_FILE_TOO_LARGE" || code === "ERR_STRING_TOO_LONG"
        || errMessage(error) === "Invalid string length") return t("editors.loadErrorTooLarge");
    return undefined;
}

export function toLoadError(error: unknown): LoadError {
    if (error instanceof SourceWaitingError) {
        return { kind: "waiting", message: t("editors.loadErrorMneme"), retrying: false };
    }
    const reason = reasonOf(error);
    const message = reason === undefined
        ? errMessage(error)
        : error instanceof SourceUnavailableError ? reason : `${reason}\n${errMessage(error)}`;
    return { kind: "error", message, retrying: false };
}
