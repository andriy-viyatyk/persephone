// Unsafe display characters: controls, bidi marks, unusual spaces and zero-width characters.
// eslint-disable-next-line no-control-regex -- board display text is shown in native window chrome.
const UNSAFE_DISPLAY_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\u00a0\u2000-\u200d\u202f\u205f\u3000\ufeff]/g;

/** Replace unsafe display characters, then collapse and trim whitespace. */
export function cleanBoardDisplayText(value: string): string {
    return value.replace(UNSAFE_DISPLAY_CHARACTERS, " ").replace(/\s+/g, " ").trim();
}
