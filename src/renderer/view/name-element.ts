import type { SegmentedControl } from "@persephone-ui/core";
import { setData } from "./set-data";

/** Gives a component of the kit the attributes by which agents, scripts and tests find it in Persephone. */
export function nameElement<T extends { readonly root: HTMLElement }>(view: T, type: string, name?: string): T {
    setData(view.root.dataset, "type", type);
    setData(view.root.dataset, "name", name);
    return view;
}

/** Names every segment by its value, such as `tools-hub-tab-editors`. After `mount`, and again after new `items`. */
export function nameSegments(control: SegmentedControl, prefix: string): void {
    for (const radio of control.root.querySelectorAll("input")) {
        if (radio.parentElement) radio.parentElement.dataset.name = prefix + radio.value;
    }
}
