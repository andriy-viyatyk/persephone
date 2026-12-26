/** Locator grammar tokens shared by the host object-locator compiler and the page selector parser.
 *  Page code only ever receives these as interpolated source text (see automation-page-primitives.ts):
 *  never call a function from this module inside serialized page code. */

/** Engine step names, in object-key order. The object key for `testid` is `testId`. */
export const LOCATOR_ENGINE_NAMES = ["role", "label", "placeholder", "testid", "title", "alt", "text"] as const;
/** String-grammar-only scope step. */
export const REF_ENGINE_NAME = "ref";
/** String-grammar-only name of the CSS engine (`css=`); the object form keeps `selector`. */
export const CSS_ENGINE_NAME = "css";
/** String-grammar-only step that enters an `<iframe>`: the steps after it run in the document of the frame. */
export const FRAME_STEP_NAME = "frame";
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

/** Host only: a chain that may hold a `frame=` step. The page parser splits it; a chain without one is not asked. */
export const FRAME_STEP_PATTERN = new RegExp(`(^|>>)\\s*${FRAME_STEP_NAME}=`);

/** Host only: regex flags outside the allowed set, or repeated. */
export function hasInvalidRegexFlags(flags: string): boolean {
    return new RegExp(REGEX_INVALID_FLAG_SOURCE).test(flags) || new Set(flags).size !== flags.length;
}

const REF_LOOKALIKES = [
    /^((?:f\d+-)?e\d+)$/,
    /^\[\s*ref\s*=\s*["']?((?:f\d+-)?e\d+)["']?\s*\]$/,
    /^(?:aria-ref\s*=|ref\s*:|@)\s*["']?((?:f\d+-)?e\d+)["']?$/,
    /^\{\s*["']?ref["']?\s*:\s*["']?((?:f\d+-)?e\d+)["']?\s*\}$/,
];

/** Host only: what to say when a selector that is really a snapshot ref matches nothing. */
export function refSelectorHint(selector: string): string | undefined {
    const first = selector.split(">>")[0].trim();
    for (const pattern of REF_LOOKALIKES) {
        const ref = pattern.exec(first)?.[1];
        if (!ref) continue;
        return `"${ref}" looks like a snapshot ref. Pass { ref: "${ref}" } (in a chain, write ref=${ref} >> …).`;
    }
    return undefined;
}

/** The hint as the end of a "not found" message; empty for a selector that does not look like a ref. */
export function refSelectorSuffix(selector: string): string {
    const hint = refSelectorHint(selector);
    return hint ? `. ${hint}` : "";
}
