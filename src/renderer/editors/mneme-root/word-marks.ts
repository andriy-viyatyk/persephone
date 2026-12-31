import "./word-marks.css";

const MARK = "mneme-word";

/** Marks the words of a search in its results, with a highlight of the browser: the results themselves aren't changed. */
export class WordMarks {
    private ranges: Range[] = [];

    public show(root: HTMLElement, query: string): void {
        this.clear();
        const words = query.trim().split(/\s+/).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        if (!words.length) return;
        const pattern = new RegExp(words.join("|"), "gi");
        const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
            const node = texts.currentNode as Text;
            for (const { index, 0: word } of node.data.matchAll(pattern)) {
                const range = document.createRange();
                range.setStart(node, index);
                range.setEnd(node, index + word.length);
                this.ranges.push(range);
            }
        }
        const highlight = CSS.highlights.get(MARK) ?? new Highlight();
        CSS.highlights.set(MARK, highlight);
        for (const range of this.ranges) highlight.add(range);
    }

    public clear(): void {
        const highlight = CSS.highlights.get(MARK);
        for (const range of this.ranges) highlight?.delete(range);
        this.ranges = [];
    }
}
