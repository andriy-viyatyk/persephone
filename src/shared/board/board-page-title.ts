import { codedError } from "../coded-error";
import { cleanBoardDisplayText } from "./board-display-text";

const MAX_PAGE_TITLE_LENGTH = 200;

/** Validate and normalize a board-owned page title. Undefined means the title is cleared. */
export function normalizeBoardPageTitle(value: unknown): string | undefined {
    if (value === null) return undefined;
    if (typeof value !== "string") {
        throw codedError("invalid-argument", "title must be a string or null.");
    }
    let title = cleanBoardDisplayText(value).slice(0, MAX_PAGE_TITLE_LENGTH);
    const lastCodeUnit = title.charCodeAt(title.length - 1);
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) title = title.slice(0, -1);
    title = title.trimEnd();
    return title || undefined;
}
