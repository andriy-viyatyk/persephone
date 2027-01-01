// Method, URL, Send and Cancel of the selected request, and the paste of a command into the URL.
import { Select } from "../../lib/ui-kit/core.js";
import { element, textButton, textInput } from "../dom.js";
import { HTTP_METHODS, SHOW_SENDING_AFTER_MS } from "../http-constants.js";
import { readPastedRequest } from "../http-command-adapter.js";
import { t } from "../i18n.js";

const methodItem = value => ({ value, label: value, name: `method-${value.toLowerCase()}` });

export function createRequestBar(model, { onSend, onCancel }) {
    let boundId;
    let sendingTimer;
    const method = new Select({ label: t("request.method.label"), onChange: value => model.setMethod(boundId, value) });
    method.mount().dataset.name = "method-label";
    method.root.classList.add("method-select");
    const url = textInput({
        className: "url-input", name: "url-input", label: t("request.url.label"), placeholder: t("request.url.placeholder"),
        onInput: value => model.updateRequest(boundId, { url: value }),
    });
    url.addEventListener("paste", event => {
        const read = readPastedRequest(event.clipboardData?.getData("text") ?? "");
        if (!read) return; // not a command: the text is pasted as it is
        event.preventDefault();
        model.replaceRequest(boundId, read.changes);
        if (read.ignored.length) persephone.notify(t("request.paste.ignored", { options: read.ignored.join(", ") }), "warning");
    });
    const send = textButton(t("toolbar.send"), () => onSend(boundId), { variant: "primary", name: "rest-send" });
    const cancel = textButton(t("toolbar.cancel"), () => onCancel(), { name: "rest-cancel" });
    cancel.prepend(element("span", "pk-spinner"));
    // Both lie in one place, so that the URL keeps its width.
    const action = element("div", "send-or-cancel");
    action.append(send, cancel);
    const bar = element("div", "pk-toolbar request-bar");
    bar.append(method.root, url, action);

    /** A method outside the list (from a file or an agent) gets its own item. */
    function showMethod(value) {
        if (method.value === value) return;
        const methods = HTTP_METHODS.includes(value) ? HTTP_METHODS : [...HTTP_METHODS, value];
        method.update({ items: methods.map(methodItem), value });
    }

    /** Send is locked at once. Cancel takes its place only when the request takes longer, so a quick one does not flicker. */
    function showSending() {
        send.disabled = model.executing || !model.requestById(boundId)?.url;
        if (!model.executing) {
            clearTimeout(sendingTimer);
            sendingTimer = undefined;
            action.removeAttribute("data-sending");
        } else sendingTimer ??= setTimeout(() => action.setAttribute("data-sending", ""), SHOW_SENDING_AFTER_MS);
    }

    function update(request) {
        showMethod(request.method);
        method.root.dataset.method = request.method;
        if (url.value !== request.url) url.value = request.url;
        showSending();
    }

    return {
        element: bar,
        bind(request) {
            boundId = request.id;
            update(request);
        },
        update,
        dispose() {
            clearTimeout(sendingTimer);
            method.dispose();
        },
    };
}
