# US-2441: One content-origin policy for rendered Markdown

**Epic:** [EPIC-252](../../epics/EPIC-252.md)
**Status:** Done
**Findings:** EDC-B8, EDC-B9, EDC-7 ([08-editors-content.md](../../reviews/code-review-2026-12-21/08-editors-content.md))

## Goal

Rendered Markdown that did not come from a local file cannot make the app window load a `file:` or network-share
resource, through any attribute or generated content. Links and images keep the percent-escapes of their URLs.

## Background

### Confirmed

- **EDC-B8.** The current pipeline (`remark-rehype`, `rehype-raw`, `rehype-sanitize` with `markdownSanitizeSchema`)
  was run on a sample: `<div style="background-image:url(file:…)">` and `<picture><source srcset="file:…">` survive
  unchanged. `rehypeMarkdownOverrides.ts` rewrites only `img src` for web documents, and `hast-dom.ts`
  (`isBlockedProperty`) checks only `href`, `src` and `xlink:href`.
- **Second channel (not in the review, confirmed by code trace).** A Mermaid fence renders in the live app document
  (`render-mermaid.ts`, `mermaid.render`). Mermaid 12.3.0's flowchart image shape runs
  `new Image(); img.src = node.img` with no scheme check (`node_modules/mermaid/dist/chunks/mermaid.core/`, function
  `imageSquare`), and HTML labels, `classDef` / `style` lines and `themeCSS` directives are other ways in.
- **No origin for some documents.** `ResourceContentView.ts` and `ServerInfoPanel.ts` (MCP server text) pass no
  `filePath`, so they are treated as local.
- **EDC-B9.** `rewriteLinkProperty` runs `decodeURIComponent` on every `href` / `src` before looking at the scheme, and
  `resolveRelatedLink` / `resolveGuideHref` then decode again.

### The window's base URL

`src/main/renderer-window.ts` (`loadRendererDocument`) loads the Vite server (`http://localhost:5273/`) in development
and `loadFile(...)` (a `file:` URL) in the packaged app, with `webSecurity: false`. So in the packaged app
`//host/share/x.png` and `\\host\share\x.png` resolve to `file://host/share/x.png`. An untrusted value must therefore be
resolved against the document's web URL, or be an absolute web URL, and the resolved value is what goes into the DOM.

### What survives the sanitizer

The only loading attributes that reach the DOM are `img src`, `source srcSet` (a plain string in hast) and `style` on
any element. Stripped by the schema: `img srcset`, `source src`, `video`, `audio`, `track`, `poster`, `input src` and
`type=image`, `svg` / `image` / `feImage` / `xlink:href`, `background` on `table` / `body`, `link`, `style` elements.
The only `svg` in the output is the checkbox icon added after sanitizing.

## Design

### Owner: `src/renderer/editors/markdown/markdown-sanitize.ts`

It owns: the origin type, the origin of a path, the resource URL rule, the `srcset` filter, the style rule, and whether
diagrams may render. It reuses `schemeOf` (`content/scheme-registry.ts`) and `isWebImageUrl`
(`shared/browser-navigation-policy.ts`).

**Origin of a path.** `local` is an allow list: a plain path (drive letter, UNC, POSIX, or `archive!entry` of one), or a
`file:`, `mneme:` or `persephone-guide:` address. Everything else is `untrusted`: no path, `http(s):`, `data:`, a
board content provider's own scheme, and an archive over HTTP (`filePath` is `https://…/a.zip!x.md`). A UNC document
the user opened stays `local` (US-2142). A saved file is `local`.

A restored HTTP document stays untrusted: `TextFileModel` persists `filePath` (the URL), and the origin is derived from
it on every render. A document opened out of a private page is `untrusted` when its `filePath` is a URL or absent.

**Resources in an untrusted document.** Allowed: `http(s)` and `data:image/`. `file:`, `mneme:`, `blob:` and every other
scheme are removed. A relative or protocol-relative value is resolved against the document URL when that URL is
`http(s)`; otherwise it cannot be resolved and is removed. Schemes hidden with control characters or whitespace are
handled by `new URL()`, the same parser the browser uses, and the parsed `href` is written back.

**Style in an untrusted document.** No CSS parsing and no URL inspection. In a style attribute, every way to load a
resource is a CSS function (`url()`, `src()`, `image()`, `image-set()`, `-webkit-image-set()`, `cross-fade()`,
`element()`, `paint()`), and a function always has a literal `(` right after its name; a CSS escape can produce name
characters but never a `(`. So: keep the style only if the `[a-z-]` run before **every** `(` is in a fixed list of
functions that load nothing; otherwise drop the whole `style` attribute. No loading function name ends with an allowed
name, so an escaped or split name cannot pass as an allowed one.

This covers: `\75rl(`, `\66 ile:` (the `url(` is rejected, the argument is never read), quoted and unquoted URLs,
comments inside the value or before `(`, `image-set("…")` with bare strings, `cursor`, `list-style-image`, `mask`,
`filter`, `content`, `border-image`, `--x:url(…)` used through `var(--x)` (both `url(` and `var(` are rejected).
`@import` and `@font-face` cannot appear in a style attribute. The loss is decoration only (including web background
images); colors, sizes, alignment and gradients stay.

**Mermaid.** An untrusted document shows a Mermaid fence as a highlighted code block and never calls `mermaid.render`.
Filtering diagram source is rejected: Mermaid has many syntaxes and decoding layers (YAML escapes in `@{ }`, `#NN;`
entities, directives, frontmatter), so a missed form is likely. Rendering in an isolated frame would be a separate task.

**Which origin each caller passes.** `MarkdownBlockProps.origin?: "local" | "untrusted"`; when absent,
`markdownOriginForPath(filePath)`.

| Caller | Origin | Why |
|---|---|---|
| `MarkdownBodyView.ts` (Markdown editor, About guide browser) | passed: from the path, `"local"` when there is none | files and guides are local, web documents are not; a pathless page's text was put there by the user, a script or an agent (the decision the review made for `output.markdown`) |
| `log-view/items/MarkdownOutputView.ts` | `"local"` in constructor **and** `onUpdate` | agents may show local images on purpose |
| `mneme-root/MnemeRootEditorView.ts` (search results, constructor and `update`) | `"local"` | snippets of local knowledge base files |
| `mcp-inspector/ResourceContentView.ts` | `"untrusted"` | text from an MCP server |
| `mcp-inspector/ServerInfoPanel.ts` | `"untrusted"` | instructions from an MCP server |

These are all the users of `MarkdownBlockView` and `MarkdownBodyView`. The board Info page, catalog previews and tool
descriptions do not render Markdown through it, and the About page's release notes are a plain-text projection
(`AboutGuideBrowserView.projectReleaseNotes`). `editor.html` (`renderedHtml`) only reads the rendered DOM.

**Pathless pages in the Markdown editor are local.** `pages.addEditorPage("md-view", …)` and typed drafts are a main
flow of the app, so they keep diagrams and local images. The default stays strict: a caller that gives neither `origin`
nor `filePath` gets `untrusted`, and `markdownOriginForPath(undefined)` is `untrusted`. `MarkdownBodyView` is a caller
that knows better and says so through one small function:

```ts
// MarkdownBodyView.ts
function bodyOrigin(filePath: string | undefined): MarkdownOrigin {
    return filePath ? markdownOriginForPath(filePath) : "local";
}
```

`blockProps()` passes `origin: bodyOrigin(this.hostProjection.filePath)` and `sameBlockProps` compares `origin`. The
`MarkdownBlockView` construction in `onMount` passes it too. This function is the hook for US-2443: a "session only" page
adds one condition here and is always `untrusted` (not implemented in this task).

**Remaining gap.** Text that reaches an untitled page from outside counts as local: a site extension result
(`browser/SiteActionResults.ts`, opens `md-view`), a board's `openContent` (`board/board-open-content.ts`), and
Translate (`TranslateTextPageController.ts`). Translate of a web Markdown document does make a pathless copy: it opens a
Monaco page with the source language (`markdown`) and no path, and switching that page to Preview renders it as local.
Follow-up, no code here: carry the source document's origin to the page that is created from it.

**Links.** `a href` keeps the current scheme rule (`isSafeMarkdownUrl`): `file:` and UNC links stay, because opening one
is an explicit click and loads nothing by itself. Not changed.

**CSP.** A second layer is not cheap: `img-src` cannot tell an untrusted document from a local one, and cannot allow
local `file:` while refusing `file://host`. No CSP change.

### EDC-B9: decode rules (owner: `rehypeMarkdownOverrides.ts`)

| Value | Treatment |
|---|---|
| URL with a scheme (`http`, `https`, `data`, `blob`, `mailto`, `tel`, `persephone-board`, …) | raw |
| `file:` | raw, only `%5C` → `/` (the Markdown parser encodes backslashes) |
| `mneme:`, `persephone-guide:`, drive-letter path | decoded once, as today (these are paths, not URLs) |
| `#fragment` only | decoded, as today |
| relative value in an `http(s)` document | `new URL(raw, filePath).href` (fixes today's resolution as a disk path) |
| relative link in a local, mneme or guide document | raw into `resolveRelatedLink` / `resolveGuideHref`, which decode once |
| leading-`/` link with a git wiki root | decoded before `resolveRelatedLink`, as today (unchanged wiki behavior) |
| relative value with no `filePath` | decoded once, as today |

`resolveRelatedLink` must split the fragment off **before** decoding, so `%23` in a file name is not taken as a fragment
and `%2520` stays `%20` in the name.

## Implementation plan

- [x] `src/renderer/editors/markdown/markdown-sanitize.ts` — add (import `isWebImageUrl`, `Properties` from `hast`):

```ts
export type MarkdownOrigin = "local" | "untrusted";

const LOCAL_DOCUMENT_SCHEMES = new Set(["file", "mneme", "persephone-guide"]);

export function markdownOriginForPath(filePath: string | undefined): MarkdownOrigin {
    if (!filePath) return "untrusted";
    const scheme = schemeOf(filePath);
    return !scheme || scheme.length === 1 || LOCAL_DOCUMENT_SCHEMES.has(scheme) ? "local" : "untrusted";
}

export function isAllowedResourceUrl(value: string, origin: MarkdownOrigin): boolean {
    return origin === "local" ? isSafeMarkdownUrl(value, "src") : isWebImageUrl(value);
}

/** Diagram source can load resources in the app window, so only local documents render diagrams. */
export function canRenderDiagrams(origin: MarkdownOrigin): boolean {
    return origin === "local";
}

function resolveUntrustedResource(value: string, documentUrl: string | undefined): string | undefined {
    try {
        const resolved = new URL(value, documentUrl).href;
        return isAllowedResourceUrl(resolved, "untrusted") ? resolved : undefined;
    } catch {
        return undefined;
    }
}
```

  Plus:
  - `filterSrcset(value, documentUrl)`: split by the HTML `srcset` rule, not by `split(",")` (a `data:` URL contains
    commas): skip ASCII whitespace and commas; the URL is the run of non-whitespace; if it ends with commas, strip them
    and there is no descriptor; otherwise the descriptor runs to the next comma outside parentheses. Keep candidates
    whose `resolveUntrustedResource` result exists and neither starts nor ends with a comma; join as
    `"<url> <descriptor>"` with `", "`; return `undefined` when none remain.
  - `isSafeUntrustedStyle(style)`:

```ts
const NON_LOADING_CSS_FUNCTIONS = new Set([
    "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "calc", "min", "max", "clamp",
    "translate", "translatex", "translatey", "scale", "rotate", "cubic-bezier", "steps",
    "linear-gradient", "radial-gradient", "conic-gradient",
    "repeating-linear-gradient", "repeating-radial-gradient", "repeating-conic-gradient",
]);

export function isSafeUntrustedStyle(style: string): boolean {
    for (let index = style.indexOf("("); index >= 0; index = style.indexOf("(", index + 1)) {
        const name = /[a-z-]*$/i.exec(style.slice(0, index))?.[0].toLowerCase() ?? "";
        if (!NON_LOADING_CSS_FUNCTIONS.has(name)) return false;
    }
    return true;
}
```

  - `applyUntrustedResourcePolicy(properties: Properties, documentUrl: string | undefined): void`: delete `style` unless
    it is a string passing `isSafeUntrustedStyle`; for `src`, `poster`, `background` write the resolved URL or delete
    (delete non-strings); for `srcSet` write `filterSrcset` or delete. `poster` and `background` are stripped today and
    are listed so a schema change cannot open them. `href` is not touched.
- [x] `src/renderer/editors/markdown/rehypeMarkdownOverrides.ts`
  - Options gain `origin: MarkdownOrigin` (default `markdownOriginForPath(filePath)`).
  - In `walk`, after the checkbox replacement and before the tag branches: if `origin === "untrusted"`, call
    `applyUntrustedResourcePolicy(properties, documentUrl)` on **every** element, where `documentUrl` is `filePath` only
    when `WEB_DOCUMENT_RE` matches it. The `img` branch then runs `rewriteLinkProperty` only for `local`.
  - Delete `rewriteWebDocumentImage`.
  - Replace the unconditional `decodeUrl` in `rewriteLinkProperty` with the decode table:

```ts
// before
const decoded = decodeUrl(element.properties?.[property]);
...
element.properties[property] = guide
    ? resolveGuideHref(guide.path, decoded) ?? decoded
    : resolveRelatedLink(filePath, decoded, wikiRoot);

// after
const PATH_SCHEMES = new Set(["mneme", "persephone-guide"]); // addresses, not URL-encoded

function rewriteLink(raw: string, filePath: string | undefined, wikiRoot: string | undefined): string {
    const scheme = schemeOf(raw);
    if (scheme === "file") return raw.replace(/%5c/gi, "/");
    if (scheme && scheme.length > 1 && !PATH_SCHEMES.has(scheme)) return raw;
    if (scheme || raw.startsWith("#") || !filePath) {
        // Drive-letter and app addresses keep today's behavior.
        return resolveRelatedLink(filePath, decodeUrl(raw), wikiRoot);
    }
    if (WEB_DOCUMENT_RE.test(filePath)) {
        try { return new URL(raw, filePath).href; } catch { return raw; }
    }
    const guide = parseGuideUrl(filePath);
    if (guide) return resolveGuideHref(guide.path, raw) ?? decodeUrl(raw);
    return resolveRelatedLink(filePath, wikiRoot && raw.startsWith("/") ? decodeUrl(raw) : raw, wikiRoot);
}
```

    `decodeUrl` takes a `string` and returns a `string`. A `#fragment` in a guide page must still come out as
    `#<decoded>` (`resolveRelatedLink` returns `#…` unchanged), and `persephone-guide://` / `mneme://` values are
    returned unchanged by `resolveRelatedLink` or `resolveGuideHref` after one decode, as today.
- [x] `src/renderer/core/utils/path-utils.ts`, `resolveRelatedLink`, file branch: split first, decode each part.

```ts
// before
const decoded = decodeURIComponent(link);
const hashIndex = decoded.indexOf("#");
const pathPart = hashIndex >= 0 ? decoded.slice(0, hashIndex) : decoded;
const fragment = hashIndex >= 0 ? decoded.slice(hashIndex) : "";
// after
const hashIndex = link.indexOf("#");
const pathPart = decodeURIComponent(hashIndex >= 0 ? link.slice(0, hashIndex) : link);
const fragment = hashIndex >= 0 ? decodeURIComponent(link.slice(hashIndex)) : "";
```

- [x] `src/renderer/editors/markdown/MarkdownBlockView.ts`
  - `MarkdownBlockProps.origin?: MarkdownOrigin`, documented: absent means "derived from `filePath`; no path is untrusted".
  - `renderIfNeeded`: compute `const origin = this.props.origin ?? markdownOriginForPath(this.props.filePath)`; add a
    `renderedOrigin` field to the `needsRender` test; pass `origin` to `renderTree`, the plugin options and
    `createRenderContext`.
  - `MarkdownRenderContext` gains `readonly origin: MarkdownOrigin`.
- [x] `src/renderer/editors/markdown/MarkdownBodyView.ts`: add `bodyOrigin`, pass `origin` in `onMount` and
      `blockProps()`, compare it in `sameBlockProps`.
- [x] `src/renderer/editors/markdown/CodeBlock.ts`, `createPreBlockNode`:

```ts
// before
if (isMermaidLanguage(className)) {
// after
if (isMermaidLanguage(className) && canRenderDiagrams(context.origin)) {
```

- [x] `MarkdownOutputView.ts`, `MnemeRootEditorView.ts`, `ResourceContentView.ts`, `ServerInfoPanel.ts`: pass `origin`
      as in the caller table (both construction and update).
- [x] `assets/guides/editors/markdown.md`, "Errors and limits": add that a document from the web, and text from an MCP
      server in the Inspector, loads only web and inline images, drops inline styles that use URL functions, and shows
      Mermaid blocks as code; save a web document as a file to render them.
- [x] `doc/architecture/key-files.md`: note that `markdown-sanitize.ts` owns the content-origin policy.
- [x] UI tests (below).

## Tests

Use names that point nowhere and no `file://host` form (`file:///persephone-missing/…` only).

**`integration-test/tests/editors/markdown/markdown.test.mjs`**

1. "a Markdown document from the web loads only web resources" — new fixture
   `integration-test/fixtures/http/markdown-origin/web.md` (LF): `<div style="color: red">`;
   `<div style="background-image:url(file:///persephone-missing/a.png)">`; a div with `\75rl(file:…)`; a div with
   `--x:url(file:…); background-image:var(--x)`; a `<picture>` with a `file:` `srcset` candidate and a web candidate
   (`/image.png 1x`); `![w](/image.png?sig=a%2Bb%2F)`; a raw `file:` `<img>`; a link
   `https://example.invalid/find?q=C%23%2Fa%2Bb`; a relative link `other.md`; a Mermaid fence. The test calls
   `pages.openUrl(ctx.httpUrl("/markdown-origin/web.md"), { editor: "md-view" })`, waits for `editor.html`, and checks:
   no `file:` anywhere; `color: red` kept; the web `srcset` candidate and the web image kept; `a%2Bb%2F` and
   `C%23%2Fa%2Bb` intact; the relative link is on `http://127.0.0.1`; no `mermaid-diagram`. Fails today on `file:`,
   on the decoded escapes and on the diagram.
2. "a local Markdown document keeps local images and literal percent names" — a `.md` file in the fixture work folder
   with `<img src="file:///persephone-missing/b.png">`, a `file:` `style url()` and `[p](a%2520b.md)`,
   `[h](c%23d.md)`; open it, check the `file:` values are present and the hrefs end with `a%2520b.md` and `c%23d.md`.
   Fails today on `a%2520b.md` (double decode).
   The same test then opens an untitled page with `pages.addEditorPage("md-view", "markdown", title, content)` holding a
   Mermaid fence and checks that `editor.html` reaches `mermaid-diagram` (a guard: pathless pages stay local).

**`integration-test/tests/tools/mcp-inspector/mcp-inspector.test.mjs`**

3. "a Markdown resource from an MCP server loads no local files" — the test host starts a `node:http` MCP server on an
   ephemeral loopback port (POST `initialize` with `resources` capability and the client's `protocolVersion`,
   notifications → 202, `resources/list`, `resources/read` returning `text/markdown` with a `file:` `<img>`, a `file:`
   style URL, `![p](//persephone.invalid/share/x.png)` and a web image; GET → 405). The user connects the Inspector,
   opens Resources, clicks Read, and the test reads
   `[data-type="mcp-resource-content"]` `innerHTML` through `window.screen.evaluate`: no `file:`, no
   `persephone.invalid/share`, the web image present. Close the server in `finally`. Fails today on `file:`.

Also run the `editors/log-view`, `tools/guides` and `tools/mneme` modules at completion (guide links must still work;
mneme needs `--with mneme`). Restart restore is covered by the derivation from the persisted path; no restart test.

## Concerns / decisions

- **Pathless editor pages are local, the block's default is untrusted** (recorded above, with the remaining gap).
- **Whole-style removal** instead of per-declaration filtering: splitting CSS correctly needs a parser, and custom
  properties keep their raw escaped text. Decoration loss is accepted.
- **Web `url()` backgrounds are dropped** for the same reason.
- **Not covered:** a `.mmd` file opened from a URL renders in the Mermaid viewer with the same Mermaid image loading.
  It is not Markdown; report it for a follow-up task.

## Acceptance criteria

- [x] An untrusted document's DOM holds no `file:`, UNC or protocol-relative resource in `src`, `srcset` or `style`.
- [x] An untrusted document never calls `mermaid.render`.
- [x] MCP resource text and server instructions are untrusted in the Inspector; log view Markdown, mneme documents and
      pathless Markdown editor pages keep local images and diagrams; guides and their links work.
- [x] A `MarkdownBlockView` given neither `origin` nor `filePath` is untrusted.
- [x] Percent-escapes in web URLs survive in links, images and "Copy link".
- [x] `npm run typecheck`, `npm run lint` and the three new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/markdown/markdown-sanitize.ts` | origin policy owner |
| `src/renderer/editors/markdown/rehypeMarkdownOverrides.ts` | apply policy; decode rules |
| `src/renderer/core/utils/path-utils.ts` | split fragment before decoding |
| `src/renderer/editors/markdown/MarkdownBlockView.ts` | `origin` prop and context |
| `src/renderer/editors/markdown/CodeBlock.ts` | diagrams only when local |
| `src/renderer/editors/markdown/MarkdownBodyView.ts` | `bodyOrigin`, pass and compare `origin` |
| `src/renderer/editors/log-view/items/MarkdownOutputView.ts` | `origin: "local"` |
| `src/renderer/editors/mneme-root/MnemeRootEditorView.ts` | `origin: "local"` |
| `src/renderer/editors/mcp-inspector/ResourceContentView.ts` | `origin: "untrusted"` |
| `src/renderer/editors/mcp-inspector/ServerInfoPanel.ts` | `origin: "untrusted"` |
| `assets/guides/editors/markdown.md`, `doc/architecture/key-files.md` | docs |
| `integration-test/tests/editors/markdown/markdown.test.mjs`, `integration-test/fixtures/http/markdown-origin/web.md`, `integration-test/tests/tools/mcp-inspector/mcp-inspector.test.mjs` | tests |

**No changes:** `hast-dom.ts` (its `isSafeMarkdownUrl` check stays), `MarkdownImage.ts`, `TableBlock.ts`,
`markdown-nav.ts`, `browser-navigation-policy.ts`, `render-mermaid.ts`, `index.html`, main process,
message catalogs.

## User-visible changes

- Web documents and MCP Inspector Markdown: no local or network-share images, some inline styles dropped, Mermaid shown
  as code. Unsaved and agent-created Markdown pages are unchanged.
- Links and images with percent-escapes open and load correctly; relative links in web documents resolve on the web.
- Message keys: none. `whats-new.md` entry belongs to the epic's completion.
