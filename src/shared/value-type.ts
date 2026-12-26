/** What a writable member or a text argument of the script API takes. */
export type ValueType = "string" | "number" | "boolean" | "array" | "styled text";

const EXPECTED: Record<ValueType, string> = {
    string: "a string",
    number: "a number",
    boolean: "true or false",
    array: "an array",
    "styled text": "a string or an array of styled segments",
};

/**
 * Refuses a value of the wrong type with `content takes a string, got a number.`; `optional` also accepts null and
 * undefined. Only the type: a rule about the value itself (a range, a known name) stays with its owner.
 */
export function assertValueType(member: string, value: unknown, type: ValueType, optional = false): void {
    if (optional && (value === null || value === undefined)) return;
    const fits = type === "array" ? Array.isArray(value)
        : type === "styled text" ? typeof value === "string" || Array.isArray(value)
        : typeof value === type;
    if (!fits) throw new TypeError(`${member} takes ${EXPECTED[type]}, got ${arrived(value)}.`);
}

function arrived(value: unknown): string {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (Array.isArray(value)) return "an array";
    return typeof value === "object" ? "an object" : `a ${typeof value}`;
}
