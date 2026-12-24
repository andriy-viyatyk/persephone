import { writeList, type ListEntry, type SourceList } from "./source-text";
import { exactNumberReplacer, exactNumberValue, isExactNumber, parseExactJson } from "../utils/exact-numbers";

// The scanners only find borders in a text that JSON.parse has accepted.

const enum Char {
    Space = 32,
    Quote = 34,
    Comma = 44,
    Colon = 58,
    OpenBracket = 91,
    Backslash = 92,
    CloseBracket = 93,
    OpenBrace = 123,
    CloseBrace = 125,
}

interface Borders extends SourceList {
    readonly starts: number[];
    readonly ends: number[];
}

/** The elements of the array or the members of the object that `text` is (space around it allowed). */
function scanContainer(text: string) {
    const list: Borders = { text, starts: [], ends: [] };
    /** Objects only: end of each key text and start of each value. */
    const keyEnds: number[] = [];
    const values: number[] = [];
    let depth = 0;
    /** Start of the open item (-1: none) and the end of its last token. */
    let start = -1;
    let end = 0;
    let valueNext = false;
    const close = () => {
        if (start < 0) return;
        list.starts.push(start);
        list.ends.push(end);
        start = -1;
    };
    for (let i = 0; i < text.length; i++) {
        let code = text.charCodeAt(i);
        if (code <= Char.Space) continue;
        if (code === Char.CloseBrace || code === Char.CloseBracket) {
            if (--depth === 0) break;
            end = i + 1;
            continue;
        }
        if (depth === 0) {
            depth = 1; // the container's own opening bracket
            continue;
        }
        if (depth === 1) {
            if (code === Char.Comma) {
                close();
                continue;
            }
            if (code === Char.Colon) {
                keyEnds.push(end);
                valueNext = true;
                continue;
            }
            if (start < 0) start = i;
            if (valueNext) {
                values.push(i);
                valueNext = false;
            }
        }
        if (code === Char.Quote) {
            for (i++; i < text.length && (code = text.charCodeAt(i)) !== Char.Quote; i++) {
                if (code === Char.Backslash) i++;
            }
        } else if (code === Char.OpenBrace || code === Char.OpenBracket) depth++;
        end = i + 1;
    }
    close();
    return { list, keyEnds, values };
}

/** The non-blank lines, without the space around them. The same trim as the JSONL codec. */
function scanLines(text: string): Borders {
    const list: Borders = { text, starts: [], ends: [] };
    for (let at = 0; at < text.length;) {
        let next = text.indexOf("\n", at);
        if (next < 0) next = text.length;
        const line = text.slice(at, next);
        const body = line.trim();
        if (body) {
            const start = at + line.indexOf(body);
            list.starts.push(start);
            list.ends.push(start + body.length);
        }
        at = next + 1;
    }
    return list;
}

/** How a file writes an object. */
interface JsonStyle {
    readonly multiline: boolean;
    /** One indentation step (multi-line only). */
    readonly unit: string;
    /** From the end of a key to its value. */
    readonly colon: string;
    /** Between two members on one line. */
    readonly comma: string;
    /** Inside the brackets on one line. */
    readonly pad: string;
    readonly eol: string;
}

/** The style of this container text; `fallback` gives what it cannot show. */
function styleOf(text: string, fallback: JsonStyle, oneLine: boolean): JsonStyle {
    const { list, keyEnds, values } = scanContainer(text);
    const open = text.slice(text.search(/[[{]/) + 1, list.starts[0]);
    const close = text.slice(list.ends[list.ends.length - 1], text.length - 1);
    const colon = keyEnds.length ? text.slice(keyEnds[0], values[0]) : fallback.colon;
    const between = list.starts.length > 1 ? text.slice(list.ends[0], list.starts[1]) : undefined;
    const multiline = !oneLine && open.includes("\n");
    return {
        multiline,
        unit: (multiline && lineBase(open).slice(lineBase(close).length)) || fallback.unit,
        colon,
        comma: !multiline && between !== undefined ? between : colon.endsWith(" ") ? ", " : ",",
        pad: multiline ? fallback.pad : open,
        eol: fallback.eol,
    };
}

/** Is this value written verbatim, as a number kept as text? */
const keptNumber = (holder: unknown, key: string, value: unknown) =>
    typeof value === "string" && isExactNumber(holder, key) && exactNumberValue(holder, key, value) !== value;

/** The indentation after the last line break, "" when there is none. */
const lineBase = (space: string) => (space.includes("\n") ? space.slice(space.lastIndexOf("\n") + 1) : "");

/** The space after the comma of a list on one line. */
const afterComma = (comma: string) => comma.slice(comma.indexOf(",") + 1);

const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * Do the live value and the value read from the source text write the same data? `undefined` in an object
 * counts as no key, key order does not count, a source -0 is not a live 0, a kept number must be kept on both sides.
 */
function sameValue(live: any, liveHolder: unknown, liveKey: string, source: any, sourceHolder: unknown, sourceKey: string): boolean {
    if (typeof source !== "object" || source === null) {
        // What JSON cannot say: -0 is written "0", NaN and Infinity "null".
        const asWritten = Object.is(live, source) || (Object.is(live, -0) && Object.is(source, 0))
            || (source === null && typeof live === "number" && !Number.isFinite(live));
        return asWritten
            && keptNumber(liveHolder, liveKey, live) === (typeof source === "string" && isExactNumber(sourceHolder, sourceKey));
    }
    if (typeof live !== "object" || live === null || typeof live.toJSON === "function") return false;
    if (Array.isArray(source)) {
        if (!Array.isArray(live) || live.length !== source.length) return false;
        for (let i = 0; i < source.length; i++) {
            const key = String(i);
            // A hole or `undefined` is written "null".
            if (!sameValue(live[i] === undefined ? null : live[i], live, key, source[i], source, key)) return false;
        }
        return true;
    }
    if (Array.isArray(live)) return false;
    let count = 0;
    for (const key of Object.keys(source)) {
        if (!has(live, key) || !sameValue(live[key], live, key, source[key], source, key)) return false;
        count++;
    }
    const keys = Object.keys(live);
    return keys.length === count || keys.every((key) => live[key] === undefined || has(source, key));
}

/** Read `text` and compare it with a whole row (or plain value). False for a text that cannot be read. */
function readsAs(text: string, value: unknown): boolean {
    let parsed: { value: unknown };
    try {
        parsed = parseExactJson(text);
    } catch {
        return false;
    }
    // A kept number that is the whole text comes back as a string that does not start with a quote.
    const kept = typeof parsed.value === "string" && text[0] !== "\"";
    if (JSON.isRawJSON(value)) return kept && (value as { rawJSON: string }).rawJSON === parsed.value;
    return !kept && sameValue(value, undefined, "", parsed.value, undefined, "");
}

/** New JSON text in the style of the file; `base` is the indentation of the line it starts on. */
function formatValue(value: unknown, style: JsonStyle, base: string, exact: boolean): string {
    const text = JSON.stringify(value, exact ? exactNumberReplacer : undefined, 1) ?? "null";
    // JSON has no line break inside a string, so every one here is between tokens.
    const spaced = text.replace(/^( *)("(?:[^"\\]|\\.)*"): /gm, (_m, indent, key) => indent + key + style.colon);
    return style.multiline
        ? spaced.replace(/\n( *)/g, (_m, indent) => style.eol + base + style.unit.repeat(indent.length))
        : spaced.replace(/(,?)\n */g, (_m, comma) => (comma ? style.comma : style.pad));
}

/**
 * The text of a value that was `text` in the source: kept when it still reads the same; an object keeps the
 * text of its other members, an array of the same length of its other elements; else new text.
 */
function patchValue(text: string, live: any, holder: unknown, key: string, source: any, sourceHolder: unknown, sourceKey: string, style: JsonStyle, base: string, exact: boolean): string {
    if (sameValue(live, holder, key, source, sourceHolder, sourceKey)) return text;
    const plainObject = !!live && typeof live === "object" && typeof live.toJSON !== "function";
    if (plainObject && !Array.isArray(live) && text[0] === "{" && text.length > 2) {
        return patchObject(text, live, source, style, base, exact);
    }
    if (plainObject && Array.isArray(live) && Array.isArray(source) && live.length === source.length && live.length) {
        const { list } = scanContainer(text);
        const entries = source.map((item, i): ListEntry => {
            const itemKey = String(i);
            const start = list.starts[i];
            const next = patchValue(text.slice(start, list.ends[i]), live[i], live, itemKey, item, source, itemKey, style, base + style.unit, exact);
            return { from: i, text: next };
        });
        return writeList(list, entries, "").text;
    }
    if (keptNumber(holder, key, live)) return live;
    return formatValue(live, style, base, exact);
}

/** Old key name to new one, for the keys that Edit Columns renamed. Only decides where text goes. */
function renamedKeys(live: any, source: any, sourceKeys: string[], liveKeys: string[]): Map<string, string> {
    const renames = new Map<string, string>();
    const equal = (liveKey: string, sourceKey: string) =>
        sameValue(live[liveKey], live, liveKey, source[sourceKey], source, sourceKey);
    // Keys differ by position and every value is still in its place: the keys alone changed (also a swap or a
    // chain of renames). A changed value never changes the order of the keys.
    if (liveKeys.length === sourceKeys.length && liveKeys.some((key, i) => key !== sourceKeys[i])
        && liveKeys.every((key, i) => equal(key, sourceKeys[i]))) {
        liveKeys.forEach((key, i) => {
            if (key !== sourceKeys[i]) renames.set(sourceKeys[i], key);
        });
        return renames;
    }
    const removed = sourceKeys.filter((key) => !has(live, key) || live[key] === undefined);
    liveKeys.forEach((key, position) => {
        if (has(source, key)) return;
        const here = sourceKeys[position];
        let old = removed.includes(here) && equal(key, here) ? here : removed.find((name) => equal(key, name));
        if (old === undefined && removed.includes(here)) old = here;
        if (old === undefined) return;
        removed.splice(removed.indexOf(old), 1);
        renames.set(old, key);
    });
    return renames;
}

/** An object text with the members of `live`: unchanged members keep their text. */
function patchObject(text: string, live: any, source: any, style: JsonStyle, base: string, exact: boolean): string {
    const { list, keyEnds, values } = scanContainer(text);
    if (!list.starts.length || !source || typeof source !== "object" || Array.isArray(source)) {
        return formatValue(live, style, base, exact);
    }
    const names: string[] = list.starts.map((start, i) => JSON.parse(text.slice(start, keyEnds[i])));
    const last = new Map(names.map((name, i) => [name, i]));
    const liveKeys = Object.keys(live).filter((key) => live[key] !== undefined);
    const renames = renamedKeys(live, source, Object.keys(source), liveKeys);
    const gap = list.starts.length > 1
        ? text.slice(list.ends[0], list.starts[1])
        : "," + (text.slice(1, list.starts[0]).includes("\n") ? text.slice(1, list.starts[0]) : afterComma(style.comma));
    const memberBase = gap.includes("\n") ? lineBase(gap) : base;

    const out: Array<ListEntry & { readonly name: string }> = [];
    names.forEach((name, i) => {
        let target = renames.get(name);
        if (target === undefined) {
            if (!has(live, name) || live[name] === undefined) return; // removed, every duplicate of it
            target = name;
        }
        const start = list.starts[i];
        const valueStart = values[i];
        const keyText = target === name ? text.slice(start, keyEnds[i]) : JSON.stringify(target);
        const oldValue = text.slice(valueStart, list.ends[i]);
        // Of duplicate keys the last one is the shown one and takes the change.
        const newValue = last.get(name) === i
            ? patchValue(oldValue, live[target], live, target, source[name], source, name, style, memberBase, exact)
            : oldValue;
        const unchanged = target === name && newValue === oldValue;
        out.push({
            from: i, name: target,
            text: unchanged ? undefined : keyText + text.slice(keyEnds[i], valueStart) + newValue,
        });
    });

    const written = new Set(out.map((entry) => entry.name));
    let after = -1;
    for (const key of liveKeys) {
        if (!written.has(key)) {
            const value = keptNumber(live, key, live[key]) ? live[key] : formatValue(live[key], style, memberBase, exact);
            out.splice(after + 1, 0, { from: -1, name: key, text: JSON.stringify(key) + style.colon + value });
        }
        for (let i = out.length - 1; i >= 0; i--) {
            if (out[i].name === key) {
                after = i;
                break;
            }
        }
    }
    return out.length ? writeList(list, out, gap).text : "{}";
}

const PRETTY = { multiline: true, unit: "    ", colon: ": ", comma: ", ", pad: "" };
const COMPACT = { multiline: false, unit: "", colon: ":", comma: ",", pad: "" };

/**
 * The source text of one JSON or JSONL document: its items by row key, found at the first write. After a
 * write the written text is the source.
 */
export class JsonSource {
    /** Row keys of the source items; unset: the parsed ones, "0" to "count - 1". */
    private keys: string[] | undefined;
    private list: SourceList | undefined;
    private style: JsonStyle | undefined;
    /** Root object only: the space around it. */
    private root: { head: string; tail: string } | undefined;

    constructor(
        private text: string,
        private readonly lines: boolean,
        /** Items in the source. */
        private count: number,
        /** The file's first line break, for a text without a style of its own. */
        private readonly eol: string,
    ) {
        const start = lines ? -1 : text.search(/\S/);
        if (text[start] === "{") this.root = { head: text.slice(0, start), tail: text.slice(text.trimEnd().length) };
    }

    /**
     * `rows` are the live rows, `rowKeys` their keys, `values` what each one writes (a plain value for a plain
     * item). `whole` writes the text without a source, as before; it is used when there is nothing to keep.
     */
    write(rowKeys: string[], values: unknown[], exact: boolean, single: boolean, whole: () => string): string {
        // Nothing was there and nothing is: `[ ]` stays.
        if (!values.length && !this.count && this.text) return this.text;
        const list = values.length ? this.items() : undefined;
        if (!list) {
            const text = this.remember(rowKeys, whole());
            if (this.root) this.root = { head: "", tail: text.slice(text.trimEnd().length) };
            return text;
        }
        const style = this.style ??= this.detectStyle(list);
        const gap = this.defaultGap(list, style);
        const rootForm = this.root && this.text[this.root.head.length] === "{";
        const base = rootForm ? "" : lineBase(gap);

        const keys = this.keys ??= Array.from({ length: this.count }, (_, i) => String(i));
        const replacer = exact ? exactNumberReplacer : undefined;
        const indent = style.multiline ? style.unit : undefined;
        let asWriter = true;
        let index: Map<string, number> | undefined;
        const entries = values.map((value, n): ListEntry => {
            const key = rowKeys[n];
            let from = keys[n] === key ? n : (index ??= new Map(keys.map((k, i) => [k, i]))).get(key);
            if (from === undefined) from = -1;
            if (from < 0) return { from, text: formatValue(value, style, base, exact) };
            const old = this.text.slice(list.starts[from], list.ends[from]);
            if (asWriter) {
                // The cheap proof: the source is what JSON.stringify writes for this value.
                let own = JSON.stringify(value, replacer, indent);
                if (indent && own) own = own.replace(/\n/g, style.eol + base);
                if (own === old) return { from };
            }
            if (readsAs(old, value)) {
                // This file is not written like that: stop paying for the cheap proof.
                asWriter = false;
                return { from };
            }
            return { from, text: this.patchItem(old, value, style, base, exact) };
        });

        if (this.root && rootForm && !single) return this.toArray(list, entries, rowKeys, style);
        if (this.root && !rootForm && single) return this.toObject(list, entries[0], rowKeys, style);
        const written = writeList(list, entries, gap);
        return this.remember(rowKeys, written.text, written);
    }

    /** The written text is the source now; `list` when its item borders are known. */
    private remember(rowKeys: string[], text = this.text, list?: SourceList): string {
        this.text = text;
        this.list = list;
        this.keys = rowKeys;
        this.count = rowKeys.length;
        return text;
    }

    private items(): SourceList | undefined {
        if (!this.list) {
            let list: SourceList;
            if (this.lines) list = scanLines(this.text);
            else if (this.root && this.text[this.root.head.length] === "{") {
                const { head, tail } = this.root;
                list = { text: this.text, starts: [head.length], ends: [this.text.length - tail.length] };
            } else list = scanContainer(this.text).list;
            this.list = list;
        }
        return this.list.starts.length && this.list.starts.length === this.count ? this.list : undefined;
    }

    /** From the first object of the file that has a member, else from the first such array. */
    private detectStyle(list: SourceList): JsonStyle {
        const fallback = { ...(this.lines ? COMPACT : PRETTY), eol: this.eol };
        let found: string | undefined;
        for (let i = 0; i < list.starts.length; i++) {
            const start = list.starts[i];
            const first = this.text[start];
            if (first !== "{" && first !== "[") continue;
            const item = this.text.slice(start, list.ends[i]);
            if (/^[[{]\s*[\]}]$/.test(item)) continue;
            if (first === "{") return styleOf(item, fallback, this.lines);
            found ??= item;
        }
        return found ? styleOf(found, fallback, this.lines) : fallback;
    }

    private defaultGap(list: SourceList, style: JsonStyle): string {
        if (this.lines) return style.eol;
        if (list.starts.length > 1 && this.text[this.root?.head.length ?? 0] !== "{") {
            return this.text.slice(list.ends[0], list.starts[1]);
        }
        const head = this.text.slice(0, list.starts[0]);
        const inside = head.slice(head.indexOf("[") + 1);
        return "," + (inside.includes("\n") ? inside : afterComma(style.comma));
    }

    /** New text for an item whose source no longer reads as its value. */
    private patchItem(old: string, value: any, style: JsonStyle, base: string, exact: boolean): string {
        if (value && typeof value === "object" && !JSON.isRawJSON(value)) {
            const source = parseExactJson(old).value;
            const patched = patchValue(old, value, undefined, "", source, undefined, "", style, base, exact);
            // The one proof: what is written reads as the row. Else the row is written anew.
            if (readsAs(patched, value)) return patched;
        }
        return formatValue(value, style, base, exact);
    }

    /** A root object gets a second row: its text becomes the first element, one level deeper. */
    private toArray(list: SourceList, entries: ListEntry[], rowKeys: string[], style: JsonStyle): string {
        const { head, tail } = this.root!;
        const step = style.multiline ? style.eol + style.unit : style.pad;
        const items = entries.map((entry) => {
            const text = entry.from < 0 ? entry.text! : entry.text ?? this.text.slice(list.starts[0], list.ends[0]);
            return style.multiline ? text.replace(/\n/g, "\n" + style.unit) : text;
        });
        const comma = style.multiline ? "," + step : style.comma;
        const end = style.multiline ? style.eol : style.pad;
        return this.remember(rowKeys, head + "[" + step + items.join(comma) + end + "]" + tail);
    }

    /** The added rows are gone again: the object leaves the array, one level less deep. */
    private toObject(list: SourceList, entry: ListEntry, rowKeys: string[], style: JsonStyle): string {
        const { head, tail } = this.root!;
        const text = entry.text ?? this.text.slice(list.starts[entry.from], list.ends[entry.from]);
        return this.remember(rowKeys, head + (style.multiline ? text.split("\n" + style.unit).join("\n") : text) + tail);
    }
}
