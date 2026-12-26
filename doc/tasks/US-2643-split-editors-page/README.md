# US-2643: Split `editors.md`

Part of [EPIC-286](../../epics/EPIC-286.md).

## Goal

A reader finds an answer about the editor system in one page of 10 to 30 KB, and what that page says matches the source.

## Background

`doc/architecture/editors.md` is 110 KB (981 lines). The rules of the split are in the epic. All owner modules are under
`src/renderer/editors/`, `src/renderer/api/boards/` and `src/shared/board/`.

## Map: old section to new page

New folder `doc/architecture/editors/`. Old line numbers in brackets. Sizes are estimates.

| New page | Question it answers | Old content | Size |
|---|---|---|---|
| `editors.md` (router) | Which page? | Overview [3-13], the factory paragraph [15-17], a question table | 3 KB |
| `editors/catalog.md` | Which editors exist, and what is special about one? | Editor Catalog table and count [19-53], REST Client and Toolset notes [54-57], image pipe and URLs [86-89], Log View text and entries, Grid column identity [125-204], Link editor serialization [939-946] | 12 KB |
| `editors/models.md` | What is an editor model: host, trait, icon, title, tab menu? | EditorModel [274-336], TextHostEditorModel [337-392], Editor icons, titles, tab menu [393-455], Text content host [456-461], CONTENT_HOST_TRAIT [485-506] | 14 KB |
| `editors/rendering.md` | How are views, Monaco, Markdown/Mermaid safety and image export done? | Rendering, Monaco hosting [205-273], Markdown and Mermaid security [462-484], IImageExport [507-535] | 13 KB |
| `editors/registration.md` | How is an editor registered, constructed, scripted, added? | EditorModule, construction paths, facades, categories [579-700], Folder structure [875-887], EditorRegistry API, Adding a New Editor [954-981] | 11 KB |
| `editors/switching.md` | Which editor opens a file or folder, and how does a switch work? | Owner-Orchestrated Switching [536-578], Editor Resolution [701-744], Editor Switching, content detection [888-938] | 10 KB |
| `editors/custom-editor-boards.md` | How does a board claim a file or folder? | Custom-Editor Boards, Non-Local Sources [745-816], Bundled board exception [947-953] | 13 KB |
| `editors/content-host-boards.md` | How does a board edit Persephone's document? | Content-Host Boards [817-845] | 11 KB |
| `editors/board-editor.md` | What does the board editor own: frames, views, AiVision? | Unique parts of the Board editor and TypeScript notes [58-61], AiVision [90-99], frame channels [101-117], clipboard [118-123, link only], secondary views and shared state [846-874] | 12 KB |
| `editors/board-info-and-hub.md` | What are Board Info and the Tools & Editors hub? | Board Info [62], Git part of Board Info [74-80], hub [66-68, 84] | 8 KB |

Moved to a page that is not new: the screenshot rule [82] goes to `board-catalogs.md` (catalog content; that page now
points to `editors.md` for it, so the pointer changes to `editors/board-info-and-hub.md` for the Board Info screen only).

## Repetitions and history to remove

- [64], [70], [72] Published catalog, source priority and Git engine: already in `board-catalogs.md` ("Published boards",
  "Sources", "Git catalog and checkout"). Keep a link.
- [52], [66], [84] The hub is described three times: merged into one.
- [58] Isolation, bridge and theme of the board iframe: already in `boards.md` and `board-bridge.md`. The theme
  shortcuts, the automation target and the placeholder views stay.
- [60] Board TypeScript projects: keep only what `board-bridge.md` does not say.
- [94-99] `token` / `incarnation`: already in `board-bridge.md`. Keep a link.
- [101-117] The protocol is in `board-bridge.md`; the list of model owners under `editors/board/model/` stays.
- [118-123] Clipboard: already in `board-bridge.md`. Link only.
- [760-762], [947-952] Bundled board trust and Disable: already in `boards.md` "Bundled boards". One sentence and a link.
- [538-543] and [907-912] Two switching texts: joined.
- History: "Draw" in the editor list [342], "no external `registry.ts`" [974-975], "template: `MonacoEditor`" [824],
  "The env-vars, file-diff, and board editor bodies are native" [232].

## Wrong or outdated statements (old line, source, correction)

| # | Line | Page says | Source says | Correction |
|---|---|---|---|---|
| 1 | 21 | 28 classes, 32 ids | `register-editors.ts` has 29 rows, plus restore-only ids | 29 registered ids; explorer, boards, clipboard, draw-view restore only |
| 2 | 23-52 | Table has `compare`, lacks `mneme-config`, `restore-failed` | `CompareEditor` is a `VanillaView` used by `PageContentView`, not registered; the other two are registered | Fix rows |
| 3 | 46, 667 | `VideoEditorModel` | `video/`: `VideoEditor` | Rename |
| 4 | 37, 46 | Image lacks `.jpeg`; video lists `.hls` | `editor-matchers.ts` `IMAGE_EXTENSIONS`, `VIDEO_EXTENSIONS` | Copy the lists |
| 5 | 56 | link parsed in `parsers.ts` | `content/builtin-schemes.ts` registers `persephone-toolset` | Fix |
| 6 | 58 | Board editor survives navigation | `BoardEditorModel`: only while busy (`keepAliveOnNavigation`) | Fix |
| 7 | 58 | message `board:setStatusText` | frame event `statusText.set` | Fix |
| 8 | 84 | hub has a Repositories tab | `ToolsHubView`: Editors, Tools, Site extensions, Search; repositories are the left list of Search | Fix |
| 9 | 84 | name filter only on Editors | every tab has the filter, one value per tab | Fix |
| 10 | 84 | popover size in `editor-categories-popover-size` | `settings-schema.ts` moves it to UI preferences `editor-categories-popover-width` / `-height` | Fix |
| 11 | 210, 218 | `EditorToolbar`, `ContentHostFooter`, `BoardToolbar` view | `EditorToolbarView`, `EditorStatusBarView`, `BoardToolbarView` | Rename |
| 12 | 228-230 | miss fails in `attachEditorToPage`; a guard on `createEditorFromFile` does not cover it | `editor-factory.ts` `createEditorSync` throws inside `createEditorFromFile`, so that guard covers it; only the view load is later | Fix |
| 13 | 251 | Compare writes through two methods `setValue`, `setDiffValues` | `CompareEditor` uses `setDiffValues` and `resetDiffValues` | Fix |
| 14 | 297-311 | `dispose(): void`; `editorId: string` | `dispose(): Promise<void>` | Fix |
| 15 | 342 | text-bearing list includes Draw | Draw is the Excalidraw board | Remove |
| 16 | 435 | tab items built in `PageTab.ts`, same for every editor | `PageTabView.handleContextMenu` with `tabMenuAvailability`; a locked board page shows editor items only | Fix |
| 17 | 532 | view calls `setCaptureElement` | `HtmlEditor.attachViewPort`, `port.captureRect()` | Fix |
| 18 | 538-541 | the switch always creates the editor with `createEditor` | `editor-switch.ts` runs a strategy; `createEditor` is the host-transfer one | Fix |
| 19 | 555 | non-text editors: plain create+swap | `rebuildOverFileStrategy` builds the target over the file path | Fix |
| 20 | 579-597 | `EditorModule` lacks `restoreFromDescriptor` | `editorRegistry.ts` | Add |
| 21 | 607, 615-617 | row has `name`, `capabilities?` | row has `nameKey`; capabilities come from `PLATFORM_CAPABILITIES` | Fix |
| 22 | 623-625 | open flow restores the host, then constructs | constructs and adopts first, `restore()` follows | Fix |
| 23 | 654-674 | facade table | `register-editor-facades.ts` also has Board, BoardInfo, Toolset, ToolsHub, MnemeConfig, MnemeRoot | Add rows |
| 24 | 678-683 | only six facades have `elements` / `highlight` | all facades that extend `ElementEditorFacade` (all but Link and Generic) | Fix |
| 25 | 687-689 | switch projection in `editor-switch-options.ts` | both callers use `editorCatalog.switchOptions`; that file is the open-with list | Fix |
| 26 | 757-758, 821 | two `editorKind` values | `BOARD_EDITOR_KINDS`: `simple`, `content-host`, `stream-host` | Add `stream-host` with link |
| 27 | 780-781 | board ties follow registry order | `compareBoardEditorPriority`: local board, then source order | Fix |
| 28 | 813 | `getFilePath()` always gives a local path | a session-only page refuses the copy (`BoardContentFile`); a plain board gets `undefined` | Add the exceptions |
| 29 | 822 | `getBoardEditorAssociation` | `createBoardEditorAssociation` (`board-manifest-schema.ts`) | Rename (also 859) |
| 30 | 825 | model composes `_host` and registers the trait | `ContentHostSlot` does both | Fix |
| 31 | 828 | every restore failure sets `contentHostError` | `DraftReadError` is thrown (restore-failed page) | Add |
| 32 | 831 | `findCompatibleEditors` returns built-ins plus this board | returns built-ins only; `EditorCatalog` adds the board | Fix |
| 33 | 834 | footer text in `BoardEditorState.statusText`, `FooterStatus` view | `BoardFrameChrome.state.statusText`; `BoardEditorView` updates one text node | Fix |
| 34 | 836 | `PagesPersistenceModel` uses the factory | registry calls `boardModule.restoreFromDescriptor`, which uses it | Fix |
| 35 | 836 | switch candidates also honor `editorSources: "any"` | `BoardEditorSource.switchCandidates` offers a simple board only for a local path | Fix (possible source bug) |
| 36 | 863, 867 | frame `boardId` | `frameSessionId` | Rename |
| 37 | 873 | `board:log` message | frame events `log` and `error` | Fix |
| 38 | 957, 960 | `register(module)`, "registered modules" | takes `EditorDefinition` | Fix |

## Sections: checked or only moved

Statements checked: 39 were wrong and are corrected (the table above, and number 39: `PageCollectionWrapper.addEditorPage`
does not pass "four arguments"; it passes no editor settings). The statements found correct were not counted.

Checked against the source: catalog table (`register-editors.ts`, `editor-matchers.ts`), rendering (`AsyncEditorView`,
Monaco hosts), EditorModel, TextHostEditorModel, ContentHostSlot, trait, icons, tab menu, IImageExport (HTML capture,
preview protocol, image export), switching and resolution (`editor-switch*`, `editor-catalog`, `editorRegistry`,
`host-transfer`), factory, facades, custom-editor claims and masks, content-host boards, frame flush, secondary views,
board log, hub tabs and filter.

Checked only in part (names and main claim): Grid column identity and codecs, Log View text, Mermaid options and Markdown
sanitizer, image annotations, shared state, status bar catalog, Board Info screen. In phase 2 their names were checked
(`symbols.mjs`) and the values a search settles (grid column and row limits, annotation cache name, Mermaid security level).

Only moved: screenshot caching and ZIP exclusion, Git section of Board Info, Board TypeScript project behavior, the DrawIO
reference board (not in this repository).

## Implementation plan

- [x] Script that copies the line ranges of the map into the new pages
- [x] Apply the corrections, remove repetitions, add page intros, fix relative links
- [x] Router `editors.md`
- [x] Links in `boards.md`, `board-catalogs.md`, `state-management.md`, `standards/editor-guide.md`
- [x] `coverage.mjs` with `account/editors.tsv`, then `node scripts/docs-check.mjs`

## Concerns

- #35 may be a source bug, not a document error. The page will say what the code does.
- The screenshot rule moves into `board-catalogs.md`, a page outside the new folder.

## Results

Old page: 981 lines, 109,948 bytes, 735 lines counted by `coverage.mjs`: 651 kept, 51 reworded, 9 moved, 24 removed,
0 without an account.

| Page | Bytes |
|---|---|
| `editors.md` (router) | 2,177 |
| `editors/catalog.md` | 12,708 |
| `editors/models.md` | 14,699 |
| `editors/rendering.md` | 13,356 |
| `editors/registration.md` | 11,255 |
| `editors/switching.md` | 10,225 |
| `editors/custom-editor-boards.md` | 15,210 |
| `editors/content-host-boards.md` | 11,245 |
| `editors/board-editor.md` | 10,965 |
| `editors/board-info-and-hub.md` | 5,875 |

Pages outside the folder that got text: `board-bridge.md` 16,848, `board-catalogs.md` 18,540.
`docs-check` reports two failures that come from this split, both in pages of other tasks (listed below).

## Acceptance criteria

- Every page is under 40,000 bytes, none under 5 KB except the router (at most 3.5 KB).
- The coverage script reports 0 lines without an account; `docs-check` reports no failure in these files.

## Files changed

| File | Change |
|---|---|
| `doc/architecture/editors.md` | becomes the router |
| `doc/architecture/editors/*.md` (9 files) | new |
| `doc/architecture/boards.md`, `state-management.md`, `doc/standards/editor-guide.md` | links |
| `doc/architecture/board-bridge.md`, `board-catalogs.md` | facts that the old page had and they lacked; screenshot rule; link |

No source file changes.

## Links for the last pass

Old link -> new link, relative to the file that holds it.

Broken now (`docs-check` fails):

- `doc/architecture/text-documents.md:22`, `editors.md#custom-editor-boards` -> `editors/content-host-boards.md`
- `doc/architecture/secondary-views.md:372`, `editors.md#board-secondary-views--shared-state` -> `editors/board-editor.md#board-secondary-views--shared-state` (link text too)

Work, but should point to the answer:

- `doc/architecture/scripting/editor-facades.md:136`, `../editors.md` -> `../editors/registration.md`
- `doc/architecture/content-pipeline.md:323`, `./editors.md` (general, can stay)
- `doc/architecture/key-files/editors-core.md:3`, `key-files/editors.md:3`, `../editors.md` (general, can stay)
- `doc/architecture/overview.md:194`, `editors.md` -> `editors/board-info-and-hub.md#tools--editors-hub`
- `doc/architecture/overview.md:307`, `editors.md` (general, can stay)

Anchors that new pages use in other split pages: `board-content-delivery.md#board-stream-host-delivery`
(`editors/content-host-boards.md`). `secondary-views.md` is linked without an anchor (`editors/board-editor.md`).

## Second reading

The "checked only in part" and "only moved" sections, and the text added to `board-catalogs.md` and `board-bridge.md`.

| Page | Old statement | Correction | Source symbol |
|---|---|---|---|
| `catalog.md` | Board Info reached from an "update toast" | No such toast; removed | callers of `openBoardInfo`, `openBoardInfoPage` |
| `board-info-and-hub.md` | The same | Removed | the same |
| `catalog.md` | Unmatched column settings are discarded | Not applied; dropped at the next column change or new delimiter or header row | `GridColumnSettings.apply` / `remember` / `forget` |
| `rendering.md` | Only local and untrusted Markdown origins | Adds `routed`, and the origin the Markdown view passes | `bodyOrigin`, `MarkdownOrigin` |
| `board-bridge.md` | A refresh records a renderer event | Only when the shape changes | `AiVisionBridge` |
| `board-bridge.md` | Project released at last Monaco page; compiler options not applied | The loaded files are released; `resolveJsonModule` and `outDir` choose files | `release`, `readConfig` |

Unchecked:

- DrawIO reference board (not in this repository).
- `catalog.md`: how `json-source.ts` and `csv-source.ts` compare and keep the source pieces.
- `board-editor.md`: job reaping per sink, CDP details of frames-as-tabs, scaffolding of `CLAUDE.md`.
- `board-info-and-hub.md`: confirmations and page release of Git switch and discard, pull-request result links, repository menus of the hub.
