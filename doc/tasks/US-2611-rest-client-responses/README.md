# US-2611: Responses are text or binary by what they are

Epic: [EPIC-281](../../epics/EPIC-281.md) (its "US-2611: responses" design is binding). Findings: BRD-B12 and the `rest-client`
small items about multipart names and the response cache limit
([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)).

**Implement after [US-2610](../US-2610-rest-client-views-update/README.md)** (the response pane is built once there).

## Goal

A response is shown as text only when it is text, and every response can be saved to a file with the bytes that were received.

## Background

Paths are under `assets/boards/rest-client/`.

- `src/response-utils.js`, `isBinaryContentType`: `includes("xml")` matches `application/vnd.openxmlformats-…`, and every unknown
  or missing type counts as text. `src/request-execution.js` then reads such a body with `response.text()`, which is UTF-8 only:
  the bytes are lost and a declared charset is ignored.
- `persephone.fetch` returns a real `Response` over a stream (`src/board-shim/fetch-api.ts` in the app), so `arrayBuffer()` works
  for every body, and a response without a body gives an empty buffer. `response.url` is empty there; the request URL is the one
  to use for a file name.
- **Save** exists only in the binary summary of `src/views/response-viewer.js`, as `response.<ext>`; `contentTypeExtension` gives
  `response.javascript` for JavaScript and `bin` for Office types.
- `persephone.saveFileDialog({ defaultPath })` accepts a bare name (main puts it into the last used folder), and
  `persephone.writeFile(path, bytes, { encoding: "binary" })` writes a `Uint8Array`. Both are used today.
- `src/response-cache.js`: text entries go to page state (9 MB limit); binary entries live for the session. `#trim` removes the
  oldest entries until the whole fits, so one entry over the limit removes all others first.
- `src/request-execution.js`, `buildBody`: multipart field and file names are put between quotes unescaped.
- The agent model spreads the response object (`mapResponse` in `src/ai-vision-model.js`), so a new field there reaches agents.

## Design

### The rule (owner: `src/response-body.js`)

`mediaType` = the part of `Content-Type` before `;`, trimmed, lower case. In this order:

1. **Text:** `text/*`; the suffixes `+json` and `+xml`; `application/` + `json`, `xml`, `javascript`, `x-javascript`,
   `ecmascript`, `yaml`, `x-yaml`, `toml`, `sql`, `graphql`, `x-ndjson`, `ndjson`, `jsonl`, `x-www-form-urlencoded`.
2. **Binary:** `image/*`, `audio/*`, `video/*`, `font/*` (an `image/…+xml` was already text by rule 1); the prefixes
   `application/vnd.openxmlformats-officedocument.` and `application/vnd.oasis.opendocument.`; `application/` + `octet-stream`,
   `pdf`, `zip`, `x-zip-compressed`, `gzip`, `x-gzip`, `x-tar`, `x-7z-compressed`, `x-rar-compressed`, `vnd.rar`, `x-bzip2`,
   `wasm`, `msword`, `vnd.ms-excel`, `vnd.ms-powerpoint`, `protobuf`, `x-protobuf`, `vnd.google.protobuf`.
3. **Unknown or missing type, by the bytes:** a UTF-16 or UTF-8 BOM means text; else a NUL byte means binary (not for a declared
   `utf-16…` charset); else `TextDecoder(charset or "utf-8", { fatal: true })` succeeding means text, throwing means binary. An
   empty body is text.

**Charset:** a BOM wins, then the `charset` parameter, then UTF-8; a label that `TextDecoder` does not know falls back to UTF-8.
A known text type is decoded without `fatal`.

**Bytes:** when `TextEncoder` of the decoded text does not give the received bytes (another charset, a BOM, invalid bytes), the
response also keeps `bytes` for Save. Binary responses keep base64 in `body`, as today (the agent model and the image viewer use
it).

### Fields of a stored response

| Field | Meaning | Page-state cache | Agent snapshot |
|-------|---------|------------------|----------------|
| `body`, `isBinary`, `contentType`, `status`, `statusText`, `headers` | as today | yes (text only) | yes |
| `byteLength` | received size | yes | as formatted `size` |
| `fileName` | suggested name | yes | no |
| `bytes` | received bytes when the text does not reproduce them | **no** | no |
| `reencoded` | set on a cached copy that lost `bytes` | yes | no |

## Implementation plan

### 1. Reading a body

- [x] New `src/response-body.js` with the rule above, `base64ToBytes` (moved from `request-execution.js`) and
  `bufferToBase64` (moved, taking a `Uint8Array`):
  ```js
  const encoder = new TextEncoder();

  function bomCharset(bytes) {
      if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
      if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
      if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
      return undefined;
  }
  const declaredCharset = contentType => /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1].toLowerCase();

  function decode(bytes, charset, fatal) {
      let decoder;
      try { decoder = new TextDecoder(charset || "utf-8", { fatal }); }
      catch { decoder = new TextDecoder("utf-8", { fatal }); }
      return decoder.decode(bytes);
  }
  function sniffText(bytes, charset) {
      if (!charset?.startsWith("utf-16") && bytes.includes(0)) return undefined;
      try { return decode(bytes, charset, true); } catch { return undefined; }
  }
  const sameBytes = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

  export function readResponseBody(buffer, contentType = "") {
      const bytes = new Uint8Array(buffer);
      const byteLength = bytes.byteLength;
      const bom = bomCharset(bytes);
      const charset = bom ?? declaredCharset(contentType);
      const kind = kindOfType(mediaType(contentType));        // "text" | "binary" | undefined
      const text = kind === "text" ? decode(bytes, charset, false)
          : kind === "binary" ? undefined : sniffText(bytes, charset);
      if (text === undefined) return { isBinary: true, body: bufferToBase64(bytes), byteLength };
      const exact = sameBytes(encoder.encode(text), bytes);
      return { isBinary: false, body: text, byteLength, ...(exact ? {} : { bytes }) };
  }

  /** What Save writes. */
  export const responseBytes = response => response.isBinary
      ? base64ToBytes(response.body) : response.bytes ?? encoder.encode(response.body);
  ```
- [x] `src/response-utils.js`: delete `isBinaryContentType` and `contentTypeExtension`. `inferResponseLanguage`,
  `formatResponseBody`, `formatByteSize`, `byteLength` stay.
- [x] `src/request-execution.js`:
  ```js
  // before
  const isBinary = isBinaryContentType(contentType);
  const bodyText = isBinary ? bufferToBase64(await response.arrayBuffer()) : await response.text();
  // after
  const content = readResponseBody(await response.arrayBuffer(), contentType);
  const fileName = suggestFileName({ url: request.url, disposition: response.headers.get("content-disposition"), contentType });
  // response: { status, statusText, headers, contentType, fileName, ...content }
  ```

### 2. File name

- [x] New `src/response-file.js`, `suggestFileName({ url, disposition, contentType })`:
  1. Name: `filename*=UTF-8''…` of `Content-Disposition` (percent-decoded), else `filename="…"` or `filename=…`, else the last
     non-empty path segment of the URL (decoded), else `response`. A decode that throws keeps the raw text.
  2. Safe: the part after the last `/` or `\`; `<>:"|?*` and control characters become `_`; leading and trailing dots and spaces
     are removed; a Windows device name (`CON`, `NUL`, `COM1`…, also with an extension) gets a leading `_`; at most 150
     characters, the extension kept; an empty result is `response`.
  3. Extension: a name that has one keeps it, except a server script of a URL (`php`, `asp`, `aspx`, `ashx`, `jsp`, `cgi`, `do`),
     which is removed. A name without one gets the extension of the type: a table (json, html, xml, js, css, yaml, txt, csv,
     svg, png, jpg, gif, webp, pdf, zip, gz, tar, 7z, doc, xls, ppt, docx, xlsx, pptx, odt, ods, odp, woff, woff2, ttf, wasm, mp3,
     mp4), then `+json` → json, `+xml` → xml, another text type → txt, else `bin`.

### 3. Save in the pane

- [x] `src/views/response-viewer.js`: one text button **Save to File** (`response.binary.save`, `data-name="response-save"`) in
  the controls row, shown for every response with `status !== 0`, on both tabs. Remove the button of the binary summary.
  ```js
  save.addEventListener("click", async () => {
      const response = model.response;                    // the response that was on screen at the click
      if (!response) return;
      try {
          const path = await persephone.saveFileDialog({
              defaultPath: response.fileName || suggestFileName({ contentType: response.contentType }),
          });
          if (!path) return;
          await persephone.writeFile(path, responseBytes(response), { encoding: "binary" });
          if (response.reencoded) persephone.notify(t("response.save.reencoded"), "warning");
          else persephone.notify(t("response.binary.saved"), "success");
      } catch (error) { persephone.notify(error?.message || t("errors.saveResponse"), "error"); }
  });
  ```
  The shown size is `response.byteLength`, with the old computation as the fallback for an entry cached before this change.
- [x] `src/ai-vision-model.js`: add the element `["response-save", "Save the displayed response to a file; opens a Save
  dialog.", "main"]`; `mapResponse` leaves `bytes`, `byteLength`, `fileName` and `reencoded` out of the snapshot and formats
  `size` from `byteLength`:
  ```js
  const { bytes, byteLength, fileName, reencoded, ...snapshot } = response;
  ```

### 4. Cache

- [x] `src/response-cache.js`:
  ```js
  /** What page state keeps: no received bytes. */
  const persistable = ({ response: { bytes, ...response }, ...entry }) =>
      ({ ...entry, response: bytes ? { ...response, reencoded: true } : response });

  set(id, entry) {
      this.#memory.delete(id); this.#memory.set(id, entry);
      this.#persisted.delete(id);
      // A binary response, or one that can never fit, is kept for the session and pushes nothing out.
      if (!entry.response?.isBinary) {
          const stored = persistable(entry);
          if (byteLength(JSON.stringify({ [id]: stored })) <= MAX_CACHE_BYTES) {
              this.#persisted.set(id, stored);
              this.#trim();
          }
      }
      this.schedule();
  }
  ```
  `load()` also skips an entry that is over the limit on its own.

### 5. Multipart names

- [x] `src/request-execution.js`:
  ```js
  /** As browsers write a name between the quotes of Content-Disposition. */
  const quotedName = value => value.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  ```
  used for `name="…"` (text and file parts) and `filename="…"`. Values are not changed.

### 6. Texts and guide

- [x] `lang/en.json`: add `response.save.reencoded` = "Saved as UTF-8 text. The received bytes are not kept after the page is
  reloaded; send the request again to save them." `response.binary.save`, `response.binary.saved` and `errors.saveResponse` are
  reused. Other packs: at epic end.
- [x] `guides/index.md`: `response-save` in the "Named controls" table; remove "Binary Save to File" from the unnamed controls;
  describe the text or binary rule in two sentences, that every response can be saved with the received bytes under a suggested
  name, and that after a page reload a text response in another encoding is saved as UTF-8.
- [x] `npm run lint`, `npm run typecheck`, live smoke test.

### 7. Tests

New `integration-test/tests/boards/rest-client/responses.test.mjs`, with `loopback()` from `helpers.mjs` (added by US-2610) and
`holdDownloadDialogs` from `tests/helpers/save-dialog.mjs`. It stands in for `electron.dialog.showSaveDialog`, which the board's
`saveFileDialog` calls, so no native dialog opens; answer every held call and `restore()` in `finally`. Saved files go to a
per-test folder under `ctx.fixture`. Bodies are a few synthetic bytes with a NUL and bytes above 0x7F.

| Test | Steps | On the unfixed code |
|------|-------|---------------------|
| binary responses are saved byte for byte | An `.xlsx` type and a response without `Content-Type`; Send; click `response-save`; check `options.defaultPath` (URL segment, `.xlsx` / `.bin`); answer; compare the file with the sent bytes | Fails: both are text, there is no Save |
| text is text, and Save keeps its bytes | `application/problem+json`; an unknown type with plain text; `text/plain; charset=iso-8859-1` with `é`; check `isBinary` false and the body; save the last one | The first two are already text; fails on `é` and on the missing Save |
| multipart names are escaped | A multipart request with `"` in a field name; read what the server got | Fails: the quote ends the name |
| a huge response keeps the others | Send A (small), then B (text of 9.5 MB); read `response-cache` from page state: A is there | Fails: the cache is emptied |

Run each with `npm run test:ui -- --area boards/rest-client --test "<name part>"`.

## Concerns (decided)

- **Restored responses.** The epic says Save writes the received bytes. After a page reload that holds for every response except
  a text one whose bytes differ from its UTF-8 text (another charset, a BOM): its bytes are not stored, so Save writes UTF-8 and
  says so. Storing base64 in page state would double such entries. Binary responses are not restored, as today.
- **Known types win over bytes.** Text sent as `application/octet-stream` is shown as binary; it can be saved.
- **SVG** stays text (suffix `+xml`), as today: no image preview.
- **`Set-Cookie`.** `fetch-api.ts` builds the board's `Response` with the Fetch "response" header guard, which by the standard drops
  `Set-Cookie`, so the review's note about merged repeated `Set-Cookie` headers cannot occur in the board; it does not see the
  header at all. Not checked in a running app. Showing it would need a bridge change and is not part of this task. Other repeated
  response headers arrive joined by the platform; `headersObject` (US-2610) makes a list of any repeated row.
- **Redirects.** The suggested name comes from the requested URL, not the final one, which `persephone.fetch` does not give.
- **Large bodies** are held as text plus, in the rare differing case, bytes. No new limit.
- **No `window.persephone` change.**

## Acceptance criteria

- Office documents, archives, fonts and untyped binary data are binary; `+json`, `+xml`, the listed types and untyped UTF-8 are
  text; the declared charset is used.
- Every HTTP response can be saved, byte for byte as received (restored non-UTF-8 text: UTF-8, with a message), with a safe
  suggested name.
- Multipart names with a quote or line break reach the server as browsers send them.
- A response over the cache limit leaves the other saved responses.
- The agent snapshot has no new fields; `response-save` is listed and in the guide.
- `npm run lint`, `npm run typecheck` and the new tests pass.

## Files changed

| File | Change |
|------|--------|
| `assets/boards/rest-client/src/response-body.js` | new: text or binary, decoding, bytes to save |
| `…/src/response-file.js` | new: suggested name |
| `…/src/response-utils.js` | two functions removed |
| `…/src/request-execution.js` | `arrayBuffer()`, new fields, name escaping |
| `…/src/response-cache.js` | no bytes in page state, oversize entry |
| `…/src/views/response-viewer.js` | Save for every response |
| `…/src/ai-vision-model.js` | element, snapshot fields |
| `…/lang/en.json`, `guides/index.md` | one key; guide text |
| `integration-test/tests/boards/rest-client/responses.test.mjs` | new |

## Files that need no change

`rest-client-model.js`, `main.js`, the request views and components, `collection-document.js`, `lib/codemirror.js`,
`board-manifest.json`, `integration-test/tests/helpers/save-dialog.mjs`, everything under `src/` of the app.

## Test results

`npm run test:ui -- --area boards/rest-client --test "responses:"`

On the unfixed code (with US-2610), 4 of 4 failed:

| Test | Reason |
|------|--------|
| binary responses are saved byte for byte | the `.xlsx` response is not binary |
| text is text, and Save keeps its bytes | `é` of the ISO-8859-1 body is lost |
| multipart names are escaped | the quote and the line break end the name |
| a huge response keeps the others | only the last response stays saved |

On the fixed code: 4 passed, 0 skipped. After this task, run again by name: `views:` 7, `document:` 8, `rest-client.test.mjs` 8,
`http-commands` and `copy-as` 9, all passed, 0 skipped (`--with git`). `npm run typecheck` and `npm run lint` exit 0. Live smoke:
the response pane has the new **Save to File** button in its controls row; nothing else moved.

Not tried: the message after a reload for a re-encoded text, and Save for a response that was restored from page state.

