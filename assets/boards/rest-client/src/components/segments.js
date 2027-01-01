import { SegmentedControl } from "../../lib/ui-kit/core.js";

/** A small segmented control of the kit. Every segment has its value as `data-value`, by which tests and agents find it. */
export function createSegments({ items, value, name, label, onChange }) {
    const control = new SegmentedControl({ items, value, label, size: "small", onChange });
    const root = control.mount();
    root.dataset.name = name;
    for (const segment of root.children) segment.dataset.value = segment.querySelector("input").value;
    return control;
}
