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
