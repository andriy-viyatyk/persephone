// The lower pane: built once, drawn again when the selection, the response or the sending state changes.
import * as CodeMirror from "../../lib/codemirror.js";
import { createCodeEditor } from "../components/code-editor.js";
import { createIconButton } from "../components/icons.js";
import { createSegmented } from "../components/segmented.js";
import { createLanguagePicker } from "../components/select.js";
import { headersObject } from "../header-json.js";
import { responseBytes } from "../response-body.js";
import { suggestFileName } from "../response-file.js";
import { RESPONSE_LANGUAGES, formatByteSize, formatResponseBody, inferResponseLanguage } from "../response-utils.js";
import { t } from "../i18n.js";

function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function textButton(label, onClick) {
    const button = node("button", "text-btn", label);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
}

export function createResponseViewer(model) {
    let drawn = [];
    let objectUrl;
    const section = node("section", "response-viewer");
    const header = node("div", "band pane-header response-pane-header");
    const status = node("span", "response-status");
    const time = node("span", "response-metadata");
    const sizeLabel = node("span", "response-metadata");
    header.append(node("span", "section-title", t("response.title")), node("span", "spacer"), status, time, sizeLabel);
    const message = node("span", "empty-message");

    const tabs = createSegmented({
        options: [{ value: "Body", label: "" }, { value: "Headers", label: "" }],
        value: "Body", dataName: "response-tab-select", label: t("response.view"),
    });
    const mode = createSegmented({
        options: [{ value: "Table", label: t("view.mode.table") }, { value: "JSON", label: t("view.mode.json") }],
        value: "Table", dataName: "response-headers-view", label: t("response.headers.view"),
    });
    const copy = createIconButton({ icon: "copy", name: "response-copy-headers", title: t("response.headers.copyJson") });
    copy.addEventListener("click", async () => {
        try {
            const rows = model.response?.headers ?? [];
            await persephone.clipboard.writeText(JSON.stringify(headersObject(rows), null, 2));
        } catch (error) {
            persephone.notify(error?.message || t("errors.copyResponseHeaders"), "error");
        }
    });
    const availableLanguages = RESPONSE_LANGUAGES.filter(value => !["css", "yaml"].includes(value) || typeof CodeMirror[value] === "function");
    const { wrapper: languagePicker, select: language } = createLanguagePicker({ options: availableLanguages, value: "plaintext", dataName: "response-language", label: t("response.language") });
    const open = createIconButton({ icon: "new-window", name: "response-open-in-tab", title: t("response.openTab.title") });
    open.addEventListener("click", async () => {
        const response = model.response;
        if (!response) return;
        try {
            await persephone.openContent({ editor: "monaco", language: language.value, title: t("response.openTab.documentTitle"), content: formatResponseBody(response.body, language.value) });
        } catch (error) {
            persephone.notify(error?.message || t("errors.openResponse"), "error");
        }
    });
    const save = textButton(t("response.binary.save"), () => saveToFile());
    save.dataset.name = "response-save";
    const controls = node("div", "response-controls");
    controls.append(tabs, node("span", "spacer"), save, open, languagePicker, mode, copy);

    const content = node("div", "response-content");
    const table = node("table", "response-headers-table");
    const editor = createCodeEditor({ readOnly: true, className: "response-cm-surface" });
    const summary = node("div", "binary-summary");
    const description = node("p");
    const openImage = textButton(t("response.image.open"), async () => {
        const response = model.response;
        if (!response) return;
        try {
            await persephone.openRawLink(`data:${response.contentType};base64,${response.body}`, { editor: "image-view" });
        } catch (error) {
            persephone.notify(error?.message || t("errors.openResponse"), "error");
        }
    });
    summary.append(description, openImage);
    const image = node("img", "response-image-preview");
    image.alt = t("response.image.alt");
    content.append(table, editor.element, summary, image);
    section.append(header, message, controls, content);

    async function saveToFile() {
        const response = model.response; // the response that was on screen at the click
        if (!response) return;
        try {
            const path = await persephone.saveFileDialog({
                defaultPath: response.fileName || suggestFileName({ contentType: response.contentType }),
            });
            if (!path) return;
            await persephone.writeFile(path, responseBytes(response), { encoding: "binary" });
            if (response.reencoded) persephone.notify(t("response.save.reencoded"), "warning");
            else persephone.notify(t("response.binary.saved"), "success");
        } catch (error) {
            persephone.notify(error?.message || t("errors.saveResponse"), "error");
        }
    }

    function releaseImage() {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
        image.removeAttribute("src");
    }

    function showContent() {
        const response = model.response;
        if (!response) return;
        const headersActive = tabs.value === "Headers";
        const asTable = headersActive && mode.value === "Table";
        const binaryBody = !headersActive && Boolean(response.isBinary);
        const isImage = binaryBody && (response.contentType || "").toLowerCase().startsWith("image/");
        mode.hidden = copy.hidden = !headersActive;
        languagePicker.hidden = open.hidden = headersActive || Boolean(response.isBinary);
        table.hidden = !asTable;
        editor.element.hidden = asTable || binaryBody;
        summary.hidden = !binaryBody;
        image.hidden = openImage.hidden = !isImage;
        releaseImage();
        content.scrollTop = 0;
        if (asTable) {
            table.replaceChildren(...response.headers.map(row => {
                const line = node("tr");
                line.append(node("th", "", row.key), node("td", "", row.value));
                return line;
            }));
        } else if (headersActive) {
            editor.load(JSON.stringify(headersObject(response.headers), null, 2), "json");
        } else if (binaryBody) {
            const bytes = responseBytes(response);
            description.textContent = t("response.binary.description", { contentType: response.contentType || "Unknown content type", size: formatByteSize(bytes.byteLength) });
            if (isImage) {
                objectUrl = URL.createObjectURL(new Blob([bytes], { type: response.contentType }));
                image.src = objectUrl;
            }
        } else {
            editor.load(formatResponseBody(response.body, language.value), language.value);
        }
    }

    function draw() {
        const response = model.response;
        for (const part of [status, time, sizeLabel, controls, content]) part.hidden = !response;
        message.hidden = Boolean(response);
        if (!response) {
            releaseImage();
            message.textContent = model.executing ? t("response.empty.sending") : t("response.empty.prompt");
            return;
        }
        // An entry cached by an earlier version has no `byteLength`.
        const size = formatByteSize(response.byteLength ?? responseBytes(response).byteLength);
        save.hidden = response.status === 0; // a transport failure has nothing to save
        status.dataset.statusClass = response.status === 0 ? "5" : String(Math.min(5, Math.max(2, Math.floor(response.status / 100))));
        status.textContent = response.status === 0 ? t("response.status.error") : `${response.status} ${response.statusText}`;
        time.textContent = t("response.time", { time: new Intl.NumberFormat(persephone.locale.code).format(model.responseTime) });
        sizeLabel.textContent = t("response.size", { size });
        tabs.setLabel("Body", t("response.tab.body", { size }));
        tabs.setLabel("Headers", t("response.tab.headers", { count: response.headers.length }));
        tabs.value = model.responseTab || "Body";
        mode.value = model.responseHeadersMode || "Table";
        const detected = inferResponseLanguage(response.contentType);
        language.value = availableLanguages.includes(model.responseLanguage) ? model.responseLanguage
            : availableLanguages.includes(detected) ? detected : "plaintext";
        showContent();
    }

    tabs.addEventListener("change", () => { model.responseTab = tabs.value; showContent(); });
    mode.addEventListener("change", () => { model.responseHeadersMode = mode.value; showContent(); });
    language.addEventListener("change", () => { model.responseLanguage = language.value; showContent(); });

    return {
        element: section,
        header,
        update() {
            // Sending shows only in the empty pane: another request's run must not redraw a response on screen.
            const next = [model.selectedRequestId, model.response, !model.response && model.executing];
            // Typing in the request changes none of them.
            if (next.every((value, index) => value === drawn[index])) return;
            drawn = next;
            draw();
        },
        dispose() {
            releaseImage();
            editor.destroy();
        },
    };
}
