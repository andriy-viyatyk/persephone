// Method, URL, Send and Cancel of the selected request, and the paste of a command into the URL.
import { createSelect } from "../components/select.js";
import { HTTP_METHODS } from "../http-constants.js";
import { readPastedRequest } from "../http-command-adapter.js";
import { t } from "../i18n.js";

export function createRequestBar(model, { onSend, onCancel }) {
    let boundId;
    const element = document.createElement("div");
    element.className = "band request-bar";
    const method = createSelect({ options: HTTP_METHODS, dataName: "method-label", label: t("request.method.label"), className: "method-select" });
    method.addEventListener("change", () => model.setMethod(boundId, method.value));
    const url = document.createElement("input");
    url.className = "url-input";
    url.placeholder = t("request.url.placeholder");
    url.dataset.name = "url-input";
    url.setAttribute("aria-label", t("request.url.label"));
    url.addEventListener("input", () => model.updateRequest(boundId, { url: url.value }));
    url.addEventListener("paste", event => {
        const read = readPastedRequest(event.clipboardData?.getData("text") ?? "");
        if (!read) return; // not a command: the text is pasted as it is
        event.preventDefault();
        model.replaceRequest(boundId, read.changes);
        if (read.ignored.length) persephone.notify(t("request.paste.ignored", { options: read.ignored.join(", ") }), "warning");
    });
    const send = document.createElement("button");
    send.type = "button";
    send.className = "text-btn primary";
    send.dataset.name = "rest-send";
    send.addEventListener("click", () => onSend(boundId));
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "text-btn";
    cancel.textContent = t("toolbar.cancel");
    cancel.addEventListener("click", () => onCancel());
    element.append(method, url, send, cancel);

    /** A method outside the list (from a file or an agent) gets its own option. */
    function showMethod(value) {
        method.querySelector("option[data-custom]")?.remove();
        if (!HTTP_METHODS.includes(value)) {
            const option = new Option(value, value);
            option.dataset.custom = "";
            method.append(option);
        }
        method.value = value;
        method.dataset.method = value;
    }

    function update(request) {
        if (method.dataset.method !== request.method) showMethod(request.method);
        if (url.value !== request.url) url.value = request.url;
        send.textContent = model.executing ? t("toolbar.sending") : t("toolbar.send");
        send.disabled = model.executing || !request.url;
        cancel.hidden = !model.executing;
    }

    return {
        element,
        bind(request) {
            boundId = request.id;
            showMethod(request.method);
            update(request);
        },
        update,
        dispose() {},
    };
}
