// Everything about the request, above the response: built once, then bound to the selected request or updated for it.
import { createPaneSplitter } from "../components/pane-splitter.js";
import { element, emptyMessage } from "../dom.js";
import { createBodySection } from "./body-section.js";
import { createHeadersSection } from "./headers-section.js";
import { createRequestBar } from "./request-bar.js";
import { createRequestTitle } from "./request-title.js";
import { t } from "../i18n.js";

/** Of the room for headers and body. */
const HEADERS_SIZE = "45%";

export function createRequestPane(model, actions) {
    let boundId;
    const pane = element("div", "request-pane");
    const empty = element("section", "pk-panel request-none");
    empty.append(emptyMessage(t("request.empty.selection")));

    const title = createRequestTitle(model);
    const bar = createRequestBar(model, actions);
    const address = element("section", "pk-panel request-address");
    address.append(title.element, bar.element);
    const headers = createHeadersSection(model);
    const body = createBodySection(model);
    const layout = element("div", "request-parts");
    const splitter = createPaneSplitter({
        name: "request-body-splitter", label: t("accessibility.resizeHeadersBody"), resizes: "before",
        size: HEADERS_SIZE, min: 64, minOther: 84,
        onChange: headersSize => model.saveViewState({ headersSize }),
    });
    layout.append(headers.element, splitter.element, body.element);
    pane.append(empty, address, layout);
    for (const section of [headers, body]) splitter.toggleBy(section.header);

    const parts = [title, bar, headers, body];
    return {
        element: pane,
        /** A double-click on it resizes the pane. */
        header: title.element,
        restore: state => splitter.restore(state.headersSize),
        update() {
            const request = model.selectedRequest;
            empty.hidden = Boolean(request);
            address.hidden = layout.hidden = !request;
            if (!request) {
                boundId = undefined;
                return;
            }
            const rebind = request.id !== boundId;
            // Selected from outside (the tree, an agent) under the caret: further keys were meant for the old request.
            if (rebind && boundId !== undefined && pane.contains(document.activeElement)) document.activeElement.blur();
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
