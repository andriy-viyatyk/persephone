import { createDefaultRequest, normalizeRequest } from "./rest-client-types.js";
import { t } from "./i18n.js";

const SAVE_DELAY_MS = 500;
const ROW_FIELDS = ["headers", "formData", "formDataEntries"];

/** The collection a request belongs to, from the file's object (the field can be missing). */
const collectionOf = request => String(request.collection ?? "");

function parse(text) {
    const root = text.trim() ? JSON.parse(text) : { type: "rest-client" };
    if (!root || typeof root !== "object" || Array.isArray(root)
        || (root.type !== undefined && root.type !== "rest-client")
        || (root.requests !== undefined && !Array.isArray(root.requests))) {
        throw new Error(t("errors.notCollection"));
    }
    return root;
}

/** Give every request a unique string id; the same text gives the same ids. */
function assignIds(requests) {
    const usable = request => (typeof request?.id === "string" && request.id) || Number.isFinite(request?.id)
        ? String(request.id) : "";
    const used = new Set(requests.map(usable).filter(Boolean));
    const taken = new Set();
    return requests.map((request, index) => {
        if (request === null || typeof request !== "object" || Array.isArray(request)) return request;
        let id = usable(request);
        if (!id || taken.has(id)) {
            const base = `request-${index + 1}`;
            id = base;
            for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
            used.add(id);
        }
        taken.add(id);
        return { ...request, id };
    });
}

function applyOperation(requests, operation) {
    switch (operation.type) {
        case "add":
            return requests.some(request => request.id === operation.request.id)
                ? requests
                : [...requests, operation.request];
        case "update":
            return requests.map(request => request.id === operation.id
                ? { ...request, ...operation.changes }
                : request);
        case "delete":
            return requests.filter(request => request.id !== operation.id);
        case "deleteCollection":
            return requests.filter(request => collectionOf(request) !== operation.collection);
        case "move": {
            const movedIndex = requests.findIndex(request => request.id === operation.fromId);
            const targetIndex = requests.findIndex(request => request.id === operation.toId);
            if (movedIndex < 0 || movedIndex === targetIndex) return requests;
            const next = [...requests];
            let [moved] = next.splice(movedIndex, 1);
            if (operation.collection !== undefined) moved = { ...moved, collection: operation.collection };
            if (targetIndex < 0) next.push(moved);
            else next.splice(targetIndex > movedIndex ? targetIndex - 1 : targetIndex, 0, moved);
            return next;
        }
        default:
            return requests;
    }
}

/** Table rows the user left blank are not written. */
function stripEmptyRows(request) {
    const stripped = { ...request };
    for (const field of ROW_FIELDS) {
        if (Array.isArray(request[field])) stripped[field] = request[field].filter(row => row.key || row.value);
    }
    return stripped;
}

/**
 * The only owner of the collection's text: the file's request objects, the request shown for an
 * empty collection, the edits that wait to be written and the delayed save.
 */
export class CollectionDocument {
    error = "";
    #text = "";
    #received = false;
    #root = { type: "rest-client" };
    #raw = [];
    #draft;
    #view;
    #pending = [];
    /** Ids of the requests whose blank table rows are left out of the text. */
    #edited = new Set();
    #timer;
    #warned = false;

    /** write(text): hand the text to the content host. warn(): the save could not run. */
    constructor({ write, warn }) {
        this.write = write;
        this.warn = warn;
    }

    /** Every request with every field. An empty collection shows one request that is not in the text. */
    get requests() {
        if (!this.#view) this.#view = this.#raw.map(normalizeRequest);
        if (this.#view.length || this.error) return this.#view;
        return [this.#draft ??= createDefaultRequest()];
    }

    /** The first content and every change from outside. Returns false when nothing on screen changes. */
    receive(text) {
        if (this.#received && text === this.#text) return false;
        const shown = JSON.stringify([this.requests, this.error]);
        this.#received = true;
        this.#text = text;
        try {
            const root = parse(text);
            const raw = assignIds(root.requests ?? []);
            raw.forEach(normalizeRequest); // one bad field rejects the whole text
            this.#root = root;
            this.#raw = this.#pending.reduce(applyOperation, raw);
        } catch (error) {
            this.error = error?.message || t("errors.notCollection");
            return true;
        }
        this.error = "";
        this.#warned = false;
        this.#view = undefined;
        if (this.#raw.length) this.#draft = undefined;
        if (this.#pending.length) this.#schedule();
        return JSON.stringify([this.requests, this.error]) !== shown;
    }

    /** One operation: add, update, delete, deleteCollection or move. Returns false when nothing changed. */
    apply(operation) {
        if (this.error) return false;
        // The request editor changes arrays of the shown request in place and passes them back.
        const next = structuredClone(operation);
        const draft = this.#raw.length ? undefined : this.#draft;
        if (next.type === "update") {
            const current = this.#raw.find(request => request.id === next.id)
                ?? (draft?.id === next.id ? draft : undefined);
            if (!current) return false;
            // Clearing the body of a request without a bodyType must not turn it into "none".
            next.changes = { bodyType: normalizeRequest(current, 0).bodyType, ...next.changes };
        } else if (next.type === "delete" && !this.#raw.some(request => request.id === next.id)) {
            return false;
        } else if (next.type === "deleteCollection" && !this.#raw.some(request => collectionOf(request) === next.collection)) {
            return false;
        } else if (next.type === "move" && !this.#raw.some(request => request.id === next.fromId)) {
            return false;
        }
        // The first change puts the shown request into the document.
        if (draft && (next.type === "add" || next.type === "update")) {
            this.#push({ type: "add", request: structuredClone(draft) });
            this.#draft = undefined;
        }
        this.#push(next);
        this.#schedule();
        return true;
    }

    /** These requests replace the content and are written at once (the open-request intent). */
    replace(requests) {
        clearTimeout(this.#timer);
        this.#root = { type: "rest-client" };
        this.#raw = requests.map(stripEmptyRows);
        this.#pending = [];
        this.#edited.clear();
        this.#draft = undefined;
        this.#view = undefined;
        this.error = "";
        this.#received = true;
        this.#text = this.#serialize();
        return this.write(this.#text);
    }

    /** The text to write now, or undefined when nothing waits. */
    flush() {
        return this.#compose();
    }

    dispose() {
        clearTimeout(this.#timer);
    }

    #push(operation) {
        this.#raw = applyOperation(this.#raw, operation);
        this.#pending.push(operation);
        this.#view = undefined;
    }

    #schedule() {
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => {
            const text = this.#compose();
            if (text !== undefined) this.write(text);
        }, SAVE_DELAY_MS);
    }

    #serialize() {
        const requests = this.#raw.map(request => this.#edited.has(request?.id) ? stripEmptyRows(request) : request);
        return JSON.stringify({ ...this.#root, type: "rest-client", requests }, null, 4);
    }

    #compose() {
        if (!this.#pending.length) return undefined;
        if (this.error) {
            // Never write over text that is not a collection; the edits wait until it is one again.
            if (!this.#warned) { this.#warned = true; this.warn(); }
            return undefined;
        }
        for (const operation of this.#pending) {
            if (operation.type === "add") this.#edited.add(operation.request.id);
            else if (operation.type === "update") this.#edited.add(operation.id);
        }
        const present = new Set(this.#raw.map(request => request?.id));
        for (const id of this.#edited) if (!present.has(id)) this.#edited.delete(id);
        this.#pending = [];
        clearTimeout(this.#timer);
        const text = this.#serialize();
        if (text === this.#text) return undefined;
        this.#text = text;
        return text;
    }
}
