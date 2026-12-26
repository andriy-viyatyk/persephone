interface Change { start: number; end: number; lines: string[] }
const split = (text: string): string[] => text.split(/\r\n|\n/);

/** The one changed line range that turns `base` into `next`. */
function changedRange(base: string[], next: string[]): Change {
    const limit = Math.min(base.length, next.length);
    let start = 0;
    while (start < limit && base[start] === next[start]) start++;
    let tail = 0;
    while (tail < limit - start && base[base.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
    return { start, end: base.length - tail, lines: next.slice(start, next.length - tail) };
}

const isEmpty = (change: Change) => change.start === change.end && change.lines.length === 0;

/** Combines two changes of `base` by lines; `undefined` when they touch the same or adjacent lines. */
export function mergeLines(base: string, current: string, incoming: string): string | undefined {
    if (current === base) return incoming;
    if (incoming === base || incoming === current) return current;
    const original = split(base);
    const ours = changedRange(original, split(current));
    const theirs = changedRange(original, split(incoming));
    if (isEmpty(theirs)) return current;    // only line endings differ
    if (isEmpty(ours)) return incoming;
    const [first, second] = ours.start <= theirs.start ? [ours, theirs] : [theirs, ours];
    if (first.end >= second.start) return undefined;
    return [
        ...original.slice(0, first.start), ...first.lines,
        ...original.slice(first.end, second.start), ...second.lines,
        ...original.slice(second.end),
    ].join(current.includes("\r\n") ? "\r\n" : "\n");
}
