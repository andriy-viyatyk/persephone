// The upper pane: built once, then bound to the selected request or updated for it.
import { createSplitter } from "../components/splitter.js";
import { createBodySection } from "./body-section.js";
import { createHeadersSection } from "./headers-section.js";
import { createRequestBar } from "./request-bar.js";
import { createRequestTitle } from "./request-title.js";
import { t } from "../i18n.js";

export function createRequestPane(model, actions) {
    let boundId;
    const element = document.createElement("section");
    element.className = "request-editor";

    const empty = document.createElement("div");
    empty.className = "band pane-header request-pane-header";
    const emptyText = document.createElement("span");
    emptyText.className = "empty-message";
    emptyText.textContent = t("request.empty.selection");
    empty.append(emptyText);

    const title = createRequestTitle(model);
    const bar = createRequestBar(model, actions);
    const headers = createHeadersSection(model);
    const body = createBodySection(model);
    const layout = document.createElement("div");
    layout.className = "request-body-layout";
    const splitter = createSplitter({ name: "request-body-splitter", orientation: "horizontal", initial: 60 });
    layout.append(headers.element, splitter.element, body.element);
    element.append(empty, title.element, bar.element, layout);
    splitter.refresh();
    for (const section of [headers, body]) section.header.addEventListener("dblclick", splitter.toggle);

    const parts = [title, bar, headers, body];
    return {
        element,
        /** The header rows; a double-click on either resizes the pane. */
        headers: [empty, title.element],
        update() {
            const request = model.selectedRequest;
            empty.hidden = Boolean(request);
            for (const node of [title.element, bar.element, layout]) node.hidden = !request;
            if (!request) {
                boundId = undefined;
                return;
            }
            const rebind = request.id !== boundId;
            // Selected from outside (the tree, an agent) under the caret: further keys were meant for the old request.
            if (rebind && boundId !== undefined && element.contains(document.activeElement)) document.activeElement.blur();
            boundId = request.id;
            for (const part of parts) {
                if (rebind) part.bind(request);
                else part.update(request);
            }
        },
        dispose() {
            for (const part of parts) part.dispose();
            splitter.dispose();
        },
    };
}
