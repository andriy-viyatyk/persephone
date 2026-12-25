# US-2636: One form of the `mneme://` address

Epic: [EPIC-285](../../epics/EPIC-285.md) (design section "US-2636" is binding). Finding: NAT-B24 and four small items of
[12-native-crates.md](../../reviews/code-review-2026-12-24/12-native-crates.md).

## Goal

Every Mneme document can be linked, whatever its name is, and old links keep working.

## Background

Two forms exist today and are mixed: `{root}/{path}` (**address**, what the Mneme tools and `MnemeProvider`'s stored
config take) and `mneme://` + the raw address. The second is parsed with `splitUrlFragment`, which cuts at the first `#`
(`C# notes.md` opens `C`), and the search results put it raw into Markdown (a space or unbalanced `)` breaks the link).

After this task there are three texts:

| Form | Example for `root/C# notes.md` | Used by |
|---|---|---|
| address | `root/C# notes.md` | Mneme tools, `MnemeProvider` config, tree `category` / provider paths, permission sets |
| link | `mneme://root/C%23%20notes.md` | everything else in the app: hrefs, `filePath`, `sourceUrl`, recent, collections, Markdown |
| resource URI (server's own, **not** a link) | `mneme://root/C# notes.md` | only at the MCP boundary: read, subscribe, notify, `uri` fields of tool results |

Server facts (checked, no Rust change): `read_resource` does `uri.strip_prefix("mneme://")` with no decoding
(`mneme/src/mcp/server.rs`); the watcher emits `format!("mneme://{name}/{rel}")` (`watcher/mod.rs`); `subscriptions.rs`
matches by string (`covers`) and notifies with the subscribed string; `tree` / `search` / `timeline` return the raw form.
The MCP SDK sends and receives `uri` as a plain string. So the client must send the raw resource URI, as today.

There are no `[[wiki]]` links in the Markdown renderer, and no per-file setting keyed by the path of a document (drafts
and view state are keyed by the editor id).

## Producers and consumers

"Stored" = written to disk. "Unchanged" means the code needs no edit.

| File: function | Today | After | Stored |
|---|---|---|---|
| `content/providers/MnemeProvider.ts`: `sourceUrl` (becomes `pipe.logicalPath`, `filePath`) | raw link | **link** | yes (window state, recent) |
| same: `uri` (read, watch) | raw | resource URI | no |
| same: `toDescriptor().config.path` | address | address | yes |
| `content/tree-providers/MnemeTreeProvider.ts`: `list` (`href`), `addItem`, `resolveLink`, `getNavigationUrlByHref`, `sourceUrl` | raw link | link | tree state / `selectedHref` in window state |
| same: `list`, `stat`, `mkdir`, `rename`, `deleteItem`, `importFiles`, `requireLocalPath` arguments | address or raw link | address or link, told apart by the prefix | no |
| `content/tree-providers/mnemeLinkTraits.ts`: `readMnemeBytes`, drag `items[].href`, `sourceId` | raw link | link (bytes through `MnemeProvider`) | drag data |
| tree item menus (Copy Path), drag to a Link editor | raw link (`item.href`) | link, unchanged code | yes (collection) |
| `editors/link-editor/*` open, import, identity; link collections | href as stored | unchanged; old raw hrefs go through the parser | yes |
| `content/builtin-schemes.ts`: `parseMneme`, `resolveMneme` (also used by `pipeFromLink` / `pipeForStoredSource`) | cuts at `#`, no decoding | decodes, fallback, `data.url` = canonical link | no |
| `api/pages/open-request.ts`, `content/open-handler.ts` (`logicalPath`) | raw link | link, unchanged; `sourceLink.href` keeps what was asked | yes |
| `api/recent.ts` | raw link | link, unchanged | yes |
| `editors/content-host/TextFileModel.ts`: `applyRestoreData`; `editors/image/ImageEditor.ts`: `ensurePipe` | stored raw `filePath` | rebuilt from the pipe | yes |
| `core/utils/file-path.ts`: `fpBasename`, `fpExtname` (titles, language, editor choice) | raw name | decoded name for a link | no |
| `editors/base/editorRegistry.ts`: `rank` (matchers see whole paths) | raw link | address | no |
| `fpDirname` / `fpJoin` on a link (rename of the page tab, git detection) | do not work for `mneme://` | unchanged, out of scope | no |
| `core/utils/path-utils.ts`: `resolveMnemeLink` | decodes all, then splits `#` | splits, then decodes once; returns a link | no |
| `editors/markdown/rehypeMarkdownOverrides.ts`: `rewriteLink` | decodes `mneme:` links | keeps them (the parser decodes) | no |
| `editors/markdown/MarkdownBlockView.ts`: open / copy link, `startWikiRootLookup` | href | link, unchanged | no |
| `editors/mneme-root/MnemeRootEditorModel.ts`: `runSearch` (`results[].uri`) | resource URI | **link** | no |
| `editors/mneme-root/results-to-markdown.ts` | raw link in Markdown | encoded link | no |
| `editors/mneme-root/MnemeTreeSecondaryView.ts`: `handleItemClick` | `item.href` | unchanged | `selectedHref` |
| `editors/board/model/BoardSourceInbox.ts`: `mnemeDocumentPath` (`enqueue`, `openedMnemeDocument`) | raw link to address | link to address (same function name) | no |
| `editors/board/model/BoardContentResources.ts`: Mneme permission | `config.path` (address) | unchanged | no |
| `editors/board/model/BoardContentFile.ts`, `BoardEditorModel.getOpened` | `sourceLink.url` / `filePath` | link, unchanged | yes |
| `components/icons/favicon-cache.ts`, `api/core-bootstrap.ts` `isLocalFileHref` | prefix test | unchanged | no |
| `api/mneme/mneme-connection.ts`, `McpConnectionManager` | string keys | resource URI, unchanged | no |
| Compare, tab tooltip, `page.filePath` (scripts, agents) | `filePath` | link, unchanged | no |
| `mneme-folder://` (`content/mneme-folder-link.ts`) | base64 payload | unrelated, unchanged | yes |
| Mneme MCP server and its instructions | address + resource URI | unchanged | no |

## Implementation plan

Check line endings of each file before a scripted edit.

### [x] 1. The codec: move `src/renderer/content/mneme-link.ts` to `src/shared/mneme-link.ts`

`core/utils/file-path.ts` and `path-utils.ts` need the decoder and core may not import `content/`. The module is pure
(**no imports**, so no cycle), so its owner is `src/shared/`. Delete the old file, no re-export. Keep a header comment
with the three forms.

```ts
export const MNEME_PREFIX = "mneme://";

// Only what would break a link or Markdown; letters of every language stay readable.
// eslint-disable-next-line no-control-regex
const ENCODED = /[\x00-\x20\x7f%#?()[\]<>"\\`]/g;
// One complete UTF-8 sequence; a `%` that starts none stays a `%`.
const SEQUENCE = /%[0-7][0-9a-f]|%[cd][0-9a-f]%[89ab][0-9a-f]|%e[0-9a-f](?:%[89ab][0-9a-f]){2}|%f[0-4](?:%[89ab][0-9a-f]){3}/gi;

export function isMnemeLink(text: string | undefined): boolean {
    return !!text && /^mneme:\/\//i.test(text);
}

/** Address `{root}/{path}` to link. The only encoder. */
export function toMnemeHref(address: string): string {
    return MNEME_PREFIX + address.replace(ENCODED,
        (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}

/** The only decoder. */
export function decodeMnemeText(text: string): string {
    return text.replace(SEQUENCE, (sequence) => {
        try { return decodeURIComponent(sequence); } catch { return sequence; }
    });
}

/** Link to address and fragment. The argument is a link, never an address. */
export function toMnemeAddress(link: string): { address: string; fragment?: string } {
    const body = link.slice(MNEME_PREFIX.length);
    const hash = body.indexOf("#");
    if (hash < 0) return { address: decodeMnemeText(body) };
    return {
        address: decodeMnemeText(body.slice(0, hash)),
        fragment: decodeMnemeText(body.slice(hash + 1)) || undefined,
    };
}

export function mnemeDocumentPath(link: string | undefined): string | undefined {
    return isMnemeLink(link) ? toMnemeAddress(link!).address : undefined;
}

/** The server's resource URI (raw, not a link) and back. */
export function mnemeResourceUri(address: string): string { return MNEME_PREFIX + address; }
export function mnemeResourceAddress(uri: string): string { return uri.slice(MNEME_PREFIX.length); }
```

`BoardSourceInbox.ts`: change only the import to `../../../../shared/mneme-link`.

`npm run lint` checks document links, so in the same step point the two links to the old file at the new one:
`doc/architecture/key-files/content-files.md` (the `mneme://` row) and `doc/architecture/trait-system.md` (near line 451).

### [x] 2. Parser and the one fallback: `content/builtin-schemes.ts`

Import `mnemeConnection`, `mnemeClient` and the codec. Drop nothing else (`splitUrlFragment` may then be unused here:
remove it from the import).

```ts
/**
 * Old links hold the raw name. The one place that falls back to it: only when the raw text differs from the decoded
 * address, the decoded document does not exist and the raw one does. A failed `stat` never means "missing".
 */
async function mnemeTarget(link: string): Promise<{ address: string; fragment?: string }> {
    const target = toMnemeAddress(link);
    const raw = link.slice(MNEME_PREFIX.length);
    const client = mnemeConnection.getClient();
    if (raw === target.address || !client) return target;
    const isDocument = async (address: string) => {
        const stat = await mnemeClient.stat(client, address);
        return stat.exists && !stat.isDir;
    };
    try {
        if (!(await isDocument(target.address)) && await isDocument(raw)) return { address: raw };
    } catch {
        // Mneme cannot answer: keep the decoded form.
    }
    return target;
}

async function parseMneme(data: ILinkData, context: SchemeHookContext): Promise<void> {
    const { address, fragment } = await mnemeTarget(data.href!);
    data.url = toMnemeHref(address);
    if (fragment) data.fragment ??= fragment;
    await context.handoff();
}
```

In `resolveMneme`: `const path = toMnemeAddress(data.url!).address;` (before: `data.url!.slice("mneme://".length)`).

Cost: a link without `%` and `#` costs nothing. Otherwise one `stat` when the decoded document exists, two when not.
`isDir` is excluded so that the folder `C` does not win over the document `C# notes.md`.

### [x] 3. Provider and tree

`content/providers/MnemeProvider.ts`: `this.sourceUrl = toMnemeHref(path);` and
`private get uri() { return mnemeResourceUri(this.path); }`. `displayName`, `toDescriptor`, `stat` unchanged. Fix the
class comment.

`content/tree-providers/MnemeTreeProvider.ts`: add at module level

```ts
/** A provider path (address) or an item href (link); only a link starts with `mneme://`. */
const addressOf = (pathOrHref: string) => mnemeDocumentPath(pathOrHref) ?? pathOrHref;
const hrefOf = (pathOrHref: string) => toMnemeHref(addressOf(pathOrHref));
```

- Every `toMnemeAddress(x)` call (`list`, `stat`, `addItem`, `mkdir`, `rename` twice, `deleteItem`, `importFiles`,
  `requireLocalPath`) becomes `addressOf(x)`.
- `resolveLink`, `getNavigationUrlByHref`, `addItem`'s returned `href`: `hrefOf(x)`.
- `list`: `const href = toMnemeHref(mnemeResourceAddress(e.uri));`; `title` stays `e.name`, `category` stays the address,
  so `category + "/" + title` still builds an address.
- `addItem`: the fallback name is `addressOf(item.href).split("/").pop()`.
- `sourceUrl = toMnemeHref(rootName)`.
- `list` comment, before: `// A tool error comes back as text, which parses to null.` After:
  `// A tool error rejects the call; null is an answer that is not JSON.`

`content/tree-providers/mnemeLinkTraits.ts`: delete `readMnemeBytes` and the `mnemeConnection` / `toMnemeHref` imports:

```ts
getBytes: () => new MnemeProvider(mnemeDocumentPath(i.href)!).readBinary(),
```

(A disconnected Mneme then reports `SourceWaitingError("Mneme is not connected")`, the same text as before.)

### [x] 4. Names of a link: `core/utils/file-path.ts`, `editors/base/editorRegistry.ts`

In `fpBasename` and `fpExtname`, after the archive branch:

```ts
const address = mnemeDocumentPath(filePath);
if (address !== undefined) return path.posix.basename(address, ext);   // fpExtname: path.posix.extname(address)
```

This covers titles (`content-host-slot`, `TextHostEditorModel`, `TextFileIOModel`, `ImageEditor`, `source-watch`,
`editor-catalog`, `editor-switch-options`, messages): no edit there.

In `editorRegistry.ts`, at the start of `rank`, replace `input.fileName` by `mnemeDocumentPath(input.fileName) ??
input.fileName` for every use in that method (so a filename pattern never sees `%20`).

### [x] 5. Restored pages

`TextFileModel.applyRestoreData`, inside the `state.update`, after `s.filePath = data.filePath || s.filePath;`:

```ts
// A window state written before has the raw link; the pipe's link is the one that other opens are compared with.
if (restoredPipe?.provider.type === "mneme") s.filePath = restoredPipe.logicalPath;
```

`ImageEditor.ensurePipe`, after `pipeForStoredSource`: the same for `this.pipe.provider.type === "mneme"` through
`this.state.update`.

The stored pipe descriptor holds the address, so restore, save and watch of an old session need nothing more
(`pipeForStoredSource` keeps the descriptor for any virtual path).

### [x] 6. Markdown

`core/utils/path-utils.ts`, `resolveMnemeLink`:

```ts
const hashIndex = link.indexOf("#");
const pathPart = decodeMnemeText(hashIndex >= 0 ? link.slice(0, hashIndex) : link);
const fragment = hashIndex >= 0 ? link.slice(hashIndex) : "";      // decoded by the parser
const segs = toMnemeAddress(currentMnemeUrl).address.split("/").filter(Boolean);
// ... root, docDirSegs, baseSegs and the loop unchanged ...
return toMnemeHref([root, ...baseSegs].join("/")) + fragment;
```

`rehypeMarkdownOverrides.ts`: `const PATH_SCHEMES = new Set(["persephone-guide"]);`. The Markdown parser percent-encodes
addresses but keeps valid `%XX` and turns a lone `%` into `%25`, so one decode in the parser is exact.

Behaviour: `[x](My%20Note.md)` and `[x](<My Note.md>)` open `My Note.md`; `../b.md#h` opens `b.md` at `h`;
`[x](C%23%20notes.md#second)` opens `C# notes.md` at `second`; `#heading` alone is unchanged.
`[x](a%20b.md)` means `a b.md`, and `a%20b.md` when only that exists.

### [x] 7. Search results

`MnemeRootEditorModel.runSearch`: results become links, and only the latest run applies.

```ts
private readonly searchRequest = new LatestRequest();   // core/utils/latest-request

// after building `args`:
this.state.update((s) => { s.searching = true; s.searchError = undefined; });
const show = (results: WikiSearchHit[], searchNote: string | undefined, searchError?: string) => {
    this.state.update((s) => {
        s.results = results; s.searchNote = searchNote; s.searchError = searchError;
        s.hasSearched = true; s.searching = false;
    });
};
await this.searchRequest.run(async () => {
    await this.refreshRootState();
    // The root can have been removed meanwhile.
    if (this.state.get().rootName !== rootName || this.state.get().rootState !== "ready") return null;
    const client = mnemeConnection.getClient();
    if (!client) return { error: "Mneme is not connected." };
    return { data: await mnemeClient.search(client, args) };
}, (answer) => {
    if (!answer) { this.state.update((s) => { s.searching = false; }); return; }
    if ("error" in answer) { show([], undefined, answer.error); return; }
    const results = (answer.data?.results ?? []).map((hit) =>
        ({ ...hit, uri: toMnemeHref(mnemeResourceAddress(hit.uri)) }));
    show(results, answer.data?.note);
}, () => show([], undefined, "Search failed."));
```

`showNotRegistered` and `dispose` call `this.searchRequest.cancel()`; `showNotRegistered`'s state reset also sets
`s.searching = false`.

`results-to-markdown.ts`:

```ts
// escapeMarkdown also escapes "&" (an entity would be decoded)
return text.replace(/([\\`*_[\]<>&])/g, "\\$1");
// hitToMarkdown
const path = toMnemeAddress(hit.uri).address;
const href = hit.uri.replace(/&/g, "&amp;");          // Markdown escape, not a second encoding
const label = escapeMarkdown((hit.title || path).replace(/\s*[\r\n]+\s*/g, " "));
// meta line
meta.push(path.includes("`") ? escapeMarkdown(path) : `\`${path}\``);
```

Copying the rendered results gives titles and readable addresses; there is no other "copy results".

### [x] 8. Small item: `api/mneme/mneme-client.ts`

`walkRootIndexes`: `active: fpNormalizeForCompare(dbPath) === fpNormalizeForCompare(activePath)`; delete
`normalizePath` (it ignored case on Linux).

### [x] 9. Texts

- `api/types/mneme-root-editor.d.ts`, `IMnemeSearchHit.uri`: "Encoded `mneme://` link; open it with
  `app.pages.openUrl`. The Mneme tools take the unencoded `{root}/{path}`."
- `assets/guides/mneme.md` ("Opening documents"): the link is percent-encoded for space, `%`, `#`, `?`, brackets,
  `<`, `>`, `"`, `\`, backtick; the tools take `{root}/{path}` as written; links with the raw name still open.
- `assets/guides/scripting/api/app.md` (`openRawLink`): the same in one sentence.
- `assets/guides/agents/boards/files-and-app-access.md`, "Mneme documents": replace "spelled exactly as delivered" by
  "the same document (its path compared exactly, however the link is encoded)".
- `whats-new.md` line by `/userdoc`. No i18n change. No `BOARD_BRIDGE_VERSION` bump: no `window.persephone` member
  changes, only the text of a link for a name with those characters.

## Tests

New `integration-test/tests/tools/mneme/addresses.test.mjs`, built with `withRoot`, `openRootPage`, `findTreeRowRef`,
`mustCall` from `helpers.mjs`; all `requires: ["mneme"]`. Every document has its own content and H1. Write first and
run on the unfixed code: `npm run test:ui -- --area tools/mneme --test "<name part>" --with mneme`.

| Test (user actions) | Why it fails unfixed |
|---|---|
| "Mneme tree opens every name": click `C# notes.md`, `My Note (draft).md`, `100% done.md`, `a%20b.md` (beside `a b.md`), `Мій запис.md`; check title, content and `filePath` (the link that Copy Path and drag give) | `C# notes.md` opens `C`; `filePath` is not encoded |
| "Mneme search result opens": search a word in `My Note (draft).md` and `C# notes.md`, click the result title | the result is plain text, not a link |
| "Old Mneme links still open": open a `.link.json` collection and click `mneme://r/C# notes.md` (raw), `mneme://r/x%20y.md` (only the literal file exists), `mneme://r/My Note.md`, `mneme://r/My%20Note.md` | raw `#` link opens `C`; the encoded link opens nothing |
| "Links inside a Mneme document": in `index.md` click `[draft](<My Note (draft).md>)`, `[sharp](C%23%20notes.md#second)` and a `%`-name | `%23` is decoded before the split and cuts the name |
| "Mneme document with a special name is saved and refreshed": open `C# notes.md` from the tree, add a line, `Control+S`, read the disk; then agent `edit` with the address, wait for the page | the document cannot be opened |
| "Mneme page with a special name survives a restart" (`requires` also `"launch"`): open `C# notes.md`, `ctx.restartApp()`, check title and content, open the same raw link with `pages.openUrl`: still one page | the document cannot be opened |

After a restart reconnect with `connectAgent()` if the agent is needed. Not covered: Copy Path through the clipboard
(the user's clipboard is not used; `filePath` covers the form), a native drag, a window state written by an older
version (step 5; the old-link test covers the parser), the search race and the Linux case rule.

Existing tests to run once, unchanged: `--test "Mneme Root browses"`, `--test "Files dropped on a Mneme folder"`.
Then `npm run typecheck`, `npm run lint`, `npm run guides:check`, and one live smoke test in the dev app with a
throwaway root.

## Implementation notes

- **Search hits name the address, not a resource URI** (table row 56 and step 7 were wrong): `search` returns
  `uri: h.address` (`mneme/src/mcp/mod.rs`), only `tree` and `timeline` return `mneme://`. `runSearch` uses
  `toMnemeHref(hit.uri)`. The example in the server's `search` tool description shows `mneme://`, which does not match
  its answer (not changed here: Rust sources belong to another task).
- **`app.pages.openUrl` refuses a raw link that holds a space** (`open-url-validation.ts`, unchanged, as before this
  task). The restart test opens the raw link with `app.openRawLink`. So the "Agents passing a tool's `uri`" concern
  holds for `openUrl` only when the name has no whitespace.
- A raw `C# notes.md` link opens `C` when a document `C` exists (the design: the raw name is the fallback), so the
  old-link and restart tests seed no `C`.
- No live smoke test in the dev app: agents use only the isolated Mneme of the test app. The UI tests use the feature
  as a user does.

### Test results

`integration-test/tests/tools/mneme/addresses.test.mjs`, one test at a time with `--with mneme`, 0 skipped.

| Test | Unfixed code | Fixed code |
|---|---|---|
| Mneme tree opens every name | failed: `"C# notes.md" did not open with its content` (page `C`) | passed |
| Mneme search result opens | failed: `No link Heading of My Note draft` | passed |
| Old Mneme links still open | failed: `"C# notes.md" did not open with its content` (page `C`) | passed |
| Links inside a Mneme document | failed: `"My Note (draft).md" did not open with its content` (page `My%20Note%20(draft).md`) | passed |
| Mneme document with a special name is saved and refreshed | failed: `"C# notes.md" did not open with its content` (page `C`) | passed |
| Mneme page with a special name survives a restart | failed: `"C# notes.md" did not open with its content` (page `C`) | passed |

Existing tests "Mneme Root browses" and "Files dropped on a Mneme folder": passed. `npm run typecheck`, `npm run lint`,
`npm run guides:check`: exit 0.

## Concerns (resolved)

- **Module moved from `content/` to `shared/`** (the epic names the `content/` path). Core needs the codec; the rule of
  the epic (one module encodes and decodes) holds. The alternative, two core-boundary exceptions in ESLint, is worse.
- **Recent files and collections keep old raw hrefs.** They open through the parser. A recent list can show one document
  twice (raw and encoded) until the old entry drops out. Accepted: no migration.
- **Tree state of an older version** (`selectedHref`, expanded folders) is keyed by raw hrefs: for names with the encoded
  characters, the highlight or expansion is lost once. Accepted.
- **Old raw link to a literal `%XX` name opens the sibling** when both `a%20b.md` and `a b.md` exist. This is the design:
  the text is a link.
- **Fallback while Mneme is not connected**: the decoded form is used. Restored pages do not parse (stored address).
- **Permissions**: `openedMnemeDocument` and `BoardContentResources` compare addresses on both sides; delivered sources
  are `logicalPath` (canonical) and, after the parser, so is the pipe's address. A link item of a delivered context
  that was stored raw with a `%XX` sequence is read as encoded, so a board in mode `"board"` can be refused that file.
- **Agents passing a tool's `uri`** (resource URI) to `openUrl`: it works, except the sibling case above.
- **Not changed**: renaming a Mneme page from its tab does not work today (`fpJoin` on a link) and is out of scope.

## Acceptance criteria

- Every name of the test list opens from tree, search, collection and Markdown link; `#heading` still jumps.
- Title and editor are those of the real file name; `filePath` is the encoded link.
- Old raw links and a restored old `filePath` reach the same document; no second tab for it.
- Save and external change work for such a document.
- One encoder and one decoder (`src/shared/mneme-link.ts`); the old module is gone.
- The new tests failed before and pass after (record both here); typecheck and lint are clean.

## Files changed

| File | Change |
|---|---|
| `src/shared/mneme-link.ts` (new), `src/renderer/content/mneme-link.ts` (deleted) | codec |
| `src/renderer/content/builtin-schemes.ts` | parse, fallback, resolve |
| `src/renderer/content/providers/MnemeProvider.ts` | link and resource URI |
| `src/renderer/content/tree-providers/MnemeTreeProvider.ts` | link / address, comment |
| `src/renderer/content/tree-providers/mnemeLinkTraits.ts` | bytes through the provider |
| `src/renderer/core/utils/file-path.ts` | decoded name and extension |
| `src/renderer/core/utils/path-utils.ts` | relative links |
| `src/renderer/editors/base/editorRegistry.ts` | matchers see the address |
| `src/renderer/editors/content-host/TextFileModel.ts`, `editors/image/ImageEditor.ts` | restored `filePath` |
| `src/renderer/editors/markdown/rehypeMarkdownOverrides.ts` | no decode of `mneme:` |
| `src/renderer/editors/mneme-root/MnemeRootEditorModel.ts`, `results-to-markdown.ts` | links, `LatestRequest` |
| `src/renderer/editors/board/model/BoardSourceInbox.ts` | import path |
| `src/renderer/api/mneme/mneme-client.ts` | path comparison |
| `src/renderer/api/types/mneme-root-editor.d.ts`, `assets/guides/...` (3 pages) | texts |
| `integration-test/tests/tools/mneme/addresses.test.mjs` (new) | tests |
| `doc/architecture/key-files/content-files.md`, `doc/architecture/trait-system.md` | link to the moved module |

**No change needed:** everything under `mneme/`, `mneme-connection.ts`, `McpConnectionManager.ts`, `mneme-folder-link.ts`,
`link-utils.ts`, `parsers.ts`, `resolvers.ts`, `rebuild-pipe.ts`, `open-handler.ts`, `open-request.ts`, `recent.ts`,
`favicon-cache.ts`, `core-bootstrap.ts`, `BoardContentResources.ts`, `BoardContentFile.ts`, `MarkdownBlockView.ts`,
`markdown-nav.ts`, `MnemeTreeSecondaryView.ts`, `components/tree-provider/*`, `editors/link-editor/*`.

The review's `normPath` in `MnemeRootEditorModel.ts` no longer exists (it already uses `fpNormalizeForCompare`); only
`normalizePath` in `mneme-client.ts` is left.
