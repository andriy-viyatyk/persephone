import { createDefaultRequest } from "./rest-client-types.js";
import { CollectionDocument } from "./collection-document.js";
import { RequestTreeHost } from "./request-tree-channel.js";
import { ResponseCache } from "./response-cache.js";
import { CONTENT_TYPES } from "./http-constants.js";
import { executeRequest } from "./request-execution.js";
import { t } from "./i18n.js";

const copyRequest = request => request && ({
    ...request,
    headers: request.headers.map(row => ({ ...row })),
    formData: request.formData.map(row => ({ ...row })),
    formDataEntries: request.formDataEntries.map(row => ({ ...row })),
});
const copyResponse = response => response && ({ ...response, headers: response.headers.map(row => ({ ...row })) });
const contentType = language => CONTENT_TYPES[language] || "text/plain";
function setContentType(headers, value) {
    const existing = headers.find(header => header.key.trim().toLowerCase() === "content-type");
    if (existing) { existing.value = value; existing.enabled = true; }
    else headers.push({ key: "Content-Type", value, enabled: true });
}

export class RestClientModel {
    selectedRequestId = "";
    hasContentHost = false;
    loaded = false;
    headersMode = "Table";
    headersJsonInvalid = false;
    executing = false;
    response = null;
    responseTime = 0;
    responseCache;
    #listeners = new Set();
    #unsubscribeContent = null;
    #unsubscribeFlush = null;
    #disposed = false;
    #shownId;
    #requestController;

    /** @param {typeof persephone} bridge */
    constructor(bridge) {
        this.bridge = bridge;
        this.responseCache = new ResponseCache(bridge);
        this.document = new CollectionDocument({
            write: text => (this.hasContentHost ? bridge.host.setContent(text) : undefined),
            warn: () => bridge.notify(t("errors.saveCollection"), "warning"),
        });
        this.tree = new RequestTreeHost(bridge, this);
    }

    get data() { return { type: "rest-client", requests: this.document.requests }; }
    get error() { return this.document.error; }

    async openRequestIntent(intent) {
        if (!intent || intent.id !== "http.request.open" || intent.version !== 1) {
            throw new Error("Unsupported REST Client capability request.");
        }
        const payload = intent.payload;
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            throw new Error("http.request.open expects an object payload.");
        }
        if (typeof payload.url !== "string" || !payload.url.trim()) {
            throw new Error("http.request.open requires a non-empty url string.");
        }
        if (payload.method !== undefined && typeof payload.method !== "string") {
            throw new Error("http.request.open method must be a string.");
        }
        if (payload.headers !== undefined && (
            !payload.headers || typeof payload.headers !== "object" || Array.isArray(payload.headers)
        )) {
            throw new Error("http.request.open headers must be an object of string values.");
        }
        if (payload.body !== undefined && typeof payload.body !== "string") {
            throw new Error("http.request.open body must be a string.");
        }
        if (payload.title !== undefined && typeof payload.title !== "string") {
            throw new Error("http.request.open title must be a string.");
        }
        for (const [key, value] of Object.entries(payload.headers ?? {})) {
            if (typeof value !== "string") {
                throw new Error(`http.request.open header ${key} must have a string value.`);
            }
        }
        if (!this.hasContentHost) {
            throw new Error("http.request.open requires a content-host page.");
        }

        const request = createDefaultRequest(requestName(payload.url));
        request.url = payload.url;
        if (payload.method) request.method = payload.method;
        if (payload.headers) {
            request.headers = Object.entries(payload.headers).map(([key, value]) => ({
                key,
                value: String(value),
                enabled: true,
            }));
        }
        if (payload.body) {
            request.body = payload.body;
            request.bodyType = "raw";
            const contentType = payload.headers?.["Content-Type"]
                || payload.headers?.["content-type"] || "";
            if (contentType.includes("json")) request.bodyLanguage = "json";
            else if (contentType.includes("xml")) request.bodyLanguage = "xml";
            else if (contentType.includes("html")) request.bodyLanguage = "html";
            else if (contentType.includes("javascript")) request.bodyLanguage = "javascript";
        }

        await this.document.replace([request]);
        this.#sync({ selectId: request.id });
    }

    subscribe(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    #notify() {
        for (const listener of this.#listeners) listener(this);
    }

    async load() {
        this.bridge.state.init({ selectedRequestId: null }, { restorableKeys: ["selectedRequestId"] });
        // Subscribed before the first read, so that no change falls between them.
        this.#unsubscribeContent = this.bridge.host.onContentChange(content => {
            if (this.document.receive(content)) this.#sync();
        });
        let content = "";
        try {
            content = await this.bridge.host.getContent();
            this.hasContentHost = true;
        } catch {
            // Standalone boards have no content host; keep their requests in memory.
            this.hasContentHost = false;
        }
        this.document.receive(content);
        if (this.hasContentHost) this.#unsubscribeFlush = this.bridge.host.onFlush(() => this.document.flush());

        const sharedState = await this.bridge.state.get();
        await this.responseCache.load();
        this.#sync({ selectId: sharedState.selectedRequestId });
        this.#restoreSelectedResponse();
        this.loaded = true;
        this.#notify();
        this.tree.start(await this.bridge.state.get());
    }

    /** The one refresh path after every change of the document or the selection. */
    #sync({ selectId = this.selectedRequestId, notify = true } = {}) {
        const before = this.#shownId;
        const requests = this.data.requests;
        // Against text that cannot be read the selection and the cache stay as they are.
        if (!this.error) {
            this.selectedRequestId = requests.some(request => request.id === selectId) ? selectId : requests[0]?.id ?? "";
            this.#pruneCachedRequests();
        }
        if (this.selectedRequestId !== before) this.#restoreSelectedResponse();
        if (notify && this.loaded) this.#notify();
        this.tree.publish();
    }

    selectRequest(id) {
        if (this.data.requests.some(request => request.id === id)) this.#sync({ selectId: id });
    }

    #restoreSelectedResponse() {
        this.#shownId = this.selectedRequestId;
        const cached = this.responseCache.get(this.selectedRequestId);
        this.response = cached?.response ?? null;
        this.responseTime = cached?.responseTime ?? 0;
    }

    #pruneCachedRequests() {
        const requestIds = new Set(this.data.requests.map(request => request.id));
        for (const [id] of this.responseCache.entries()) if (!requestIds.has(id)) this.responseCache.delete(id);
    }

    refresh() { this.#notify(); }

    get selectedRequest() {
        return this.data.requests.find(request => request.id === this.selectedRequestId) ?? null;
    }

    #commit(operation, options) {
        if (this.document.apply(operation)) this.#sync(options);
    }

    addRequest(name, collection) {
        if (collection === undefined) collection = this.selectedRequest?.collection || "";
        const request = createDefaultRequest(name, collection);
        this.#commit({ type: "add", request }, { selectId: request.id });
        return request;
    }

    updateSelected(changes, { notify = true } = {}) {
        if (!this.selectedRequestId) return;
        this.#commit({ type: "update", id: this.selectedRequestId, changes }, { notify });
    }

    updateRequest(id, changes) { this.#commit({ type: "update", id, changes }); }

    updateBodyType(id, bodyType) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        const headers = request.headers.map(row => ({ ...row }));
        if (bodyType === "form-urlencoded") setContentType(headers, "application/x-www-form-urlencoded");
        else if (bodyType === "raw") setContentType(headers, contentType(request.bodyLanguage));
        else if (bodyType === "binary") setContentType(headers, "application/octet-stream");
        const formDataEntries = bodyType === "form-data" && !request.formDataEntries.length
            ? [{ key: "", value: "", type: "text", enabled: true }]
            : request.formDataEntries.map(row => ({ ...row }));
        this.updateRequest(id, { bodyType, headers, formDataEntries });
    }

    updateBodyLanguage(id, language) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        const headers = request.headers.map(row => ({ ...row }));
        setContentType(headers, contentType(language));
        this.updateRequest(id, { bodyLanguage: language, headers });
    }

    updateHeader(id, index, changes) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        const headers = request.headers.map(row => ({ ...row }));
        if (!headers[index]) throw new Error(`REST Client header unavailable at index ${index}.`);
        headers[index] = { ...headers[index], ...changes };
        this.updateRequest(id, { headers });
    }

    toggleHeader(id, index) {
        const row = this.data.requests.find(item => item.id === id)?.headers[index];
        if (!row) throw new Error(`REST Client header unavailable at index ${index}.`);
        this.updateHeader(id, index, { enabled: !row.enabled });
    }

    deleteHeader(id, index) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        if (!request.headers[index]) throw new Error(`REST Client header unavailable at index ${index}.`);
        this.updateRequest(id, { headers: request.headers.filter((_, rowIndex) => rowIndex !== index).map(row => ({ ...row })) });
    }

    updateFormData(id, index, changes) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        const formData = request.formData.map(row => ({ ...row }));
        if (!formData[index]) throw new Error(`REST Client form field unavailable at index ${index}.`);
        formData[index] = { ...formData[index], ...changes };
        this.updateRequest(id, { formData });
    }

    toggleFormData(id, index) {
        const row = this.data.requests.find(item => item.id === id)?.formData[index];
        if (!row) throw new Error(`REST Client form field unavailable at index ${index}.`);
        this.updateFormData(id, index, { enabled: !row.enabled });
    }

    deleteFormData(id, index) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        if (!request.formData[index]) throw new Error(`REST Client form field unavailable at index ${index}.`);
        this.updateRequest(id, { formData: request.formData.filter((_, rowIndex) => rowIndex !== index).map(row => ({ ...row })) });
    }

    updateFormDataEntry(id, index, changes) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        const formDataEntries = request.formDataEntries.map(row => ({ ...row }));
        if (!formDataEntries[index]) throw new Error(`REST Client multipart field unavailable at index ${index}.`);
        formDataEntries[index] = { ...formDataEntries[index], ...changes };
        if (changes.type !== undefined && changes.type !== request.formDataEntries[index].type) formDataEntries[index].value = "";
        this.updateRequest(id, { formDataEntries });
    }

    toggleFormDataEntry(id, index) {
        const row = this.data.requests.find(item => item.id === id)?.formDataEntries[index];
        if (!row) throw new Error(`REST Client multipart field unavailable at index ${index}.`);
        this.updateFormDataEntry(id, index, { enabled: !row.enabled });
    }

    deleteFormDataEntry(id, index) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        if (!request.formDataEntries[index]) throw new Error(`REST Client multipart field unavailable at index ${index}.`);
        this.updateRequest(id, { formDataEntries: request.formDataEntries.filter((_, rowIndex) => rowIndex !== index).map(row => ({ ...row })) });
    }

    async sendRequest(isDisposed = () => false) {
        const request = this.selectedRequest;
        if (!request || !request.url || this.executing) throw new Error(t("errors.sendPrerequisite"));
        if (this.headersJsonInvalid) throw new Error(t("errors.invalidHeadersBeforeSend"));
        this.#requestController = new AbortController();
        this.executing = true;
        this.response = null;
        this.#notify();
        const result = await executeRequest(copyRequest(request), this.#requestController.signal);
        this.#requestController = undefined;
        if (this.#disposed || isDisposed()) return copyResponse(result.response);
        this.responseCache.set(request.id, result);
        if (this.selectedRequestId === request.id) {
            this.response = result.response;
            this.responseTime = result.responseTime;
        } else this.#restoreSelectedResponse();
        this.executing = false;
        this.#notify();
        return copyResponse(result.response);
    }

    cancelRequest() { this.#requestController?.abort(); }

    renameRequest(id, name) { this.#commit({ type: "update", id, changes: { name } }); }
    updateRequestCollection(id, collection) { this.#commit({ type: "update", id, changes: { collection } }); }

    duplicateRequest(id) {
        const request = this.data.requests.find(item => item.id === id);
        if (!request) return null;
        const duplicate = {
            ...request,
            id: crypto.randomUUID(),
            name: `${request.name} (copy)`,
            headers: [...request.headers],
            formData: [...request.formData],
            formDataEntries: [...request.formDataEntries],
        };
        this.#commit({ type: "add", request: duplicate }, { selectId: duplicate.id });
        return duplicate;
    }

    deleteRequest(id) {
        const index = this.data.requests.findIndex(request => request.id === id);
        if (index < 0) return;
        const requests = this.data.requests.filter(request => request.id !== id);
        const nextId = this.selectedRequestId === id
            ? requests[Math.min(index, requests.length - 1)]?.id ?? ""
            : this.selectedRequestId;
        this.#commit({ type: "delete", id }, { selectId: nextId });
    }

    deleteCollection(collection) {
        const requests = this.data.requests.filter(request => request.collection !== collection);
        const selectedRemoved = !requests.some(request => request.id === this.selectedRequestId);
        this.#commit({ type: "deleteCollection", collection }, {
            selectId: selectedRemoved ? requests[0]?.id ?? "" : this.selectedRequestId,
        });
    }

    moveRequest(fromId, toId, collection) {
        this.#commit({ type: "move", fromId, toId, collection });
    }

    dispose() {
        this.#disposed = true;
        this.#unsubscribeContent?.();
        this.#unsubscribeFlush?.();
        this.document.dispose();
        this.tree.dispose();
        this.responseCache.dispose();
        this.#listeners.clear();
    }
}

function requestName(url) {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split("/").filter(Boolean);
        return segments.length > 0 ? segments[segments.length - 1] : parsed.hostname;
    } catch {
        return t("request.default.name");
    }
}
