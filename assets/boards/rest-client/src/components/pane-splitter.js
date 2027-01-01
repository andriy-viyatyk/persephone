import { Splitter } from "../../lib/ui-kit/core.js";

/** The kit's splitter for two panels below each other. Its size is a part of both, in percent. */
export function createPaneSplitter({ name, label, resizes, size, min, minOther, onChange }) {
    const splitter = new Splitter({ size, defaultSize: size, resizes, min, minOther, label, onChange });
    splitter.mount().dataset.name = name;
    return {
        element: splitter.root,
        restore: saved => { if (/^\d+(\.\d+)?%$/.test(saved ?? "")) splitter.update({ size: saved }); },
        /** A double-click on a header gives its panel most of the room, or the other one. */
        toggleBy(header) {
            header.addEventListener("dblclick", event => {
                if (event.target.closest("button, input, label, .pk-input")) return;
                const next = parseFloat(splitter.size) < 50 ? "70%" : "30%";
                splitter.update({ size: next });
                onChange(next);
            });
        },
        dispose: () => splitter.dispose(),
    };
}
