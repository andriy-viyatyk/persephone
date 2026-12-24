# US-2571: JSON and JSONL rows are written from their source text

## Status

**Status:** Done (2026-12-24)
**Priority:** High
**Epic:** [EPIC-276](../../epics/EPIC-276.md)
**Findings:** EDC2-1, EDC2-B6 (JSON/JSONL part), EDC2-B5 ([review](../../reviews/code-review-2026-12-24/08-editors-content.md))

## Goal

A JSON or JSONL file changes only where the user changed something: spacing, line breaks, final line break, key order,
duplicate keys, number and escape spelling and blank lines stay. A new row in a list of plain values or arrays is a
plain value or an array.

## Background

- `grid/formats/json-codec.ts` and `jsonl-codec.ts`: `serialize(rows, columns)` runs `JSON.stringify` over all rows
  (4 spaces for JSON, compact for JSONL). Only the line break and the final break come from the file (`textLayout`).
- `grid/formats/GridCodec.ts`: `GridDocument`, and `wrapPlainRows` (plain items are `{ value }` rows; the fact follows the
  row key).
- `grid/utils/grid-utils.ts`: `getRowKey` / `registerRow` (the key of a parsed row is its item index),
  `rewriteRowKeys` (Edit Columns builds new row objects, keys in their old order).
- `grid/utils/exact-numbers.ts`: numbers a double cannot hold are strings with a mark on the holder object
  (`isExactNumber`, `parseExactJson`, `exactNumberReplacer`, `exactNumberValue`). US-2573 changes `MAY_BE_INEXACT`.
- `grid/GridEditor.ts`: `serializeQueuedEdits` → `onDataChanged` → `gridDocument.serialize(liveRows(), columns)` →
  `writeToHost`. `reparseRows` replaces `gridDocument` for every text that is not the Grid's own write.

Checked facts about the text host (no change needed):

- `writeToHost` → `ContentHostSlot.write` → `TextFileModel.changeContent` stores the string as it is. Nothing normalizes
  line breaks. The echo guard keeps the own write from parsing again, so the `GridDocument` and its source live on.
- The text never holds a BOM: `decodeBuffer` (`core/utils/text-encoding.ts`) removes it and names the encoding
  (`utf-8-bom`, `utf-16le`, `utf-16be`); `encodeString` puts it back. The codecs do nothing for it.
- A Text editor (Monaco) makes mixed line breaks uniform only when the user types there; a switch alone writes nothing.
- A script's `page.editor.rows` is a copy of the array, not of the rows: it can change a row object in place. Only the
  comparison of this design catches that.

## Design

### Owners

| Rule | Owner |
|---|---|
| A text as head, items, gaps, tail; how a list is written | `grid/formats/source-text.ts` (new; US-2572 uses it too) |
| Item and member borders, file style, patch of a row, "reads as the same data", root object ↔ array | `grid/formats/json-source.ts` (new) |
| What is a plain item, what a new row is | `grid/formats/GridCodec.ts` (`wrapPlainRows`) |

### What is proved

- A source piece is kept only when it is what `JSON.stringify` writes for the row, or reading it gives the row's keys and
  values (`sameValue`).
- A patched piece is read again and must read as the row (`readsAs`); else the row is written anew. So member alignment,
  rename detection and style detection decide only **where** text goes, never **what data** is written.
- The list is valid JSON by construction: every gap is a source gap (one comma and space, or for JSONL a line break and
  space) or the default gap of the same shape.

### Decisions

- **Which pieces.** Found at the first write. When their number is not the number of rows, the whole text is written as
  today. `parse` only keeps the text.
- **Which row is which piece:** by row key. The keys of the source are `"0"`…`"n-1"` after parse, then the keys of the
  last write.
- **Members and integer-like keys.** JavaScript puts keys such as `"10"` first, so order is never compared. Members are
  matched by name (the decoded key text). Source order stays. A new member goes after the member of the key that
  precedes it in the row (first when there is none).
- **Duplicate keys.** The last occurrence takes the change. A removed or renamed key removes or renames every occurrence.
- **Rename.** `serialize` gets no rename list, so it is inferred (`renamedKeys`): when the keys differ by position and
  every value is still at its place, the keys alone changed (also a swap or a chain a→b→c; a changed value never changes
  the order of the keys); else each new key takes the place of a removed one (equal value first, then the same position).
- **Plain rows.** "Same as the source" means: what the row writes (`unwrap(row)`: the plain value, a `rawJSON` number, or
  the row object once it has a second property) reads the same as the piece.
- **`undefined`** in an object means no key. In an array it means `null`, as `JSON.stringify` writes it.
- **`-0`, `NaN`, `Infinity`.** A source `-0` differs from a live `0`. A live `-0`, `NaN` or `Infinity` is the same as what
  the writer writes for it (`0`, `null`), so a second write does not move bytes.
- **Nested values** changed in place (a script) are patched the same way: an object keeps its other members, an array of
  the same length its other elements. An array of another length, or another type, is new text.
- **Style** comes from the first item that is an object with a member, else from the first non-empty array (needed for
  arrays of arrays). It is found once per document. Without one: 4 spaces for JSON, compact for JSONL (today's).
- **Default gap:** the gap before the second item; with one item, a comma and the space after `[`; JSONL: the file's line
  break.
- **Cheap proof first.** While pieces are exactly `JSON.stringify` output (with the file's unit and line break), nothing
  is parsed. The first unchanged piece that is not ends this for the write.
- **Empty lists.** No rows and no items in the source: the text stays (`[ ]` stays `[ ]`). An empty file, a blank JSONL
  text, and "all rows deleted" are written by today's writer (`[]` / empty); the next added rows have today's format. A
  whitespace-only JSON file is a parse error and is never written. Adding a row to a blank JSONL text drops its blank
  lines (as today).
- **Root object.** It stays an object while the only row is row `"0"`. A second row makes it an array: the object text one
  level deeper (a one-line object gives a one-line array). Deleting the added rows gives back the original bytes.
- **JSONL:** items are the lines without their surrounding space (`String.trim`, as the codec). Blank lines and spaces are
  in the gaps; no final break stays no final break.
- **Memory.** Before the first write the document holds only the host's own string. After it: the written text (the host
  holds the same string), two number arrays and the row keys; the old text is released. Measured after a write with
  713,000 rows: 216 MB against 196 MB today.

### Differences from the epic design

1. `newRow(rowKey)` instead of `newRow()`: the plain fact follows the row key, so the document must know it.
2. A `SourceList` holds only borders; head and tail are implied and the row keys are in `JsonSource`.
3. A rename is inferred from the live and source key order, not told to `serialize`. A rename together with a changed
   value (a type change in the same Apply) falls back to pairing by position.
4. The style also comes from an array item when no item is an object.
5. A second, cheaper proof (equal to `JSON.stringify`) is added for speed.
6. Found and fixed on the way: a plain line that held a kept number and was cleared to `undefined` by a script is written
   by today's code as an empty line (the row disappears). `wrapPlainRows` now writes `null`.

## Implementation plan

- [x] Write the tests of [Tests](#tests) first and see them fail.
- [x] Add `src/renderer/editors/grid/formats/source-text.ts`:

```ts
/** A text as a list: head, items with a gap before each one but the first, tail. Format free. */
export interface SourceList {
    readonly text: string;
    /** Borders of item i: `starts[i]` to `ends[i]`. The head ends at `starts[0]`. */
    readonly starts: readonly number[];
    readonly ends: readonly number[];
}

/** One item of the text to write: source item `from` (-1: a new one), with other text when `text` is set. */
export interface ListEntry {
    readonly from: number;
    readonly text?: string;
}

/**
 * Head, the entries, tail. A source item keeps the gap before it; a new one, and one that was first and no
 * longer is, gets `defaultGap`. A deleted item therefore goes with its gap (the first one: with the gap of
 * the new first item). Returns the written text as a list of its own. `source` needs an item.
 */
export function writeList(source: SourceList, entries: readonly ListEntry[], defaultGap: string): SourceList {
    const { text, starts, ends } = source;
    const parts: string[] = [];
    const newStarts: number[] = [];
    const newEnds: number[] = [];
    let length = 0;
    // Neighbouring source text is taken as one slice.
    let from = 0;
    let to = 0;
    const flush = () => {
        if (to > from) parts.push(text.slice(from, to));
        from = to;
    };
    const copy = (start: number, end: number) => {
        if (start !== to) {
            flush();
            from = start;
        }
        to = end;
        length += end - start;
    };
    const add = (value: string) => {
        flush();
        parts.push(value);
        length += value.length;
    };

    copy(0, starts[0]);
    entries.forEach((entry, n) => {
        const i = entry.from;
        if (n > 0) {
            if (i > 0) copy(ends[i - 1], starts[i]);
            else add(defaultGap);
        }
        newStarts.push(length);
        if (entry.text === undefined) copy(starts[i], ends[i]);
        else add(entry.text);
        newEnds.push(length);
    });
    copy(ends[ends.length - 1], text.length);
    flush();
    return { text: parts.join(""), starts: newStarts, ends: newEnds };
}
```

- [x] Add `src/renderer/editors/grid/formats/json-source.ts`:

```ts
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
export interface JsonStyle {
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
export function styleOf(text: string, fallback: JsonStyle, oneLine: boolean): JsonStyle {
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
export function sameValue(live: any, liveHolder: unknown, liveKey: string, source: any, sourceHolder: unknown, sourceKey: string): boolean {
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
export function readsAs(text: string, value: unknown): boolean {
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
export function formatValue(value: unknown, style: JsonStyle, base: string, exact: boolean): string {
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
export function patchObject(text: string, live: any, source: any, style: JsonStyle, base: string, exact: boolean): string {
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
```

- [x] `src/renderer/editors/grid/utils/exact-numbers.ts`, in `declare global` → `interface JSON` add
  `isRawJSON(value: unknown): boolean;`.
- [x] `src/renderer/editors/grid/formats/GridCodec.ts`:

```diff
@@ -9,6 +9,8 @@
     readonly columns: Column[];
     /** Set when the text could not be read. Such a document is never written. */
     readonly error?: string;
+    /** A blank row of this document's shape, under the key the editor gives it. */
+    newRow(rowKey: string): any;
     serialize(rows: readonly unknown[], columns: readonly Column[]): string;
 }
 
@@ -28,7 +30,7 @@
 }
 
 export function failedDocument(error: string): GridDocument {
-    return { rows: [], columns: [], error, serialize: () => "" };
+    return { rows: [], columns: [], error, newRow: () => ({}), serialize: () => "" };
 }
 
 /** The line break of a JSON/JSONL text and whether it ends with one. */
@@ -56,13 +58,22 @@
     });
     registerRows(rows);
 
+    const allPlain = items.length > 0 && items.every((item) => item === null || typeof item !== "object");
+    const allArrays = items.length > 0 && items.every((item) => Array.isArray(item));
+    const newRow = (rowKey: string): any => {
+        if (allArrays) return [];
+        if (!allPlain) return {};
+        plain.add(rowKey);
+        return { value: undefined };
+    };
+
     const unwrap = (row: any): unknown => {
         if (!plain.has(getRowKey(row))) return row;
         if (!Object.prototype.hasOwnProperty.call(row, "value")) return row;
         if (Object.keys(row).some((key) => key !== "value" && row[key] !== undefined)) return row;
         // A cleared cell stays a line: null.
-        return isExactNumber(row, "value") ? exactNumberValue(row, "value", row.value) : row.value ?? null;
+        return (isExactNumber(row, "value") ? exactNumberValue(row, "value", row.value) : row.value) ?? null;
     };
 
-    return { rows, unwrap };
+    return { rows, unwrap, newRow };
 }
```

- [x] `src/renderer/editors/grid/formats/json-codec.ts`:

```diff
@@ -4,6 +4,7 @@
 import {
     codecErrorText, failedDocument, textLayout, wrapPlainRows, type GridCodec,
 } from "./GridCodec";
+import { JsonSource } from "./json-source";
 
 export const jsonCodec: GridCodec = {
     parse(content) {
@@ -20,20 +21,26 @@
         if (!objectRoot && !Array.isArray(parsed)) return failedDocument(t("editors.gridPlainJsonRoot"));
 
         const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
-        const { rows, unwrap } = wrapPlainRows(items, (i) => isExactNumber(items, String(i)));
+        const { rows, unwrap, newRow } = wrapPlainRows(items, (i) => isExactNumber(items, String(i)));
         const { eol, finalBreak } = textLayout(content);
 
+        const source = new JsonSource(content, false, rows.length, eol);
+
         return {
             rows,
             columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
+            newRow,
             serialize(liveRows) {
                 const values = liveRows.map(unwrap);
+                const keys = liveRows.map(getRowKey);
                 // A single object stays one while the grid holds exactly that row.
-                const single = objectRoot && liveRows.length === 1 && getRowKey(liveRows[0]) === "0";
-                const text = JSON.stringify(
-                    single ? values[0] : values, exact || hasExactNumbers(liveRows) ? exactNumberReplacer : undefined, 4,
-                );
-                return text.replace(/\n/g, eol) + (finalBreak ? eol : "");
+                const single = objectRoot && liveRows.length === 1 && keys[0] === "0";
+                const keep = exact || hasExactNumbers(liveRows);
+                const whole = () => {
+                    const text = JSON.stringify(single ? values[0] : values, keep ? exactNumberReplacer : undefined, 4);
+                    return text.replace(/\n/g, eol) + (finalBreak ? eol : "");
+                };
+                return source.write(keys, values, keep, single, whole);
             },
         };
     },
```

- [x] `src/renderer/editors/grid/formats/jsonl-codec.ts`:

```diff
@@ -1,7 +1,8 @@
 import { errMessage } from "../../../../shared/utils";
-import { getGridDataWithColumns } from "../utils/grid-utils";
+import { getGridDataWithColumns, getRowKey } from "../utils/grid-utils";
 import { exactColumns, exactNumberReplacer, hasExactNumbers, parseExactJson } from "../utils/exact-numbers";
 import { failedDocument, textLayout, wrapPlainRows, type GridCodec } from "./GridCodec";
+import { JsonSource } from "./json-source";
 
 export const jsonlCodec: GridCodec = {
     parse(content) {
@@ -24,18 +25,23 @@
             }
         }
 
-        const { rows, unwrap } = wrapPlainRows(items, (i) => exactLines.has(i));
+        const { rows, unwrap, newRow } = wrapPlainRows(items, (i) => exactLines.has(i));
         const { eol, finalBreak } = textLayout(content);
 
+        const source = new JsonSource(content, true, rows.length, eol);
+
         return {
             rows,
             columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
+            newRow,
             serialize(liveRows) {
-                const replacer = exact || hasExactNumbers(liveRows) ? exactNumberReplacer : undefined;
-                const text = liveRows
-                    .map((row) => JSON.stringify(unwrap(row), replacer))
-                    .join(eol);
-                return text && finalBreak ? text + eol : text;
+                const values = liveRows.map(unwrap);
+                const keep = exact || hasExactNumbers(liveRows);
+                return source.write(liveRows.map(getRowKey), values, keep, false, () => {
+                    const replacer = keep ? exactNumberReplacer : undefined;
+                    const text = values.map((value) => JSON.stringify(value, replacer)).join(eol);
+                    return text && finalBreak ? text + eol : text;
+                });
             },
         };
     },
```

- [x] `src/renderer/editors/grid/formats/csv-codec.ts`: the returned document gets `newRow: () => ({})`
  (`return { rows, columns, serialize, newRow: () => ({}) };`).
- [x] `src/renderer/editors/grid/GridEditor.ts`, method `newRow`:

```ts
// before
newRow = (): any => {
    const row: any = {};
    registerRow(row, (this._maxRowId++).toString());
    return row;
};
// after
newRow = (): any => {
    const key = (this._maxRowId++).toString();
    const row = this.gridDocument?.newRow(key) ?? {};
    registerRow(row, key);
    return row;
};
```

- [x] Run the check scripts against the implementation (below), `npm run typecheck`, `npm run lint`, the new tests, and a
  live smoke test (a 2-space file, a JSONL file, a script that changes `page.editor.rows[0]` in place).
- [x] Completion: `assets/guides/editors/grid.md` (replace "JSON is written with four-space indentation" with the rule:
  only changed values get new text, new text follows the file), `doc/architecture/key-files/editors.md` (two new files).

### Check scripts (run again after implementation)

Throwaway scripts of the session, not in the repository:

| Command | Checks |
|---|---|
| `node build.mjs --impl` | bundles `before\` (today's codecs, saved copies) and the repository's codecs. Without `--impl`: the draft in `draft\` |
| `node fuzz.mjs 20000 <seed>` | random JSON/JSONL texts and random edits, adds, deletes, renames, in-place nested changes: no change → output equals input; output means what today's writer's output means; a second write gives the same text; one changed string cell changes only its bytes |
| `node ui-expect.mjs` | the exact bytes of the UI scenarios |
| `node cases.mjs` | prints the output of the hand cases, with the text of the existing "Large numbers" test |
| `bash bench.sh` | the performance table |

Result for the draft: seeds 1, 7, 99, 2024, 12345 of 20,000 texts passed (about 50,000 writes and 9,000 one-cell checks
per seed). The fuzz allows two differences from today: a new row in a plain list, and a cleared kept number (both fixes).

## Performance

Generated data, about 50 MB, one process per line (`bench.mjs`), real codecs with US-2573's `MAY_BE_INEXACT` as it was in
the working tree on 2026-12-24. Times in ms; heap in MB after GC (the text itself is about 55 MB). `write 1` is the first
write after open (finds the pieces), `write 2+` the range of the next three. Other agents were working on the machine:
times of the same line differ by up to 2x between runs.

| File (rows) | Code | open | write 1 | write 2+ | heap open | heap after writes |
|---|---|---|---|---|---|---|
| json short (476,583) | today | 1324 | 870 | 816–1067 | 98 | 472 |
| json short (476,583) | draft | 1290 | 927 | 723–800 | 98 | 161 |
| jsonl short (713,587) | today | 2023 | 488 | 568–590 | 147 | 196 |
| jsonl short (713,587) | draft | 1791 | 641 | 441–473 | 147 | 216 |
| json digits16 (438,576) | today | 1117 | 717 | 703–908 | 92 | 440 |
| json digits16 (438,576) | draft | 1106 | 717 | 551–564 | 92 | 155 |
| jsonl digits16 (631,619) | today | 1373 | 414 | 439–537 | 118 | 167 |
| jsonl digits16 (631,619) | draft | 1341 | 646 | 526–592 | 118 | 186 |
| jsonl bigid (593,958) | today | 4547 | 1124 | 1093–1238 | 238 | 288 |
| jsonl bigid (593,958) | draft | 5079 | 1218 | 1103–1165 | 238 | 306 |
| jsonl spaced (713,587) | today | 1524 | 400 | 414–437 | 147 | 196 |
| jsonl spaced (713,587) | draft | 1398 | 801 | 652–711 | 147 | 223 |

- `digits16`: every row has a 17-digit double. `bigid`: every row has a 19-digit id. `spaced`: JSONL with `", "` and
  `": "` (not `JSON.stringify` output), where the cheap proof never helps.
- **Open** runs the same code as today (parse) and only keeps a reference; the differences are noise.
- **First write**, `json short`, three runs of each on a quieter machine: today 689 / 665 / 860 ms, draft 737 / 1388 /
  1000 ms (the table's run: 870 and 927). The median is about 1.25 times today's; one draft run was 2 times.
- **Later writes** are about equal or faster for pretty JSON and for JSONL from `JSON.stringify`. JSONL in another style
  (`spaced`) costs about 0.3 s more per write (one `JSON.parse` per row). Without the cheap proof the draft needed 3–8 s
  per write for the `digits16` and `bigid` JSONL files (the number reviver on every row, with the old `MAY_BE_INEXACT`).
- The border scan is one `charCodeAt` loop. An earlier version with a RegExp walker made the first write of a pretty file
  0.3–0.5 s slower.
- Today's writer makes the 50 MB JSON file 61 MB and the heap about 450 MB; the draft does not.

## Tests

New file `integration-test/tests/editors/grid/source-text.test.mjs`, names start with `Source text:`
(`npm run test:ui -- --area editors/grid --test "Source text:"`). Helpers as in `write-back.test.mjs` (`editCell`, `save`,
`scenario`, `applyColumns`). **Exact bytes:** after `save`, `readFileSync(page.filePath, "utf8")` from `node:fs` (it keeps
a BOM as `\uFEFF`; `fs.read` of the app does not). Each step below ends with save + `toBe(expected)`. Inputs are written
as JavaScript string literals; `X.replace(a, b)` is the exact expected file.

1. **`a one-cell edit changes only that cell in a 2-space file`** (`data.json`, grid-json)
   - `TWO = '[\n  {\n    "name": "Ada",\n    "price": 1.0,\n    "10": "ten",\n    "note": "caf\\u00e9",\n    "dup": 1,\n    "dup": 2\n  },\n  {\n    "name": "Bo",\n    "price": 1e5,\n    "10": "x",\n    "note": "a\\/b",\n    "dup": 3\n  }\n]\n'`
   - edit `cell(1,'name')` → `Cy`: `E = TWO.replace('"Bo"', '"Cy"')`
   - edit `cell(0,'dup')` → `9`: `E.replace('"dup": 2', '"dup": 9')`
2. **`Python-style and compact JSON keep their spacing`**
   - `PY = '[{"name": "caf\\u00e9", "n": 1.0},\n {"name": "Bo", "n": 1e5}]'`; edit `cell(1,'name')` → `Cy`:
     `E = PY.replace('"Bo"', '"Cy"')`
   - `editor.addRows(1)`, edit `cell(2,'name')` → `Di`: `E.replace('1e5}]', '1e5},\n {"name": "Di"}]')`
   - second page `MIN = '[{"name":"Ada","n":1.50},{"name":"Bo","n":2}]\n'`; click `cell(1,'name')`, Escape,
     `Control+Insert`, edit `cell(1,'name')` → `Di`:
     `'[{"name":"Ada","n":1.50},{"name":"Di"},{"name":"Bo","n":2}]\n'`
3. **`a JSONL file keeps blank lines, spaces and the missing final break`** (grid-jsonl)
   - `LINES = '\r\n{"n": 1.0, "name": "Ada"}\r\n\r\n  {"n": 2.50, "name": "Bo"}  \r\n{"n":3,"name":"caf\\u00e9"}'`
   - edit `cell(1,'name')` → `Cy`: `E = LINES.replace('"Bo"', '"Cy"')`
   - `addRows(1)`, edit `cell(3,'name')` → `Di`: `F = E + '\r\n{"name": "Di"}'`
   - click `cell(0,'n')`, Escape, `Control+Delete`: `F.replace('{"n": 1.0, "name": "Ada"}\r\n\r\n  ', '')`
4. **`a file with a BOM keeps it`** (written with `writeFileSync`, then `pages.openFile`)
   - `BOM = '\uFEFF[\r\n  {"name": "Ada", "n": 1.0}\r\n]\r\n'`; edit `cell(0,'name')` → `Bo`: `BOM.replace('Ada', 'Bo')`
5. **`rows added and deleted move no other byte`**
   - `THREE = '[\n  {\n    "n": 1.0\n  },\n  {\n    "n": 2.0\n  },\n  {\n    "n": 3.0\n  }\n]\n'`
   - click `cell(1,'n')`, Escape, `Control+Insert`, edit `cell(1,'n')` → `5`:
     `THREE.replace('1.0\n  },', '1.0\n  },\n  {\n    "n": 5\n  },')`
   - click `cell(1,'n')`, Escape, `Control+Delete`: `THREE`
   - same on `cell(0,'n')`: `'[\n  {\n    "n": 2.0\n  },\n  {\n    "n": 3.0\n  }\n]\n'`
   - `addRows(1)`: `'[\n  {\n    "n": 2.0\n  },\n  {\n    "n": 3.0\n  },\n  {}\n]\n'`
   - `deleteRows([rowKeys[2]])`, `deleteRows([rowKeys[1]])` (two steps, one save): `'[\n  {\n    "n": 2.0\n  }\n]\n'`
   - delete the last row: `'[]\n'`; `addRows(1)`: `'[\n    {}\n]\n'`
6. **`Edit Columns renames and deletes keys in place`**
   - `COLS = '[\n  {"id": 1.0, "name": "Ada", "x": 1},\n  {"id": 2.0, "name": "Bo", "x": 2}\n]\n'`
   - Edit Columns, `cell(1,'newKey')` → `who`, Apply: `E = COLS.replaceAll('"name"', '"who"')`
   - Edit Columns, focus the popover row of `x` (row 2; close a cell editor with Escape if the click opened one),
     `Control+Delete`, Apply: `F = E.replace(', "x": 1', '').replace(', "x": 2', '')`
   - swap: Edit Columns, `cell(0,'newKey')` → `who`, `cell(1,'newKey')` → `id`, Apply (`1.0` stays):
     `'[\n  {"who": 1.0, "id": "Ada"},\n  {"who": 2.0, "id": "Bo"}\n]\n'`
7. **`a new row in a list of values or arrays is a value or an array`** (EDC2-B5)
   - `'["a", "b"]\n'`: `addRows(1)`, edit `cell(2,'value')` → `new`: `'["a", "b", "new"]\n'`
   - JSONL `'"a"\n"b"\n'`: the same: `'"a"\n"b"\n"new"\n'`
   - `MATRIX = '[\n  [1.0, 2],\n  [3, 4.50]\n]\n'`: `addRows(1)`, edit `cell(2,'0')` → `9`, `cell(2,'1')` → `8`:
     `MATRIX.replace('4.50]', '4.50],\n  [9, 8]')`; then `cell(0,'1')` → `7`: that with
     `.replace('[1.0, 2]', '[1.0, 7]')`
8. **`a row changed by a script in place is written`**
   - `SCRIPT = '[\n  {"s": "a", "meta": {"k": 1.0, "l": 2.0}},\n  {"s": "b", "meta": {"k": 3.0}}\n]\n'`
   - `ctx.script`: `app.pages.findPage(id).editor.rows[0].meta.k = 5;` then edit `cell(1,'s')` → `z`:
     `SCRIPT.replace('"k": 1.0', '"k": 5').replace('"b"', '"z"')`
9. **`a single object becomes an array and comes back`**
   - `OBJ = '{\r\n  "name": "Ada",\r\n  "n": 36.0\r\n}\r\n'`; `addRows(1)`:
     `'[\r\n  {\r\n    "name": "Ada",\r\n    "n": 36.0\r\n  },\r\n  {}\r\n]\r\n'`
   - `deleteRows([rowKeys[1]])`: `OBJ`

**On today's code** all nine fail: 1–6, 8 and 9 because the file is rewritten (4 spaces, `1.0` → `1`, `1e5` → `100000`,
duplicate key dropped, `"10"` first, blank lines removed); in 4 the BOM survives today and only the format differs; 7
because the new row is `{"value":"new"}` or `{"0":9,"1":8}`. Scenario 8 also fails for any design that keeps text by
"touched rows" instead of comparing.

**Existing tests: none changes.** Their JSON inputs are in today's format (the "Large numbers" text was checked with
`cases.mjs`) or are compared after `JSON.parse` (`data-operations`, `live-rows`, `number-column`). The one JSON write of
`columns-kept` ("Edit Columns swaps two keys", which compares the key order) is checked in `ui-expect.mjs`. The draft was not run in
the app; the UI scenarios have not been run.

## Concerns

- JSONL that `JSON.stringify` did not write costs about 0.3 s more per write of a 50 MB file.
- After all rows are deleted the file's style is gone; new rows are written with 4 spaces.
- A file with several styles gives new text in the style of its first object.
- Scenario 8 relies on `page.editor.rows` returning the live row objects inside the app; that was read in the code
  (`GridEditor.getRows`), not run.

## Results (2026-12-24)

- The code is the draft as written; no deviation. The test file locates a cell of a given page with `[data-page-id]`
  (`data-name="grid-editor-…"` holds the editor id, not the page id).
- `Source text:` tests: before the change 0 of 9 passed (files rewritten; `{"value":"new"}` for a new plain row);
  after it 9 of 9. `Write-back:` 11 of 11 and `Edit Columns swaps two keys` 1 of 1.
- `--impl` checks: `fuzz.mjs 20000` with seeds 31, 512, 4040, 77777, 909090: 0 errors; `ui-expect.mjs` passed;
  `cases.mjs` prints the same as for the draft.
- `bench.sh`, one run: open times as today's. First write of `jsonl spaced` 1.0 s against 0.5 s, `jsonl digits16`
  0.7 s against 0.4 s; later writes of pretty JSON are faster; heap after writes of pretty JSON 155-161 MB against
  440-472 MB.
- Dev app smoke test: a one-cell edit of a 2-space file kept its spacing and `1.0`.

## Acceptance criteria

- [x] With no change of the data, a write gives the bytes of the file.
- [x] One changed cell changes only the bytes of that value (JSON and JSONL; any spacing).
- [x] Added and deleted rows and columns move no other byte; a rename changes the key texts.
- [x] A new row in a list of plain values or arrays is written plain or as an array.
- [x] A row changed in place by a script is written.
- [x] `fuzz.mjs` passes with `--impl`; open of a 50 MB file is not slower.
- [x] The nine tests pass; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/grid/formats/source-text.ts` | new |
| `src/renderer/editors/grid/formats/json-source.ts` | new |
| `src/renderer/editors/grid/formats/GridCodec.ts` | `newRow`, cleared plain number |
| `src/renderer/editors/grid/formats/json-codec.ts`, `jsonl-codec.ts` | write through `JsonSource` |
| `src/renderer/editors/grid/formats/csv-codec.ts` | `newRow` only (US-2572 does the rest) |
| `src/renderer/editors/grid/GridEditor.ts` | `newRow` |
| `src/renderer/editors/grid/utils/exact-numbers.ts` | declare `JSON.isRawJSON` |
| `integration-test/tests/editors/grid/source-text.test.mjs` | new |
| `assets/guides/editors/grid.md`, `doc/architecture/key-files/editors.md` | at completion |

**No change:** `GridEditorFacade.ts` (its help stays true), `GridBodyView.ts`, `GridEditorView.ts`,
`GridColumnSettings.ts`, `components/ColumnsOptions.ts`, `utils/grid-utils.ts`, `log-view/items/GridOutputView.ts` (uses
no codec), `TextHostEditorModel.ts`, `content-host-slot.ts`, `text-encoding.ts`.
