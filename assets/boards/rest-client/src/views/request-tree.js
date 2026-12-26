// The request tree of the Requests view. Rows are kept by request id, so focus, drag and scroll survive.
import { confirmDialog } from "../components/confirm.js";
import { createIcon, createIconButton } from "../components/icons.js";
import { t } from "../i18n.js";

const EMPTY_LABEL = t("request.empty.label");

function createButton(className, dataName) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.name = dataName;
    return button;
}

function span(className) {
    const element = document.createElement("span");
    element.className = className;
    return element;
}

/** Puts the children into this order and moves only what is out of place. */
function place(parent, wanted) {
    wanted.forEach((child, index) => {
        if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null);
    });
    while (parent.children.length > wanted.length) parent.lastElementChild.remove();
}

const setText = (element, text) => {
    if (element.textContent !== text) element.textContent = text;
};

export function createRequestTree(model) {
    const section = document.createElement("section");
    section.className = "requests-view";
    section.dataset.name = "rest-client-tree";
    const header = document.createElement("header");
    header.className = "tree-header";
    const title = span("section-title");
    title.textContent = t("requests.title");
    const add = createIconButton({ icon: "plus", name: "rest-tree-add", title: t("request.add.title"), onClick: () => model.addRequest() });
    header.append(title, add);
    const groupsRoot = document.createElement("div");
    groupsRoot.className = "request-groups";
    section.append(header, groupsRoot);

    const groups = new Map(); // collection name -> { section, header, rows }
    const items = new Map(); // request id -> button
    const collapsed = new Set(); // collection names
    let known; // request ids of the last update

    let menu;
    const closeMenu = () => { menu?.remove(); menu = undefined; };
    const dismiss = event => { if (menu && !menu.contains(event.target)) closeMenu(); };
    const dismissKey = event => { if (event.key === "Escape") closeMenu(); };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismissKey);

    const showMenu = (event, actions) => {
        event.preventDefault();
        closeMenu();
        menu = document.createElement("div");
        menu.className = "request-context-menu";
        menu.setAttribute("role", "menu");
        for (const [label, name, action, separator = false] of actions) {
            if (separator) menu.append(document.createElement("hr"));
            const item = createButton("", name);
            item.textContent = label;
            item.setAttribute("role", "menuitem");
            item.addEventListener("click", () => { closeMenu(); action(); });
            menu.append(item);
        }
        document.body.append(menu);
        const bounds = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(4, Math.min(event.clientX, innerWidth - bounds.width - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(event.clientY, innerHeight - bounds.height - 4))}px`;
    };

    const requestById = id => model.data.requests.find(request => request.id === id);
    const confirmInTree = message => confirmDialog(message, { view: "requests" });

    function createGroup(collection) {
        const group = document.createElement("section");
        group.className = "request-collection";
        const groupHeader = createButton("collection-row", "request-tree-collection");
        groupHeader.dataset.collectionId = `__col__${collection}`;
        const disclosure = span("collection-disclosure");
        disclosure.append(createIcon("chevron-down"));
        const label = span(collection ? "collection-label" : "collection-label collection-empty");
        label.textContent = collection || EMPTY_LABEL;
        groupHeader.append(disclosure, label);
        const rows = document.createElement("div");
        rows.className = "collection-requests";
        groupHeader.addEventListener("click", () => {
            if (collapsed.has(collection)) collapsed.delete(collection);
            else collapsed.add(collection);
            showExpanded(groups.get(collection), collection);
        });
        groupHeader.addEventListener("contextmenu", event => showMenu(event, [
            [t("request.add.context"), "collection-tree-add", () => model.addRequest(undefined, collection)],
            [t("collection.delete.title"), "collection-tree-delete", async () => {
                const name = collection || EMPTY_LABEL;
                if (await confirmInTree(t("confirm.collection.delete", { name }))) model.deleteCollection(collection);
            }, true],
        ]));
        groupHeader.addEventListener("dragover", event => {
            if (event.dataTransfer?.types.includes("text/plain")) event.preventDefault();
        });
        groupHeader.addEventListener("drop", event => {
            const fromId = event.dataTransfer?.getData("text/plain");
            if (!fromId) return;
            event.preventDefault();
            model.moveRequest(fromId, `__col__${collection}`, collection);
        });
        group.append(groupHeader, rows);
        return { section: group, header: groupHeader, rows };
    }

    function createRow(id) {
        const row = createButton("request-tree-item", "request-tree-item");
        row.dataset.requestId = id;
        row.draggable = true;
        row.append(span("request-method"), span("request-name"));
        row.addEventListener("click", () => model.selectRequest(id));
        row.addEventListener("contextmenu", event => showMenu(event, [
            [t("request.duplicate"), "request-tree-duplicate", () => model.duplicateRequest(id)],
            [t("request.delete.context"), "request-tree-delete", async () => {
                const name = requestById(id)?.name || EMPTY_LABEL;
                if (await confirmInTree(t("confirm.request.delete", { name }))) model.deleteRequest(id);
            }, true],
        ]));
        row.addEventListener("dragstart", event => {
            event.dataTransfer?.setData("text/plain", id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
        });
        row.addEventListener("dragover", event => {
            if (event.dataTransfer?.types.includes("text/plain")) event.preventDefault();
        });
        row.addEventListener("drop", event => {
            const fromId = event.dataTransfer?.getData("text/plain");
            if (!fromId || fromId === id) return;
            event.preventDefault();
            model.moveRequest(fromId, id, requestById(id)?.collection);
        });
        return row;
    }

    function showExpanded(group, collection) {
        const expanded = !collapsed.has(collection);
        group.header.setAttribute("aria-expanded", String(expanded));
        group.rows.hidden = !expanded;
    }

    function showRow(request) {
        if (!items.has(request.id)) items.set(request.id, createRow(request.id));
        const row = items.get(request.id);
        const current = String(request.id === model.selectedRequestId);
        if (row.getAttribute("aria-current") !== current) row.setAttribute("aria-current", current);
        const [method, name] = row.children;
        if (method.dataset.method !== request.method) method.dataset.method = request.method;
        setText(method, request.method);
        setText(name, request.name || EMPTY_LABEL);
        return row;
    }

    function update() {
        const focused = document.activeElement;
        const requests = model.data.requests;
        const selected = requestById(model.selectedRequestId);
        // A request that is new and selected (added, duplicated) is shown, also in a collapsed group.
        const added = known && selected && !known.has(selected.id);
        if (added) collapsed.delete(selected.collection || "");

        const wanted = new Map();
        for (const request of requests) {
            const collection = request.collection || "";
            if (!wanted.has(collection)) wanted.set(collection, []);
            wanted.get(collection).push(showRow(request));
        }
        for (const collection of groups.keys()) {
            if (wanted.has(collection)) continue;
            groups.delete(collection);
            collapsed.delete(collection);
        }
        known = new Set(requests.map(request => request.id));
        for (const id of items.keys()) if (!known.has(id)) items.delete(id);

        for (const [collection, rows] of wanted) {
            if (!groups.has(collection)) groups.set(collection, createGroup(collection));
            showExpanded(groups.get(collection), collection);
            place(groups.get(collection).rows, rows);
        }
        place(groupsRoot, [...wanted.keys()].map(collection => groups.get(collection).section));

        // Moving a focused row takes its focus.
        if (focused !== document.activeElement && focused?.isConnected) focused.focus({ preventScroll: true });
        if (added) items.get(selected.id).scrollIntoView({ block: "nearest" });
    }

    return {
        element: section,
        update,
        dispose() {
            closeMenu();
            document.removeEventListener("pointerdown", dismiss);
            document.removeEventListener("keydown", dismissKey);
        },
    };
}
