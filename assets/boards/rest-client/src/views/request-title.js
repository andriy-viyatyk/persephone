// The "Collection / Name" header of the selected request, with its copy and delete buttons.
import { confirmDelete } from "../components/confirm.js";
import { element, iconButton, textInput, tooltipWhenCut } from "../dom.js";
import { createCopyMenu } from "../request-copy.js";
import { t } from "../i18n.js";

function crumb(className, name, label, onInput) {
    const input = textInput({ className: `crumb ${className}`, name, label, onInput });
    input.dataset.clearable = "false";
    tooltipWhenCut(input);
    return input;
}

export function createRequestTitle(model) {
    let boundId;
    const collection = crumb("crumb-collection", "request-header-collection", t("request.collection.label"),
        value => model.updateRequestCollection(boundId, value));
    const name = crumb("crumb-name", "request-header-name", t("request.name.label"),
        value => model.renameRequest(boundId, value));
    const copy = iconButton("copy", t("request.copyAs.title"), undefined, { name: "request-copy-as" });
    copy.classList.add("pk-push");
    const copyMenu = createCopyMenu(copy, () => model.requestById(boundId));
    const remove = iconButton("delete", t("request.delete.title"), async () => {
        const id = boundId;
        const label = model.requestById(id)?.name || t("request.empty.label");
        if (await confirmDelete(t("confirm.request.delete", { name: label }), "main")) model.deleteRequest(id);
    }, { name: "request-delete", variant: "danger" });
    const header = element("header", "pk-toolbar request-title");
    header.append(collection, element("span", "crumb-separator", "/"), name, copy, remove);

    function update(request) {
        if (collection.value !== request.collection) collection.value = request.collection;
        if (name.value !== request.name) name.value = request.name;
    }

    return {
        element: header,
        bind(request) {
            boundId = request.id;
            copyMenu.close();
            update(request);
        },
        update,
        dispose: () => copyMenu.dispose(),
    };
}
