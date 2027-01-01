// The Requests view in Persephone's sidebar: the collections, and the requests in them.
import { Tree, fillIcons } from "../../lib/ui-kit/core.js";
import { confirmDelete } from "../components/confirm.js";
import { element, iconButton } from "../dom.js";
import { t } from "../i18n.js";

const EMPTY_LABEL = t("request.empty.label");

/** So that all methods fit into the same narrow column. */
const SHORT_METHODS = { DELETE: "DEL", OPTIONS: "OPT" };

const collectionValue = name => `__col__${name}`;

/** A click opens and closes a collection, and only a request can be selected. */
class RequestTree extends Tree {
    pick(index, event) {
        const item = this.shown[index];
        if (!item.isCollection) super.pick(index, event);
        else if (event.detail < 2) super.openItem(item); // not again for the second click of a double click
    }

    enter(index, event) {
        const item = this.shown[index];
        if (item.isCollection) super.openItem(item);
        else super.enter(index, event);
    }

    openItem(item) {
        if (!item.isCollection) super.openItem(item);
    }

    handleKey(event) {
        // The keys of the search field come here too, and there Delete is for its text.
        if (event.key !== "Delete" || !this.root.contains(event.target)) return super.handleKey(event);
        const item = this.keyItem ?? this.itemWith(this.value);
        if (!item) return false;
        this.props.onDelete(item);
        return true;
    }

    showItem(row, item) {
        super.showItem(row, item);
        row.toggleAttribute("data-unnamed", item.label === EMPTY_LABEL);
        if (item.isCollection) {
            row.dataset.collectionId = item.value;
            delete row.dataset.requestId;
        } else {
            row.dataset.requestId = item.value;
            delete row.dataset.collectionId;
        }
    }
}

export function createRequestTree(model) {
    const methods = new Map(); // request id -> the element with its method
    let shownRequests;
    let collections = [];
    let savedCollapsed = "[]";

    function saveCollapsed(expanded) {
        const names = collections.filter(({ value }) => !expanded.includes(value)).map(({ collection }) => collection);
        if (JSON.stringify(names) === savedCollapsed) return;
        savedCollapsed = JSON.stringify(names);
        model.saveCollapsed(names);
    }

    const requestById = id => model.data.requests.find(request => request.id === id);

    async function removeCollection({ value, collection }) {
        const question = t("confirm.collection.delete", { name: collection || EMPTY_LABEL });
        if (await confirmDelete(question, "requests") && collections.some(item => item.value === value)) model.deleteCollection(collection);
    }

    async function removeRequest({ value }) {
        const question = t("confirm.request.delete", { name: requestById(value)?.name || EMPTY_LABEL });
        if (await confirmDelete(question, "requests")) model.deleteRequest(value);
    }

    const remove = item => (item.isCollection ? removeCollection(item) : removeRequest(item));

    function menuOf(item) {
        if (!item) return [{ label: t("request.add.title"), name: "request-tree-add", onClick: () => model.addRequest() }];
        if (item.isCollection) {
            return [
                { label: t("request.add.title"), name: "collection-tree-add", onClick: () => model.addRequest(undefined, item.collection) },
                { label: t("collection.delete.title"), name: "collection-tree-delete", danger: true, startGroup: true, onClick: () => removeCollection(item) },
            ];
        }
        return [
            { label: t("request.duplicate"), name: "request-tree-duplicate", onClick: () => model.duplicateRequest(item.value) },
            { label: t("request.delete.context"), name: "request-tree-delete", hotKey: "Del", danger: true, startGroup: true, onClick: () => removeRequest(item) },
        ];
    }

    /** A request goes into a collection, or before or after another request. */
    const canDrop = ({ item, target, place }) => item !== undefined && target !== undefined
        && (target.isCollection ? place === "inside" : place !== "inside");

    function drop({ item, target, place }) {
        if (target.isCollection) {
            model.moveRequest(item.value, target.value, target.collection); // to its end
            return;
        }
        const { items, value, collection } = collections.find(({ items: requests }) => requests.includes(target));
        const next = place === "before" ? target : items[items.indexOf(target) + 1];
        if (next !== item) model.moveRequest(item.value, next?.value ?? value, collection);
    }

    const box = element("label", "pk-input");
    box.dataset.size = "small";
    box.innerHTML = '<svg data-icon="search"></svg><input type="search">';
    fillIcons(box);
    const search = box.querySelector("input");
    search.placeholder = t("requests.search");
    search.setAttribute("aria-label", t("requests.search"));
    search.dataset.name = "rest-tree-search";
    const bar = element("div", "pk-toolbar");
    bar.dataset.size = "small";
    bar.append(box, iconButton("plus", t("request.add.title"), () => model.addRequest(), { name: "rest-tree-add" }));

    const tree = new RequestTree({
        label: t("requests.title"), compact: true, scrollbar: "always", search, expanded: "all",
        onChange: value => model.selectRequest(value),
        onExpandedChange: saveCollapsed,
        onDelete: remove,
        menu: menuOf,
        draggable: item => !item.isCollection,
        canDrop,
        onDrop: drop,
        onDragStart: (item, event) => event.dataTransfer.setData("text/plain", item.label),
    });
    const view = element("section", "requests-view");
    view.dataset.name = "rest-client-tree";
    view.append(bar, tree.mount());

    function methodElement({ id, method }) {
        let mark = methods.get(id);
        if (!mark) methods.set(id, mark = element("span", "request-method"));
        if (mark.dataset.method !== method) {
            mark.dataset.method = method;
            mark.textContent = SHORT_METHODS[method] ?? method;
        }
        return mark;
    }

    function readCollections() {
        const byName = new Map();
        for (const request of model.data.requests) {
            const name = request.collection || "";
            if (!byName.has(name)) {
                byName.set(name, {
                    value: collectionValue(name), label: name || EMPTY_LABEL, collection: name,
                    isCollection: true, name: "request-tree-collection", items: [],
                });
            }
            byName.get(name).items.push({
                value: request.id, label: request.name || EMPTY_LABEL, name: "request-tree-item", icon: methodElement(request),
            });
        }
        return [...byName.values()];
    }

    function update() {
        const { requests } = model.data;
        const isFirst = !shownRequests;
        if (requests !== shownRequests) {
            shownRequests = requests;
            collections = readCollections();
            const ids = new Set(requests.map(request => request.id));
            for (const id of methods.keys()) if (!ids.has(id)) methods.delete(id);
        }
        // The kit opens the collection around a new selection and brings it into view.
        tree.update({ items: collections, value: model.selectedRequestId || null });
        if (isFirst) {
            savedCollapsed = JSON.stringify(model.collapsedCollections);
            for (const name of model.collapsedCollections) tree.collapse(collectionValue(name));
        } else saveCollapsed(tree.expanded); // the tree doesn't tell what it opens around a selection
    }

    return { element: view, update, dispose: () => tree.dispose() };
}
