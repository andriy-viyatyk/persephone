# US-2555: REST Client, one owner of the document

Epic: [EPIC-272](../../epics/EPIC-272.md). Findings: BRD-B1, BRD-B2, the document half of BRD-2
([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)).

**Needs US-2554** (`persephone.host.onFlush`, bridge 1.81.0). Implement after it.

## Goal

The main frame of the REST Client is the only owner of the document, the response cache and the selection, so that what the user types into a
new or incomplete collection is kept and saved.

## Background

Paths below are under `assets/boards/rest-client/`.

**Today.** `main.js` runs a full `RestClientModel` in both frames (main and the `requests` secondary view). Each has its own data, default
request, save queue and response cache. A save (`#flushContentOperations`) re-reads the content, applies an operation log and writes it back.

- **BRD-B1.** A new page is empty (`addBundledBoardPage`). The default request exists only in memory; an `update` for it finds nothing in
  `requests: []`, so the save writes an empty list and takes it back. The panel has a second default request with another id, and the two frames
  correct each other's `selectedRequestId` without end.
- **BRD-B2.** `parseContent` checks only `type` and `requests`. A missing `headers`, `formData` or `formDataEntries` throws in send, the agent
  model and `cleanRestClientData`. Requests without an `id` share `undefined`. The removed editor filled the fields
  (`git show 8bab479f6^:src/renderer/editors/rest-client/RestClientEditor.ts`, `loadData`):
  `id || randomUUID()`, `name ?? ""`, `collection || ""`, `method || "GET"`, `url || ""`, `headers`/`formData`/`formDataEntries` kept if an
  array else `[]`, `body || ""`, `bodyType || (body ? "raw" : "none")`, `bodyLanguage || "plaintext"`, `binaryFilePath || ""`.

**Facts of the host that the design uses.**

- Shared state lives in the page's `BoardEditorModel.state.sharedState`. It survives a reload of either frame. It is persisted (restart, page
  move) only for `restorableKeys`, here `selectedRequestId`. So commands, acknowledgement and snapshot are in memory only.
- `state.merge` of every frame arrives as a `message` in the one host window and `mergeSharedState` applies it synchronously as a shallow
  merge. Writes of one frame keep their order. Writes of two frames interleave in any order, so two frames must never write the same key.
- `state.init` is fill-missing (restored values win). The host sends a snapshot after each frame load and after each change; `state.get()`
  resolves with the first one, which can be `{}` when the panel loads first.
- `content.getContent()` answers from the shim's local copy, `setContent()` is synchronous, and the host does not echo a board's own write
  (`ContentHostSlot.write` arms the echo guard).

**No save queue is needed.** The only asynchronous step of the old save was `await getContent()`. The new document holds the text itself
(initial content, every `onContentChange`, every own write), so composing and writing is one synchronous step. `#saveQueue` and the echo
comparison of the own save are removed. What stays is the operation list: it is replayed when the text changes from outside during the 500 ms.

## Decisions

1. **Empty document = no requests in it** (blank text, `{}`, or `requests: []`), also after the last request is deleted. It shows one default
   request (the *draft*) that is not in the document. The same rule live and after reopening. This also repairs files that BRD-B1 wrote.
2. **The draft** is shown in the main view and as one row in the panel, and the agent model lists it (`requests` has length 1, so it is never
   `[]` without a parse error). The first change (edit, rename, collection, agent setter, duplicate, add) adds the draft to the document and
   then applies the change. Delete, delete collection and move of the draft do nothing and do not mark the page modified. `send` with an empty
   URL fails as today. An intent (`http.request.open`) replaces the content with its one request, as today, and drops the draft.
3. **Untouched requests are written as they were read** (raw object), with one addition: the `id` assigned by rule 5. So a save adds no
   defaults and converts no types in requests the user did not edit. The file is reformatted to 4 spaces, as today.
4. **A request that is edited** keeps its unknown fields, gets the changed fields, the effective `bodyType` (else clearing a body of a request
   without `bodyType` flips it to `none`), and loses empty header/form rows, as today.
5. **Ids.** A non-empty string id (or a finite number, as `String(n)`) that no earlier request has is kept. Every other request gets
   `request-<position, from 1>`, with `-2`, `-3`, … appended while that string is used in the file. The same text gives the same ids.
6. **Accepted text.** The root must be a JSON object; `type` missing or `"rest-client"`; `requests` missing or an array. Unknown root fields are
   kept, and a save writes `type`. Unknown strings in `method`, `bodyType`, `bodyLanguage` and a row's `type` are kept.

**Difference from the epic design.** The built-in editor accepted any type and silently replaced a non-array `headers`, `formData`,
`formDataEntries` or `requests` with `[]`. Following "a field with a type that cannot be converted is an error", such text now shows the error
page. This is the one case where text the built-in editor opened does not open; nothing is lost, the Text editor shows it.

**Failed save.** A save can only fail when the latest text is not a collection (typed in a grouped Text editor, written by an agent or a
script). That external change already marked the page modified, and US-2554 asks the board before a reload from disk. The board keeps the
operations, shows the error page, warns once with `errors.saveCollection`, and replays the operations when the text is valid again. The board
does not write over the invalid text. If the user saves and closes while the text is still invalid, the waiting edits are gone; the warning is
what tells the user. An operation whose request the external change removed is dropped (the external delete wins).

## Implementation plan

### 1. `src/rest-client-types.js`: `normalizeRequest`

Add beside `createDefaultRequest` (it does not handle `id`; the document owns ids):

```js
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isScalar = value => typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);

/** A request with every field, from the file's object. Unknown fields are kept. Throws for a lossy type. */
export function normalizeRequest(raw, index) {
    if (!isObject(raw)) throw new Error(t("errors.request.invalid", { index: index + 1 }));
    const fail = field => { throw new Error(t("errors.request.field", { index: index + 1, field })); };
    const text = (source, key, fallback, field = key) => {
        const value = source[key];
        if (value === undefined || value === null) return fallback;
        return isScalar(value) ? String(value) : fail(field);
    };
    const rows = (field, extra) => {
        const value = raw[field];
        if (value === undefined || value === null) return [];
        const list = Array.isArray(value) ? value
            : isObject(value) ? Object.entries(value).map(([key, item]) => (isScalar(item) ? { key, value: item } : fail(field)))
            : fail(field);
        return list.map(row => {
            if (!isObject(row)) fail(field);
            if (row.enabled !== undefined && typeof row.enabled !== "boolean") fail(field);
            return { ...row, key: text(row, "key", "", field), value: text(row, "value", "", field),
                enabled: row.enabled ?? true, ...extra?.(row) };
        });
    };
    const body = text(raw, "body", "");
    return {
        ...raw,
        name: text(raw, "name", ""),
        collection: text(raw, "collection", ""),
        method: text(raw, "method", "") || "GET",
        url: text(raw, "url", ""),
        headers: rows("headers"),
        body,
        bodyType: text(raw, "bodyType", "") || (body ? "raw" : "none"),
        bodyLanguage: text(raw, "bodyLanguage", "") || "plaintext",
        formData: rows("formData"),
        binaryFilePath: text(raw, "binaryFilePath", ""),
        formDataEntries: rows("formDataEntries", row => ({ type: text(row, "type", "text", "formDataEntries") || "text" })),
    };
}
```

A `body` that is a JSON object or array is an error. A row without `enabled` is enabled (the table already draws it checked).

### 2. New `src/collection-document.js`: `CollectionDocument`

Owner of the text, the raw requests, the draft, the operations and the waiting save. Moves here from `rest-client-model.js`: `parseContent`
(changed per decision 6), `applyOperation` (`move` must copy: `{ ...moved, collection }`, not assign), the 500 ms timer. Moves here from
`rest-client-serializer.js`: the empty-row filter and `JSON.stringify(…, null, 4)`. **Delete `src/rest-client-serializer.js`.**

```js
export class CollectionDocument {
    error = "";
    #text = "";                 // the content as the host has it
    #root = { type: "rest-client" };
    #raw = [];                  // the file's request objects with final ids, pending operations applied
    #draft;                     // shown while #raw is empty
    #view;                      // cache of the normalized list
    #pending = [];
    #timer;
    #warned = false;

    /** write(text): host.setContent, or nothing without a content host. warn(): the save could not run. */
    constructor({ write, warn }) { … }

    get requests() {
        if (!this.#view) this.#view = this.#raw.map(normalizeRequest);
        if (this.#view.length || this.error) return this.#view;
        return [this.#draft ??= createDefaultRequest()];
    }

    /** The first content and every change from outside. Returns false when nothing on screen changes. */
    receive(text) { … }
    /** One operation: add, update, delete, deleteCollection, move. Returns false when nothing changed. */
    apply(operation) { … }
    /** The intent: these requests replace the content, written at once. */
    replace(requests) { … }
    /** The text to write now, or undefined when nothing waits. */
    flush() { … }
    dispose() { clearTimeout(this.#timer); }
}
```

- `receive(text)`: return false if `text === this.#text` and it was already received once. Set `#text`. Parse: `text.trim()` empty gives
  `{ type: "rest-client", requests: [] }`; else `JSON.parse` + decision 6 (`errors.notCollection`). Assign ids (decision 5), build
  `raw.map((r, i) => ({ ...r, id: ids[i] }))`, and call `normalizeRequest` on all of them inside the same `try`, so one bad field rejects the
  text. A non-object entry goes to `normalizeRequest` unchanged so that it throws there. On an error set `this.error = errMessage`, keep `#raw`
  and `#pending`, return true. On success clear `error` and `#warned`, replay `#pending` over the new list, clear `#view`, and schedule the save if
  anything is pending. Return false when `JSON.stringify` of the normalized list and `error` are both as before (a formatting-only change).
- `apply(operation)`: return false while `error`. Clone the operation (`structuredClone`): the request builder changes `headers` arrays of the
  view in place and passes them back. If `#raw` is empty and the draft exists: for `add` and `update` of the draft id, first apply and push
  `{ type: "add", request: draft }` and unset `#draft`; an `add` while the draft is shown materializes it too (two rows result). For
  `delete`, `deleteCollection`, `move`: return false when no request in `#raw` matches. For `update` of an unknown id return false. For
  `update`, merge `{ bodyType: normalizeRequest(current).bodyType, ...changes }`. Push to `#pending`, clear `#view`, restart the 500 ms timer.
- `#compose()` (used by the timer and `flush()`): no pending → undefined. `error` → call `warn()` once (`#warned`), undefined. Else add the ids of
  pending `add`/`update` operations to the persistent set `#edited` (ids of gone requests leave it), empty `#pending`, clear the timer and
  serialize `{ ...root, type: "rest-client", requests }`, where the text of an `#edited` request is without its empty `headers`, `formData`,
  `formDataEntries` rows (only where the field is an array). `#raw` keeps the rows: the views and the agent model address them by index. Return undefined if the result equals `#text`, else set `#text` and return it.
- Timer: `const text = this.#compose(); if (text !== undefined) this.write(text);`. `flush()`: `return this.#compose();` (the shim writes it).
- `replace(requests)`: set `#raw`, clear pending, draft, error, view; write the serialized text.

### 3. `src/rest-client-model.js` (main frame only)

Delete: `parseContent`, `applyOperation`, `#saveQueue`, `#saveTimer`, `#pendingOperations`, `#permanentlyDisposed`, `#matchesCurrent`,
`#selectFirst`, `#onContentChange`, `#scheduleContentSave`, `#flushContentOperations`, `#unsubscribeState`, the fields `data` and `error`, the
`initializeState` option. Keep: the run (`sendRequest`, `cancelRequest`, response cache), view state, every public method name and signature.

```js
get data() { return { type: "rest-client", requests: this.document.requests }; }
get error() { return this.document.error; }
```

(`ai-vision-model.js`, `request-builder.js` and `response-viewer.js` keep working unchanged.)

- Constructor: `this.document = new CollectionDocument({ write: text => { if (this.hasContentHost) bridge.host.setContent(text); },
  warn: () => bridge.notify(t("errors.saveCollection"), "warning") })` and `this.tree = new RequestTreeHost(bridge, this)`.
- One refresh path for every change:

  ```js
  #refresh({ selectId = this.selectedRequestId, notify = true } = {}) {
      const before = this.#shownId;
      const requests = this.data.requests;
      this.selectedRequestId = requests.some(r => r.id === selectId) ? selectId : requests[0]?.id ?? "";
      if (!this.error) this.#pruneCachedRequests();       // never prune on an unreadable text
      if (this.selectedRequestId !== before) this.#restoreSelectedResponse();   // sets #shownId
      if (notify) this.#notify();
      this.tree.publish();
  }
  #commit(operation, options) { if (this.document.apply(operation)) this.#refresh(options); }
  ```

- `updateSelected(changes, { notify })`: `this.#commit({ type: "update", id: this.selectedRequestId, changes }, { notify })`.
- `selectRequest(id)`: if the id is in `data.requests`, `#refresh({ selectId: id })`. No state merge here and no listening to
  `selectedRequestId`: the main frame is its only writer.
- `deleteRequest`, `deleteCollection`: keep the choice of the next id; `#refresh` falls back to the first request (or the new draft).
  `#pruneCachedRequests` replaces the explicit `responseCache.delete` calls.
- `load()`:
  1. `state.init({ selectedRequestId: null }, { restorableKeys: ["selectedRequestId"] })`.
  2. Subscribe `host.onContentChange(text => { if (this.document.receive(text)) this.#refresh(); })` **before** `await host.getContent()`,
     then `this.document.receive(content)`. Without a content host: `receive("")`; edits stay in memory.
  3. With a content host: `this.#unsubscribeFlush = host.onFlush(() => this.document.flush())`.
  4. Read `selectedRequestId` from `state.get()`, load the response cache, `#refresh({ selectId })`, then restore the response once explicitly.
  5. `loaded = true; #notify(); this.tree.start(await this.bridge.state.get());`
- `openRequestIntent`: keep the validation; replace the `setContent` block with `this.document.replace([request])`,
  `#refresh({ selectId: request.id })`.
- `sendRequest`: unchanged. `updateSelected` changes `data` synchronously, so Send right after typing uses the typed values.
- `duplicateRequest`: unchanged (the draft is materialized by the `add`).
- `dispose()`: unsubscribe content and flush, `document.dispose()`, `tree.dispose()`, `responseCache.dispose()`, clear listeners. The write on
  `pagehide` is removed: the host drops it, and every reload or close now asks through `onFlush`.

### 4. The panel protocol

Keys of `persephone.state`:

| Key | Writer | Value |
|---|---|---|
| `selectedRequestId` | main | string or null (restorable) |
| `requestTree` | main | `{ rows: [{ id, name, method, collection }], error: boolean }` |
| `requestTreeAck` | main | highest `seq` carried out |
| `requestTreeCommands` | panel | `[{ seq, type, … }]`, all not yet acknowledged |

Commands: `select {id}`, `add {collection?}`, `duplicate {id}`, `delete {id}`, `deleteCollection {collection}`,
`move {fromId, toId, collection}`.

- **Exactly once.** A command stays in the list until acknowledged, so a second quick command does not overwrite the first. Main runs only
  `seq > ack`, in order. The snapshot, the selection and the new ack go out in **one** merge.
- **Panel reload:** it takes the unacknowledged commands and the highest `seq` from the first snapshot and continues counting.
- **Main reload:** it starts from `requestTreeAck` and runs what is left. Applied edits are safe because US-2554 flushes before a reload.
- **Panel loads first:** no `requestTree` yet, so it draws nothing and can send nothing. It never calls `state.init`.
- **Restart or page move:** only `selectedRequestId` returns; commands and ack restart at 0 together.
- No URL, header, body, response or parse message (V8 quotes file text in it) goes into the state.

New `src/request-tree-channel.js` (main side):

```js
export class RequestTreeHost {
    #ack = 0; #sent = ""; #off;
    constructor(bridge, model) { … }
    start(state) {
        this.#ack = state.requestTreeAck ?? 0;
        this.#off = this.bridge.state.onChange(next => this.#receive(next));
        this.publish();
        this.#receive(state);
    }
    publish() {
        if (!this.#off) return;                     // not loaded yet
        const { model } = this;
        const patch = {
            requestTree: model.error ? { rows: [], error: true } : { error: false,
                rows: model.data.requests.map(({ id, name, method, collection }) => ({ id, name, method, collection })) },
            selectedRequestId: model.selectedRequestId || null,
            requestTreeAck: this.#ack,
        };
        const text = JSON.stringify(patch);
        if (text === this.#sent) return;
        this.#sent = text;
        this.bridge.state.merge(patch);
    }
    #receive(state) {
        for (const command of state.requestTreeCommands ?? []) {
            if (command.seq <= this.#ack) continue;
            this.#ack = command.seq;                // before the run: it leaves in the same merge
            this.#run(command);
        }
        this.publish();
    }
    // #run: select → model.selectRequest, add → model.addRequest(undefined, command.collection), duplicate, delete,
    // deleteCollection, move → model.moveRequest(fromId, toId, collection)
    dispose() { this.#off?.(); }
}
```

New `src/request-tree-model.js` (panel): the interface that `views/request-tree.js` uses today, and nothing else.

```js
export class RequestTreeModel {
    loaded = false; error = false; selectedRequestId = "";
    data = { requests: [] };
    #outbox = []; #seq = 0; #shown = ""; #listeners = new Set();
    constructor(bridge) { … }
    subscribe(listener) { … }
    async load() {
        this.bridge.state.onChange(state => this.#apply(state));
        this.#apply(await this.bridge.state.get());
    }
    #apply(state) {
        if (!state.requestTree) return;
        const ack = state.requestTreeAck ?? 0;
        if (!this.loaded) {
            this.#outbox = state.requestTreeCommands ?? [];
            this.#seq = Math.max(ack, ...this.#outbox.map(c => c.seq));
        }
        this.#outbox = this.#outbox.filter(c => c.seq > ack);
        const shown = JSON.stringify([state.requestTree, state.selectedRequestId]);
        if (shown === this.#shown) return;           // its own command writes must not redraw
        this.#shown = shown;
        this.data = { requests: state.requestTree.rows };
        this.error = state.requestTree.error;
        this.selectedRequestId = state.selectedRequestId ?? "";
        this.loaded = true;
        for (const listener of this.#listeners) listener(this);
    }
    #send(command) {
        this.#outbox = [...this.#outbox, { ...command, seq: ++this.#seq }];
        this.bridge.state.merge({ requestTreeCommands: this.#outbox });
    }
    // selectRequest(id), addRequest(name, collection), duplicateRequest(id), deleteRequest(id),
    // deleteCollection(collection), moveRequest(fromId, toId, collection): each calls #send
}
```

`addRequest` sends only `collection` (the view never passes a name), and omits it when undefined.

### 5. `src/main.js`

Split by frame once at the top; `views/request-tree.js` is not changed.

```js
const isMain = persephone.view === "main";
const model = isMain ? new RestClientModel(persephone) : new RequestTreeModel(persephone);
```

- `render`: panel: clear the root; if `model.error` show the `errors.collection.read` section without details; else if `model.loaded`
  `renderRequestTree(model, root)`. Main: as today without the `requests` branch.
- `await model.load()`; main: `aiVision.expose(createAiVisionModel(model))`, panel: `aiVision.createElements(elements)`.
- The intent code (`handleIntent`, `intent.onRequest`, `intent.get`) runs in the main frame only.
- `pagehide`: `cancelRequest` only in main.

### 6. Manifest, strings, guides

- [ ] `board-manifest.json`: `minBridgeVersion` `"1.81.0"`, `minAppVersion` `"5.0.26"`.
- [ ] Two new keys in **all 18** `lang/*.json` (be, de, en, es, et, fr, hu, it, ja, ko, lt, lv, pl, pt-BR, ro, sk, uk, zh-CN), translated per
  [localization.md](../../standards/localization.md). English:
  - `errors.request.invalid`: `"Request {index} is not a JSON object."`
  - `errors.request.field`: `"Request {index}: the field “{field}” has a value of the wrong type."`
  `errors.notCollection` and `errors.saveCollection` are reused unchanged. No `src/shared/i18n` change.
- [ ] `guides/index.md`, "Requests and responses": replace "Each request needs a unique id and may have …" with: all fields are optional;
  the defaults; `headers`, `formData` and `formDataEntries` can be an array of rows or an object of names to values; a missing or repeated id is
  replaced and written with the next save; unknown fields are kept; a field of another type is reported on the page. Add: an empty collection
  shows a new request that is written with the first change; the Requests view draws what the main view gives it.
- [ ] `assets/guides/editors/rest-client.md`: one sentence: missing fields are filled and an empty file starts with a new request.
- [ ] `assets/guides/whats-new.md`, 5.0.26, Bug Fixes: "**REST Client keeps what you type into a new or empty collection**, and a collection with
  missing fields or repeated ids can be edited, saved and sent. Edits typed just before Ctrl+S, close or reload are saved."
- [ ] `doc/architecture/key-files/boards-editor.md`, REST Client row: name `collection-document.js` (parse, ids, operations, save),
  `rest-client-model.js` (run, view state), `request-tree-channel.js` / `request-tree-model.js` (panel).

## Tests

In `integration-test/tests/boards/rest-client/`. Existing `rest-client.test.mjs`: in the first test wait until the panel snapshot contains the
names (the panel now draws after the main frame publishes) and run that test. New module `document.test.mjs`; move the shared functions
(`request`, `openRestClient`, `waitForRestClient`) to `helpers.mjs`, and `withSaveDialogAnswer` from `tests/core/documents/helpers.mjs` to
`tests/helpers/save-dialog.mjs` (re-exported there). Made-up data only; no test writes the clipboard. Drive the frames with
`editor.type/click/pressKey/evaluate` and `editor.switchTab("board-secondary:requests")`; read the file from the test host.

| Test | Steps | Asserts | On the unfixed code |
|---|---|---|---|
| new page keeps the typed URL | Window: click `[data-name="page-tabs-add"] [data-name="split-caret"]`, click the popover row "REST Client"; type a URL in `url-input`; `ctx.waitFor` until the page content is no longer empty (the delayed write arrived; no fixed sleep); Ctrl+S with the save dialog answered | URL field and `requests[0].url` keep it; the file has one request with the URL; it stays after the save | the field is gone ("No request selected"), the file has `requests: []` |
| empty `.rest.json` | Open a blank file; read `modified`; open the panel, count state changes in main, click the row; type a URL; Ctrl+S | default request and one row; `modified` false before typing, also after the click; at most 3 state changes; `selectedRequestId` equals the row id; file has one request with the URL | the click starts the loop (well over 3 changes) |
| incomplete collection | File with two requests: only `name`, `method`, `url`; headers as an object in the second; an unknown field on each; no ids. Open: `modified` false. Type a URL in the first and click `rest-send` at once (route `/echo`); Ctrl+S | response 200 from the typed URL; first request has the URL; second differs from the input only by `id`; unknown fields kept | Send and save throw "Cannot read properties of undefined"; file unchanged |
| two requests with one id | Both `id: "dup"`; click the second row in the panel; type a URL; Ctrl+S | second changed, first equals the input; second id is not `dup` | both get the URL |
| panel operations reach the file | Incomplete collection with three requests; send one (`app.send()`); in the panel click `rest-tree-add` twice in one `evaluate`, duplicate and delete via context menu + confirm (delete an unsent one), drag a row on another; Ctrl+S | both adds present (exactly two); duplicate, delete and order in the file; `pageState.get("response-cache")` in main still holds the sent id | save throws on the missing fields; the panel's delete removes the cache key (BRD-B22) |
| Ctrl+S inside the delay | Complete collection; type a URL and press Ctrl+S in the board at once | the file holds the last text; `modified` becomes false and stays | the file has the old URL, then the tab turns modified |
| shared state holds no request data | Collection with a marker in URL, header value and body; send; in main `persephone.state.get()` | `requestTree.rows` has the requests; the JSON of the state contains none of the markers | no `requestTree` key |

The first test must be seen failing on the unfixed code; the others too where the table says so. If real keys take longer than the delay in the
Ctrl+S test, set the value, dispatch `input` and the Ctrl+S `keydown` in one `evaluate`. If `editor.drag` does not work inside the panel frame,
dispatch `dragstart`/`drop` with a `DataTransfer` in `evaluate`.

## Test results

2026-12-24, dev target, `--with virtual-desktop --desktop 2`, 0 skipped.

| Test (`document:` in `boards/rest-client/document.test.mjs`) | Unfixed code | After the fix |
|---|---|---|
| a new page keeps the typed URL | failed: the URL field is gone after the delayed write | passed |
| an empty file shows one request and no selection loop | failed: more than 3 state changes | passed |
| an incomplete collection opens, sends and saves | failed: the agent model cannot read the requests | passed |
| two requests with one id are edited separately | failed: selecting the second row shows the first | passed |
| panel operations reach the file | failed: the agent model cannot read the requests (the cache check was not reached) | passed |
| Ctrl+S inside the save delay writes the typed URL | failed: the file keeps the old URL | passed |
| the shared state holds no request data | failed: no `requestTree` key | passed |

Existing rewritten test "opens a .rest.json collection in the bundled REST Client and lists its requests": passed after the fix (it now waits
for both names in the panel snapshot). The other tests of `rest-client.test.mjs` were not run.

Live smoke in the dev app: `http.request.open` creates a page whose content holds the request; a file with a string `headers` shows
"Request 1: the field “headers” has a value of the wrong type.", is not modified and is not written.

`npm run typecheck` and `npm run guides:check` pass. `npm run lint` reports one problem, in the `boards-host.md` row that US-2556 (in progress
in the same tree) adds; nothing in this task's files.

## Deviations

- Raw requests can lack `collection`, so `deleteCollection` compares `String(request.collection ?? "")`; comparing the raw field would not
  delete those requests.
- While the text is unreadable the main model also keeps the selection, so it survives a temporary invalid text.
- The `boards-editor.md` row is shorter than planned (180-character limit).

- Blank rows are left out of the text only, never out of `#raw` (review correction: a save removed the row that the agent
  model had just added). "document: a blank multipart row survives the save" failed before ("multipart field unavailable at
  index 0") and passed after, with the other 7 `document:` tests.

## Concerns

- **BRD-B22 ends** here: the panel has no `ResponseCache`. Verified by the panel operations test.
- **BRD-B7 does not end.** `headersJsonInvalid` is still one flag on the model. **BRD-B6 and B8 do not end** (roadmap 1.8); a paste into the
  JSON headers view is still not recorded, so a flush cannot save it. The panel still resets collapsed groups when its rows or selection change.
- A write and an external change that cross in the same message turn can still end with the board's text (as today).
- An id assigned to a request is position-based until the first save; an external reorder in between can change it.
- Not verified by running: no Node check or UI run was done while writing this document.

## Acceptance criteria

- [ ] A new REST Client page and an empty `.rest.json` keep what the user types; opening them does not mark the page modified.
- [ ] A collection with missing fields, object headers, missing or repeated ids opens, sends and saves; untouched requests gain only an id.
- [ ] A wrong field type shows the error page naming the request and field; the file is not written.
- [ ] Only the main frame reads or writes the document and the response cache; the shared state holds no request data.
- [ ] Ctrl+S, close, reload and editor switch keep edits typed just before (with US-2554).
- [ ] The agent model members are unchanged.
- [ ] `npm run typecheck`, `npm run lint` and the new tests pass; a short live smoke test.

## Files that need no change

`src/views/request-tree.js`, `src/views/request-editor.js`, `src/views/response-viewer.js`, `src/request-builder.js`, `src/request-copy.js`,
`src/request-execution.js`, `src/request-parser.js`, `src/response-cache.js`, `src/response-utils.js`, `src/ai-vision-model.js`,
`src/http-constants.js`, `src/i18n.js`, `src/components/*`, `styles/*`, `index.html`, `lib/`, all host and shim code (`src/board-shim`,
`shared-state-bridge.ts`, `board-page-router.ts`; `onFlush` belongs to US-2554).

## Files Changed

| File | Change |
|---|---|
| `assets/boards/rest-client/src/collection-document.js` | new: `CollectionDocument` |
| `assets/boards/rest-client/src/request-tree-channel.js` | new: `RequestTreeHost` (main side) |
| `assets/boards/rest-client/src/request-tree-model.js` | new: `RequestTreeModel` (panel) |
| `assets/boards/rest-client/src/rest-client-model.js` | document, save and selection code moved or removed; `onFlush` |
| `assets/boards/rest-client/src/rest-client-types.js` | `normalizeRequest` |
| `assets/boards/rest-client/src/rest-client-serializer.js` | deleted |
| `assets/boards/rest-client/src/main.js` | one model per frame kind |
| `assets/boards/rest-client/board-manifest.json` | minimum versions |
| `assets/boards/rest-client/lang/*.json` (18) | two keys |
| `assets/boards/rest-client/guides/index.md` | document rules |
| `assets/guides/editors/rest-client.md`, `assets/guides/whats-new.md` | user text |
| `doc/architecture/key-files/boards-editor.md` | owners |
| `integration-test/tests/boards/rest-client/document.test.mjs`, `helpers.mjs` | new |
| `integration-test/tests/boards/rest-client/rest-client.test.mjs` | shared helpers; panel wait |
| `integration-test/tests/helpers/save-dialog.mjs`, `tests/core/documents/helpers.mjs` | `withSaveDialogAnswer` moved |
