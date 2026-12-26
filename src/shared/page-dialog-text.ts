import { cleanBoardDisplayText } from "./board/board-display-text";

/** A dialog message of a web page is untrusted and has no length limit. */
const PAGE_DIALOG_TEXT_LIMIT = 500;

/** Characters that show nothing and can hide or reorder text (format characters, tags, lone surrogates). */
const INVISIBLE_CHARACTERS = /[\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu;

/** The message of a page dialog as one quoted line for an agent: it cannot start a line or hide text. */
export function quotePageDialogText(message: string): string {
    const text = cleanBoardDisplayText(message.replace(INVISIBLE_CHARACTERS, ""));
    if (text.length <= PAGE_DIALOG_TEXT_LIMIT) return JSON.stringify(text);
    // The cut must not leave half of a surrogate pair.
    return `${JSON.stringify(text.slice(0, PAGE_DIALOG_TEXT_LIMIT).replace(/[\uD800-\uDBFF]$/, ""))} (cut)`;
}
