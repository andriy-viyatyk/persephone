# US-2309: Board bridge — set the page title

## Goal

Let a board name its own plain Persephone page after its binding, persist that name through reload and restart, and restore the manifest name on request. This supports Terminal board BT-122 in [EPIC-231](../../epics/EPIC-231.md).

## Background

- `src/board-shim.ts` composes `createPageApi(...).api` from `src/board-shim/page-api.ts` into `window.persephone`. Page-scoped calls such as `pageState.set` use `HostFrameChannel.request`, `BoardToHostRequests` / `FrameMethod` in `src/ipc/board-bridge/frame-protocol.ts`, and `BoardFrameEndpoint` / `BoardHostRouter` in `src/renderer/editors/board/frame/`. `board-frame-composition.ts` constructs handlers with the owning `BoardEditorModel`. The router checks frame generation and its `mainTrusted` gate checks main frame and board permission. The existing typed RPC needs no new transport.
- `BoardEditorModel` stores `title` and `manifestTitle` in `BoardEditorState`. `initFromBoardRoot()` sets the file basename, folder basename, or board-root basename, then calls `applyManifestTitle()` for a plain board. `refreshManifestTitle()` calls it on `reload()`; `restore()` also calls it. `currentFilePath()` covers both `state.filePath` and `state.sourceLink.filePath`. `applyManifestTitle()` uses `readBoardManifest`, updates `boardDisplayNameEnglish`, and replaces titles it considers owned; an absent `manifestTitle` currently counts as owned. Its asynchronous read can race a later setter. File/folder boards retain their source title.
- `EditorModel.getRestoreData()` and `BoardEditorModel.getRestoreData()` carry editor state, including `title` and `manifestTitle`, into page persistence; reload remounts the frame without replacing the model. `BoardPageStateStore` stores opaque board strings in per-editor cache files and is unnecessary for host title metadata. The title should be available before the frame restores its own state.
- `PageModel.title` delegates to `pageDisplayTitle`; `EditorModel.title` reads editor state, and `PageTabView` displays `editor.displayTitle` as text. `PageWrapper.title` and `PageCollectionWrapper.aiChildren()` expose the title in agent `pages` listings. No separate agent field is needed.
- `src/renderer/editors/board/board-tab-title.ts` localizes a plain board title when it equals the manifest's English name: the tab compares `displayNameEnglish`, and the sidebar compares `boardIdentity.manifestName`. A distinct custom title is shown verbatim; the board localizes its text before calling the setter (Terminal has its own `lang/` catalog).
- `src/renderer/api/types/page.d.ts` declares `IPage.title` readonly; `PageWrapper` has a getter only, and tab/page code has no general user page-rename action. File rename is separate. Existing manifest ownership checks protect a title set by another internal caller; retain that behavior on automatic refresh. An explicit board setter wins on a plain board; clear restores manifest/fallback.
- `src/renderer/editors/board/board-open-content.ts` trims a title and caps it at 200 JavaScript string units. `cleanBoardSessionMessage()` in `src/shared/board/board-browser-session-api.ts` replaces controls, bidi marks, unusual spaces and zero-width characters with spaces, collapses whitespace and trims, with its own 120-unit cap. Reuse its cleaning policy with a 200-unit page-title limit; `openContent` does not currently do the extra cleaning.

## Implementation Plan

- [x] Add `src/shared/board/board-page-title.ts` to own argument validation and the 200-unit page-title cap. Extract the existing character/whitespace cleaning into `src/shared/board/board-display-text.ts`, and reuse it in both cleaners without changing the session cleaner's 120-unit behavior. At the host boundary accept only `string | null`, rejecting other values with `codedError("invalid-argument", ...)`. Replace unsafe characters with spaces, collapse whitespace, trim, then cap at 200 UTF-16 code units without a dangling high surrogate; trim trailing whitespace after truncation. Empty after cleaning means clear. Markup is literal text, not HTML.

  ```ts
  // Before: only the related session-message cleaner exists, with a 120-unit limit.
  cleanBoardSessionMessage(message);
  // After: same cleaning policy, separate page-title cap and null/empty clear.
  const customTitle = normalizeBoardPageTitle(title); // string | undefined
  ```

- [x] Extract manifest-title handling from `src/renderer/editors/board/BoardEditorModel.ts` into `src/renderer/editors/board/model/BoardPageTitle.ts`. Inject editor state, `currentFilePath()`, disposal status and a callback for `boardDisplayNameEnglish`. Move the existing manifest read and `fpBasename` use there, reusing `readBoardManifest` from `src/renderer/api/boards/board-manifest-io.ts`; introduce no manifest parser or board-kind rule elsewhere. Move `BoardEditorState` to a dedicated model state types module if needed to avoid a cycle; use type-only imports and preserve import zones. The model creates the collaborator and delegates init, reload and restore. Extract enough existing code that the roadmap §2.3 `BoardEditorModel.ts` shrinks overall, including imports and wiring. Retain the existing automatic ownership check for legacy pages and update `boardDisplayNameEnglish` even when the visible title is custom.
- [x] Add optional persisted `boardPageTitle?: string` to board editor state. On a valid plain-board set, synchronously update both it and `title` using `state.update`; do not use board-owned `pageState` keys. On clear, remove the field and synchronously restore the cached `manifestTitle` or root basename, then run the same manifest refresh so a changed/missing name resolves to the current trimmed name or basename. Record the actual fallback in `manifestTitle`. When any manifest read completes, re-check disposal, board root and file/folder status; if `boardPageTitle` is present, update only `manifestTitle` and `boardDisplayNameEnglish`, never `title`. Otherwise apply the existing ownership rule so refresh does not overwrite an unrelated title. This final-state check also covers set→clear→set: the clear's read sees the new override and leaves `title` alone. Automatic init/reload/restore refresh keeps a persisted custom title even when `manifestTitle` is absent.

  ```ts
  // Before: init, reload and restore call applyManifestTitle(root, fallback).
  void this.applyManifestTitle(root, fallback);
  // After: the collaborator handles the same refresh and custom-title precedence.
  void this.pageTitle.refresh(root, fallback);
  await this.pageTitle.set(null); // clear, then resolve current manifest or basename
  ```

- [x] File- or folder-opened boards ignore every valid setter call, including clear, and resolve successfully without saving an override or changing the source title. Check `currentFilePath()` and `folderPath` at call time and after asynchronous reads. If restored state has an override on a file/folder board, discard the override without replacing its existing source title. Cover both switch and link-open paths. Each model owns its own state; secondary frames cannot change it.
- [x] Add `"page.setTitle": FrameMethod<{ title: string | null }, void>` to `BoardToHostRequests` in `src/ipc/board-bridge/frame-protocol.ts`. In `src/board-shim/page-api.ts`, add top-level `setPageTitle(title: string | null): Promise<void>` to the existing `api` fragment, calling `hostFrame.request("page.setTitle", { title })`. Existing `src/board-shim.ts` composition exposes it without changing that roadmap §2.3 file. Use existing typed RPC and endpoint; add no correlator, envelope, main-process IPC, or protocol machinery.
- [x] Add `PageTitleBridge` in `src/renderer/editors/board/frame/page-title-bridge.ts`, constructed in `board-frame-composition.ts`, to call the owning model's collaborator. Register it in `board-host-router.ts` with `mainTrusted` and the existing typed `request` helper; `BoardFrameSession.isCurrent` checks stale generations before dispatch. A successful promise means the state update and, for clear, current manifest read completed. Preserve existing RPC lifecycle/trust failure behavior. No additional board permission beyond trust is required. Callers should await consecutive operations when ordering matters.

  ```js
  // Before: no title request exists on the composed page API.
  // After:
  await persephone.setPageTitle("Terminal — Local");
  await persephone.setPageTitle(null); // current manifest name or board folder basename
  ```

- [x] In `src/shared/board-bridge-version.ts`, append a history line and bump `1.70.0` → `1.71.0`. Add an entry to the API table in `assets/guides/boards/bridge-integration.md`, documenting signature, Promise behavior, trust/main-frame restriction, sanitization and limit, clear semantics, restart/reload persistence, file/folder no-op and minimum bridge version. Explain that the custom title is displayed as plain text; localize it in the board. Add a short cross-reference in `assets/guides/boards/bridge-state.md` distinguishing editor-state title metadata from `persephone.pageState`.
- [x] During the implementation run, execute `npm run typecheck`, then `npm run lint`, then `npm run build-prod`, then `npm run guides:check`, one at a time. Typecheck, lint, and build-prod passed; guides:check was attempted but could not start esbuild because the sandbox returned `spawn EPERM`. No unit tests were added.
- [ ] Claude's live checks after implementation: set/replace, sanitization and over-limit inputs, invalid type rejects, null/empty clear including a renamed manifest, reload and restart persistence, agent `pages` shows the title, a file-opened board no-op, and untrusted/secondary frame refusal. Codex cannot start Persephone.

## Concerns

- Manifest reads and explicit calls can overlap: re-check the live state and identity when a read completes. A read failure or absent name leaves clear at the board-root basename without reviving a stale override.
- The 200 limit matches `openContent`'s cap; this API additionally removes unsafe display characters. A title is not a filesystem name. Closing the page removes its persisted editor state.

## Acceptance Criteria

- [ ] A trusted board main frame can await `persephone.setPageTitle` to set a clean, bounded plain-text title for its own plain board page; invalid argument types reject, and secondary or untrusted frames cannot set it.
- [ ] The last custom title survives reload and restart, appears in the tab and agent `pages` listing, and remains isolated per page. Null, empty or whitespace-only input clears it and restores the current manifest name or root basename, including after manifest rename or removal.
- [ ] File- and folder-opened boards retain their source titles; valid calls are no-ops. On manifest-read completion, an existing custom title remains unchanged while the cached manifest title is updated; without a custom title the existing ownership rule applies.
- [ ] Existing session-message cleaning remains unchanged; bridge history and boards guide describe the API. Claude's live checks and the sequential typecheck, lint, build-prod and guide checks pass when implemented; no unit tests are added.

## Files Changed

| Planned file | Change |
| --- | --- |
| `src/shared/board/board-page-title.ts`, `src/shared/board/board-display-text.ts`, `src/shared/board/board-browser-session-api.ts` | Host-side normalization and reuse existing display-text cleaning without changing session behavior. |
| `src/renderer/editors/board/model/BoardPageTitle.ts`, optional board state types module, `src/renderer/editors/board/BoardEditorModel.ts` | Extract manifest handling; own persisted override and race-safe precedence; shrink the model. |
| `src/ipc/board-bridge/frame-protocol.ts`, `src/board-shim/page-api.ts` | Typed request and top-level board API. |
| `src/renderer/editors/board/frame/page-title-bridge.ts`, `src/renderer/editors/board/frame/board-frame-composition.ts`, `src/renderer/editors/board/frame/board-host-router.ts` | Connect gated frame route to owning model. |
| `src/shared/board-bridge-version.ts`, `assets/guides/boards/bridge-integration.md`, `assets/guides/boards/bridge-state.md` | Version history and author documentation. |
| `doc/tasks/US-2309-board-page-title/README.md`, `doc/active-work.md`, `doc/epics/EPIC-231.md` | This plan and task links. |

**Files with no changes:** `src/renderer/editors/board/board-tab-title.ts` (its existing manifest-name localization leaves a distinct custom title as given), `src/board-shim.ts`, `src/renderer/api/pages/PageModel.ts`, `src/renderer/scripting/api-wrapper/PageWrapper.ts`, `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts`, `src/renderer/editors/board/model/BoardPageStateStore.ts`, transport primitives, main-process IPC, terminal host/service/build files, and unit tests.
