# US-2575: A remote image page uses its cached copy after a restart

Epic: [EPIC-276](../../epics/EPIC-276.md). Finding: EDC2-B4 in
[08-editors-content.md](../../reviews/code-review-2026-12-24/08-editors-content.md). EDC2-3 is not part of this task.

## Goal

An image page whose web address no longer loads shows the copy in the cache, and says so when there is none.

## Background

The bug exists today.

- `editors/image/image-pages.ts`, `openImageInNewTab` sets `state.url` to the web address and an `HttpProvider` pipe.
  It sets no `filePath`. `ImageEditor.restore` shows the address and writes `<editorId>.img` in the background.
- The pipe is not saved. After a restart `url` is set and `filePath` is not, so neither call of `tryRestoreFromCache()`
  in `restore` runs. `loadAnnotationDimensions` returns `undefined` and nothing else happens.
- Callers: browser "Open image in new tab" (`BrowserPageLinkOpener.openImage`) and the link collection's item menu
  (`link-open-image-in-new-tab`). `pages.openUrl` sets a `filePath` instead and takes the pipe path, which already
  falls back.
- `getImageDimensions` (`core/utils/image-raster.ts`) rejects only on `onerror`. An SVG without a size resolves with
  `0 x 0`: it loaded and must not be treated as failed.
- The cached copy is read as `type: "image/png"`. Chromium does not render SVG bytes with that type, so an SVG copy
  would stay broken.

## Design

The fallback sits in `loadAnnotationDimensions`, the one place that measures the image, on rejection of a web address.
The page keeps the web address in its saved state, so the next start tries the server again.

## Implementation plan (`src/renderer/editors/image/ImageEditor.ts`)

- [x] Field: `/** The web address that did not load; the page shows its cached copy. */ private webUrl: string | undefined;`
- [x] `tryRestoreFromCache` returns `Promise<boolean>`, types the blob from the bytes and marks the cache file:

```ts
// before
const blob = new Blob([new Uint8Array(buffer)], { type: "image/png" });
...
this.state.update((s) => { s.url = blobUrl; });

// after
// Chromium sniffs raster formats, not SVG.
const svg = buffer.subarray(0, 256).toString("utf8").trimStart().startsWith("<");
const blob = new Blob([new Uint8Array(buffer)], { type: svg ? "image/svg+xml" : "image/png" });
...
this.state.update((s) => { s.url = blobUrl; });
this.cacheFileCreated = true;
return true;
```

  All other exits return `false`. The two existing callers ignore the result.
- [x] `loadAnnotationDimensions`:

```ts
// before
} catch {
    return undefined;
}

// after
} catch {
    if (!/^https?:\/\//i.test(url)) return undefined;
    if (await this.tryRestoreFromCache()) {
        this.webUrl = url;
        return this.loadAnnotationDimensions();
    }
    ui.notify(t("editors.failedToLoadImage", { error: new URL(url).host }), "error");
    return undefined;
}
```

  The host, not the address: a signed address is long and holds a signature. No new message, so no translations.
- [x] `getRestoreData`:

```ts
// before
const url = s.url && s.url.startsWith("blob:") ? undefined : s.url;
// after
const url = this.webUrl ?? (s.url?.startsWith("blob:") ? undefined : s.url);
```

## Checked, no change needed

- **Dispose and the cache file.** After a restart `cacheFileCreated` is `false` today, but closing a page or replacing
  its editor calls `editorCache.deleteFiles(id)`, which removes the `.img` file. The new assignment keeps
  `ImageEditor.dispose` consistent with the first session.
- **Save original** with a cached copy: no pipe, so it fetches the blob URL and writes the cached bytes. The proposed
  name is `image.png`, as for any restored web image today (not changed here).
- **Private and incognito images** are never cached: `cacheImageBuffer` and `tryRestoreFromCache` return early for
  `editorCache.isInMemory(id)`; a private web image is read through the pipe with no `state.url`.
- **Marks** are restored: the copy has the same size.
- **Duplicate** copies the cache file (`ownsDuplicateCache`) and gets the web address from `getRestoreData`.
- A first open of an address that does not load now shows the same toast (today: nothing).

## UI test (write first)

New file `integration-test/tests/editors/image/remote-restart.test.mjs`, all tests `{ requires: ["launch"] }`. The
suite's HTTP fixtures cannot be switched off, so each test starts its own loopback server (`node:http`, port `0`,
`Cache-Control: no-store`, allowed by the ui-tests skill) that it can close before the restart
(`server.closeAllConnections(); server.close()`).

Open the image as a user does: a `collection.link.json` with one link whose `imgSrc` is the server address
(`openLinksPage`), `rightClick(ctx, linkRow(<title>))`, `chooseMenuItem(ctx, "link-open-image-in-new-tab")` (helpers in
`editors/links/helpers.mjs`). Wait for the `image-view` page and for the copy:
`app.fs.exists(app.fs.resolveCachePath(app.pages.findPage(id).page.mainEditor.id + ".img"))` in `ctx.script`.

1. `shows the cached copy when the server is gone`: PNG (`fixtures/http/image.png`, 2 x 2). Close the server,
   `ctx.restartApp()`, `pages.showPage`. The `img` under `[data-page-id] [data-type="image-view"]` reaches
   `naturalWidth === 2` with a `blob:` source; `getRestoreData().state.url` is still the server address. **Today:**
   `naturalWidth` stays `0`.
2. The same for an SVG with `width="40" height="30"`: `naturalWidth === 40`. **Today:** `0`.
3. `says when there is no copy`: close the server; in `ctx.restartApp(whileStopped)` delete the `.img` file (path read
   before the restart). `ui.alerts.list()` holds `Failed to load image: 127.0.0.1:<port>`. **Today:** no alert.
4. Guard (passes today): an SVG with only a `viewBox`, server kept running. After the restart the `img` source is the
   server address and no alert is shown.

Run: `npm run test:ui -- --area editors/image --test "<name part>"`.

## Test results

`--test "Remote image restart"`: before the fix 1 passed (the guard), 3 failed (tests 1 and 2: `naturalWidth` 0 with the
server address; test 3: no alert); after it 4 passed.

## Concerns

- Test 3: the toast is raised while pages restore. If a toast raised that early is not listed, assert it after
  `pages.showPage`, or report it: the user would not see it either.
- When a server blocks the `<img>` but serves the fetch, the first open shows the toast and the copy appears only after
  a restart.

## Acceptance criteria

- Tests 1-3 failed before the fix; 1-4 pass after it.
- The guide sentence in `assets/guides/editors/image.md` ("Errors and limits") stays true; no edit needed.
- `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/image/ImageEditor.ts` | fallback, blob type, saved web address |
| `integration-test/tests/editors/image/remote-restart.test.mjs` | new tests |

No change: `image-pages.ts`, `ImageView.ts`, `api/editor-cache.ts`, `core/utils/image-raster.ts`, i18n packs.
