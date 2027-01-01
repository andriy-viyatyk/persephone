import { createDefaultRequest } from "./rest-client-types.js";
import { CollectionDocument } from "./collection-document.js";
import { RequestTreeHost } from "./request-tree-channel.js";
import { ResponseCache } from "./response-cache.js";
import { bodyTypeForMethod, contentTypeForBody, withContentType } from "./body-rules.js";
import { HeaderDrafts, mergeHeaders, parseHeaders } from "./header-json.js";
import { requestFromIntent } from "./open-request-intent.js";
import { executeRequest } from "./request-execution.js";
import { t } from "./i18n.js";

const copyRequest = request => request && ({
    ...request,
    headers: request.headers.map(row => ({ ...row })),
    formData: request.formData.map(row => ({ ...row })),
    formDataEntries: request.formDataEntries.map(row => ({ ...row })),
});
const copyResponse = response => response && ({ ...response, headers: response.headers.map(row => ({ ...row })) });

export class RestClientModel {
    selectedRequestId = "";
    hasContentHost = false;
    loaded = false;
    headersMode = "Table";
    headerDrafts = new HeaderDrafts();
    executing = false;
    /** The request that runs now; another one can be selected meanwhile. */
    executingId = "";
    /** What this page remembers about the look of the view: `responseSize` and `headersSize`, in percent. */
    viewState = {};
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
        const request = requestFromIntent(intent);
        if (!this.hasContentHost) throw new Error("http.request.open requires a content-host page.");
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
        this.bridge.state.init({ selectedRequestId: null }, {
            restorableKeys: ["selectedRequestId", "responseSize", "headersSize", "collapsedCollections"],
        });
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
        this.viewState = sharedState;
        await this.responseCache.load();
        this.#sync({ selectId: sharedState.selectedRequestId });
        this.#restoreSelectedResponse();
        this.loaded = true;
        this.#notify();
        this.tree.start(await this.bridge.state.get());
    }

    saveViewState(patch) { this.bridge.state.merge(patch); }

    /** The one refresh path after every change of the document or the selection. */
    #sync({ selectId = this.selectedRequestId } = {}) {
        const before = this.#shownId;
        const requests = this.data.requests;
        // Against text that cannot be read the selection and the cache stay as they are.
        if (!this.error) {
            this.selectedRequestId = requests.some(request => request.id === selectId) ? selectId : requests[0]?.id ?? "";
            this.#pruneCachedRequests();
        }
        if (this.selectedRequestId !== before) this.#restoreSelectedResponse();
        if (this.loaded) this.#notify();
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
        this.headerDrafts.prune(requestIds);
    }

    get selectedRequest() {
        return this.data.requests.find(request => request.id === this.selectedRequestId) ?? null;
    }

    #commit(operation, options) {
        if (this.document.apply(operation)) this.#sync(options);
    }

    requestById(id) {
        return this.data.requests.find(request => request.id === id);
    }

    #require(id) {
        const request = this.requestById(id);
        if (!request) throw new Error(`REST Client request unavailable: no request with id ${JSON.stringify(id)}.`);
        return request;
    }

    addRequest(name, collection) {
        if (collection === undefined) collection = this.selectedRequest?.collection || "";
        const request = createDefaultRequest(name, collection);
        this.#commit({ type: "add", request }, { selectId: request.id });
        return request;
    }

    updateRequest(id, changes) { this.#commit({ type: "update", id, changes }); }

    /** The fields of a pasted command. Its headers replace all others, also a header JSON text that does not parse. */
    replaceRequest(id, changes) {
        this.headerDrafts.delete(id);
        this.updateRequest(id, changes);
    }

    setMethod(id, method) {
        const request = this.#require(id);
        const bodyType = bodyTypeForMethod(request, method);
        const headers = request.bodyType === "none" && bodyType === "raw"
            ? withContentType(request.headers, contentTypeForBody("raw", request.bodyLanguage)) : request.headers;
        this.updateRequest(id, { method, bodyType, headers });
    }

    updateBodyType(id, bodyType) {
        const request = this.#require(id);
        const type = contentTypeForBody(bodyType, request.bodyLanguage);
        const headers = type ? withContentType(request.headers, type) : request.headers;
        const formDataEntries = bodyType === "form-data" && !request.formDataEntries.length
            ? [{ key: "", value: "", type: "text", enabled: true }] : request.formDataEntries;
        this.updateRequest(id, { bodyType, headers, formDataEntries });
    }

    updateBodyLanguage(id, language) {
        const request = this.#require(id);
        const headers = withContentType(request.headers, contentTypeForBody("raw", language));
        this.updateRequest(id, { bodyLanguage: language, headers });
    }

    /** The file chosen for a multipart row, which can arrive after the rows moved. */
    setFormDataFile(id, index, chosenFor, path) {
        const rows = this.requestById(id)?.formDataEntries.map(row => ({ ...row }));
        if (!rows) return;
        const same = row => row?.type === "file" && row.key === chosenFor.key && row.value === chosenFor.value;
        const at = same(rows[index]) ? index : rows.findIndex(same);
        if (at < 0) return;
        rows[at].value = path;
        this.updateRequest(id, { formDataEntries: rows });
    }

    /** Whether the selected request's header JSON does not parse. */
    get headersJsonInvalid() { return this.headerDrafts.has(this.selectedRequestId); }

    headersViewOf(id) { return this.headerDrafts.has(id) ? "JSON" : this.headersMode; }

    editHeadersJson(id, text) {
        const request = this.requestById(id);
        if (!request) return;
        this.headersMode = "JSON"; // the view must not change under the user when a draft of an earlier visit parses
        let rows;
        try {
            rows = parseHeaders(text);
        } catch (error) {
            this.headerDrafts.set(id, text, error.message);
            return;
        }
        this.headerDrafts.delete(id); // before the update: the views read it
        this.updateRequest(id, { headers: mergeHeaders(request.headers, rows) });
    }

    updateHeader(id, index, changes) {
        const request = this.#require(id);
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
        const request = this.#require(id);
        if (!request.headers[index]) throw new Error(`REST Client header unavailable at index ${index}.`);
        this.updateRequest(id, { headers: request.headers.filter((_, rowIndex) => rowIndex !== index).map(row => ({ ...row })) });
    }

    updateFormData(id, index, changes) {
        const request = this.#require(id);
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
        const request = this.#require(id);
        if (!request.formData[index]) throw new Error(`REST Client form field unavailable at index ${index}.`);
        this.updateRequest(id, { formData: request.formData.filter((_, rowIndex) => rowIndex !== index).map(row => ({ ...row })) });
    }

    updateFormDataEntry(id, index, changes) {
        const request = this.#require(id);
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
        const request = this.#require(id);
        if (!request.formDataEntries[index]) throw new Error(`REST Client multipart field unavailable at index ${index}.`);
        this.updateRequest(id, { formDataEntries: request.formDataEntries.filter((_, rowIndex) => rowIndex !== index).map(row => ({ ...row })) });
    }

    async sendRequest(isDisposed = () => false, id = this.selectedRequestId) {
        const request = this.requestById(id);
        if (!request || !request.url || this.executing) throw new Error(t("errors.sendPrerequisite"));
        if (this.headerDrafts.has(id)) throw new Error(t("errors.invalidHeadersBeforeSend"));
        this.#requestController = new AbortController();
        this.executing = true;
        this.executingId = id;
        if (id === this.selectedRequestId) this.response = null;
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
        this.executingId = "";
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
