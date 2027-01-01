---
title: "REST Client Board"
audience: both
summary: "Open REST collections, send HTTP requests, inspect responses, and use the board model through AiVision."
editorId: "board"
---

# REST Client Board

The bundled REST Client board edits .rest.json collections and JSON content with the root shape { type: "rest-client", requests: [...] }. It is bundled with Persephone and does not require a trust prompt.

## Opening a collection

Open a .rest.json file to open it in the REST Client board. JSON content with type "rest-client" and a requests array is offered as a matching editor in the editor switch; opening that content does not open the board directly. Use the REST Client standalone new-page entry for a scratch collection. The http.request.open capability routes an HTTP request from supported Persephone surfaces into a board page.

The guide is listed in the About page and in MCP `guides` as `installed-boards/rest-client/index`. Press F1 on a REST Client page to open it.

## Layout

The Requests secondary view contains the request tree and collection actions. The main view has four panels below each other: the address (collection and name, method, URL and Send), Headers, Body, and Response. The gaps around Body are splitters: request-body-splitter resizes Headers and Body, and rest-detail-splitter the request above the response. A double-click on a splitter brings its first size back, and one on the header of a panel gives that side more or less room. The page remembers these sizes, the selected request and the closed collections.

While a request takes longer, Cancel is in the place of Send. Ctrl+F in the body, in the headers as JSON and in the response finds a text, and replaces it where the text can be edited.

Segmented controls are div[role=radiogroup] groups. Click a matching data-value segment, for example [data-name="body-type-select"] [data-value="raw"]. method-label, body-language, and response-language are fields with a list, not native selects: click the field, then the option by its data-name, such as method-post, body-language-json or response-language-plaintext. Icon buttons expose their tooltip text in aria-label. Conditional and repeated controls appear only when their view and row are present; repeated matches do not identify a row index. The request tree has only the rows that are in view in its page.

### Named controls

| Control | Purpose |
|---|---|
| method-label, url-input, rest-send, rest-cancel | Choose a method, edit the selected URL, send the request, and cancel it while it runs. Send awaits the real network request. |
| request-header-collection, request-header-name, request-copy-as, request-delete | Edit request metadata, copy as code, or delete the selected request. |
| headers-view, headers-copy, kv-row-key, kv-row-value, kv-row-delete | Change header presentation, copy headers, edit keys, locate values, or delete repeated rows. |
| request-body-splitter, body-type-select, body-language, binary-browse | Resize Headers/Body, choose none/raw/form-urlencoded/binary/form-data, choose a raw language, and choose the file of a binary body. |
| form-data-key, form-data-type-toggle, form-data-value, form-data-browse, form-data-delete | Edit multipart names, switch text/file rows, locate text values, browse for files, and delete rows. |
| rest-detail-splitter | Resize the request pane above the response pane. |
| response-tab-select, response-headers-view, response-copy-headers, response-language, response-open-in-tab, response-save | Switch response views, copy response headers, set a view-local language override, open a text response in a tab or a picture in the Image Viewer, or save the response to a file. |
| rest-client-tree, rest-tree-search, rest-tree-add, request-tree-collection, request-tree-item | View/manage the request tree, find a request by name, add a request, expand a collection, or select/open request actions. |
| request-tree-add, request-tree-duplicate, request-tree-delete, collection-tree-add, collection-tree-delete | Add a request through the context menu of the empty area, duplicate/delete a request, or add/delete requests in a collection through tree context menus. The Delete key is for the outlined row, where the arrow keys have gone, or else for the selected request; it asks first. |
| find-text, replace-text | After Ctrl+F in the body, the JSON headers or the response: what to find and, where the text can be edited, its replacement. |
| confirm-dialog-main, confirm-cancel-main, confirm-ok-main | Main-frame request deletion confirmation. |
| confirm-dialog-requests, confirm-cancel-requests, confirm-ok-requests | Requests-frame request or collection deletion confirmation. |

CodeMirror body content and OS file pickers are unnamed. For a picture, response-open-in-tab opens the image data URL directly in a blob-URL Image Viewer page titled Image. Only Save to file asks for a path.

## Requests and responses

A collection root is { type: "rest-client", requests: [...] }. All request fields are optional: id, name, collection, method, url, headers, body, bodyType, bodyLanguage, formData, binaryFilePath, and formDataEntries. A missing method is GET, a missing bodyType is raw when there is a body and none otherwise, a missing bodyLanguage is plaintext, and other missing fields are empty. headers, formData, and formDataEntries can be an array of rows or an object of names to values. A missing or repeated id is replaced, and the new id is written with the next save. Unknown fields are kept. A field of another type is reported on the page. An empty collection shows a new request, which is written with the first change. The Requests view draws what the main view gives it. Collections group requests in the tree. Body types are none, raw, form-urlencoded, binary, and form-data; raw languages are plaintext, json, javascript, html, xml.

The JSON header view shows the enabled headers; disabled ones stay as they are. A repeated name is a list. While the text is not valid JSON, only that request cannot be sent, and the text is kept until the page closes. Collection and name are saved as they are typed. A method outside the list is shown. What you are typing, the caret and the selection stay when a response arrives.

The response pane shows body or headers and supports local response-language overrides. HTTP error statuses are ordinary responses. Transport and body-read failures, and a cancelled request, resolve as status 0 responses; the panel shows the reason. Binary response cache entries are session-only. Persisted text response cache data is capped at 9 MiB. Request upload bodies are capped at 32 MiB; the bridge has no file-size query, so file data is allocated by readFile before the cap can be checked.

A response is shown as text when its type is a text type (text/*, +json, +xml, JSON, XML, JavaScript, YAML and the like), and as binary for images, audio, video, fonts, documents, archives and other binary types. With an unknown or missing type the bytes decide, and the declared charset is used to decode text. Every HTTP response can be saved with the received bytes under a suggested file name; after a page reload, a text response in another encoding than UTF-8 is saved as UTF-8.

## Copy and paste of commands

"Copy request as..." writes cURL for bash, cURL for cmd, fetch, or fetch for Node.js, with every body type. A request that a format cannot carry is not copied, and the message says why: a NUL character, a line break outside the body, a HEAD request with a body (cURL), a URL or header name that curl would read as an option or a file, or a header name, form field name or file path that cURL cannot express. cmd also refuses control characters and very long requests.

A paste into the URL field reads a cURL command (bash, cmd or PowerShell quoting) or a fetch call and replaces the method, URL, headers and body of the selected request. Text that is not a command is pasted as text. Options that were not applied (a proxy or certificate option, for example) are named in a warning. Nothing in a pasted command is run.

A local file that a command names as its body or as a form field is shown in the body and is read only on Send; other files (for headers or cookies, for example) are named in the warning. In the fetch formats a file body is written as selectedFile("path") for a browser, which cannot read a local path, and as await openAsBlob("path") for Node.js.

## Agent model

Select a board page where pages[i].editor.id begins with board-editor:, then use the board model at pages[i].editor.app. The model's id property is the "rest-client" kind marker; the page editor id remains board-editor:<root>.

The model returns fresh copied request, header, form, and response snapshots. Requests and selected request fields include the complete collection data, including credentials. send() sends the selected request's real headers and body to the real service and awaits completion. Request-targeted methods validate ids and report unknown requests. Header keys and enabled flags can be changed, but there are no setters for header values, bodies, or form values, so secrets are not copied into method arguments or MCP history. duplicateRequest(id) duplicates a request and copyAs(format) returns cURL bash, cURL cmd, fetch, or Node fetch source without changing clipboard state. copyAs(format) throws, with the reason, when the format cannot carry the request.

Response state and view-owned actions are read through the model or operated through the visible controls. Element discovery is available through the page editor's AiVision surface; repeated selectors may match several rows and do not carry an index.

## Errors and limits

Malformed collection JSON is reported in the board. Open in New Editor is not available for board request rows because the bridge cannot create another page of the same board. The board-local request tree does not accept native Persephone link or trait drops. Use the available request tree and supported capability routes for these operations.
