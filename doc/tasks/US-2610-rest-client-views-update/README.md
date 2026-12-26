# US-2610: REST Client views update in place

Epic: [EPIC-281](../../epics/EPIC-281.md) (its "US-2610: views that update" design is binding). Findings: the views half of
BRD-2, BRD-B6, BRD-B7, BRD-B8 and the `rest-client` duplicates and dead code of "Small items"
([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)). Builds on
[US-2555](../US-2555-rest-client-document-owner/README.md) (one owner of the document).

**Implement after US-2609** (cURL and fetch commands have one owner), which replaces the parser and the serializers that this task's
files call. **Before US-2611**, which changes the response pane that this task restructures.

## Goal

What the user types, the caret, the selection, the undo history, the scroll position, open menus, collapsed groups and the split
ratios survive every change of the model, and every edit reaches the request that it was typed for.

## Background

Paths are under `assets/boards/rest-client/` unless they start with another folder. Line numbers are from before US-2609.

- `src/main.js`: every `model.subscribe` call disposes all views, calls `root.replaceChildren()` and builds them again (BRD-B8).
- `src/request-builder.js`: the whole request pane in one function. Writes go through `model.updateSelected` (the selected request
  at the time of the call). Name and collection are written on `change` only. The binary **Browse** awaits
  `persephone.openFileDialog` and then calls `updateSelected`, so it writes into whatever is selected when the dialog closes.
  The header JSON view listens to the DOM `input` event of CodeMirror (BRD-B6).
- `src/rest-client-model.js`: `headersJsonInvalid` is one flag for all requests (BRD-B7); the invalid text exists only in the
  editor, which the next render destroys.
- `src/components/key-value-table.js`, `form-data-table.js`: a `change` event on the last row calls `draw()`, which calls
  `root.replaceChildren()`. `change` fires while focus is leaving the input, so Tab out of the blank row moves focus to an element
  that is then removed (read from the code and the HTML focus rules; test 1 shows it).
- `src/views/request-tree.js`: groups are built expanded on every render (BRD-B8).
- `src/views/response-viewer.js`: built again on every change, with a new CodeMirror view and object URL.
- The method `<select>` has only `HTTP_METHODS`; `select.value = "PROPFIND"` leaves it empty.
- Duplicates: `setContentType` in `rest-client-model.js`, `request-builder.js`, `ai-vision-model.js`; the GET/HEAD body rule in the
  builder and `ai-vision-model.js`; the content type to language mapping in `openRequestIntent` (and, before US-2609, in
  `request-parser.js`); the body type list in `request-builder.js` (`BODY_OPTIONS`) and `http-constants.js` (`BODY_TYPES`, unused);
  the language list in `request-builder.js` and `rest-client-types.js` (unused export).
- Dead code: `readOnly` and `getRows` in `key-value-table.js`, `views/request-editor.js` (only forwards). `#permanentlyDisposed`
  no longer exists (removed with US-2555).
- `CollectionDocument.receive` returns early for the text it wrote itself, and `apply` returns false for an unknown id, so a late
  edit for a deleted request is dropped there without an error.
- `lib/codemirror.js` is the committed bundle of `src/codemirror-entry.js`, built by `npm run build-rest-client-lib`.

## Design

### Owners

| Rule | Owner |
|------|-------|
| Content type of a body, body of `GET`/`HEAD`, language of a content type | `src/body-rules.js` (new); applied by `RestClientModel` methods only |
| Method, body type and language lists | `src/http-constants.js` |
| Headers as a JSON object, merge back, draft per request | `src/header-json.js` (new); drafts held by `RestClientModel` |
| Which header view a request shows | `RestClientModel.headersViewOf(id)` |
| Minimal editor change, new editor state, language switch | `src/components/code-editor.js` (new) |
| Editable rows | `src/components/row-editor.js` (new) |
| What a part shows and which request it is bound to | `src/views/*.js`; `request-pane.js` decides bind or update |
| Request built from an `http.request.open` intent | `src/open-request-intent.js` (new) |

### Contract of every view part

`bind(request)`: show another request (new editor state, rows rebuilt, menus closed, every field set). `update(request)`: same id;
change only what differs. Both are synchronous. Every listener reads the id that `bind` stored (`boundId`) at the moment of the
event, and every callback that waits stores that id in a local constant before it waits. No view calls a method that means "the
selected request". Nothing is uncommitted: every text field writes on `input`, CodeMirror writes in its update listener, so there
is nothing to hand over before a rebind or a flush.

| Part | Bound to a request id |
|------|-----------------------|
| `request-title` (collection, name, copy, delete), `request-bar` (method, URL, Send, Cancel, paste), `headers-section`, `body-section` | yes |
| Splitters, error page, `response-viewer` (redraws on selection, response, executing), request tree | no |

## Implementation plan

### 1. CodeMirror export

- [x] `src/codemirror-entry.js`:
  ```js
  // before
  export { EditorState } from "@codemirror/state";
  // after
  export { EditorState, Compartment, Transaction } from "@codemirror/state";
  ```
  Keep whatever else US-2609 or US-2611 left in the file. Run `npm run build-rest-client-lib` and include the new
  `lib/codemirror.js`.

### 2. One owner for the body rules

- [x] `src/http-constants.js`: `BODY_TYPES` stays and is now used; add
  `export const RAW_LANGUAGES = Object.freeze(["plaintext", "json", "javascript", "html", "xml"]);`. Remove `RAW_LANGUAGES` from
  `src/rest-client-types.js`.
- [x] New `src/body-rules.js`:
  ```js
  import { CONTENT_TYPES } from "./http-constants.js";

  const FIXED_TYPES = { "form-urlencoded": "application/x-www-form-urlencoded", binary: "application/octet-stream" };

  /** The Content-Type a body type needs, or undefined when it needs none. */
  export const contentTypeForBody = (bodyType, language) =>
      bodyType === "raw" ? CONTENT_TYPES[language] || "text/plain" : FIXED_TYPES[bodyType];

  /** A copy of the header rows with Content-Type set and enabled. */
  export function withContentType(headers, value) {
      const next = headers.map(row => ({ ...row }));
      const existing = next.find(row => row.key.trim().toLowerCase() === "content-type");
      if (existing) Object.assign(existing, { value, enabled: true });
      else next.push({ key: "Content-Type", value, enabled: true });
      return next;
  }

  /** GET and HEAD have no body; another method turns "none" into "raw". */
  export const bodyTypeForMethod = (request, method) =>
      method === "GET" || method === "HEAD" ? "none" : request.bodyType === "none" ? "raw" : request.bodyType;

  export function languageOfContentType(contentType = "") {
      const value = contentType.toLowerCase();
      return ["json", "javascript", "html", "xml"].find(language => value.includes(language)) ?? "plaintext";
  }
  ```
- [x] If US-2609's board adapter for request fields maps a content type to a language or sets a content type itself, make it call
  `languageOfContentType` / `withContentType`.

### 3. Headers as JSON

- [x] New `src/header-json.js`:
  ```js
  import { t } from "./i18n.js";

  /** Name to value; a repeated name becomes an array. Used for the JSON view and every "Copy headers". */
  export function headersObject(rows) {
      const grouped = new Map();
      for (const { key, value } of rows) {
          grouped.set(key, grouped.has(key) ? [grouped.get(key)].flat().concat(value) : value);
      }
      return Object.fromEntries(grouped);
  }

  /** The request headers that are sent. */
  export const sentHeaders = rows => rows.filter(row => row.enabled && row.key.trim())
      .map(row => ({ key: row.key.trim(), value: row.value }));

  /** The text of the JSON view: the enabled rows. Disabled rows are not shown and not touched. */
  export const formatHeaders = rows =>
      JSON.stringify(headersObject(rows.filter(row => row.enabled && (row.key || row.value))), null, 2);

  /** Rows of a JSON text. Throws with a message for text that is not such an object. */
  export function parseHeaders(text) {
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error(t("request.headers.json.invalidBeforeTable")); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error(t("request.headers.json.objectError"));
      }
      return Object.entries(parsed).flatMap(([key, value]) => [value].flat().map(item => {
          if (!["string", "number", "boolean"].includes(typeof item)) {
              throw new Error(t("request.headers.json.valueError"));
          }
          return { key, value: String(item), enabled: true };
      }));
  }

  /** The new enabled rows, with every disabled row kept at its old position. */
  export function mergeHeaders(previous, rows) {
      const merged = [...rows];
      previous.forEach((row, index) => { if (!row.enabled) merged.splice(Math.min(index, merged.length), 0, row); });
      return merged;
  }

  /** The text that does not parse, per request id. */
  export class HeaderDrafts {
      #drafts = new Map();
      get(id) { return this.#drafts.get(id); }
      has(id) { return this.#drafts.has(id); }
      set(id, text, message) { this.#drafts.set(id, { text, message }); }
      delete(id) { this.#drafts.delete(id); }
      prune(ids) { for (const id of this.#drafts.keys()) if (!ids.has(id)) this.#drafts.delete(id); }
  }
  ```
  Behavior: a draft exists only while the text is invalid. It survives a rebind (A, B, A shows the bad text of A), a body type
  or method change and an outside change of the headers; when the text parses again it replaces the enabled headers (the user's
  later edit wins). It is dropped when its request is deleted. A valid text is rewritten only when it means other headers than
  the model has, so the user's own formatting stays while they type.

### 4. Model

- [x] New `src/open-request-intent.js`: move the validation, the request construction and `requestName` from
  `openRequestIntent` here as `requestFromIntent(intent)` (same messages; language from `languageOfContentType`; keep what
  US-2609 changed there). The model keeps:
  ```js
  async openRequestIntent(intent) {
      const request = requestFromIntent(intent);
      if (!this.hasContentHost) throw new Error("http.request.open requires a content-host page.");
      await this.document.replace([request]);
      this.#sync({ selectId: request.id });
  }
  ```
- [x] `src/rest-client-model.js`:
  - Remove `updateSelected`, `refresh`, the local `contentType` and `setContentType`, and the `notify` option of `#commit` and
    `#sync` (views compare, so a notify during typing is harmless).
  - Add `requestById(id)` and `#require(id)` (the existing "request unavailable" message), and use `#require` in the row
    methods.
  - Method, body type, language (the views and the agent model call these):
    ```js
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
    ```
  - The file chosen for a multipart row, which can arrive after the rows moved:
    ```js
    setFormDataFile(id, index, chosenFor, path) {
        const rows = this.requestById(id)?.formDataEntries.map(row => ({ ...row }));
        if (!rows) return;
        const same = row => row?.type === "file" && row.key === chosenFor.key && row.value === chosenFor.value;
        const at = same(rows[index]) ? index : rows.findIndex(same);
        if (at < 0) return;
        rows[at].value = path;
        this.updateRequest(id, { formDataEntries: rows });
    }
    ```
  - Header drafts:
    ```js
    headerDrafts = new HeaderDrafts();
    get headersJsonInvalid() { return this.headerDrafts.has(this.selectedRequestId); }
    headersViewOf(id) { return this.headerDrafts.has(id) ? "JSON" : this.headersMode; }
    editHeadersJson(id, text) {
        const request = this.requestById(id);
        if (!request) return;
        let rows;
        try { rows = parseHeaders(text); }
        catch (error) { this.headerDrafts.set(id, text, error.message); return; }
        this.headerDrafts.delete(id);   // before the update: the views read it
        this.updateRequest(id, { headers: mergeHeaders(request.headers, rows) });
    }
    ```
  - `#pruneCachedRequests()` also calls `this.headerDrafts.prune(requestIds)`. It already runs only when there is no error.
  - `sendRequest(isDisposed = () => false, id = this.selectedRequestId)`: take `this.requestById(id)`; block with
    `this.headerDrafts.has(id)` (message `errors.invalidHeadersBeforeSend`); clear `this.response` only when
    `id === this.selectedRequestId`. The rest is unchanged.
- [x] `src/ai-vision-model.js`: delete `setType` and the `CONTENT_TYPES` import; `setRequestMethod(id, method)` becomes
  `requireRequest(id); model.setMethod(id, method);`. Member names, element names and `headersJsonInvalid` (about the selected
  request) do not change.

### 5. Code editor component

- [x] New `src/components/code-editor.js`, used by the body, the header JSON view and the response pane. It owns the one theme
  (merge the two of `request-builder.js` and `response-viewer.js`) and the language extensions (json, javascript, html, xml, css,
  yaml).
  ```js
  export function createCodeEditor({ label, readOnly = false, className = "", onInput }) {
      const element = document.createElement("div");
      element.className = `cm-surface ${className}`;
      const compartment = new CodeMirror.Compartment();
      const view = new CodeMirror.EditorView({ parent: element });
      let language = "plaintext";
      let applying = false;
      const listener = CodeMirror.EditorView.updateListener.of(update => {
          if (update.docChanged && !applying) onInput?.(update.state.doc.toString());
      });
      const createState = text => CodeMirror.EditorState.create({ doc: text, extensions: [
          CodeMirror.basicSetup, theme, compartment.of(languageExtension(language)),
          ...(label ? [CodeMirror.EditorView.contentAttributes.of({ "aria-label": label })] : []),
          readOnly ? CodeMirror.EditorState.readOnly.of(true) : listener,
      ] });
      return {
          element,
          text: () => view.state.doc.toString(),
          /** Another document: new state, new undo history. */
          load(text, next = language) {
              language = next;
              view.setState(createState(text));
              view.scrollDOM.scrollTop = 0;
          },
          /** The same document changed elsewhere: the smallest change, so caret, selection, scroll and undo stay. */
          sync(text) {
              const next = text.replace(/\r\n?/g, "\n");   // the editor holds LF only
              const current = view.state.doc.toString();
              if (current === next) return;
              let from = 0;
              while (from < current.length && from < next.length && current[from] === next[from]) from++;
              let to = current.length;
              let end = next.length;
              while (to > from && end > from && current[to - 1] === next[end - 1]) { to--; end--; }
              applying = true;
              view.dispatch({ changes: { from, to, insert: next.slice(from, end) },
                  annotations: CodeMirror.Transaction.addToHistory.of(false) });
              applying = false;
          },
          setLanguage(next) {
              if (next === language) return;
              language = next;
              view.dispatch({ effects: compartment.reconfigure(languageExtension(next)) });
          },
          destroy: () => view.destroy(),
      };
  }
  ```
  `addToHistory: false` means that Ctrl+Z undoes the user's own edits only, never a change from outside.

### 6. Row editor

- [x] New `src/components/row-editor.js`; delete `key-value-table.js` and `form-data-table.js`.
  `createRowEditor({ kind, onRows, onBrowse })` with `kind` `"headers"`, `"form"` or `"multipart"` returns
  `{ element, bind(rows), update(rows), dispose() }`. Class names, `data-name`s, placeholders and aria labels are those of the two
  old files; the `rest-common-headers` datalist moves here.
  ```js
  const isBlank = row => !row.key && !row.value;
  const trimTail = rows => { let end = rows.length; while (end && isBlank(rows[end - 1])) end--; return rows.slice(0, end); };
  const signature = row => JSON.stringify([row.key, row.value, row.enabled !== false, row.type ?? ""]);
  const blankRow = () => (kind === "multipart"
      ? { key: "", value: "", type: "text", enabled: true } : { key: "", value: "", enabled: true });
  const shown = rows => (!rows.length || !isBlank(rows.at(-1)) ? [...rows, blankRow()] : rows);

  let items = [];                       // { row, element, ...inputs }
  const emit = () => onRows(items.map(item => ({ ...item.row })));
  /** Every user change: keep one blank row at the end, without touching the other inputs. */
  const changed = () => {
      if (!items.length || !isBlank(items.at(-1).row)) append(createItem(blankRow()));
      refreshRemoveButtons();           // the blank last row has no delete button (absent, not hidden)
      emit();
  };
  ```
  - `createItem(row)` builds one row element; listeners close over the item, never over an index: key and value `input`
    (`item.row.key = key.value; changed();`), checkbox `change`, type toggle (flip `row.type`, `row.value = ""`, rebuild only the
    value cell, `changed()`), delete (remove the element and the item, `changed()`), browse
    (`onBrowse({ ...item.row }, items.indexOf(item))`). No `change` listeners on text inputs.
  - `patchItem(item, row)`: `item.row = { ...row }`; set an input only when its value differs (keeping
    `selectionStart`/`selectionEnd` when it is focused); rebuild the value cell only when `type` changed.
  - `update(rows)`: if the signatures of `trimTail(rows)` and `trimTail(items' rows)` are equal, only copy the row objects (this
    is the echo of the user's own typing). Otherwise align `shown(rows)` with `items`: keep the equal rows at the start and at
    the end, patch the pairs in the middle in place, insert the extra rows before the kept end, remove the surplus ones. So an
    agent's delete in the middle does not move other rows' text into the focused input.
  - `bind(rows)`: remove all items and create `shown(rows)`.

### 7. Views

- [x] New `src/views/request-pane.js`, `createRequestPane(model, { onSend, onCancel })`: builds once the "No request selected"
  header, the title band, the request bar and the `request-body-layout` with headers, the `request-body-splitter` (initial 60)
  and body. Returns `{ element, header, update(), dispose() }`:
  ```js
  update() {
      const request = model.selectedRequest;
      empty.hidden = Boolean(request);
      content.hidden = !request;
      if (!request) { boundId = undefined; return; }
      const rebind = request.id !== boundId;
      boundId = request.id;
      for (const part of parts) rebind ? part.bind(request) : part.update(request);
  }
  ```
  Each part keeps its own `boundId` set in `bind`. The two section headers keep the dblclick toggle of the splitter.
- [x] New `src/views/request-title.js`: collection and name inputs that write on **`input`**
  (`model.updateRequestCollection(boundId, …)`, `model.renameRequest(boundId, …)`), the copy button and delete button.
  - Delete: `const id = boundId;` and the name from `model.requestById(id)` at the click; `model.deleteRequest(id)` after the
    question.
  - Copy: `copyMenu = createCopyMenu(model, button, boundId)`; `bind` removes an open menu.
- [x] `src/request-copy.js` (as US-2609 leaves it): `createCopyMenu(model, anchor, requestId)`; the item click reads
  `model.requestById(requestId)` instead of `model.selectedRequest`. Nothing else changes.
- [x] New `src/views/request-bar.js`: method select, URL input, Send, Cancel and the paste handler.
  - Method select: `change` calls `model.setMethod(boundId, value)`. Showing a method:
    ```js
    function showMethod(value) {
        method.querySelector("option[data-custom]")?.remove();
        if (!HTTP_METHODS.includes(value)) {
            const option = new Option(value, value);
            option.dataset.custom = "";
            method.append(option);
        }
        method.value = value;
        method.dataset.method = value;
    }
    ```
  - URL: `input` calls `model.updateRequest(boundId, { url })`; `update` sets the value only when it differs, and Send's
    `disabled` (`model.executing || !request.url`), its text and Cancel's `hidden` on every update.
  - Send: `onSend(boundId)`.
  - Paste: move the handler as US-2609 leaves it (same parser call, same test for "is a command", same notifications) and change
    only its target: `model.updateRequest(boundId, fields)`.
- [x] New `src/views/headers-section.js`: the band (title, `headers-view` segmented, `headers-copy`), one row editor
  (`onRows: rows => model.updateRequest(boundId, { headers: rows })`) and one code editor
  (class `headers-json-surface`, `onInput: text => model.editHeadersJson(boundId, text)`), one of them hidden.
  - `show(request, rebind)` uses `model.headersViewOf(request.id)` for the segmented value and visibility. JSON:
    ```js
    const draft = model.headerDrafts.get(request.id);
    const text = draft?.text ?? formatHeaders(request.headers);
    if (rebind) json.load(text, "plaintext");
    else if (draft) json.sync(text);
    else if (meaning(json.text()) !== text) json.sync(text);   // meaning = formatHeaders(parseHeaders(x)), undefined on a throw
    ```
    `rebind` is also true when the view switches from Table to JSON. Table: `rows.bind` or `rows.update`.
  - Switching to Table while `model.headerDrafts.get(boundId)` exists: notify `draft.message` as a warning and set the control
    back to JSON.
  - `headers-copy`: `headersObject(sentHeaders(model.requestById(id)?.headers ?? []))`.
- [x] New `src/views/body-section.js`: the band (title, `body-type-select`, `body-language`) and, built once and toggled with
  `hidden`: the raw code editor (`body-cm-surface`), a `form` row editor, a `multipart` row editor, the binary file row and the
  "no body" message. `bind` loads all editors (`raw.load(request.body, request.bodyLanguage)`); `update` calls
  `raw.sync(request.body)`, `raw.setLanguage(request.bodyLanguage)`, the two row `update`s and the path text.
  - Type: `model.updateBodyType(boundId, value)`. Language: `model.updateBodyLanguage(boundId, value)`.
  - Files:
    ```js
    const pickFile = async () => {
        try { return (await persephone.openFileDialog({ properties: ["openFile"] }))?.[0]; }
        catch (error) { persephone.notify(error?.message || t("errors.selectFile"), "error"); }
    };
    // binary
    const id = boundId;
    const path = await pickFile();
    if (path) model.updateRequest(id, { binaryFilePath: path });
    // multipart: onBrowse(row, index)
    const id = boundId;
    const path = await pickFile();
    if (path) model.setFormDataFile(id, index, row, path);
    ```
- [x] `src/views/response-viewer.js` becomes `createResponseViewer(model)` returning `{ element, header, update(), dispose() }`.
  The header, the controls row, one read-only code editor, the headers table and the binary summary are built once.
  ```js
  let drawn = [];
  update() {
      const next = [model.selectedRequestId, model.response, model.executing];
      if (next.every((value, index) => value === drawn[index])) return;   // typing in the request changes none of them
      drawn = next;
      draw();
  }
  ```
  `draw()` sets the status, time, size, tab labels and the content (`editor.load(text, language)`); it revokes the old object URL
  before it makes a new one. Tab, header mode and language listeners are attached once and call `showContent()`. The JSON header
  view and `response-copy-headers` use `headersObject(response.headers)`.
- [x] `src/components/segmented.js`: add `element.setLabel = (value, text) => { … }` (sets the button text) for the response tab
  labels.
- [x] `src/views/request-tree.js` becomes `createRequestTree(model)` returning `{ element, update(), dispose() }`. It keeps
  `groups = new Map()` (collection name → `{ section, header, rows }`), `items = new Map()` (request id → button),
  `collapsed = new Set()` and `known` (ids of the last update).
  ```js
  /** Puts the children into this order and moves only what is out of place. */
  function place(parent, wanted) {
      wanted.forEach((child, index) => { if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null); });
      while (parent.children.length > wanted.length) parent.lastElementChild.remove();
  }
  update() {
      const focused = document.activeElement;
      const selected = model.data.requests.find(request => request.id === model.selectedRequestId);
      // A request that is new and selected (added, duplicated) is shown, also in a collapsed group.
      const added = known && selected && !known.has(selected.id);
      if (added) collapsed.delete(selected.collection || "");
      // create missing groups and rows, set method, name and aria-current where they differ,
      // forget gone groups (also in `collapsed`) and gone rows, set aria-expanded and rows.hidden,
      // then place(rows, …) for each group and place(groupsRoot, …)
      known = new Set(model.data.requests.map(request => request.id));
      if (focused !== document.activeElement && focused?.isConnected) focused.focus({ preventScroll: true });
      if (added) items.get(selected.id).scrollIntoView({ block: "nearest" });
  }
  ```
  Rows are never recreated for the same id, so focus, a running drag and the scroll position stay. Row listeners close over the
  id and read the request from `model.data.requests` at the event; group listeners close over their collection name. An open
  context menu is not touched by `update()`. The tree does not expand a group when an existing request moves into it (a
  collection name typed letter by letter must not open groups on its way).
- [x] New `src/views/error-page.js`: `createErrorPage({ details })` → `{ element, update(message) }`, the existing
  `section.error` markup; `details` true only in the main frame.
- [x] Delete `src/request-builder.js` and `src/views/request-editor.js`.

### 8. `main.js`

- [x] Replace `activeViews`, `disposeViews` and `render` with views that are built once:
  ```js
  function createMainViews() {
      const failure = createErrorPage({ details: true });
      const board = element("div", "board");                 // local helper: createElement + className
      const detail = element("div", "request-response-layout");
      const requestRoot = element("div", "request-pane-root");
      const responseRoot = element("div", "response-pane-root");
      const splitter = createSplitter({ name: "rest-detail-splitter", orientation: "horizontal", initial: 70 });
      const request = createRequestPane(model, { onSend: send, onCancel: () => model.cancelRequest() });
      const response = createResponseViewer(model);
      requestRoot.append(request.element);
      responseRoot.append(response.element);
      detail.append(requestRoot, splitter.element, responseRoot);
      board.append(detail);
      board.hidden = true;
      root.append(failure.element, board);
      splitter.refresh();
      for (const pane of [request, response]) pane.header.addEventListener("dblclick", () => splitter.toggle());
      return {
          update() {
              failure.update(model.error);
              board.hidden = Boolean(model.error);   // hidden, not destroyed
              if (model.error) return;
              request.update();
              response.update();
          },
          dispose() { request.dispose(); response.dispose(); splitter.dispose(); },
      };
  }
  ```
  `createPanelViews()` is the same with the error page (`details: false`) and the request tree. `const views = isMain ?
  createMainViews() : createPanelViews(); model.subscribe(() => views.update());`. `send = id => model.sendRequest(() =>
  disposed, id)` with the existing catch. `pagehide`: cancel, `views.dispose()`, `model.dispose()`. Each view's dispose destroys
  its editors and splitters, closes menus, removes document listeners and revokes the object URL. The intent handling does not
  change.

### 9. Small items, texts, guide

- [x] `src/components/confirm.js`: replace the outdated "Never use window.confirm" note (US-1762) with what is true now: the
  dialog is in-board so that it follows the board theme and has `data-name`s. Code unchanged.
- [x] `lang/en.json`: add `request.headers.json.valueError` = "Headers JSON values must be text, numbers, true or false, or a
  list of these." Other packs: at epic end.
- [x] `guides/index.md`: under "Requests and responses" add: the JSON header view shows the enabled headers, disabled ones stay
  as they are; a repeated name is a list; while the text is not valid JSON, only that request cannot be sent and the text is kept
  until the page closes; collection and name are saved as they are typed; a method outside the list is shown.
- [x] Run `npm run lint` and `npm run typecheck`; live smoke test.

### 10. Tests

- [x] `integration-test/tests/boards/rest-client/helpers.mjs`: move in `frames`, `withCollection` and `waitForCollection` from
  `document.test.mjs` (file prefix as a parameter) and add `loopback(handler)` with `hold()`: a `node:http` server on port 0 that
  records each request and can keep a response until the test releases it.
- [x] `integration-test/tests/helpers/save-dialog.mjs`: add `holdOpenDialogs(ctx)`, the same stand-in as `holdDownloadDialogs`
  for `electron.dialog.showOpenDialog` with `answer(index, path)` resolving `{ canceled: !path, filePaths: path ? [path] : [] }`
  (share the code with `holdDownloadDialogs`, separate global). The board's file dialog is a main-process dialog, so no native
  dialog opens. While it is held, every call uses `{ dialog: true }`
  (`ctx.app.withOptions({ dialog: true }).pages[id].editor…`).
- [x] New `integration-test/tests/boards/rest-client/views.test.mjs`:

| Test | Steps | On the unfixed code |
|------|-------|---------------------|
| typing survives a slow response and Send | Set the split with ArrowUp on `rest-detail-splitter`; Send to a held response; click into `.body-cm-surface .cm-content`, Control+Home, ArrowRight twice; release; wait for the status; press "X" | Fails: the view is rebuilt, focus is gone, "X" is not in the body; the ratio is back at 70/30 |
| rows keep focus and the method is shown | A `PROPFIND` request: the select's value; type a name into the blank header row, press Tab, type a value; read the model | Fails: empty select; after Tab the focused element is not the value input of the row |
| the tree keeps its state | 80 requests in two collections; collapse one, scroll, click a row of the other; then "Add Request" on the collapsed group | Fails: the group is open again and `scrollTop` is 0 |
| JSON headers are sent | Headers JSON; Control+a, a `paste` event (`DataTransfer`, `text/plain`) on `.cm-content`; Enter and Backspace edits; Send to `/echo` | Fails: the old headers are sent (B6) |
| a bad JSON text blocks only its request | Make A's JSON invalid with key presses; select B, Send; select A | Fails: B is refused with "invalid JSON" (or A's text is gone) (B7) |
| an edit reaches its request | Binary request A: click Browse (held dialog); select B with the agent model; answer. Then type a name in the field of A and select B without leaving the field | The file part fails: the path lands in B. The name part depends on Chromium's event for a removed input; record what it did |
| a typed name is saved | Type a name, press Control+s with the focus still in the name field (not `ui.save()`, which clicks the URL first); read the file | Fails: the name is written on `change` only, which has not fired |

  Run: `npm run test:ui -- --area boards/rest-client --test "<name part>"` for each new test, and the existing tests of
  `document.test.mjs` and `rest-client.test.mjs` that needed a change.

## Concerns (decided)

- **Undo across requests.** Showing another request starts a new editor state; its undo history is not kept for a later return.
  Within one request it survives outside changes, body type switches and Send.
- **JSON view and disabled headers.** Disabled headers are not in the JSON text (before, they were, and editing turned them on).
  It now shows what is sent, as "Copy headers" does.
- **A draft and an outside change.** The draft wins when it parses again; no merge. This includes a `Content-Type` that the body
  type selector added in the meantime.
- **Duplicate keys in one JSON text** (`{"a":"1","a":"2"}`) keep the last, as `JSON.parse` does. A repeated name is written as a
  list.
- **Sending a repeated name** joins the values into one header (`headerRecord`, US-2609), as a copied command does.
- **Live collection name.** The request moves between groups with each letter; the selection stays (it is by id). A group that
  disappears forgets that it was collapsed.
- **Response state.** The tab, header mode and language override stay one per page, as today. `executing` is one flag per page, as
  today.
- **No `window.persephone` change.**

## Acceptance criteria

- Typing in the body while a response arrives keeps focus, caret, text and undo; the split ratios survive Send.
- A collapsed group, the scroll position, focus and an open menu survive a model change; a new request in a collapsed group is
  shown.
- Tab out of the blank last row keeps the focus on the next field.
- Pasted and key-edited JSON headers are sent; a bad text blocks only its request and is still there on return; disabled and
  repeated headers survive an edit in the JSON view; an object value is refused.
- A file chosen after the selection changed goes to the request it was chosen for; a name is saved without leaving the field.
- A method outside the list is shown.
- The agent members, all `data-name`s and the guide are valid; `headersJsonInvalid` is about the selected request.
- `npm run lint`, `npm run typecheck`, the new tests and the changed tests pass; `lib/codemirror.js` is rebuilt.

## Files changed

| File | Change |
|------|--------|
| `assets/boards/rest-client/src/main.js` | build once, `update()` |
| `…/src/rest-client-model.js` | id-based methods, drafts, body rules; `updateSelected`/`refresh` removed; smaller |
| `…/src/open-request-intent.js` | new |
| `…/src/body-rules.js`, `header-json.js` | new |
| `…/src/http-constants.js`, `rest-client-types.js` | one list each |
| `…/src/ai-vision-model.js` | uses `setMethod`; duplicate removed |
| `…/src/request-copy.js` | menu bound to a request id |
| `…/src/codemirror-entry.js`, `lib/codemirror.js` | `Compartment`, `Transaction`; rebuilt |
| `…/src/components/code-editor.js`, `row-editor.js` | new |
| `…/src/components/segmented.js`, `confirm.js` | label setter; comment |
| `…/src/views/request-pane.js`, `request-title.js`, `request-bar.js`, `headers-section.js`, `body-section.js`, `error-page.js` | new |
| `…/src/views/request-tree.js`, `response-viewer.js` | build once, update |
| `…/src/request-builder.js`, `views/request-editor.js`, `components/key-value-table.js`, `form-data-table.js` | deleted |
| `…/lang/en.json`, `guides/index.md` | one key; guide text |
| `integration-test/tests/boards/rest-client/views.test.mjs` | new |
| `…/rest-client/helpers.mjs`, `document.test.mjs`, `integration-test/tests/helpers/save-dialog.mjs` | shared helpers, open-dialog stand-in |

Final `src/`: `ai-vision-model`, `body-rules`, `codemirror-entry`, `collection-document`, `header-json`, `http-constants`, `i18n`,
`main`, `open-request-intent`, `request-copy`, `request-execution`, the request reader as US-2609 leaves it,
`request-tree-channel`, `request-tree-model`, `response-cache`, `response-utils`, `rest-client-model`, `rest-client-types`;
`components/`: `code-editor`, `confirm`, `icons`, `row-editor`, `segmented`, `select`, `splitter`; `views/`: `body-section`,
`error-page`, `headers-section`, `request-bar`, `request-pane`, `request-title`, `request-tree`, `response-viewer`.

## Files that need no change

`collection-document.js`, `request-tree-model.js`, `request-tree-channel.js`, `request-execution.js`, `response-cache.js`,
`response-utils.js`, `components/icons.js`, `select.js`, `splitter.js`, `index.html`, `styles/`, `board-manifest.json`, everything
under `src/` of the app.

## Differences from the plan

- `views/request-pane.js` takes the focus out of the pane before it binds another request, so keys typed for one request do not
  reach the next.
- "Open in Image Viewer" reports a failed `openRawLink` with `errors.openResponse`.
- `styles/board.css`: `scroll-margin-top` on the tree rows, so a row scrolled into view is not under the sticky header.
- `components/row-editor.js`: a second untouched blank row at the end is removed, and `update` ignores only untouched blank rows.
- `request-pane.js` returns `headers` (the empty header and the title band) for the double-click of the outer splitter.
- `helpers.mjs` `closeUnsavedPage` waits for the question instead of reading `modified` first: a delayed write marks the page
  only while it closes.

## Test results

`npm run test:ui -- --area boards/rest-client --test "views:"`

On the unfixed code, 7 of 7 failed:

| Test | Reason |
|------|--------|
| typing survives a slow response and Send | focus lost, "X" not in the body, split back at 70 |
| rows keep focus and the method is shown | method select empty, focus lost after Tab, value "ab" lost |
| the tree keeps its state | group open again, `scrollTop` 0 |
| JSON headers are sent | old headers sent |
| a bad JSON text blocks only its request | B got no response |
| an edit reaches its request | the file landed in B. The name part, seen in an earlier run: Chromium fires `change` when the focused input is removed, and the old render threw inside itself |
| a typed name is saved | name not written |

The focus part of "an edit reaches its request" was added later and failed before the `request-pane.js` change ("Binary Bzz").

On the fixed code: 7 passed, 0 skipped. Existing tests by name: `document:` 8, `rest-client.test.mjs` 8, `http-commands` and
`copy-as` 9 passed, 0 skipped (the bash one with `--with git`). `npm run typecheck` and `npm run lint` exit 0. Live smoke: the
screenshots match the ones from before, except the JSON header view (the disabled header is no longer in the text).

## Changed after the epic review

- `editHeadersJson` sets the JSON view, so the editor does not disappear at the keystroke that repairs a draft of an earlier visit. The test "a bad JSON text blocks only its request" covers it (it failed
  without the line, passed with it).
- `replaceRequest(id, changes)` for a pasted command drops the header draft of that request.
- The response pane compares `executing` only while no response is shown.
