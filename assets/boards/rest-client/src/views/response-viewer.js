// The lower panel: built once, drawn again when the selection, the response or the sending state changes.
import * as CodeMirror from "../../lib/codemirror.js";
import { createCodeEditor } from "../components/code-editor.js";
import { createLanguageSelect } from "../components/language-select.js";
import { createSegments } from "../components/segments.js";
import { element, emptyMessage, iconButton, setButtonLabel, textButton, toolbar } from "../dom.js";
import { headersObject } from "../header-json.js";
import { SHOW_SENDING_AFTER_MS } from "../http-constants.js";
import { responseBytes } from "../response-body.js";
import { suggestFileName } from "../response-file.js";
import { RESPONSE_LANGUAGES, formatByteSize, formatResponseBody, inferResponseLanguage } from "../response-utils.js";
import { t } from "../i18n.js";

/** By the first digit of the status; 0 is a request without an answer. */
const STATUS_TONES = { 0: "danger", 1: "info", 2: "success", 3: "info", 4: "warning", 5: "danger" };

const LANGUAGES = RESPONSE_LANGUAGES.filter(value => !["css", "yaml"].includes(value) || typeof CodeMirror[value] === "function");

export function createResponseViewer(model) {
    let drawn = [];
    let sendingTimer;
    let objectUrl;

    const status = element("span", "pk-tag response-status");
    const time = element("span");
    const sizeLabel = element("span");
    const facts = element("div", "response-facts");
    facts.setAttribute("role", "status");
    facts.append(status, time, sizeLabel);

    const contentType = element("span", "response-type");
    const language = createLanguageSelect({
        languages: LANGUAGES, name: "response-language", label: t("response.language"),
        onChange: value => { model.responseLanguage = value; showContent(); },
    });
    const mode = createSegments({
        items: [{ value: "Table", label: t("view.mode.table") }, { value: "JSON", label: t("view.mode.json") }],
        value: "Table", name: "response-headers-view", label: t("response.headers.view"),
        onChange: value => { model.responseHeadersMode = value; showContent(); },
    });
    const copy = iconButton("copy", t("response.headers.copyJson"), async () => {
        try {
            const rows = model.response?.headers ?? [];
            await persephone.clipboard.writeText(JSON.stringify(headersObject(rows), null, 2));
        } catch (error) {
            persephone.notify(error?.message || t("errors.copyResponseHeaders"), "error");
        }
    }, { name: "response-copy-headers" });
    const open = iconButton("new-window", t("response.openTab.title"), () => openResponse(), { name: "response-open-in-tab" });
    const save = iconButton("save", t("response.binary.save"), () => saveToFile(), { name: "response-save" });
    const tabs = createSegments({
        items: [{ value: "Body", label: t("request.body.title") }, { value: "Headers", label: t("request.headers.title") }],
        value: "Body", name: "response-tab-select", label: t("response.view"),
        onChange: value => { model.responseTab = value; showContent(); },
    });
    const controls = element("div", "response-controls");
    controls.append(contentType, language.root, mode.root, copy, open, save, tabs.root);
    const header = toolbar(t("response.title"), element("h2", "pk-panel-title", t("response.title")), facts, controls);

    const message = emptyMessage("");
    message.setAttribute("role", "status");
    const messageText = message.firstElementChild;
    const spinner = element("span", "pk-spinner");
    message.prepend(spinner);
    const table = element("table", "response-headers-table");
    const editor = createCodeEditor({ readOnly: true, className: "response-cm-surface" });
    const file = emptyMessage("", textButton(t("response.binary.save"), () => saveToFile(), { name: "response-save", iconName: "save" }));
    const image = element("img", "response-image-preview");
    image.alt = t("response.image.alt");
    const content = element("div", "pk-panel-body response-content");
    content.dataset.scrollbar = "always";
    content.append(message, table, editor.element, file, image);
    const parts = { message, table, editor: editor.element, file, image };
    const panel = element("section", "pk-panel response-viewer");
    panel.append(header, content);

    async function openResponse() {
        const response = model.response;
        if (!response) return;
        try {
            if (response.isBinary) {
                await persephone.openRawLink(`data:${response.contentType};base64,${response.body}`, { editor: "image-view" });
            } else {
                await persephone.openContent({
                    editor: "monaco", language: language.value, title: t("response.openTab.documentTitle"),
                    content: formatResponseBody(response.body, language.value),
                });
            }
        } catch (error) {
            persephone.notify(error?.message || t("errors.openResponse"), "error");
        }
    }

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

    /** One of `parts`; the editor and the table reach the edges of the panel. */
    function showPart(name) {
        for (const [key, part] of Object.entries(parts)) part.hidden = key !== name;
        content.toggleAttribute("data-flush", name === "editor");
        content.scrollTop = 0;
    }

    function showMessage(text, { busy = false } = {}) {
        spinner.hidden = !busy;
        messageText.textContent = text;
        showPart("message");
    }

    function showContent() {
        const response = model.response;
        if (!response) return;
        const failed = response.status === 0;
        const showsHeaders = tabs.value === "Headers" && !failed;
        const showsText = !showsHeaders && !response.isBinary && !failed && response.body !== "";
        const showsFile = !showsHeaders && Boolean(response.isBinary);
        const isImage = showsFile && (response.contentType || "").toLowerCase().startsWith("image/");
        tabs.root.hidden = failed;
        mode.root.hidden = copy.hidden = !showsHeaders;
        language.root.hidden = !showsText;
        contentType.hidden = !showsFile;
        contentType.textContent = showsFile ? response.contentType || "" : "";
        open.hidden = !showsText && !isImage;
        setButtonLabel(open, t(isImage ? "response.image.open" : "response.openTab.title"));
        save.hidden = failed || (showsFile && !isImage); // that one has its button in the middle
        releaseImage();
        if (failed) showMessage(response.body);
        else if (showsHeaders && mode.value === "Table") {
            table.replaceChildren(...response.headers.map(row => {
                const line = element("tr");
                line.append(element("th", "", row.key), element("td", "", row.value));
                return line;
            }));
            showPart("table");
        } else if (showsHeaders) {
            editor.load(JSON.stringify(headersObject(response.headers), null, 2), "json");
            showPart("editor");
        } else if (isImage) {
            objectUrl = URL.createObjectURL(new Blob([responseBytes(response)], { type: response.contentType }));
            image.src = objectUrl;
            showPart("image");
        } else if (showsFile) {
            file.firstElementChild.textContent = response.fileName || response.contentType || "";
            showPart("file");
        } else if (!response.body) showMessage(t("response.empty.body"));
        else {
            editor.load(formatResponseBody(response.body, language.value), language.value);
            showPart("editor");
        }
    }

    function draw() {
        const response = model.response;
        facts.hidden = controls.hidden = !response;
        if (!response) {
            releaseImage();
            const busy = model.executing && model.executingId === model.selectedRequestId;
            showMessage(t(busy ? "response.empty.sending" : "response.empty.prompt"), { busy });
            return;
        }
        const failed = response.status === 0;
        // A cancelled request is no error, so it has the plain grey.
        const isCancelled = failed && response.statusText === t("response.status.cancelled");
        status.dataset.tone = isCancelled ? "" : STATUS_TONES[Math.floor(response.status / 100)] ?? "danger";
        status.textContent = failed ? response.statusText : `${response.status} ${response.statusText}`.trim();
        time.textContent = t("response.time", { time: new Intl.NumberFormat(persephone.locale.code).format(model.responseTime) });
        // An entry cached by an earlier version has no `byteLength`.
        sizeLabel.textContent = failed ? "" : formatByteSize(response.byteLength ?? responseBytes(response).byteLength);
        tabs.update({ value: model.responseTab || "Body" });
        mode.update({ value: model.responseHeadersMode || "Table" });
        const detected = inferResponseLanguage(response.contentType);
        language.update({
            value: LANGUAGES.includes(model.responseLanguage) ? model.responseLanguage : LANGUAGES.includes(detected) ? detected : "plaintext",
        });
        showContent();
    }

    return {
        element: panel,
        header,
        update() {
            // Another request's run changes nothing here.
            const sending = !model.response && model.executing && model.executingId === model.selectedRequestId;
            const next = [model.selectedRequestId, model.response, sending];
            // Typing in the request changes none of them.
            if (next.every((value, index) => value === drawn[index])) return;
            const isSameRequest = drawn[0] === next[0];
            drawn = next;
            clearTimeout(sendingTimer);
            // The old response stays until the new one is there, or the request takes longer.
            if (sending && isSameRequest) sendingTimer = setTimeout(draw, SHOW_SENDING_AFTER_MS);
            else draw();
        },
        dispose() {
            clearTimeout(sendingTimer);
            releaseImage();
            editor.destroy();
            for (const component of [language, mode, tabs]) component.dispose();
        },
    };
}
