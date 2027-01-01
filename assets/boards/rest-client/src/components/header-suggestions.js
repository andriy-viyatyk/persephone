import { Suggestions } from "../../lib/ui-kit/advanced.js";
import { COMMON_HEADERS } from "../http-constants.js";
import { t } from "../i18n.js";

const ITEMS = COMMON_HEADERS.map(name => ({ value: name, label: name }));

/** The known header names below a name field. Made with the first key or click, because a request can have many rows. */
export function createHeaderSuggestions(input, onPicked) {
    let suggestions;
    function open() {
        suggestions ??= new Suggestions({
            input, items: ITEMS, label: t("fields.header.name"), size: "small",
            onPick: item => {
                suggestions.close();
                input.value = item.label;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                suggestions.close(); // the event has opened it again
                onPicked();
            },
        });
        // Nothing is left to suggest for a complete name.
        if (ITEMS.some(item => item.label.toLowerCase() === input.value.trim().toLowerCase())) suggestions.close();
        else suggestions.open();
    }
    input.addEventListener("keydown", event => {
        if (event.key !== "ArrowDown" || suggestions?.isOpen) return;
        event.preventDefault();
        open();
    });
    input.addEventListener("mousedown", () => { if (!input.value) open(); });
    input.addEventListener("input", open);
    return { dispose: () => suggestions?.dispose() };
}
