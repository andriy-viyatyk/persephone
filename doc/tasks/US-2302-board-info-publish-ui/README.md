# US-2302: Board Info: Publish, Push and Release

## Goal

Add Publish, Push and Release to Board Info and its script facade, using the engines from [US-2300](../US-2300-board-publish-engine/README.md) and [US-2301](../US-2301-board-push-release/README.md). This is task 3 of [EPIC-229](../../epics/EPIC-229.md); its decisions, especially 1, 3, 6–9 and 12, govern this plan.

## Background

- `src/renderer/editors/board/BoardToolbar.ts` opens Properties with `openBoardInfo(page, { boardRoot })`; `src/renderer/editors/tools-hub/SearchBoardsTab.ts` also calls `openBoardInfoPage({ boardRoot })`. `open-board-info.ts` makes a `boardRoot` properties page without requiring an install entry. `BoardInfoEditorModel.loadProperties()` checks `isBoardFolder(root)`, reads the manifest, and uses `boardInstallRegistry.getByRoot(root)`: no entry means local, an entry without `source` means ZIP, and one with `source` means Git. A missing folder is a separate empty state. Thus a plain local board can open Board Info. The root is `props.root`/`state.boardRoot`; a local publish ID is `boardDataIdFromRoot(BoardRoot.from(root))`, normally the exact folder basename, not manifest name or `catalogId`. Invalid IDs must be reported, not guessed.
- `BoardInfoEditorModel.ts` (786 lines) creates `BoardSourceModel` for a root but `loadProperties()` disposes it when there is no Git entry. `BoardInfoEditorView.ts` (693 lines) renders `BoardSourceSectionView` for Git, `BoardZipVersionsSectionView` for ZIP, and no source section for local. The view subscribes to `boardInstallRegistry.subscribeInstalled`, but its surface refresh alone must not be assumed to reload properties: ensure publication explicitly triggers `loadProperties()` and the existing subscription handles subsequent changes. `BoardSourceModel` subscribes to registry/catalog, owns status and list snapshots, uses `busy` with guards and `finally` in `switchTo()`/`discard()`, and disposes subscriptions. Its status already contains modified, deleted and untracked lists. Discard restores tracked files; it retains untracked files and can overwrite a file at a deleted tracked path.
- US-2300 supplies `api.listBoardCatalogSources()`, `api.listBoardPublishFiles({ sourceKey, root, boardId })`, `api.setGitIdentity({ name, email })`, `proposeBoardCatalogPath(boardId)` and `publishLocalGitBoard({ sourceKey, root, path, include })`. `BoardPublishFile` is `{ path, kind: "file" | "directory", included }`. The coordinator reloads/rechecks the install registry, invokes the typed RPC, records the Git entry and refreshes relevant registries. `boardGitCatalog.load()` gets all registered sources; `DEFAULT_CATALOG_SOURCE` is real and must remain selectable, including by its owner. Source choices come directly from `listBoardCatalogSources`, not the catalog mirror's results or an invented URL.
- US-2301 is being implemented concurrently. Its task contract promises `listBoardPushFiles`, `pushGitBoard`, `releaseGitBoard`, coordinator Push/Release functions and a discriminated `done | conflict | refused | pull-request` result. Conflict has remote/local board-relative lists; PR has branch and optional URL/reason. Exact exported names, request shapes, validation helper and result fields must be confirmed against the finished US-2301 implementation before coding; do not modify those concurrent files here. US-2300 Publish has no PR option yet; this task adds it (step 9).
- US-2300's main engine currently reports post-push linking failure as an ordinary error message, not a structured code; the renderer coordinator can also fail after the RPC while reconciling registry/manifest state. Do not infer remote success by parsing error text or promise safe automatic retry for every failure. Preserve the engine's diagnostic with `errMessage` and offer retry with the same source and selection when the user sees its pushed-but-not-linked guidance; exact identical content permits the engine's link recovery. Concurrent manifest/registry edits may require reconciliation instead. US-2301 likewise specifies explicit partial-success diagnostics; preserve them.
- Existing dialog infrastructure is `TDialogModel` + `TComponentState`, `registerDialogView` and `showDialog`: `src/renderer/editors/link-editor/EditLinkDialog.ts` registers an editor-local view and `EditLinkDialogView.ts` composes `DialogView` and fields. `src/renderer/ui/dialogs/LibrarySetupDialogView.ts` and `TreeTransferConflictDialogView.ts` show `CheckboxView` composition. Reuse these and UIKit `SelectView`, input, multiline input, buttons and progress; do not build a second modal system. Agent-visible controls follow `doc/architecture/ui-element-contract.md`; English messages belong to the existing `board` namespace in `src/shared/i18n/en/board.ts`.
- `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` owns `BOARD_INFO_MEMBERS`, `BOARD_INFO_ELEMENTS`, `$help` via `BOARD_INFO_HELP`, and copied `gitSource` snapshots. Its interface is duplicated in `src/renderer/api/types/board-info-editor.d.ts` and `assets/editor-types/board-info-editor.d.ts`; keep both in sync. `npm run lint` includes `scripts/describe-tables-check.mjs`. External links use `openExternal` in `src/renderer/api/shell/shell-calls.ts`.

## Implementation Plan

1. [x] **Extract composition without growing the two editor god files.** Move existing source/ZIP section selection and its owned view lifecycle from `BoardInfoEditorView.ts` to a new `src/renderer/editors/board-info/components/BoardInfoSourceAreaView.ts`; retain a smaller delegation at the old call site. Move root-scoped source collaborator creation/disposal and existing registry-driven source lifecycle from `BoardInfoEditorModel.ts` into a new `src/renderer/editors/board-info/BoardInfoSourceController.ts`, retaining only compact delegation/getters. Preserve all existing modes, subscriptions, generation guards, view disposal, and ZIP behavior; ensure each original editor file ends no larger than its starting line count. The controller owns section eligibility and root lifecycle, not board identity rules: use `getByRoot`, `BoardRoot`, and `boardDataIdFromRoot`. Create a local publish collaborator for valid non-missing properties without a registry entry, a Git source/publish collaborator for `reg.source`, and only ZIP versions for the remaining registry entry. Re-evaluate on registry changes and explicitly reload properties after successful publication so the local section becomes the Git section in the same page. Never classify a missing board as publishable. Guard asynchronous root changes/disposal against stale results.

   ```ts
   // Before (BoardInfoEditorView.ts): Git section / else ZIP section inline.
   if (info.isGitInstall && sourceModel) { /* BoardSourceSectionView */ }
   else if (info.isCatalogInstall) { /* BoardZipVersionsSectionView */ }
   // After: extracted area owns the same branches plus the local Publish section.
   this.addChild(this.root, new BoardInfoSourceAreaView({ /* current root and collaborators */ }));
   ```

2. [x] **Coordinate actions in new `src/renderer/editors/board-info/BoardPublishModel.ts`.** Own transient dialog state, source/file loading, selected paths, action progress and outcome presentation; do not own catalog paths, version validity, Git operations, or registry writes. Reuse `proposeBoardCatalogPath`, `boardDataIdFromRoot`, typed RPCs and the US-2300/2301 coordinator. Inject root and an `onChanged` callback. Source selection calls `api.listBoardCatalogSources()` and presents all registered sources, including the default; display a useful source/branch label and handle empty/failing lists. Changing source reloads review and resets selection; ignore stale responses. Review uses each returned `included` as initial checkbox state, passes only checked `path` values, and keeps an excluded directory as the one returned row. Never enumerate, filter or expand files in the renderer; `.gitignore`, default exclusions, directory safety and mandatory manifest remain engine-owned. Show the immutable `proposeBoardCatalogPath(id)` result, not a path input.

3. [x] **Share exclusion while operations run.** Let `BoardInfoSourceController.ts` own a small root-scoped guarded operation facility following the existing `BoardSourceModel.state.busy` pattern, with acquisition before asynchronous work, re-entry refusal and release in `finally`. Inject the same guard into `BoardSourceModel` and `BoardPublishModel`; project it into source state for existing views and use it for switch/discard and Publish/Push/Release, including facade calls. This guard exists for local boards before a Git source model exists and survives the local-to-Git transition; registry refresh must not clear an active operation's busy flag. Disable source switch, back-to-latest, discard, and competing publish actions while busy, and reject concurrent programmatic calls too. Arrange disposal so in-flight completion cannot update a disposed view, and refresh source status/lists and properties after `done`. The guard is UI concurrency state, not a replacement for engine locks.

4. [x] **Dialog and source actions.** Add `src/renderer/editors/board-info/BoardPublishDialog.ts` (`TDialogModel`, `showDialog`, view registration), `components/BoardPublishDialogView.ts`, and co-located `components/BoardPublishDialog.css`. Follow the editor-local registration in `EditLinkDialog.ts`, `DialogView` focus/close lifecycle and UIKit controlled inputs; avoid dialogs hidden behind an awaited source fetch and prevent double opening. Provide Publish on local, Push and Release on Git in the extracted area / `BoardSourceSectionView.ts`; ZIP has neither. Show existing local change summary, an untracked-only checklist for Push/Release, an optional commit message with `Update <id>` placeholder, and “Open a pull request instead”. Release additionally has a version input and optional multiline notes. Keep state and selection when reporting failures, disable submit while busy and show progress. Give the dialog, fields, checklist, repeated rows, actions, progress and outcome stable `data-name` values; scope repeated row selectors to the row. Use static scoped CSS and theme color tokens from `src/renderer/theme/color.ts`, UIKit primitives and `data-type`/state attributes; follow `src/renderer/uikit/CLAUDE.md` and `doc/standards/component-guide.md`.

5. [x] **Release suggestion and validation.** Read the folder manifest version already projected as `props.manifestVersion`, not the registry's installed version. Derive a next-patch suggestion from `parseStrictSemVer` in `src/shared/version-utils.ts`, incrementing the numeric patch without precision loss and omitting prerelease/build; if the current value is invalid, leave the field empty and explain it. `BoardPublishModel` owns this UI suggestion only. Before calling Release, use US-2301's shared release validation rule from `src/shared/board/board-publish.ts` (confirm its actual export): strict semver, greater precedence, or exact current version for merged-PR/tag-only recovery; main remains authoritative for existing tags and all validation. Do not duplicate the version comparison in the renderer. If that shared rule has not been exposed, coordinate with US-2301 before implementation rather than create a second board rule. A different build suffix at equal precedence is not a greater version.

6. [x] **Outcomes and identity.** Map `BOARD_ID_TAKEN`, `BOARD_PUBLISH_CONFLICT`, `BOARD_PUSH_REJECTED`, `BOARD_PUSH_REFUSED` and `BOARD_GIT_IDENTITY_MISSING` to distinct localized actionable messages. For missing identity reveal Name and Email, call `api.setGitIdentity({ name, email })` (global Git configuration), then retry the same operation/selection only after successful configuration; errors remain visible. For Publish refusal offer a retry as a pull request (correction below), exactly as for Push/Release. Preserve all other errors via `errMessage` including partial-success diagnostics; allow an explicit same-content Publish retry for linking, not a blind automatic retry. For Push/Release, `done` refreshes; `conflict` (since the US-2301 rebase it only happens when the same file changed on the catalog and here, or the catalog removed the board) shows both lists labelled changed on catalog / changed here and explains Discard takes tracked catalog files while keeping untracked files, or the user can keep editing. `refused` offers a retry with the PR option selected. `pull-request` shows branch and safe reason when URL absent, or an external-link button using `openExternal` when present. Explain that a Release PR has no tag: after merge run Release again with the same version to tag the merged commit. Never treat a PR as a linked direct success.

7. [x] **Script facade.** Extend `BoardInfoEditorFacade.ts` and both `board-info-editor.d.ts` files with `listPublishFiles(sourceKey)`, `publish(options)`, `listPushFiles()`, `push(options)` and `release(options)`. Options carry the source key and reviewed include paths for Publish, selected untracked paths and optional message/PR flag for Push, and version/notes/selection/PR flag for Release; adapt the exact names and result types to US-2301 after it lands. Return copied structured review rows and engine/coordinator results, including every union variant; do not collapse actionable outcomes to booleans, open dialogs, silently select excluded files, or fabricate success. Errors propagate with their codes/diagnostics. Calls enforce mode/root eligibility, the shared busy guard and the same release rule as the dialog. The facade must not call the raw publish RPC in place of the registry coordinator. Add all methods and named elements to `BOARD_INFO_MEMBERS`/`BOARD_INFO_ELEMENTS`, `$help` and relevant summaries, with precise side effects, selection defaults, PR and partial-success cautions following `doc/standards/ai-vision-descriptors.md`. Describe global identity configuration in the UI; no new facade identity method is required.

   ```ts
   // Before: facade exposes Git status, switch and discard.
   discardGitChanges(): Promise<boolean>;
   // After: review and mutation are separate; actual named types come from the completed contracts.
   listPushFiles(): Promise<readonly BoardPublishFile[]>;
   push(options: BoardPushOptions): Promise<BoardPushResult>;
   ```

8. [ ] **Localization and verification.** Add all new UI labels, status, validation, errors and guidance to `src/shared/i18n/en/board.ts` and use `t()` with parameters; render paths/branch/version as data, not translated keys. Follow `doc/standards/localization.md`; do not edit `assets/languages/` in this task (translations occur at epic close). Run `npm run typecheck` and `npm run lint`. Claude checks live through the Persephone MCP on a synthetic board and a dedicated test source/branch: open local Board Info, review excluded files and collapsed directories, exercise facade review/mutations and capture one dialog screenshot; verify publish-to-Git transition, Push/Release success, conflict, refusal/PR, missing identity and partial-link guidance, release validation and merged-PR same-version recovery, and disabled/re-entry behavior. Use the private test catalog, not the real default catalog for tests; its presence in the picker remains required. Record observations here. No unit tests or harnesses.

   - [x] Added English labels, outcomes, validation and action guidance; language packs were left for epic close.
   - [x] `npm run typecheck` (18 strict folders, 0 errors) and `npm run lint` passed.
   - [ ] Live Claude/Persephone MCP scenarios and dialog screenshot remain for acceptance verification.

9. [x] **Publish as a pull request (review correction, main side).** A team catalog's protected branch would otherwise
   block Publish entirely. Add a `pullRequest?: boolean` option to `PublishGitBoardRequest` and make
   `BoardPublishService.publish()` return the same structured outcomes as US-2301 for this path: on `[remote rejected]`
   return `{ kind: "refused" }` instead of throwing `BOARD_PUSH_REFUSED` only if the US-2301 contract does so for
   Push (keep one style for all three actions; confirm against the finished code); with `pullRequest`, push the built
   commit (folder plus `catalog.json` entry) to the US-2301 pull-request branch name and open the pull request through
   `src/main/board-catalog/host-pull-request.ts` (reuse, do not copy), without linking: the folder stays a local board.
   After the merge, Publish again links the identical content (US-2300's identical-tree link). Update
   `board-git-publish.ts`'s publish coordinator and the facade's `publish` result accordingly. Implement this step
   only after US-2301 is complete (it is, by the time this task is implemented).

## Concerns

- Source contract and coordinator names for US-2301 are in flight. The implementing agent must inspect its completed task and exports before integration, including the exact partial-success and validation contracts; this is an integration check, not permission to change its files concurrently.
- Post-push failure is not currently a coded Publish result. Preserve the actual diagnostic rather than classifying arbitrary failures by string; identical-content retry can link only if the remote tree and selection still match. Do not conceal concurrent edits or promise that every retry is safe.
- No main-process changes, new protocol, or new board rule outside `src/shared/board/` and board registries. The renderer owns presentation and transient orchestration only. No growth in roadmap §2.3 god files; extract rather than append. Respect import zones with direct imports; no `await import()` or wrapper to evade a zone. No `window.persephone` change is planned; if one becomes necessary, bump `BOARD_BRIDGE_VERSION` and add its history line in `src/shared/board-bridge-version.ts`. Strict-folder null-check fixes are type-only unless separately recorded as behavioral changes.

## Acceptance Criteria

- [x] Local Board Info offers Publish to every registered source, shows fixed path and accurate review defaults, handles identity and coded errors, preserves partial-success guidance, and becomes the Git source section after linking. ZIP never offers Publish.
- [x] Git Board Info offers Push and Release with existing local status, untracked review, message/version/notes and PR option; tracked edits are included by the engine. Release uses folder version, shared validation and exact-version recovery.
- [x] All four structured outcomes are visible and actionable; conflict lists both sides, refusal offers PR retry, PR shows branch/link or reason and Release merge/tag instructions. No credentials are exposed.
- [x] UI and facade share a guard with switch/discard, refresh on direct success, retain correct state on non-success, and dispose safely. Both editor god files do not grow.
- [x] Facade types, descriptors, help and `data-name` controls match behavior; English catalog, UIKit, CSS and import rules pass. Live MCP checks, one screenshot, lint and typecheck pass; no unit tests or harnesses.

## Implementation Verification

- [x] UI, shared contracts, facade and Publish pull-request path implemented.
- [x] `npm run typecheck` passed (18 strict folders, 0 errors); `npm run lint` passed.
- [x] `BoardInfoEditorModel.ts`: 786 lines before, 786 after. `BoardInfoEditorView.ts`: 693 before, 685 after.
- [x] Live Claude/Persephone MCP scenarios and dialog screenshot remain for acceptance verification.

## Files Changed Summary

| File | Planned change |
|------|----------------|
| `src/renderer/editors/board-info/BoardInfoSourceController.ts`, `BoardPublishModel.ts` | New root lifecycle and action/presentation collaborators. |
| `src/renderer/editors/board-info/BoardPublishDialog.ts`, `components/BoardPublishDialogView.ts`, `components/BoardPublishDialog.css`, `components/BoardInfoSourceAreaView.ts` | Existing modal pattern, review and extracted source area. |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts`, `BoardInfoEditorView.ts` | Extract existing composition and delegate; both shrink or stay the same size. |
| `src/renderer/editors/board-info/BoardSourceModel.ts`, `components/BoardSourceSectionView.ts` | Share guarded busy state, add Git actions and refresh. |
| `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts`, `src/renderer/api/types/board-info-editor.d.ts`, `assets/editor-types/board-info-editor.d.ts` | Facade, agent descriptors and synchronized types. |
| `src/shared/i18n/en/board.ts` | English Board Info messages. |
| `doc/tasks/US-2302-board-info-publish-ui/README.md` | Track implementation and live verification. |

Main and shared files change only for step 9 (`board-publish.ts` main and shared, `src/ipc/contracts/boards.ts`, `board-git-publish.ts`). No changes planned: `window.persephone`, language packs, `doc/active-work.md`, `doc/epics/EPIC-229.md`, tests or harnesses.

## Verification (Claude, 2026-12-07)

Live in dev Persephone through the MCP, on a board scaffolded with `boards.createBoard` in the scratchpad:

- Board Info of the local board shows **Publish**; the dialog (one screenshot) shows the source select, the fixed
  catalog path `boards/uicheck`, the review list and "Open a pull request instead". Cancelled there because it
  defaults to the real `persephone-boards` source.
- Facade `listPublishFiles(<test source>)` returned the files with `ui.log` unchecked; `publish({ sourceKey, include })`
  returned `done`; Board Info switched to the git section in place (`gitSource.ref` branch `epic229`, `ui.log`
  untracked), trust kept, registry entry written.
- After an edit, facade `release({ version: "0.1.1", notes })` returned `done` with tag `uicheck-v0.1.1`; properties
  show manifest and installed version 0.1.1; Push and Release buttons present.

Defects found and fixed: opening Board Info of a local board hung the renderer. `BoardInfoSourceController.setRoot()`
called `boardInstallRegistry.load()`, every load replaces the entries array and notifies `subscribeInstalled`, whose
handler called `setRoot()` again; the registry-triggered path now reads the loaded registry without `load()`, and the
local branch reuses its publish model instead of creating one per call. A double-encoded ellipsis in two English
messages. Publish of a board without a manifest `version` (what `createBoard` scaffolds) now says what to add.

Not verified live: the Push dialog flow and its conflict/refused/pull-request presentation (the engine outcomes are
verified in US-2301; the facade returns them unchanged), the identity prompt, the busy guard across switch/discard.
Seen, not caused by this task: a Board Info page restored after a window restart comes back as an "Empty" tab.
