// The request body: one editor per body type, built once and shown by the request's type.
import { createCodeEditor } from "../components/code-editor.js";
import { createLanguageSelect } from "../components/language-select.js";
import { createRowEditor } from "../components/row-editor.js";
import { createSegments } from "../components/segments.js";
import { element as makeElement, emptyMessage, textButton, toolbar, tooltipWhenCut } from "../dom.js";
import { BODY_TYPES, RAW_LANGUAGES } from "../http-constants.js";
import { t } from "../i18n.js";

const BODY_TYPE_LABELS = {
    none: "request.body.option.none",
    "form-data": "request.body.option.formData",
    "form-urlencoded": "request.body.option.formUrlEncoded",
    raw: "request.body.option.raw",
    binary: "request.body.option.binary",
};

async function pickFile() {
    try {
        return (await persephone.openFileDialog({ properties: ["openFile"] }))?.[0];
    } catch (error) {
        persephone.notify(error?.message || t("errors.selectFile"), "error");
        return undefined;
    }
}

export function createBodySection(model) {
    let boundId;
    const element = makeElement("section", "pk-panel request-subpanel body-block");
    const type = createSegments({
        items: BODY_TYPES.map(value => ({ value, label: t(BODY_TYPE_LABELS[value]) })),
        value: "none", name: "body-type-select", label: t("request.body.type"),
        onChange: value => model.updateBodyType(boundId, value),
    });
    const language = createLanguageSelect({
        languages: RAW_LANGUAGES, name: "body-language", label: t("request.body.language"),
        onChange: value => model.updateBodyLanguage(boundId, value),
    });
    const header = toolbar(t("request.body.title"), makeElement("h2", "pk-panel-title", t("request.body.title")), type.root, language.root);

    const content = makeElement("div", "pk-panel-body body-content");
    content.dataset.scrollbar = "always";
    const raw = createCodeEditor({
        className: "body-cm-surface",
        onInput: body => model.updateRequest(boundId, { body }),
    });
    const form = createRowEditor({ kind: "form", onRows: formData => model.updateRequest(boundId, { formData }) });
    const multipart = createRowEditor({
        kind: "multipart",
        onRows: formDataEntries => model.updateRequest(boundId, { formDataEntries }),
        onBrowse: async (row, index) => {
            const id = boundId; // the dialog can outlive the selection
            const path = await pickFile();
            if (path) model.setFormDataFile(id, index, row, path);
        },
    });
    const fileRow = makeElement("div", "binary-file-row");
    const filePath = makeElement("span", "file-path");
    tooltipWhenCut(filePath);
    fileRow.append(filePath, textButton(t("request.file.browse"), async () => {
        const id = boundId;
        const path = await pickFile();
        if (path) model.updateRequest(id, { binaryFilePath: path });
    }, { name: "binary-browse" }));
    const empty = emptyMessage(t("request.body.empty"));
    content.append(raw.element, form.element, multipart.element, fileRow, empty);
    element.append(header, content);

    /** Everything but the editors' contents, which `bind` loads and `update` compares. */
    function show(request) {
        type.update({ value: request.bodyType });
        language.update({ value: request.bodyLanguage });
        language.root.hidden = request.bodyType !== "raw";
        content.toggleAttribute("data-flush", request.bodyType === "raw");
        raw.element.hidden = request.bodyType !== "raw";
        form.element.hidden = request.bodyType !== "form-urlencoded";
        multipart.element.hidden = request.bodyType !== "form-data";
        fileRow.hidden = request.bodyType !== "binary";
        empty.hidden = ["raw", "form-urlencoded", "form-data", "binary"].includes(request.bodyType);
        filePath.textContent = request.binaryFilePath || t("request.file.noneSelected");
        filePath.toggleAttribute("data-empty", !request.binaryFilePath);
    }

    return {
        element,
        header,
        bind(request) {
            boundId = request.id;
            show(request);
            raw.load(request.body, request.bodyLanguage);
            form.bind(request.formData);
            multipart.bind(request.formDataEntries);
        },
        update(request) {
            show(request);
            raw.sync(request.body);
            raw.setLanguage(request.bodyLanguage);
            form.update(request.formData);
            multipart.update(request.formDataEntries);
        },
        dispose() {
            raw.destroy();
            form.dispose();
            multipart.dispose();
            type.dispose();
            language.dispose();
        },
    };
}
