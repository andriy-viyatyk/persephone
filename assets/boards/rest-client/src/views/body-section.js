// The request body: one editor per body type, built once and shown by the request's type.
import { createCodeEditor } from "../components/code-editor.js";
import { createRowEditor } from "../components/row-editor.js";
import { createSegmented } from "../components/segmented.js";
import { createLanguagePicker } from "../components/select.js";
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
    const element = document.createElement("section");
    element.className = "request-subpanel body-block";
    const header = document.createElement("div");
    header.className = "band section-header";
    const title = document.createElement("span");
    title.className = "section-title";
    title.textContent = t("request.body.title");
    const type = createSegmented({
        options: BODY_TYPES.map(value => ({ value, label: t(BODY_TYPE_LABELS[value]) })),
        value: "none", dataName: "body-type-select", label: t("request.body.type"),
    });
    type.addEventListener("change", () => model.updateBodyType(boundId, type.value));
    const { wrapper: languagePicker, select: language } = createLanguagePicker({
        options: RAW_LANGUAGES, value: "plaintext", dataName: "body-language", label: t("request.body.language"),
    });
    language.addEventListener("change", () => model.updateBodyLanguage(boundId, language.value));
    header.append(title, type, languagePicker);

    const content = document.createElement("div");
    content.className = "body-content";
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
    const fileRow = document.createElement("div");
    fileRow.className = "binary-file-row";
    const filePath = document.createElement("span");
    const browse = document.createElement("button");
    browse.type = "button";
    browse.className = "text-btn";
    browse.textContent = t("request.file.browse");
    browse.addEventListener("click", async () => {
        const id = boundId;
        const path = await pickFile();
        if (path) model.updateRequest(id, { binaryFilePath: path });
    });
    fileRow.append(filePath, browse);
    const empty = document.createElement("span");
    empty.className = "empty-message";
    empty.textContent = t("request.body.empty");
    content.append(raw.element, form.element, multipart.element, fileRow, empty);
    element.append(header, content);

    /** Everything but the editors' contents, which `bind` loads and `update` compares. */
    function show(request) {
        type.value = request.bodyType;
        if (language.value !== request.bodyLanguage) language.value = request.bodyLanguage;
        languagePicker.hidden = request.bodyType !== "raw";
        raw.element.hidden = request.bodyType !== "raw";
        form.element.hidden = request.bodyType !== "form-urlencoded";
        multipart.element.hidden = request.bodyType !== "form-data";
        fileRow.hidden = request.bodyType !== "binary";
        empty.hidden = ["raw", "form-urlencoded", "form-data", "binary"].includes(request.bodyType);
        filePath.textContent = request.binaryFilePath || t("request.file.noneSelected");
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
        },
    };
}
