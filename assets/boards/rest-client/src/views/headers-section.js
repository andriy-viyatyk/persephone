// The request headers as a table or as JSON.
import { createCodeEditor } from "../components/code-editor.js";
import { createRowEditor } from "../components/row-editor.js";
import { createSegments } from "../components/segments.js";
import { element as makeElement, iconButton, toolbar } from "../dom.js";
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
    const element = makeElement("section", "pk-panel request-subpanel");
    const mode = createSegments({
        items: [{ value: "Table", label: t("view.mode.table") }, { value: "JSON", label: t("view.mode.json") }],
        value: "Table", name: "headers-view", label: t("request.headers.view"), onChange: changeView,
    });
    mode.root.classList.add("pk-push");
    const copy = iconButton("copy", t("request.headers.copyJson"), async () => {
        try {
            const rows = model.requestById(boundId)?.headers ?? [];
            await persephone.clipboard.writeText(JSON.stringify(headersObject(sentHeaders(rows)), null, 2));
        } catch (error) {
            persephone.notify(error?.message || t("errors.copyHeaders"), "error");
        }
    }, { name: "headers-copy" });
    const header = toolbar(t("request.headers.title"), makeElement("h2", "pk-panel-title", t("request.headers.title")), mode.root, copy);

    const content = makeElement("div", "pk-panel-body headers-content");
    content.dataset.scrollbar = "always";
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
        mode.update({ value: view });
        content.toggleAttribute("data-flush", view === "JSON");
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

    function changeView(view) {
        const draft = model.headerDrafts.get(boundId);
        if (view === "Table" && draft) {
            persephone.notify(draft.message, "warning");
            mode.update({ value: "JSON" });
            return;
        }
        model.headersMode = view;
        const request = model.requestById(boundId);
        if (request) show(request, false);
    }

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
            mode.dispose();
        },
    };
}
