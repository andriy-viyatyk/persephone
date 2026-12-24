// The request headers as a table or as JSON.
import { createCodeEditor } from "../components/code-editor.js";
import { createIconButton } from "../components/icons.js";
import { createRowEditor } from "../components/row-editor.js";
import { createSegmented } from "../components/segmented.js";
import { formatHeaders, headersObject, parseHeaders, sentHeaders } from "../header-json.js";
import { t } from "../i18n.js";

/** What a JSON text means, in the form `formatHeaders` writes; undefined when it does not parse. */
function meaning(text) {
    try { return formatHeaders(parseHeaders(text)); }
    catch { return undefined; }
}

export function createHeadersSection(model) {
    let boundId;
    let shownView;
    const element = document.createElement("section");
    element.className = "request-subpanel";
    const header = document.createElement("div");
    header.className = "band section-header";
    const title = document.createElement("span");
    title.className = "section-title";
    title.textContent = t("request.headers.title");
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    const mode = createSegmented({
        options: [{ value: "Table", label: t("view.mode.table") }, { value: "JSON", label: t("view.mode.json") }],
        value: "Table", dataName: "headers-view", label: t("request.headers.view"),
    });
    const copy = createIconButton({ icon: "copy", name: "headers-copy", title: t("request.headers.copyJson") });
    copy.addEventListener("click", async () => {
        try {
            const rows = model.requestById(boundId)?.headers ?? [];
            await persephone.clipboard.writeText(JSON.stringify(headersObject(sentHeaders(rows)), null, 2));
        } catch (error) {
            persephone.notify(error?.message || t("errors.copyHeaders"), "error");
        }
    });
    header.append(title, spacer, mode, copy);

    const content = document.createElement("div");
    content.className = "headers-content";
    const table = createRowEditor({ kind: "headers", onRows: headers => model.updateRequest(boundId, { headers }) });
    const json = createCodeEditor({
        label: t("request.headers.json.label"),
        className: "headers-json-surface",
        onInput: text => model.editHeadersJson(boundId, text),
    });
    content.append(table.element, json.element);
    element.append(header, content);

    function show(request, rebind) {
        const view = model.headersViewOf(request.id);
        const fresh = rebind || view !== shownView;
        shownView = view;
        mode.value = view;
        table.element.hidden = view !== "Table";
        json.element.hidden = view !== "JSON";
        if (view === "Table") {
            if (fresh) table.bind(request.headers);
            else table.update(request.headers);
            return;
        }
        const draft = model.headerDrafts.get(request.id);
        const text = draft?.text ?? formatHeaders(request.headers);
        if (fresh) json.load(text, "plaintext");
        // A text that already means these headers stays as the user formatted it.
        else if (draft || meaning(json.text()) !== text) json.sync(text);
    }

    mode.addEventListener("change", () => {
        const draft = model.headerDrafts.get(boundId);
        if (mode.value === "Table" && draft) {
            persephone.notify(draft.message, "warning");
            mode.value = "JSON";
            return;
        }
        model.headersMode = mode.value;
        const request = model.requestById(boundId);
        if (request) show(request, false);
    });

    return {
        element,
        header,
        bind(request) {
            boundId = request.id;
            show(request, true);
        },
        update: request => show(request, false),
        dispose() {
            table.dispose();
            json.destroy();
        },
    };
}
