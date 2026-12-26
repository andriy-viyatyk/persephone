# US-2568: `file://` links to a network share

Epic: [EPIC-275](../../epics/EPIC-275.md). Finding: CORE2-B6 in
[04-renderer-core.md](../../reviews/code-review-2026-12-24/04-renderer-core.md). Implement after
[US-2566](../US-2566-bang-in-names/README.md).

## Points that differ from the epic

1. **The epic goal "nothing contacts a share only because a document is shown" is not true today, and this task does not
   make it true.** A local Markdown document with `![](file://host/s/a.png)` or a link tile with such an `imgSrc` is
   loaded natively by Chromium (`index.html` restricts only scripts, frames and objects). This task adds no new automatic
   contact. Blocking the old one is a resource policy of its own, and it must keep the own images of a document on a share.
2. **Node accepts `file://C:/x`** (it gives `C:\x`). The fallback is needed for the other forms listed below.
3. A click on a `file://host/...` link in any Markdown, also one from the web, now opens the share (epic: "a click may
   open"). Today it shows "invalid file path".
4. `\\localhost\share` stays without working relative links: `pathToFileURL` drops the name `localhost`
   (`file:///share/...`), which `fileURLToPath` refuses. `\\127.0.0.1\...`, `\\wsl.localhost\...` and server names work.

## Goal

A `file://host/share/...` URL opens `\\host\share\...` when the user asks for it. No code that runs by itself starts to
contact a host because of this.

## Background (verified)

- `normalizeFileUrl` (`src/renderer/content/link-utils.ts`) cuts the prefix by hand:
  `file://server/share/a%20b.md` becomes `server/share/a b.md`, which `isPlausibleFilePath` refuses.
- `resolveRelatedLink` (`core/utils/path-utils.ts`) uses `pathToFileURL`, which makes that form for a UNC document, so
  every relative link there is dead. Images work, because `<img>` loads the URL itself.
- `isFileUrl` is `startsWith("file://")`. `openRawLink` lowercases the scheme first (`canonicalizeScheme`), but
  `pipeFromLink` and `isLocalMarkdownHref` do not, so `FILE://` is not recognised there.
- `fileURLToPath` (Node 24) refuses: malformed percent signs, `%2F` and `%5C`, `file:////host/...`, `file:///name/...`
  without a drive letter, a port or user in the host, `file://` + raw UNC with backslashes, a host on Linux.
- It returns backslashes on Windows, also inside an archive entry: `file:///C:/d/a.zip!w/e` gives `C:\d\a.zip!w\e`, and
  the entry `w\e` does not exist in the archive. The entry part must get its `/` back.
- It drops a literal `?` and `#` (query and fragment). Today both stay in the path, so escape them first.

## Implementation plan

- [x] **1. `src/renderer/content/link-utils.ts`**

Before:

```ts
export function normalizeFileUrl(raw: string): string {
    let path = raw;
    if (path.startsWith("file:///")) {
        if (isWindows) path = path.slice(8); // "file:///C:/..." → "C:/..."
        else path = path.slice(7); // Preserve the leading slash in POSIX paths.
    } else if (path.startsWith("file://")) {
        path = path.slice(7); // "file://C:/..." → "C:/..."
    }
    return decodeURIComponent(path);
}

export function isFileUrl(raw: string): boolean {
    return raw.startsWith("file://");
}
```

After:

```ts
/** A `file:` URL as a native path (`\\host\share\...` for a host). A literal `#` or `?` stays part of the name. */
export function normalizeFileUrl(raw: string): string {
    let filePath: string;
    try {
        filePath = url.fileURLToPath(raw.replace(/#/g, "%23").replace(/\?/g, "%3F"));
    } catch {
        return cutFileUrlPrefix(raw); // forms that Node refuses
    }
    if (!isArchivePath(filePath)) return filePath;
    const { archivePath, innerPath } = parseArchivePath(filePath);
    return buildArchivePath(archivePath, toForwardSlashPath(innerPath));
}

export function isFileUrl(raw: string): boolean {
    return /^file:\/\//i.test(raw);
}

/** A `file:` URL that leads to another host or a share. Only an act of the user may read it. */
export function isRemoteFileUrl(raw: string): boolean {
    if (!isFileUrl(raw)) return false;
    try {
        return normalizeFileUrl(raw).startsWith("\\\\");
    } catch {
        return false;
    }
}
```

`cutFileUrlPrefix` is today's body with the two prefix tests made case-insensitive (`/^file:\/\/\//i`, `/^file:\/\//i`).
It still throws for a malformed percent sign, as today. Imports: `buildArchivePath` from `../core/utils/file-path`,
`toForwardSlashPath` from `../../shared/platform`.

- [x] **2. `src/renderer/editors/link-editor/LinksTilesView.ts`, `ensureImageResolution`** (the only automatic reader of
  a `file:` URL through a pipe):

```ts
private ensureImageResolution(source: string): void {
    // A tile is shown without a click: it must not read an archive on another host.
    if (isRemoteFileUrl(source)) return;
    ...
}
```

  Guard here, not in `resolvePipeImageSrc`: a `null` result triggers a repaint that asks again. The tile keeps its
  fallback, as today (`syncImage` gives no native `src` to an archive path).
- [x] **3. `src/renderer/editors/board/model/BoardContentResources.ts`, `open`**, before `pipeFromLink`:

```ts
// A board asks by itself, and authorizing a path already contacts its host.
if (isRemoteFileUrl(link)) throw new UnresolvableLinkError("file", false);
```

  This is today's error for such a link. `BoardFileAccess.resolve` calls `realpath` **before** the scope test, so without
  the guard even a board that may not read the share would contact it (a playlist or document can carry the link).
  `UnresolvableLinkError` comes from `../../../content/rebuild-pipe`. A plain UNC string from a board is unchanged.
- [x] **4.** Test, `npm run typecheck`, `npm run lint`, live smoke test.

## Callers

| Caller | Runs without a click? | Action |
|---|---|---|
| `parsers.ts` file adapter (`openRawLink`: clicks, scripts, agents, OS and startup input) | No. No render path sends `openRawLink`. A board's `openRawLink` converts with `fileURLToPath` in main (`board-host/rpc/app.ts`), so it reaches a share already. | None |
| `link-utils.ts` `resolveFilePipeDescriptor` through `openLink`, `builtin-schemes.ts` | No | None |
| Same, through `pipeFromLink` from `pipe-image-src.ts` | **Yes** (tiles) | Guard, step 2 |
| Same, through `BoardContentResources.open` | **Yes** (board code) | Guard, step 3 |
| Same, through `ImageEditor`, `PageHistory`, `PagesLifecycleModel`, `BoardEditorModel`, `BoardStreamEditorModel`, `VideoStreamSession` | Restore of stored sources. They hold the converted path or a descriptor, not a `file:` URL; a page that was opened reads its own source as today. | None |
| Same, through `ProxyTreeProvider`, `TransferRun` | No (user file actions) | None |
| `descriptor-migrations.ts` `migrateLegacyPageHistory` | At restore, but it only converts a string; the entry is read on Back | None |
| `markdown-nav.ts` `isLocalMarkdownHref` | No (click handler of `MarkdownBodyView`) | None |
| `open-url-validation.ts` (`isValidFileUrl`, `isPlausibleFilePath`) | No IO | None |
| `toFileUrl` (`resolvers.ts`, `HtmlEditor`, `HtmlResourcesButtonView`), `pathToFileURL` (`path-utils.ts`, `board-page-router.ts` `runUrlKey`, `BrowserNavigationModel`) | Path to URL | None |
| `LinksTilesView` `file://${faviconPath}` | Local cache file | None |
| `main`: `launch-operand.ts`, `board-host/rpc/app.ts`, `open-window.ts`, `clip-service-linux.ts` | Already use `fileURLToPath` | None |

What shows without a click, and why no other guard is needed:

- **Markdown images and links:** images are loaded by `<img>`, not through `normalizeFileUrl`; links are only rewritten as
  text. Documents from the web get `file:` resources removed (`applyUntrustedResourcePolicy`). A document on a share loads
  its relative images as today.
- **Link tiles:** native `imgSrc` is unchanged (point 1); archive sources are guarded. Icons of items use
  `isPlainLocalPath` and the title for a URL; nothing stats a link to see whether it exists.
- **HTML preview:** only `toFileUrl`. **Log view:** sends no `openRawLink` by itself.
- **Browser pages:** `getPageOpenAction` refuses `file:` navigation and popups.

## The changed form of local paths

`file:///C:/a/b` gave `C:/a/b`; it now gives `C:\a\b`, the form of every other open. `findPageByFilePath` and Git use
`fileIdentity` / `fpNormalizeForCompare`, which treat both as equal. `recent.add` compares strings: an old entry `C:/a/b`
can stay once next to `C:\a\b`. No source code and no existing UI test compares the old form (the `file:` strings in
`markdown`, `mcp-inspector` and `audio-player` tests are not converted). Dot segments are now resolved and a host name is
lowercased.

## No change

`parsers.ts`, `markdown-nav.ts`, `path-utils.ts`, `rehypeMarkdownOverrides.ts`, `markdown-sanitize.ts`,
`pipe-image-src.ts`, `descriptor-migrations.ts`, `open-url-validation.ts`, `resolvers.ts`, all of `src/main`,
`src/shared`, `src/ipc`.

## Tests

The tests never contact another computer. They use the admin share of this machine, `\\127.0.0.1\C$\...`, over the test's
own work folder (checked on the development machine on 2026-12-24: `Test-Path` answers `True` without elevation). Use the
address, not `localhost` (point 4). A machine without the share fails these tests; do not let them pass silently.

New `integration-test/tests/core/path-links/share-links.test.mjs`, all with `requires: ["windows"]`, files under
`ctx.fixture("us-2568/...")`, pages closed and the recent list restored in `finally`:

| Test | Steps | On today's code |
|---|---|---|
| `a file link with a host opens the file on the share` | Write `page two.md`; `pages.openUrl("file://127.0.0.1/C$/.../page%20two.md")`; check `filePath` (UNC) and content. | Fails: "invalid file path" notice, no page. |
| `a relative link in Markdown on a share opens in the same page` | `pages.openFile` of the UNC `index.md` with `[next](page%20two.md)`, md view, click the anchor (as `followAnchor` in `editors/markdown`); wait for `filePath` of `page two.md`. | Fails: the warning, the page stays. |
| `a local file URL gives a native path and keeps archive entry slashes` | `openUrl(pathToFileURL(local).href)`: `filePath === local`. `openUrl` of `file:///C:/.../a.zip!dir/x.txt` and of the `file://C:/...` form: content is read. | First assertion fails (`C:/...`). The entry assertion guards the slash fix. |
| `a tile does not read an archive on a share` | Link collection in tile view with `imgSrc` `<local>\pics.zip!a.png` and `file://127.0.0.1/C$/.../pics.zip!a.png`. Wait until the first tile has a `blob:` image; the second has none. | Passes; fails without the guard of step 2. |

Add to `integration-test/tests/boards/permissions/content-open.test.mjs` (`requires: ["windows"]`):
`content.open: a file link with a host is not read`. The `content-open/claim-full` board opens
`file://127.0.0.1/C$/.../own.txt`; expect an error and no text. Passes today; fails without the guard of step 3.

Not tested: `FILE://`, the forms that only the fallback handles (no behaviour change), Linux.

## Concerns (all settled)

- Local image loads from a share stay as they are (point 1 above).
- The guards give the same result as today (a tile fallback; `UnresolvableLinkError`), so nothing that works now breaks.
- A UNC host that does not answer blocks the window during the `stat` of `resolvers.ts`, as a plain UNC path does today.

## Acceptance criteria

- [x] `file://server/share/a%20b.md` gives `\\server\share\a b.md`; a literal `#` or `?` stays in the path.
- [x] A relative link in a Markdown preview on a share opens.
- [x] A tile and `content.open` do not read a `file:` URL with a host.
- [x] Forms that Node refuses behave as today.
- [x] The listed tests pass; `npm run typecheck` and `npm run lint` pass.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/content/link-utils.ts` | `normalizeFileUrl` with `fileURLToPath`; case-insensitive `isFileUrl`; new `isRemoteFileUrl` |
| `src/renderer/editors/link-editor/LinksTilesView.ts` | Guard in `ensureImageResolution` |
| `src/renderer/editors/board/model/BoardContentResources.ts` | Guard in `open` |
| `integration-test/tests/core/path-links/share-links.test.mjs` | New |
| `integration-test/tests/boards/permissions/content-open.test.mjs` | One test |

## Results

| Test | Before the fix | After | Without the guard |
|------|----------------|-------|-------------------|
| `a file link with a host opens the file on the share` | failed: no page | passed | |
| `a relative link in Markdown on a share opens in the same page` | failed: the page stays | passed | |
| `a local file URL gives a native path and keeps archive entry slashes` | failed: `C:/...` | passed | |
| `a tile with an archive image that cannot be read leaves the app working` (new) | failed: the window froze | passed | |
| `a tile does not read an archive on a share` | failed: the window froze | passed | failed: the share image showed |
| `content.open: a file link with a host is not read` | passed (guard) | passed | failed: the share text was read |

- `npm run typecheck` exit 0; `npm run lint` exit 0.
- No separate live smoke test: the UI tests use the feature the way a user does.

Differences from the plan:

- A tile whose archive image could not be read froze the window, also for a local archive: `ensureImageResolution` repainted
  after a failed read, and the repaint asked again, without end. It now repaints only when a blob URL came back. One test added.
- The `content.open` test uses the `content-open/full` board. `claim-full` has no file permission, so it refused the share also
  without the guard and the test proved nothing.
