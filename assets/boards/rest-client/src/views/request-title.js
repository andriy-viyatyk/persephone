// The "Collection / Name" header of the selected request, with its copy and delete buttons.
import { confirmDialog } from "../components/confirm.js";
import { createIconButton } from "../components/icons.js";
import { createCopyMenu } from "../request-copy.js";
import { t } from "../i18n.js";

function crumb(className, dataName, label, onInput) {
    const input = document.createElement("input");
    input.className = `crumb ${className}`;
    input.placeholder = label;
    input.dataset.name = dataName;
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => onInput(input.value));
    return input;
}

export function createRequestTitle(model) {
    let boundId;
    let copyMenu;
    const element = document.createElement("div");
    element.className = "band pane-header request-pane-header";
    const collection = crumb("crumb-collection", "request-header-collection", t("request.collection.label"),
        value => model.updateRequestCollection(boundId, value));
    const name = crumb("crumb-name", "request-header-name", t("request.name.label"),
        value => model.renameRequest(boundId, value));
    const separator = document.createElement("span");
    separator.className = "crumb-separator";
    separator.textContent = "/";
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    const copy = createIconButton({ icon: "copy", name: "request-copy-as", title: t("request.copyAs.title") });
    copy.addEventListener("click", () => {
        copyMenu?.remove();
        copyMenu = createCopyMenu(model, copy, boundId);
    });
    const remove = createIconButton({ icon: "delete", name: "request-delete", title: t("request.delete.title") });
    remove.addEventListener("click", async () => {
        const id = boundId;
        const label = model.requestById(id)?.name || t("request.empty.label");
        if (await confirmDialog(t("confirm.request.delete", { name: label }), { view: "main" })) model.deleteRequest(id);
    });
    element.append(collection, separator, name, spacer, copy, remove);

    function update(request) {
        if (collection.value !== request.collection) collection.value = request.collection;
        if (name.value !== request.name) name.value = request.name;
    }

    return {
        element,
        bind(request) {
            boundId = request.id;
            copyMenu?.remove();
            update(request);
        },
        update,
        dispose: () => copyMenu?.remove(),
    };
}
