// Editable rows of headers, form fields and multipart fields. A row's inputs are never rebuilt while it lives.
import { COMMON_HEADERS } from "../http-constants.js";
import { createIconButton } from "./icons.js";
import { t } from "../i18n.js";

const HEADER_LIST = "rest-common-headers";

const isBlank = row => !row.key && !row.value;
const signature = row => JSON.stringify([row.key, row.value, row.enabled !== false, row.type ?? ""]);

function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
}

/** Sets a text field only when it differs, and keeps the caret of the focused one. */
function setText(input, value) {
    if (input.value === value) return;
    const { selectionStart, selectionEnd } = input;
    input.value = value;
    if (input === document.activeElement) input.setSelectionRange(selectionStart, selectionEnd);
}

function ensureHeaderList() {
    if (document.getElementById(HEADER_LIST)) return;
    const list = element("datalist");
    list.id = HEADER_LIST;
    for (const header of COMMON_HEADERS) {
        const option = element("option");
        option.value = header;
        list.append(option);
    }
    document.body.append(list);
}

/** `kind` is "headers", "form" or "multipart". `onRows` gets all rows after every change of the user. */
export function createRowEditor({ kind, onRows, onBrowse }) {
    const multipart = kind === "multipart";
    const headers = kind === "headers";
    const root = element("div", multipart ? "kv-editor form-data-editor" : "kv-editor");
    if (headers) ensureHeaderList();
    let items = []; // one { row, element, enabled, key, value, ... } per line

    const blankRow = () => (multipart
        ? { key: "", value: "", type: "text", enabled: true } : { key: "", value: "", enabled: true });
    /** The untouched line at the end, which the model may or may not hold. */
    const isPlaceholder = row => signature(row) === signature(blankRow());
    const trimTail = rows => {
        let end = rows.length;
        while (end && isPlaceholder(rows[end - 1])) end--;
        return rows.slice(0, end);
    };
    const shown = rows => (!rows.length || !isBlank(rows.at(-1)) ? [...rows, blankRow()] : rows);
    const signatures = rows => JSON.stringify(rows.map(signature));

    const emit = () => onRows(items.map(item => ({ ...item.row })));

    /** The blank last row has no delete button (absent, not hidden). */
    function refreshRemoveButtons() {
        items.forEach((item, index) => {
            const needed = index < items.length - 1 || !isBlank(item.row);
            if (needed === Boolean(item.remove)) return;
            if (!needed) {
                item.remove.remove();
                item.remove = undefined;
                return;
            }
            item.remove = createIconButton({
                icon: "close",
                name: multipart ? "form-data-delete" : "kv-row-delete",
                title: t(multipart ? "formData.field.delete" : "fields.row.delete"),
                onClick: () => {
                    removeItem(item);
                    changed();
                },
            });
            item.element.append(item.remove);
        });
    }

    /** Every user change: keep one blank row at the end, without touching the other inputs. */
    function changed() {
        while (items.length > 1 && isPlaceholder(items.at(-1).row) && isPlaceholder(items.at(-2).row)) {
            removeItem(items.at(-1));
        }
        if (!items.length || !isBlank(items.at(-1).row)) append(createItem(blankRow()));
        refreshRemoveButtons();
        emit();
    }

    function append(item) {
        items.push(item);
        root.append(item.element);
    }

    function removeItem(item) {
        item.element.remove();
        items.splice(items.indexOf(item), 1);
    }

    function textInput(className, dataName, placeholder, onInput) {
        const input = element("input", className);
        input.placeholder = placeholder;
        input.dataset.name = dataName;
        input.addEventListener("input", () => onInput(input.value));
        return input;
    }

    function fileCell(item) {
        const cell = element("div", "form-data-file");
        item.path = element("span", "file-path");
        item.path.textContent = item.row.value || t("request.file.noneSelected");
        const browse = element("button", "text-btn");
        browse.type = "button";
        browse.textContent = t("request.file.browse");
        browse.dataset.name = "form-data-browse";
        browse.addEventListener("click", () => onBrowse({ ...item.row }, items.indexOf(item)));
        cell.append(item.path, browse);
        return cell;
    }

    /** The value field, or the file picker of a multipart file row. */
    function buildValueCell(item) {
        item.value = item.path = undefined;
        if (multipart && item.row.type === "file") return fileCell(item);
        item.value = textInput("kv-value", multipart ? "form-data-value" : "kv-row-value", t("fields.value"), text => {
            item.row.value = text;
            changed();
        });
        item.value.value = item.row.value;
        return item.value;
    }

    function replaceValueCell(item) {
        const cell = buildValueCell(item);
        item.cell.replaceWith(cell);
        item.cell = cell;
        if (item.type) item.type.textContent = t(item.row.type === "file" ? "formData.file" : "formData.text");
    }

    function typeToggle(item) {
        const type = element("button", "text-btn ghost form-data-type");
        type.type = "button";
        type.dataset.name = "form-data-type-toggle";
        type.title = t("formData.type.toggleTitle");
        type.textContent = t(item.row.type === "file" ? "formData.file" : "formData.text");
        type.addEventListener("click", () => {
            item.row.type = item.row.type === "file" ? "text" : "file";
            item.row.value = "";
            replaceValueCell(item);
            changed();
        });
        return type;
    }

    function createItem(row) {
        const item = { row: { ...row } };
        item.element = element("div", multipart ? "kv-row form-data-row" : "kv-row");
        item.enabled = element("input");
        item.enabled.type = "checkbox";
        item.enabled.checked = row.enabled !== false;
        item.enabled.setAttribute("aria-label", t(headers ? "fields.header.enable" : "fields.field.enable"));
        item.enabled.addEventListener("change", () => {
            item.row.enabled = item.enabled.checked;
            changed();
        });
        item.key = textInput("kv-key", multipart ? "form-data-key" : "kv-row-key",
            t(headers ? "fields.header.name" : "fields.key"), text => {
                item.row.key = text;
                changed();
            });
        item.key.value = row.key;
        if (headers) item.key.setAttribute("list", HEADER_LIST);
        item.element.append(item.enabled, item.key);
        if (multipart) {
            item.type = typeToggle(item);
            item.element.append(item.type);
        }
        item.cell = buildValueCell(item);
        item.element.append(item.cell);
        return item;
    }

    /** Shows another row object in the inputs of an existing line. */
    function patchItem(item, row) {
        const typeChanged = item.row.type !== row.type;
        item.row = { ...row };
        item.enabled.checked = row.enabled !== false;
        setText(item.key, row.key);
        if (typeChanged) replaceValueCell(item);
        else if (item.value) setText(item.value, row.value);
        else item.path.textContent = row.value || t("request.file.noneSelected");
    }

    function update(rows) {
        if (signatures(trimTail(rows)) === signatures(trimTail(items.map(item => item.row)))) {
            // The echo of the user's own typing: the inputs already show it.
            items.forEach((item, index) => {
                if (rows[index]) item.row = { ...rows[index] };
            });
            return;
        }
        // Keep the equal lines at both ends, so that a change in the middle does not move other rows' text.
        const wanted = shown(rows);
        const same = (item, row) => signature(item.row) === signature(row);
        const limit = Math.min(items.length, wanted.length);
        let start = 0;
        while (start < limit && same(items[start], wanted[start])) start++;
        let end = 0;
        while (end < limit - start && same(items.at(-1 - end), wanted.at(-1 - end))) end++;
        const oldMiddle = items.slice(start, items.length - end);
        const newMiddle = wanted.slice(start, wanted.length - end);
        const keptTail = items[items.length - end];
        const paired = Math.min(oldMiddle.length, newMiddle.length);
        for (let index = 0; index < paired; index++) patchItem(oldMiddle[index], newMiddle[index]);
        for (const item of oldMiddle.slice(paired)) removeItem(item);
        for (const row of newMiddle.slice(paired)) {
            const item = createItem(row);
            const at = keptTail ? items.indexOf(keptTail) : items.length;
            items.splice(at, 0, item);
            root.insertBefore(item.element, keptTail?.element ?? null);
        }
        refreshRemoveButtons();
    }

    function bind(rows) {
        items = [];
        root.replaceChildren();
        for (const row of shown(rows)) append(createItem(row));
        refreshRemoveButtons();
    }

    return { element: root, bind, update, dispose: () => root.replaceChildren() };
}
