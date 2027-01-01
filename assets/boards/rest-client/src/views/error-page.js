import { element } from "../dom.js";
import { t } from "../i18n.js";

/** Instead of the view when the collection cannot be read. */
export function createErrorPage({ details }) {
    const page = element("section", "error-page");
    page.hidden = true;
    const message = element("span", "error-details");
    page.append(element("strong", "", t("errors.collection.read")));
    // The parse message can quote the file; only the main frame has it.
    if (details) {
        page.classList.add("pk-panel");
        page.append(message);
    }
    return {
        element: page,
        update(error) {
            page.hidden = !error;
            message.textContent = error || "";
        },
    };
}
