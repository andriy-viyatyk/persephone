# US-2531: Images that cannot be read, or appear later

Epic: [EPIC-269](../../epics/EPIC-269.md). Findings: EDC-B7, EDC-B17 in
[08-editors-content.md](../../reviews/code-review-2026-12-21/08-editors-content.md).

## Goal

An image that cannot be decoded opens in the viewer and never fails a session save. Marks always have image-pixel coordinates, also when the
image appears after the page was opened.

## Background

Paths are under `src/renderer/editors/image/`.

- `ImageEditor.restoreAnnotations()` and `ImageEditor.saveState()` await `getImageDimensions(url)` (`core/utils/image-raster.ts`), which rejects
  on a load error. So `restore()` rejects (`pages.openFile` throws "Failed to load image", a restored page becomes `restore-failed`,
  `openImageInNewTab` in `image-pages.ts` rejects before `addPage`) and `saveState()` rejects ("Failed to save pages on quit").
- The size is in the plain fields `annotationWidth` / `annotationHeight`. `ImageView` passes it to `ImageAnnotationView` as props and refreshes
  them only when `filePath` or `url` changes. `url` is set before the image is measured, so after a later `restore()` (file created after the
  open) the overlay keeps 0x0: `toImagePoint` uses `Math.max(1, 0)`, all points land in the top-left corner.
- `save-window-state.ts` already uses `Promise.allSettled` and writes the state after a failure (EPIC-263). Verified: with the unfixed code the
  unsaved text of another page survives the restart. No change there.
- `EditorDraftStore` removes the draft file when `content()` is `undefined` (no marks). So `ImageAnnotationStore.flush()` with a known size and
  no marks **deletes** the stored marks. Size must therefore become known only after the stored marks were read and applied.
- Reachable ways to `openImageInNewTab`: link context menu "Open image in new tab" (`link-item-actions.ts`), browser page image menu
  (`BrowserPageLinkOpener.openImage`), Snip, paste, board host, `image-actions.ts`. The script `app.pages` wrapper does not expose it.

## Implementation plan

- [x] 1. `ImageAnnotationModel.ts`: own the size.

```ts
export interface ImageSize { width: number; height: number }

export interface ImageAnnotationState {
    /** Natural size of the image in pixels; `undefined` until known, and then there is no drawing. */
    size: ImageSize | undefined;
    // ...the existing fields
}
```

Initial state: add `size: undefined`. New members, and `drawingMode` before → after:

```ts
// before
return state.active && (state.pinned || state.held);
// after
return !!state.size && state.active && (state.pinned || state.held);

get size(): ImageSize | undefined { return this.state.get().size; }
setSize(size: ImageSize): void { this.state.update((state) => { state.size = size; }); }
```

`begin()` already returns when not `drawingMode`. `restore()` and `serialize()` keep their `width`, `height` parameters.

- [x] 2. `ImageEditor.ts`:
  - Delete `annotationWidth`, `annotationHeight` and the `annotationDimensions` getter.
  - Marks subscription in the constructor. An unknown size must not change `modified`: a script's `clearAnnotations()` / `undoAnnotation()` would
    otherwise set it to `false`, and closing would then delete the stored marks without a question.

```ts
if (this.restoringAnnotations) return;
const size = this.annotations.size;
if (!size) return;
this.state.update((current) => { current.modified = this.annotations.markCount > 0; });
this.annotationStore.schedule(size.width, size.height);
```

  - Replace `restoreAnnotations()`:

```ts
/** The one place that measures the image. `undefined`: it does not load, or has no raster size. */
private async loadAnnotationDimensions(): Promise<ImageSize | undefined> {
    const url = this.state.get().url;
    if (!url) return undefined;
    try {
        const { width, height } = await getImageDimensions(url);
        return width > 0 && height > 0 ? { width, height } : undefined;
    } catch {
        return undefined;
    }
}

private async restoreAnnotations(): Promise<void> {
    // A known size means the marks in the model are the truth; a later restore() must not replace them.
    if (this.annotations.size) return;
    const size = await this.loadAnnotationDimensions();
    const stored = await this.annotationStore.read();
    if (this.annotations.size) return; // a second restore() finished while this one waited
    if (!size) {
        // Stored marks stay on disk, and closing the page must still ask before they go.
        this.state.update((state) => { state.modified = stored !== undefined; });
        return;
    }
    this.restoringAnnotations = true;
    try {
        const valid = stored ? this.annotations.restore(stored, size.width, size.height) : false;
        this.annotations.setSize(size);
        this.state.update((state) => { state.modified = valid && this.annotations.markCount > 0; });
        if (stored && !valid) void this.deleteInvalidAnnotationsAfterRestore();
    } finally {
        this.restoringAnnotations = false;
    }
}
```

  The `if (!url) return;` of the old method goes away: a page whose source cannot be read at all must also keep `modified` when marks are stored.
  A failed `annotationStore.read()` still rejects (`DraftReadError` is never "no draft"), and the size then stays unknown, so nothing is written.

  - `saveState()`:

```ts
async saveState(): Promise<void> {
    await this.pendingBlobCache;
    const size = this.annotations.size;
    if (size) await this.annotationStore.flush(size.width, size.height);
}
```

- [x] 3. `ImageAnnotationView.ts`: remove `width` and `height` from `ImageAnnotationViewProps`; read the size from the model.

```ts
private get imageSize(): { width: number; height: number } {
    return this.props.model.size ?? { width: 1, height: 1 };
}
```

  `bind` selector before → after: `(state) => ({ state, width: this.props.width, height: this.props.height })` → `(state) => ({ state })`.
  `toImagePoint`, `render` and `renderPaper` use `this.imageSize` in place of the `Math.max(1, this.props.width/height)` expressions.

- [x] 4. `ImageView.ts`:
  - `annotationProps()` no longer spreads `annotationDimensions`; remove `this.annotationView?.update(this.annotationProps())` from the
    `filePath`/`url` binding (the props no longer change).
  - The footer hint is empty while the size is unknown (today it would say "Hold Ctrl to draw"). No new message.

```ts
this.bind(this.model.annotations.state,
    (state) => state.size ? this.model.annotations.drawingMode : undefined,
    (drawing) => {
        hint.textContent = drawing === undefined ? ""
            : drawing ? t("editors.annotationHintDraw", { key: primaryModifier })
                : t("editors.annotationHintView", { key: primaryModifier });
    });
```

- [x] 5. `npm run typecheck`, `npm run lint`, then
  `npm run test:ui -- --area editors/image --test "image:" --with virtual-desktop,git --desktop 2` (the text selects both new prefixes), and
  the changed code path's existing tests in `annotations.test.mjs` by name ("survive application restart", "Duplicating a marked image",
  "Moving a marked image") only if they are changed.

## Concerns (resolved)

| Question | Answer |
|---|---|
| Stored marks, image cannot load | The marks file is not read into the model, not written, not deleted. |
| What `modified` shows | `true` exactly when a marks file exists, from the file and not from the persisted flag (a crash can leave the flag `false`). A newly opened bad file has no marks file: `false`. |
| Close question | The usual "Discard image annotations?". Yes deletes the page's cache files, marks included: the user's choice. No keeps the page. |
| A later restore | The next session measures again and applies the marks. A different image size still deletes them, as today. |
| `restore()` again when the file appears | It measures, then sets the size in the state; overlay, panel and hint follow. Two runs in flight are covered by the two `size` checks. |
| `saveState()` during a restore | The size is set last, in the same synchronous block as the marks, so `saveState()` sees "unknown" and writes nothing. |
| Draft read and size order | Size first would allow drawing before the stored marks are applied, and a flush with no marks would remove the file. |
| `openImageInNewTab` with a 404 URL | `restore()` resolves, the page is added, the viewer shows the alt text. A session-only or Tor 404 already takes the `url`-less path with its toast. |
| Duplicate and move to another window | `saveState()` writes nothing; the marks file is copied (duplicate) or stays under the same id (move). The copy finds the file, so `modified` is `true`. |
| Marks before the size is known | Impossible: `drawingMode` is `false`, so `begin()` returns, the left button pans, Ctrl+Z does nothing. |
| SVG, `naturalWidth` or `naturalHeight` 0 | Size unknown (same rule). Not covered by a test. |
| Panel, hint, crosshair | Panel hidden and no crosshair (both read `drawingMode`); hint empty. `annotationState.mode` is `pan`. |
| Export, copy, open in Drawing | No marks are in the model, so the plain image path runs; for an image that does not load it fails with its own error, as today. |

Existing behaviour that stays (not part of this task): a damaged file repaired while its page is open is not read again, because the page has a
`url` and the watcher only re-reads a page without one; an HTTP image has no watcher; a restored HTTP page that is offline keeps the HTTP `url`,
so the cached bytes are not used. In all three the marks are kept and applied at a later restore.

## Tests

`integration-test/tests/editors/image/unreadable-images.test.mjs` (written; results on the unfixed code, 2026-12-23):

| Test | Before the fix |
|---|---|
| Unreadable image: a damaged PNG opens as an image page where drawing is off | Failed: `pages.openFile` throws "Failed to load image". |
| Unreadable image: a restart with a damaged image page keeps every page and the unsaved text | Failed: the image page comes back as `restore-failed`; the app log has "Failed to save pages on quit: Failed to load image". The unsaved-text check before it passed (guard for EPIC-263). |
| Unreadable image: stored marks survive a session in which the image cannot be read | Failed: the page comes back as `restore-failed`. |
| Unreadable image: an image address that answers 404 opens the viewer page | Failed: no page opens ("Uncaught (in promise) Error: Failed to load image"). |
| Late image: a mark on a file created after opening is stored where it was drawn | Failed: exported picture is 80x64 instead of 64x48 and the image center has no ink (marks in the top-left corner). |

After the fix (2026-12-23): all five pass, 0 skipped. The first test was corrected once: it read the tab instead of the page, because both
carry `data-page-id`.

## Acceptance criteria

- [x] A damaged image file opens as an image page; `pages.openFile` does not throw.
- [x] Quit and restart with such a page logs no save failure and restores every page.
- [x] Stored marks of an image that cannot be read stay on disk, the page is `modified`, and they return when the image can be read.
- [x] An image URL that answers 404 opens a viewer page.
- [x] A mark on an image that appeared after the open has image-pixel coordinates.
- [x] With an unknown size there is no panel, crosshair or hint, and the left button pans.
- [x] The five new tests pass, 0 skipped.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/image/ImageAnnotationModel.ts` | `ImageSize`, `size` state, `setSize`, `drawingMode` needs a size |
| `src/renderer/editors/image/ImageEditor.ts` | `loadAnnotationDimensions`, `restoreAnnotations`, `saveState`, marks subscription; size fields removed |
| `src/renderer/editors/image/ImageAnnotationView.ts` | size from the model, `width`/`height` props removed |
| `src/renderer/editors/image/ImageView.ts` | props call, hint binding |
| `integration-test/tests/editors/image/unreadable-images.test.mjs` | new (written) |

No change needed: `ImageAnnotationStore.ts`, `ImageAnnotationExport.ts`, `ImageAnnotationPanelView.ts`, `ImageAnnotationInteraction.ts`,
`ImageToolbarView.ts`, `annotation-canvas.ts`, `image-pages.ts`, `api/editor-draft-store.ts`, `api/internal/save-window-state.ts`,
`scripting/api-wrapper/ImageEditorFacade.ts`, `uikit/ImageViewport/*`, message catalogs and language packs.
