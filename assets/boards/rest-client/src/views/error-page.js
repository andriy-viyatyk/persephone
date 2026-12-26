import { t } from "../i18n.js";

/** The page of a collection that cannot be read. */
export function createErrorPage({ details }) {
    const element = document.createElement("section");
    element.className = "error";
    element.hidden = true;
    const title = document.createElement("h1");
    title.textContent = t("errors.collection.read");
    const message = document.createElement("pre");
    element.append(title);
    // The parse message can quote the file; only the main frame has it.
    if (details) element.append(message);
    return {
        element,
        update(error) {
            element.hidden = !error;
            message.textContent = error || "";
        },
    };
}
