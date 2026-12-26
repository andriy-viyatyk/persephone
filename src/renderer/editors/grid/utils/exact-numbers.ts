import { defaultValidate, type Column } from "../../../uikit/DataGrid";

declare global {
    interface JSON {
        /** A value that JSON.stringify writes verbatim. Not yet in the TypeScript lib. */
        rawJSON(text: string): unknown;
        isRawJSON(value: unknown): boolean;
    }
}

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** A decimal number as a whole. No leading zeros: "007" is a code, not 7. */
const DECIMAL_NUMBER = /^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/**
 * Cheap test: only such a text can hold a number that a double cannot. A number starts the text or follows
 * "[", ",", ":" or white space, so digits inside most strings are not looked at. In order: 16+ integer digits or
 * 18+ digits from a first non-zero one; "0." with 200+ zeros or 18+ significant digits; a 3-digit exponent.
 * Every repeat is bounded: an unbounded one overflows the RegExp stack on a long run of digits.
 */
const MAY_BE_INEXACT = /(?:^|[[,:\s])-?(?:[1-9](?:\d{15}|(?:\.?\d){17})|0\.(?:0{200}|0{0,199}[1-9]\d{17})|\d{1,16}(?:\.\d{1,250})?[eE][+-]?\d{3})/;

/** Keys whose value is a number kept as its source text, per holder object. */
const exactKeys = new WeakMap<object, Set<string>>();

/** Sign, digits without outer zeros, exponent: equal strings mean equal decimal values. */
function decimalForm(text: string): string | undefined {
    const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
    if (!match) return undefined; // "Infinity"
    const [, sign, integer, fraction = "", exponent = "0"] = match;
    const all = (integer + fraction).replace(/^0+/, "");
    if (!all) return "0";
    const digits = all.replace(/0+$/, "");
    return `${sign}${digits}e${Number(exponent) - fraction.length + all.length - digits.length}`;
}

/**
 * True for a number that must be kept as text. A fraction or exponent form is kept only past 17
 * significant digits, or when the double is infinite or 0: 17 digits is how .NET and C++ writers
 * print an ordinary double.
 */
export function isInexactNumberText(text: string): boolean {
    if (!JSON_NUMBER.test(text)) return false;
    const number = Number(text);
    const form = decimalForm(text) ?? "";
    if (form === decimalForm(String(number))) return false;
    if (!/[.eE]/.test(text)) return true;
    if (!Number.isFinite(number) || number === 0) return true;
    return form.replace(/^-/, "").indexOf("e") > 17; // the count of significant digits
}

/** The number in this text: a number, the exact text when a double cannot hold it, or undefined for none. */
export function numberInText(text: string): number | string | undefined {
    const trimmed = text.trim();
    if (!DECIMAL_NUMBER.test(trimmed)) return undefined;
    if (JSON_NUMBER.test(trimmed)) return isInexactNumberText(trimmed) ? trimmed : Number(trimmed);
    // "+5", ".5", "5." cannot be written verbatim, so they must fit a double.
    let json = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
    if (json.startsWith(".")) json = `0${json}`;
    else if (json.startsWith("-.")) json = `-0${json.slice(1)}`;
    json = json.replace(/\.(?=$|[eE])/, ""); // "5." and "5.e3"
    return isInexactNumberText(json) ? undefined : Number(json);
}

export function isExactNumber(holder: unknown, key: string): boolean {
    return !!holder && typeof holder === "object" && !!exactKeys.get(holder)?.has(key);
}

export function markExactNumber(holder: unknown, key: string): void {
    if (!holder || typeof holder !== "object") return;
    let keys = exactKeys.get(holder);
    if (!keys) exactKeys.set(holder, (keys = new Set()));
    keys.add(key);
}

/** True when a row holds a kept number of its own; Edit Columns can add one to a document that was parsed without any. */
export function hasExactNumbers(rows: readonly unknown[]): boolean {
    return rows.some((row) => !!row && typeof row === "object" && !!exactKeys.get(row)?.size);
}

export function forgetExactNumber(holder: object, key: string): void {
    exactKeys.get(holder)?.delete(key);
}

/**
 * Change one cell of a column that becomes "number". False: the value is no number and stays.
 * Missing and blank values stay and are not counted.
 */
export function convertCellToNumber(row: Record<string, unknown>, key: string): boolean {
    const value = row[key];
    if (value === null || value === undefined || typeof value === "number") return true;
    if (typeof value === "boolean") {
        row[key] = value ? 1 : 0;
        return true;
    }
    if (typeof value !== "string") return false;
    if (!value.trim()) return true;
    const number = numberInText(value);
    if (number === undefined) return false;
    row[key] = number;
    if (typeof number === "string") markExactNumber(row, key);
    return true;
}

/** JSON.parse that keeps the source text of numbers a double cannot hold. */
export function parseExactJson(text: string): { value: unknown; exact: boolean } {
    if (!MAY_BE_INEXACT.test(text)) return { value: JSON.parse(text), exact: false };
    let exact = false;
    const value: unknown = JSON.parse(
        text,
        function (this: object, key: string, parsed: unknown, context?: { source?: string }) {
            if (typeof parsed !== "number" || !context?.source) return parsed;
            if (!isInexactNumberText(context.source)) return parsed;
            markExactNumber(this, key);
            exact = true;
            return context.source;
        },
    );
    return { value, exact };
}

/** JSON.stringify replacer: a kept number is written as that number. */
export function exactNumberReplacer(this: unknown, key: string, value: unknown): unknown {
    return typeof value === "string" && isExactNumber(this, key) && JSON_NUMBER.test(value)
        ? JSON.rawJSON(value)
        : value;
}

/** A kept number that is the row value itself (a plain value row), ready for JSON.stringify. */
export function exactNumberValue(holder: unknown, key: string, value: unknown): unknown {
    return exactNumberReplacer.call(holder, key, value);
}

/** av-grid would turn typed text into a double before we see it; this keeps what a double cannot hold. */
function validateExactCell(column: Column, row: any, value: unknown): unknown {
    const key = String(column.key);
    const kept = isExactNumber(row, key);
    if (typeof value === "string" && (kept || column.dataType === "number")) {
        const text = value.trim();
        if (isInexactNumberText(text)) {
            markExactNumber(row, key);
            return text;
        }
        if (kept && JSON_NUMBER.test(text)) return Number(text);
    }
    // The grid's own rule: in a number column invalid or emptied input writes 0, Delete gives null.
    return defaultValidate(column, row, value);
}

/** The validator and the sort of a column that holds kept numbers. Built again after a key rename. */
export function exactColumn(column: Column): Column {
    const key = String(column.key);
    return {
        ...column,
        validate: validateExactCell,
        sortValue: (row: any) => {
            const value = row[key];
            return typeof value === "string" && isExactNumber(row, key) && JSON_NUMBER.test(value)
                ? Number(value)
                : value;
        },
    };
}

/** Apply `exactColumn` to the columns that hold a kept number. Looks at every row, not a sample. */
export function exactColumns(columns: Column[], rows: readonly unknown[]): Column[] {
    const kept = new Set<string>();
    for (const row of rows) {
        if (row && typeof row === "object") exactKeys.get(row)?.forEach((key) => kept.add(key));
    }
    if (!kept.size) return columns;
    return columns.map((column) => (kept.has(String(column.key)) ? exactColumn(column) : column));
}
