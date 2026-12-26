# US-2645: Split the smaller oversized pages

Part of [EPIC-286](../../epics/EPIC-286.md).

## Goal

`content-pipeline.md`, `capabilities.md` and `model-view-pattern.md` are each under 40,000 bytes, keep their main
subject, give their second subject to one new page beside them, and say what the source does today.

## Background

| Page | Lines | Bytes |
|---|---|---|
| `doc/architecture/content-pipeline.md` | 652 | 53,800 |
| `doc/architecture/capabilities.md` | 473 | 40,592 |
| `doc/standards/model-view-pattern.md` | 758 | 42,836 |

These three pages do not become routers. Text moves as it is; only the corrections and repetitions below change it.

## Implementation plan

### 1. Map: content-pipeline.md

| Section (old lines) | New page |
|---|---|
| Overview, Registry layout, `!` in names, Board provider registrations, Board tree providers (1-94) | stays |
| 3-Layer Pipeline, Layers 1-3, Open Handler (95-227) | stays |
| Content Pipe: read flow, live stage status, write flow, archive entries, conditional capabilities (228-331) | stays |
| Following moved file sources (332-359) | `text-documents.md` |
| Missing providers and recovery (360-377) | `text-documents.md` |
| Built-in Providers to Built-in Transformers, including board delivery and media editor (378-482) | stays |
| Text document: drafts, source state and save, encryption (483-569) | `text-documents.md` |
| Encoding Detection (570-593), Pipe Serialization (594-610) | `text-documents.md` |
| Key Files (611-646) | removed (key-files pages own rows) |
| Related Documentation (647-652) | stays, plus `text-documents.md` |

`doc/architecture/text-documents.md`, about 13 KB, in this order: pipe and document, drafts, source state and save,
encryption, encoding detection, moved files, missing providers, pipe serialization.
`content-pipeline.md`, about 38 KB.

### 2. Map: capabilities.md

| Section (old lines) | New page |
|---|---|
| Ownership and clients (1-60) | stays |
| Platform `open` capabilities (61-69) | `platform-capabilities.md` |
| Snapshot/trust/resolution, invocation, board link handlers, where one call goes, method routing, add a provider (70-248) | stays |
| Platform-owned `audio@1` methods (249-317) | `platform-capabilities.md` |
| `terminal@1` (318-343) | `platform-capabilities.md` |
| Lines 344-373 (how an `open` request reaches a board, intent lifecycle, diagram) | stays, under Method routing. They sit in the terminal section but are not about terminals |
| Deadlines and errors, legacy wrappers (374-427) | stays |
| `certificate.view`, `theme.edit` (428-473), with their `<a id>` anchors | `platform-capabilities.md` |

`platform-capabilities.md` about 12 KB, `capabilities.md` about 29 KB.

### 3. Map: model-view-pattern.md

| Section (old lines) | New page |
|---|---|
| Overview, chrome shapes, when to use, core classes, steps, driver, ports, Vanilla lifecycle (1-289) | stays |
| Update and event hazards, binding, props pump, callbacks, selectors, dynamic children, update contract (290-500) | `vanilla-views.md` |
| Virtualized DOM views, Direct-DOM checklist (501-599) | `vanilla-views.md` |
| Explicit model lifecycle (600-610), Choosing a boundary intro (611-617) | stays |
| Hosting an imperative widget (618-650) | `vanilla-views.md` |
| Derived values, lifecycle summary, native update constraint (651-708) | stays |
| Deferred work and focus (709-732) | `vanilla-views.md` |
| Examples, Benefits, Anti-patterns (733-758) | stays |

`doc/standards/vanilla-views.md` about 25 KB, `model-view-pattern.md` about 18 KB.

### 4. Corrections: content pipeline

| Old line | Says | Source says | Correction |
|---|---|---|---|
| 352 | `watchSourceMove()` | `watchPipeSource()` in `content/source-watch.ts` | rename |
| 334 | `PathWatchService` | no such name in `main/os/path-watch-service.ts` | "the path watch service" with the path |
| 378-390 | provider table | `content/registry.ts` also registers `data` and `mneme` (`DataUrlProvider`, `MnemeProvider`) | add rows: `data` decodes a data URL, not writable, no watch; `mneme` writable, watches the resource, raises `SourceWaitingError` when not connected, `stat` gives size and mtime |
| HttpProvider row | re-fetches on each read | `HttpProvider.readBinary` keeps the first full read; `createReadStream` fetches again; `clone()` starts empty | say that |
| 327-331 | writable only if all transformers implement `write` | `ContentPipe.writable`: provider writable and no transformer has `writable === false` | say that |
| Layer 3 actions | `capability.ts` invokes `image.edit` and `http.request.open` | it also runs board link handlers (`capabilities.invokeLinkHandler`) | add |
| ~486 | `setSource()` is the only writer of pipe, `filePath`, title, `sourceLink` | `TextFileModel.setPipe`, `applyRestoreData`, `readSource`, `renameFile`, `saveFile` also write some of them | "a change of the document's source goes through `setSource()`" |
| ~144 | "accepts the any URL whose scheme is currently registered" | `validatePipelineOpenInput` in `open-url-validation.ts` | fix the sentence |

### 5. Corrections: capabilities

| Where | Says | Source says | Correction |
|---|---|---|---|
| invocation diagram, owner table, "no audio or service-supervisor special cases" | backends are board service and audio | `capability-backend-registry.ts` also registers `main/terminal/terminal-backend.ts` | add terminal |
| Method routing, `call` and `channel` rows | platform case is audio devices | terminal `shells`/`sessions` are calls, `open`/`attach` channels (`PLATFORM_TERMINAL_METHODS`) | add |
| "A page intent does not propagate its parent chain back to main" | always | `CapabilitiesClient.invokeOutcome` sends `parentRequestId` for the legacy `capabilities.invoke()` from a page; only the port path (`main/board-host/rpc/capabilities.ts`) has no parent | limit the sentence to the port path |
| Platform `open` capabilities | list of bundled declarations | `assets/boards/terminal/board-manifest.json` declares `terminal.session` (priority 40, `alwaysOpensNewPage`) | add |
| `certificate.view` | `title` is the page hostname | `BrowserSitePermissionsModel.viewCertificate` uses "Certificate" for a private source session | add |
| Add a main-owned provider | `main/<name>-service.ts`, `main/<name>-backend.ts` | files are in area folders (`main/media/`, `main/terminal/`) | `main/<area>/...` |
| theme section | backticked anchor id | not a source symbol | write it without backticks |

### 6. Corrections: model-view

| Old line | Says | Source says | Correction |
|---|---|---|---|
| 69-72 | `state.subscribe((next) => ...)` | the listener without a selector gets no argument (`TOneState.subscribe`) | read `state.get()` in the listener |
| 82-89 | statements directly in a class body | does not compile | put them in a method |
| 97-116 | no constructor; `driver.dispose()` in `onDispose` | base constructor is protected; `onDispose` is skipped for a view never mounted | public constructor with `this.own(() => this.driver.dispose())`, as Step 3 does |
| 138 | `model.playNext` | no such member | `model.handleClick` |
| 207-208 | `this.listen("click", fn)` | `listen(target, type, listener)` | pass `this.root` |
| 388 | DataGrid uses a deferred `onModel` channel | `DataGridProps.onGrid` | `onGrid` |
| 408-409 | "The A documented example" | broken sentence | "A documented example is" |
| 432, 437, 461 | `state.ts` line anchors 74-95, 18-40 | `subscribe` is at 99-115, `compareSelection` at 30-42 | link the file and name the symbol, no line numbers |
| 452, 463, 466, 493 | line anchors in `PagesView.ts`, `PageTabsView.ts`, `vanilla-view.ts` | stale | same |
| 669-672 | `setProps` returns if `props.items === this.props.items` | `setPropsInternal` assigns `this.props` before `setProps`, so the test is always true and nothing is ever derived | keep the last input in a field and compare with it |
| 684-685 | 3 header cells, 4 separator cells | table | fix |
| 727-728 | `revealVersion` | no such name (`revealSignal`) | "a monotonic command value" without the name |

The other examples (Step 1, Step 2, Step 3 apart from `listen`, the bind examples, `ownSubscription`) are compared with
the class signatures again in phase 2, after the text has moved.

### 7. Checked and only moved

| Section | Status |
|---|---|
| Registry layout, scheme lists, reserved schemes, parser order, resolvers, open handler, `rebuild-pipe.ts` | checked against `src/renderer/content/`, `scheme-registry.ts`, `open-url-validation.ts` |
| Read/write flow, status, archive entries, write sessions, operation policy | checked against `ContentPipe.ts`, archive service, `durable-file.ts`, `board-pipe-constants.ts` |
| Moved files, missing providers, built-in providers and transformers | checked against `source-watch.ts`, `path-watch-service.ts`, providers, `registry.ts` |
| Drafts, save states, encryption, encoding detection, serialization | checked against `TextFileModel.ts`, `TextFileIOModel.ts`, `EditorDraftStore`, `text-encoding.ts` |
| Board stream-host, board content resources | checked (range answers, limits, permission and network rules) |
| Media editor delivery, board tree provider details, `TransferRun` phases | only moved: names exist, behaviour not traced |
| Capability ids, resolution, client, limits, error codes, deadlines, dispatcher, channel resume | checked against `shared/capability-*.ts`, `capability-router`, `BoardCapabilityDispatcher.ts`, `call-tools.ts` |
| `audio@1`, `terminal@1`, `certificate.view`, `theme.edit` | checked against their services and validators |
| Audio echo-reference processing, hidden window lifecycle, "Where one call goes" chains, legacy projection detail | only moved: symbols exist, chain not traced line by line |
| Core classes, lifecycle, dispose order, `update`, selectors, callbacks, driver | checked against `model.ts`, `state.ts`, `vanilla-view.ts`, `DataGridView.ts`, `PageTabsView.ts` |
| Ports, `KeyedList`, `SubtreeSwap`, `fillSlot`, `DepsGate`, `dom-props.ts` | checked against their files |
| Chrome shapes, virtualized views, direct-DOM checklist, deferred-work behaviour, examples table | only moved: class names exist, behaviour not traced |

### 8. Repetitions and history

- content-pipeline: the `sourceLink` / `setSource` rule appears in the Open Handler and in the text document section;
  keep it in `text-documents.md` and link to it.
- model-view: line 427 repeats the sentence before it; remove. Lines 217-218, 222-224 and 600-606 say the driver
  lifecycle three times; keep the fullest one (600-610) and shorten the other two to what only they say.
- capabilities: drop "(1.4.0+)" on the ai-vision resolver.

### 9. Phase 2 steps

- [x] Create `text-documents.md`, `board-content-delivery.md`, `platform-capabilities.md`, `vanilla-views.md`.
- [x] Move the text by script, apply sections 4-6 and 8.
- [x] Update inbound links: `state-management.md`, `board-services.md`, `coding-style.md`, `component-guide.md`,
      `uikit/CLAUDE.md`, `doc/README.md`.
- [x] `coverage.mjs` (0 unaccounted) and `node scripts/docs-check.mjs`.
- [x] Compile the examples of the two model-view pages against the real classes (temporary `tsconfig` extending the
      repository's, with and without `strictNullChecks`): no error in the example files.

### 10. Result

Change to the plan: a second new page of the content pipeline, `board-content-delivery.md` (board provider and scheme
registrations, board tree providers, stream-host delivery, content resources, media editor delivery).

| Page | Lines | Bytes |
|---|---|---|
| `content-pipeline.md` | 325 | 29,926 |
| `text-documents.md` | 179 | 13,180 |
| `board-content-delivery.md` | 131 | 9,203 |
| `capabilities.md` | 326 | 29,136 |
| `platform-capabilities.md` | 156 | 12,283 |
| `model-view-pattern.md` | 401 | 18,354 |
| `vanilla-views.md` | 369 | 25,683 |

| Old page | Non-empty lines | Kept | Reworded | Removed |
|---|---|---|---|---|
| content pipeline | 510 | 464 | 13 | 33 (Key Files table) |
| capabilities | 394 | 378 | 16 | 0 |
| model-view pattern | 584 | 552 | 32 | 0 |

One correction beyond sections 4-6: the `TComponentState` example named the whole state `value` and then wrote it into a
field. Section 7 says which sections were checked and which were only moved.

### Links for the last pass

- `doc/architecture/text-documents.md:22`: `editors.md#custom-editor-boards` -> the page of the editors folder that now
  holds the custom editor content bridge
- `doc/architecture/scripting/app.md:51` (`theme.edit` route): `../capabilities.md` -> `../platform-capabilities.md#well-known-capability-themeedit`
- `doc/architecture/scripting/runner.md:206` (following moved sources): `../content-pipeline.md` -> `../text-documents.md#following-moved-file-sources`
- `doc/architecture/platform-capabilities.md:125`: `browser-editor.md` ("certificate flow") -> the page of the browser folder that now holds the certificate flow
- `doc/architecture/pages/page-model.md:71`: `../content-pipeline.md` ("source state") -> `../text-documents.md#source-state-and-save`
- `doc/standards/how-to-add.md:178`: `content-pipeline.md` (a board declares its provider) -> `board-content-delivery.md#board-provider-and-scheme-registrations`
- `doc/agents-common.md:301`: also name `text-documents.md`
- `doc/architecture/overview.md`, `doc/architecture/key-files/`: entries for the four new pages

## Concerns / Open questions

1. Noticed in source, not fixed here: `TranscriptToolbarContributionView.onUpdate` compares `props.controller` with
   `this.props.controller`, which `VanillaView.update` has already replaced, so the reset never runs.

## Acceptance criteria

- The seven pages exist, each under 40,000 bytes.
- `coverage.mjs` reports 0 unaccounted lines for each old page.
- `node scripts/docs-check.mjs` passes, apart from links listed for the last pass.
- Every correction in sections 4-6 is applied.

## Files that need no change

Source code, `doc/architecture/data-files.md` (its anchor stays).

## Files changed

| File | Change |
|---|---|
| `doc/architecture/content-pipeline.md` | second subject moved out, corrections |
| `doc/architecture/text-documents.md` | new |
| `doc/architecture/board-content-delivery.md` | new |
| `doc/architecture/capabilities.md` | second subject moved out, corrections |
| `doc/architecture/platform-capabilities.md` | new |
| `doc/standards/model-view-pattern.md` | second subject moved out, corrections |
| `doc/standards/vanilla-views.md` | new |
| `doc/architecture/state-management.md`, `doc/standards/coding-style.md`, `doc/standards/component-guide.md`, `doc/architecture/board-services.md`, `doc/README.md`, `src/renderer/uikit/CLAUDE.md` | links |

## Second reading

The sections that section 7 lists as only moved, compared with the source.

| Page | Old statement | Correction | Source symbol |
|---|---|---|---|
| `board-content-delivery.md` | each file link of a board tree must use a scheme of the board | files and folders, and no credentials | `ProxyTreeProvider.assertOwnedHref` |
| `board-content-delivery.md` | the host watches the root and the folders expanded in each Explorer | also the folder a folder page shows | `CategoryViewModel.subscribeWatch` |
| `board-content-delivery.md` | video, image and text editors all take changes, recovery and moves | the video editor takes recovery only | `VideoStreamSession.installRecoveryWatch` |
| `board-content-delivery.md` | `source-watch.ts` reuses `source-recovery.ts` | it does not import it; the editors report errors through it | `watchPipeSource`, `reportProviderError` |
| `board-content-delivery.md` | a recording opens when requested by the user | only with `openPlayer` and without a warning | `WindowRecordingModel.finish` |
| `board-content-delivery.md` | closing the recording page deletes the file | navigating it away does too | `VideoEditor.dispose` |
| `content-pipeline.md` | the entry point leaves out an item transferred onto itself | `runTreeTransfer` does; `TreeTransfer` does not | `runTreeTransfer`, `itemsToBring` |
| `platform-capabilities.md` | capture key list; a source stops after its final subscriber | key also has the cancellation request; a loopback reference keeps the source | `CaptureSourcePool.sourceKey`, `releaseSource` |
| `platform-capabilities.md` | echo cancellation applies to captures without the reference request | default speech captures only | `CaptureSourcePool.requestStreamNow` |
| `vanilla-views.md` | `RenderGridModel` owns the pooled elements | `RenderGrid` owns them | `RenderGrid.pool` (`av-render-grid`) |
| `vanilla-views.md` | dirty scopes are `cells`, `rows`, `columns`, `all` | also `fromRow` | `RerenderInfo` (`av-render-grid`) |
| `model-view-pattern.md` | `TextChromeView` owns an editor overlay | it has none | `TextChromeView.buildBranch` |
| `model-view-pattern.md` | `MicrophoneAudioSection` view | class name is `MicrophoneAudioSectionView` | `MicrophoneAudioSectionView` |

No difference found: "Where one call goes" (all three chains), the legacy projection, the hidden window lifecycle,
`TransferRun` phases, deferred work and focus.

Still unchecked (not settled from the source):

- `vanilla-views.md`, direct-DOM checklist: it is mostly rules; "the existing interaction signal" for an embedded frame
  was not traced.
- `vanilla-views.md`, virtualized views: how `MeasuredRowGrid` feeds measured heights back was read from its type
  declarations only.
- `capabilities.md`, legacy wrappers: that `persephone.capabilities.list()` has the same result shape as before
  (the source has no earlier shape to compare with).
- `platform-capabilities.md`: absolute physical timing of the echo reference (the page says it is not measured).
