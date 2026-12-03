/**
 * Rehype plugin that wraps everything inside a `<details>` block except its
 * `<summary>` in `<div class="md-details-body">`.
 *
 * The wrapper gives the expanded block's content its own box, so the preview can
 * draw a guide line that starts below the title and ends exactly where the block
 * ends, however the title wraps (see `MarkdownBlock.css`). The `<details>`
 * element itself cannot carry that line: it would also run beside the title.
 *
 * Runs after sanitizing; it only adds a plain `div`.
 */
import type { Root, Element, ElementContent } from "hast";

export const DETAILS_BODY_CLASS = "md-details-body";

export function rehypeDetailsBody() {
    return (tree: Root) => {
        walk(tree);
    };
}

function walk(node: Root | Element): void {
    for (const child of node.children) {
        if (child.type !== "element") continue;
        walk(child);
        if (child.tagName === "details") wrapBody(child);
    }
}

function wrapBody(details: Element): void {
    const summaries: ElementContent[] = [];
    const body: ElementContent[] = [];
    for (const child of details.children) {
        if (child.type === "element" && child.tagName === "summary" && summaries.length === 0) {
            summaries.push(child);
        } else {
            body.push(child);
        }
    }
    if (!body.some(hasContent)) return;

    details.children = [
        ...summaries,
        {
            type: "element",
            tagName: "div",
            properties: { className: [DETAILS_BODY_CLASS] },
            children: body,
        },
    ];
}

function hasContent(node: ElementContent): boolean {
    if (node.type === "text") return node.value.trim() !== "";
    return node.type === "element";
}
