// What covers the drawing while its content cannot be read. Excalidraw stays mounted under it, so the library and the
// listeners stay, and the drawing comes back by itself.

import { t } from "./i18n.js";
import { errorMessage } from "./image.js";

export function createErrorView({ persephone, sync }) {
    const drawing = document.getElementById("root");
    let view;

    function element(tag, name, text) {
        const node = document.createElement(tag);
        if (name) node.dataset.name = name;
        if (text) node.textContent = text;
        return node;
    }

    function openText() {
        persephone.call("page.editorSwitches.switchTo", { args: ["monaco"] })
            .catch((error) => persephone.notify(t("error.openTextFailed", { error: errorMessage(error) }), "error"));
    }

    function build() {
        const root = element("div", "draw-error");
        root.className = "draw-error";
        const button = element("button", "draw-error-open-text", t("error.openText"));
        button.type = "button";
        button.addEventListener("click", openText);
        root.append(
            element("h1", undefined, t("error.title")),
            element("p", "draw-error-reason"),
            element("p", "draw-error-hint", t("error.hint")),
            button,
        );
        return root;
    }

    function show(reason) {
        // No key or pointer reaches the drawing under the view.
        drawing.inert = !!reason;
        if (!reason) {
            view?.remove();
            view = undefined;
            return;
        }
        view ??= build();
        view.querySelector('[data-name="draw-error-reason"]').textContent = reason;
        document.body.append(view);
    }

    sync.onBlockedChange(show);
    show(sync.blockedReason);
}
