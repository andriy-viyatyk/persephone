/** Locator grammar tokens shared by the host object-locator compiler and the page selector parser.
 *  Page code only ever receives these as interpolated source text (see automation-page-primitives.ts):
 *  never call a function from this module inside serialized page code. */

/** Engine step names, in object-key order. The object key for `testid` is `testId`. */
export const LOCATOR_ENGINE_NAMES = ["role", "label", "placeholder", "testid", "title", "alt", "text"] as const;
/** String-grammar-only scope step. */
export const REF_ENGINE_NAME = "ref";
/** Object-grammar-only raw selector key. */
export const SELECTOR_KEY = "selector";

/** `/…/flags` flags: any character outside this set is invalid. */
export const REGEX_INVALID_FLAG_SOURCE = "[^dgimsuvy]";
/** Role name token (the compiler anchors it; the parser captures it). */
export const ROLE_NAME_SOURCE = "[\\w-]+";
/** Signed decimal integer text for `nth=` (the safe-integer range check stays `Number.isSafeInteger`). */
export const NTH_INTEGER_SOURCE = "^-?\\d+$";
/** Role attributes the string grammar accepts, in the parser's order. */
export const ROLE_ATTRIBUTES = ["name", "checked", "disabled", "expanded", "level", "pressed", "selected", "include-hidden"] as const;

/** Host only: regex flags outside the allowed set, or repeated. */
export function hasInvalidRegexFlags(flags: string): boolean {
    return new RegExp(REGEX_INVALID_FLAG_SOURCE).test(flags) || new Set(flags).size !== flags.length;
}
