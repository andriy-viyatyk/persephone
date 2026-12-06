# US-2297: Board Info git lists and local changes

## Goal

Plan Board Info's git source controls for [EPIC-227](../../epics/EPIC-227.md), preserving the existing ZIP version flow.

## Background

- EPIC-227 decisions 6–13 define tracked-change refusal, safe discard, pinning, stable releases, moved tags, pin reconciliation, lifecycle and coded errors.
- US-2295 and US-2296 are implemented and staged; this plan consumes their landed APIs.

### Verified integration points

- `BoardInfoEditorModel.loadProperties()` reloads the install registry, sets `props` and unconditionally invokes `loadVersions(reg.id)` for every registry entry. `loadVersions(id: string): Promise<void>` calls `publishedBoards.getVersions(id)`; `installBoardVersion(version: PublishedBoardVersion): Promise<void>` calls `boardLifecycle.installVersion` and reloads properties. `BoardInfoBodyView.renderProperties` calls `renderVersions` for `info.isCatalogInstall`; version rows use `compareVersions` and `publishedBoards.isCompatible`. This is the ZIP flow to preserve.
- `BoardInfoEditorFacade` is registered for `board-info` in `register-editor-facades.ts`; `IBoardInfoEditor` is exposed through `page.editor`. Its `BOARD_INFO_ELEMENTS`, `BOARD_INFO_MEMBERS` and `BOARD_INFO_HELP` feed ai-vision. Its existing `versions` projection is ZIP-shaped and lifecycle actions are documented on `boards.*`. New git actions need a discoverable, typed surface and descriptors.
- `BoardInstallRegistry.getByRoot` compares `BoardRoot` keys; `subscribeInstalled` exposes registry changes. `boardLifecycle.switchGitBoard` and `discardGitBoardChanges` implement the Git lifecycle; `boardGitCatalog` mirrors source results and the install registry contains the Git fields.
- `api.listGitBoardReleases(sourceKey: string | undefined, boardId: string): Promise<BoardReleaseEntry[]>` returns newest first, with `prerelease` and optional date/subject/body/error. Lightweight tags have no subject/body. `listGitBoardCommits(request: GitBoardRequest): Promise<BoardCommitEntry[]>` reads local catalog-branch path history, capped at 200; `author` is the Git author name. `listGitBoardBranches(request: GitBoardRequest): Promise<BoardBranchEntry[]>` fetches heads on demand. `boardGitCatalog.get(sourceKey)` and `subscribe(listener)` expose the landed mirror.
- `git show HEAD:<path>` counts 868 model lines and 750 view lines including blanks; staged working files have 918 and 768 lines respectively. These pre-epic HEAD counts are hard post-task ceilings.
- `SegmentedControlView` names its root, but its generated radio buttons have no individual `name` prop. Use separate named `ButtonView` controls for the three list selectors so each interactive element has a stable address. `ButtonView` supports `name`, `disabled`, and `onClick`; `ProgressBarView` without `value` is indeterminate. `BoardInfoBodyView` already owns dynamic children via `child()`, `mount()` and `releaseChild()`.

## Implementation Plan

1. [x] **Source state and actions — new `src/renderer/editors/board-info/BoardSourceModel.ts`.** Create a properties-mode collaborator, owned/disposed by the editor model, with transient observable state (use `TComponentState` and subscriptions as in the existing editor). Suggested exact public surface:

   ```ts
   type BoardSourceTab = "versions" | "branches" | "commits";
   class BoardSourceModel {
       readonly state: TComponentState<BoardSourceState>;
       constructor(root: string, onChanged: () => Promise<void>);
       load(): Promise<void>;
       selectTab(tab: BoardSourceTab): Promise<void>;
       refreshStatus(): Promise<void>;
       switchTo(ref: BoardCheckoutRef): Promise<boolean>;
       backToLatestRelease(): Promise<boolean>;
       discard(): Promise<boolean>;
       dispose(): void;
   }
   ```

   Keep `BoardSourceState` non-persisted: selected tab, current reconciled entry, status, lists and independent `idle/loading/error` states, operation busy flag and actionable error. Each load obtains the current entry using `boardInstallRegistry.load()` and `getByRoot(root)`; missing/ZIP entry clears Git state. Only a `source` tuple is eligible. Subscribe to `boardInstallRegistry.subscribeInstalled` and US-2296's `board-git-catalog` mirror `subscribe`, unsubscribe on dispose, compare relevant entry/snapshot identities before reacting (registry `load()` itself publishes), coalesce refreshes and use a generation/root guard so stale promises cannot overwrite a newer root or disposed model. Do not refetch branch heads from subscriptions or ordinary repaint. Load releases and status on opening properties, commits on first selecting Commits, and branches only on selecting Branches; allow named Retry controls, and refetch branches on each subsequent explicit opening of that tab so reselecting a branch uses a freshly fetched tip. Disable concurrent mutations; always release busy in `finally`.

   `refreshStatus()` calls `api.getGitBoardStatus({ sourceKey: entry.source, boardId: entry.id, root: entry.root, commit: entry.commit, treeHash: entry.treeHash })`. When returned pin commit differs, call US-2296 `reconcileGitBoard(entry: InstalledBoardEntry): Promise<InstalledBoardEntry>` and reread status against the returned entry, because the helper itself performs a status read and may observe a newer pin. Recheck current registry identity before publishing; rerun on a mismatch rather than displaying a mismatched pin. Reconciliation and metadata classification remain owned by `board-git-install.ts`, not this view model. On success of a switch/discard reload status, lists where applicable, and properties via `onChanged`; on failure retain visible changes and offer retry. Do not mutate registry or files here.

   Call `api.listGitBoardReleases(sourceKey, boardId): Promise<BoardReleaseEntry[]>`, `api.listGitBoardCommits({ sourceKey, boardId, root }): Promise<BoardCommitEntry[]>`, and `api.listGitBoardBranches({ sourceKey, boardId, root }): Promise<BoardBranchEntry[]>`. Import `BoardReleaseEntry` from `src/shared/board/board-checkout.ts`; preserve newest-first order, use its `prerelease` flag, and disable entries with `error` or missing tree. Always render a date field, with a localized unavailable fallback if `date` is absent; render subject/body only when present and nonempty, without an empty notes area. Use `boardGitCatalog.get(sourceKey)?.result` and that snapshot's `boards.find(...).newestStable` and matching valid release with its commit for Back; if absent disable it, never fall back to prerelease or ZIP. Reuse `isPinnedBoardRef` and `selectBoardOffer` for pin/offer rules. Resolve current ref from reconciled `tag`/`branch`/`commit`; release is current only when tag and commit match, so a moved tag stays selectable. Branch choice passes `{ kind: "branch", name }`; commit choice passes full `{ kind: "commit", commit }`; release choice passes `{ kind: "release", version, expectedCommit: commit }` even though landed `BoardCheckoutRef` permits the latter field to be omitted.

   For each switch, use `showConfirmationDialog` with target and localized conditional language: permissions changes will be asked about on the next open. After consent call `boardLifecycle.switchGitBoard(root, ref): Promise<boolean>`; never call the switch RPC directly. A branch or untagged commit shows “unreleased code”; count all three status arrays, keeping separate headings and file names. `discard()` confirms that tracked files are restored, separate untracked files kept, and a file placed at a deleted tracked path overwritten; then calls `boardLifecycle.discardGitBoardChanges(root): Promise<boolean>`. Keep Discard available when there are tracked edits; untracked-only status remains visible without implying it can be discarded. Landed `boardLifecycle.notifyGitError` owns `.code` handling inside its guarded operations: `BOARD_LOCAL_CHANGES` message must direct the user to Discard; `BOARD_INCOMPATIBLE` and `BOARD_TARGET_MOVED` get actionable localized messages. Because lifecycle returns boolean and handles errors inside its `try`, do not branch on a swallowed error in the view. Its initial `reconcileGitBoard` call occurs before the `try` and can reject: catch that in the collaborator and report it using `errMessage`. For errors reaching this model directly, narrow unknown by `.code`, never parse messages, and use `errMessage` for fallback.

2. [x] **Editor integration — `src/renderer/editors/board-info/BoardInfoEditorModel.ts`.** Extract the existing ZIP version state/actions (`loadVersions`, ZIP-only `installBoardVersion`) into a new `BoardZipVersionsModel.ts`, and any necessary types into the collaborator; move the corresponding view methods in step 3. Delegate existing facade calls so ZIP semantics stay intact. Own a `BoardSourceModel` for the active root, dispose it on root replacement/editor disposal, and trigger its `load()` only for a Git entry. Ensure `loadProperties()` calls ZIP history only when a registry entry has no `source`; clear stale Git/ZIP state when modes change. `onChanged` calls `loadProperties` without creating a self-triggered subscription loop. Move the landed Git-install offer/progress/error branch from `download(entry: PublishedBoardInfo): Promise<void>` into new `BoardInfoInstallModel.ts`, together with `_activeDownloads`, `_cancelled`, `installStateOf`, `cancelDownload`, and ZIP download/progress handling as needed to preserve their shared state. Inject editor state and `ensureInstallDir` into that collaborator; retain thin delegates for current callers and preserve in-flight progress and cancellation. Move the landed Git-specific `installBoardVersion` branch to `BoardSourceModel` while ZIP handling moves to `BoardZipVersionsModel`; do not leave a hidden Git route that skips the new confirmation. The model must finish at or below 868 lines including blanks and imports; move additional cohesive install logic if necessary. Preserve restore and content-host behavior.

   ```ts
   // Before
   if (reg) void this.loadVersions(reg.id);
   // After (source and ZIP collaborators own their state and work)
   if (reg?.source) void this.source.load();
   else if (reg) void this.zipVersions.loadVersions(reg.id);
   ```

3. [x] **Views — `src/renderer/editors/board-info/BoardInfoEditorView.ts`, new `src/renderer/editors/board-info/components/BoardSourceSectionView.ts`, `BoardZipVersionsSectionView.ts` and co-located `BoardSourceSection.css`.** Extract `renderVersions`/`renderVersionRow` into the ZIP child without altering copy, ordering, compatibility, retries or button behavior. Mount only one of ZIP or Git sections using the actual registry source, and keep the existing main view at or below its pre-epic 750-line ceiling including blanks. The source child subscribes to its editor-owned collaborator, updates retained children and unsubscribes/releases on disposal; parent's structural rebuild must release old owned views. Use `panel`, `text`, `ButtonView`, and `ProgressBarView` direct imports, localized text and static scoped CSS. Only theme color tokens (`theme/color`) if custom styling needs colors. Render status (`Release {version}`, `Branch {name} at {short commit}`, or `Commit {short commit}`), unreleased label for pinned refs, and total local changes; show loading/error rather than misleading zero when status is unavailable. Render modified/deleted/untracked paths as text nodes, including unusual filenames safely. Provide clear empty, loading, error and retry states, and disable actions during mutation.

   Use stable `data-name` values: `board-info-source-versions`, `board-info-source-branches`, `board-info-source-commits`, `board-info-source-release-switch`, `board-info-source-branch-switch`, `board-info-source-commit-switch`, `board-info-source-retry`, `board-info-source-back-latest`, `board-info-source-discard`; repeated row action names are scoped to their list/row, never embed commit, file path or other user data in names. Add distinct list/row container names and accessible labels, selected state and disabled reason. Each release row always shows date or a localized unavailable fallback, prerelease/error, and subject/body only when nonempty; no empty notes area. Branch rows show tip; commit rows show short hash, date, subject and Git author name. `textContent`/`text()` prevents notes and filenames becoming HTML. Do not use `Select` for these rich rows: its cached lazy items and single-row presentation do not serve visible notes/errors.

   ```ts
   // Before, BoardInfoBodyView.renderProperties
   if (info.isCatalogInstall) this.renderVersions(props, info);
   // After, mount exactly one owned child; source is derived from the current registry entry
   if (gitSource) this.addChild(this.root, new BoardSourceSectionView({ model: gitSource }));
   else if (info.isCatalogInstall) this.addChild(this.root, new BoardZipVersionsSectionView({ model: props.model }));
   ```

4. [x] **Script and ai-vision surface — `src/renderer/api/types/board-info-editor.d.ts` and `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts`.** Preserve existing `versions`/`versionsState` as ZIP-only; describe that explicitly. Add copied, readonly `gitSource` snapshot (ref kind, version/branch/commit, status arrays, selected tab, list load states and copied release/branch/commit entries) and methods `loadGitSourceTab(tab: "versions" | "branches" | "commits"): Promise<void>`, `switchGitSource(ref: BoardCheckoutRef): Promise<boolean>`, `backToLatestRelease(): Promise<boolean>`, `discardGitChanges(): Promise<boolean>` to `IBoardInfoEditor` and facade. Define public serializable ref and snapshot types locally in the declaration, including `expectedCommit` on releases, rather than exposing renderer state or mutable arrays. Validate method inputs, delegate to the same collaborator and confirmation as UI; absent Git source returns false for actions and no-ops for load. Expose no raw RPC or direct bypass. Extend `BOARD_INFO_MEMBERS`, `BOARD_INFO_ELEMENTS`, `BOARD_INFO_HELP` and summary to explain lazy branch fetch, confirmation, unreleased code, overwrite behavior and next-open permission review; use cautions for confirmation and destructive discard, per descriptor standards. Document every name from step 3 and repeated-row scoping. Keep descriptors short and distinguish a confirmation request from consent.

   ```ts
   // Before
   { name: "versions", kind: "property", summary: "Published versions; undefined until history loads, [] when empty." },
   // After
   { name: "versions", kind: "property", summary: "ZIP versions; undefined until history loads, [] when empty." },
   { name: "gitSource", kind: "property", summary: "Git source, lists and local changes, or undefined." },
   ```

5. [x] **English catalog — `src/shared/i18n/en/board.ts`.** Add typed English keys for source tabs, status/ref labels, unreleased/pre-release, loading/retry/empty/error, file categories and count, switch confirmation including conditional permission review, stable return, and the precise discard confirmation. Reuse existing common labels where adequate. Change `board.gitTrackedChanges` in this file, used by `boardLifecycle.notifyGitError` (and the install error projection), to point to Discard on Board Info; interpolate filenames/refs as untranslated data using existing `t` conventions. Do not edit language packs now.

   ```ts
   // Before: boardLifecycle.notifyGitError uses this key for BOARD_LOCAL_CHANGES.
   gitTrackedChanges: { message: "This board has changed tracked files. Commit or restore those edits before switching versions." },
   // After
   gitTrackedChanges: { message: "This board has local changes to its files. Discard them on Board Info before switching versions." },
   ```

6. [ ] **Verification after implementation.** Run `npm run typecheck` and `npm run lint` (which runs `scripts/describe-tables-check.mjs`); no new unit tests or harnesses. Manually exercise ZIP unchanged; valid, invalid and prerelease releases; notes and dates; lazy branch fetch/retry and latest tip; local commit history; pinned/older release/moved tag behavior; no stable release; status and pin recovery; all file categories and discard replacement case; tracked refusal with Discard guidance; incompatible/moved-tag errors by code; busy/page/service/idle lifecycle; conditional permission change on next open; stale async responses, retry, disposal and two windows. Check keyboard focus, names, descriptors and script methods; run the descriptor report/comprehension checks in `doc/standards/ai-vision-descriptors.md` for changed agent-facing wording when the running environment is available. Strict-folder null fixes are type-only unless recorded separately. No new test files.

### Additional file-level implementation details

- `BoardInfoInstallModel.ts`: `constructor(state: TComponentState<BoardInfoEditorState>, ensureInstallDir: () => Promise<void>)`; `installStateOf(entry: Pick<PublishedBoardInfo, "id">): BoardInfoInstallStatus`, `download(entry: PublishedBoardInfo): Promise<void>`, `cancelDownload(entry: PublishedBoardInfo): void`. Move `_activeDownloads`, `_cancelled`, `setInstallUi`, `clearInstallUi` and the complete existing `download` body, retaining `selectBoardOffer`, `boardGitCatalog.load/get/getDefaultKey`, `downloadBoard`, event subscription and coded error mapping. Keep the conflict-folder confirmation, cleanup and ZIP cancellation semantics; do not introduce a new import-zone workaround. Delegate from the editor:

  ```ts
  // Before
  async download(entry: PublishedBoardInfo): Promise<void> { /* existing Git and ZIP flows */ }
  // After
  download(entry: PublishedBoardInfo): Promise<void> { return this.installModel.download(entry); }
  ```

- `BoardZipVersionsModel.ts`: `constructor(state: TComponentState<BoardInfoEditorState>, reloadProperties: () => Promise<void>)`, `loadVersions(id: string): Promise<void>`, `installBoardVersion(version: PublishedBoardVersion): Promise<void>`. Move the existing bodies and keep ZIP state in editor state so existing selectors and facade getters remain reactive; existing editor methods delegate to this collaborator. No ZIP logic is duplicated. The moved view takes `{ model: BoardInfoEditorModel, info: BoardPropsInfo, versions?: PublishedBoardVersion[], versionsState?: "idle" | "loading" | "error" }`.
- `BoardSourceModel.ts`: `BoardSourceState` includes `tab: BoardSourceTab`, `status?: BoardCheckoutStatus`, `releases?: BoardReleaseEntry[]`, `branches?: BoardBranchEntry[]`, `commits?: BoardCommitEntry[]`, `statusState`, `releasesState`, `branchesState`, `commitsState` (`"idle" | "loading" | "error"`), `busy: boolean`, and optional error text; keep the current entry optional. Supply an explicit initial state in `new TComponentState<BoardSourceState>(...)`.
- `BoardSourceSectionView.ts`: `class BoardSourceSectionView extends VanillaView<{ model: BoardSourceModel }>`; subscribe on mount with `this.own(model.state.subscribe(...))`, update named controls after changes and clean up children on disposal. `BoardSourceSection.css` scopes layout under `[data-type="board-info-source"]`; only static layout is needed, using existing semantic text/Panel color variants.
- `board-info-editor.d.ts`: `gitSource` is `IBoardInfoGitSource | undefined`; define its copied `readonly` arrays and `IBoardInfoGitRef = { readonly kind: "release"; readonly version: string; readonly expectedCommit: string } | { readonly kind: "branch"; readonly name: string } | { readonly kind: "commit"; readonly commit: string }`. Use `switchGitSource(ref: IBoardInfoGitRef): Promise<boolean>` in the public declaration, structurally compatible with the upstream ref. Include `readonly pinned: boolean`, a ref, per-list states, selected tab and status, and expose errors, dates, subject/body and commit metadata. Make absent status distinguishable from empty arrays.
- The new English keys are inserted in the existing exported `boardCatalog` message object, for example:

  ```ts
  // Before: no Git source controls in the board catalog.
  // After (add alongside existing board messages)
  sourceBranches: { message: "Branches" },
  sourceUnreleased: { message: "Unreleased code" },
  ```

- The extracted ZIP view and the facade read the same existing state after extraction:

  ```ts
  // Before, BoardInfoEditorModel.loadVersions
  const result = await publishedBoards.getVersions(id);
  // After, BoardZipVersionsModel.loadVersions: same call and state updates
  const result = await publishedBoards.getVersions(id);
  ```

  ```ts
  // Before, BoardInfoEditorFacade.versions
  const state = this.editor.state.get();
  // After: ZIP projection still reads the same state; Git has its own copied projection.
  const state = this.editor.state.get();
  ```

## Concerns

1. **Landed contracts.** `src/shared/board/board-checkout.ts` exports `BOARD_LOCAL_CHANGES`, `BOARD_INCOMPATIBLE`, `BOARD_TARGET_MOVED`, `BoardCheckoutRef` (release `{ kind: "release"; version: string; expectedCommit?: string }`), and `BoardCheckoutStatus` (`commit`, `treeHash`, `modified`, `deleted`, `untracked`). `api.listGitBoardReleases(sourceKey: string | undefined, boardId: string): Promise<BoardReleaseEntry[]>` is typed. `reconcileGitBoard(entry: InstalledBoardEntry): Promise<InstalledBoardEntry>` lives in `board-git-install.ts`; `boardLifecycle.switchGitBoard(root: string, ref: BoardCheckoutRef): Promise<boolean>` and `boardLifecycle.discardGitBoardChanges(root: string): Promise<boolean>` live in `board-lifecycle.ts`. Pass `expectedCommit` for every release selection despite its optional type. Existing `loadProperties` already invokes reconciliation for Git entries; move that orchestration to the source collaborator without dropping it.
2. **Release notes availability.** `persephone-boards` uses lightweight tags; `catalog-repository.ts` deliberately includes subject/body only for annotated tag objects, so most releases have no notes. Display the date and optional notes without empty space. Reading `WHATS-NEW.md` at a release is a later improvement, outside this task.
3. **Pin recovery cannot reconstruct all user intent.** The pin records only a commit and tree, not the branch originally intended. The landed `reconcileGitBoard` chooses a matching known release or preserves existing branch/commit kind; this can produce a release classification after an interrupted branch switch to a tagged commit. Use that specified helper, do not invent a second truth or journal; retain this limitation when presenting the reconciled ref.
4. **Switch/Discard errors and boolean return.** The landed lifecycle handles coded errors inside its guarded block and returns `false`, so the UI cannot inspect those codes after the call. Ensure lifecycle owns the code-specific message and Discard guidance; direct status/list errors can be narrowed locally. Change the existing `board.gitTrackedChanges` English catalog entry as planned; the initial reconciliation may throw before the guarded block and must be caught by the caller. A selected branch carries a name rather than an expected tip: it resolves the current fetched namespace tip, and main serializes fetch/switch; a later remote move is seen on the next branch fetch, not verified against the live remote on click.
5. **Permission wording is conditional.** The existing trust check prompts on next open for a widened grant or added use, not for every manifest change. Every switch confirmation should say a permissions change will be asked about on the next open, not promise a prompt for every switch. There is no new trust mechanism.
6. **Scope and guardrails.** Lifecycle, offer and reconciliation remain in their US-2296 owners; checkout rules and ref helpers stay in `src/shared/board/` and registries. No protocol changes, import-zone workaround, dynamic import to evade a cycle, new god-file growth or board-frame API change is planned. If `window.persephone` must change, update `BOARD_BRIDGE_VERSION` and history in `src/shared/board-bridge-version.ts`. The current worktree contains concurrent US-2295/2296 changes; preserve them. The user explicitly excluded edits to `doc/active-work.md` and the epic, overriding the normal dashboard/link workflow.

## Acceptance Criteria

- [ ] Git entries show the reconciled release, branch or commit and local-change count; branch/commit says unreleased. ZIP entries retain the original ZIP Versions section, Git entries never show it.
- [ ] Releases are newest first, show a date or unavailable fallback, optional subject/body only when present, pre-release labels, and disabled invalid records with errors; release selection includes the expected commit. Branch fetch occurs only on explicit opening, selection uses fetched head. Commits are local catalog-branch path history with hash, date, subject and Git author name, capped at 200.
- [ ] Pinned entries have no update offer through the shared rule and can return to the newest valid stable release, or see an unavailable state if none exists. Older releases are not pins; moved tags remain selectable.
- [ ] Modified, deleted and untracked paths are visible; discard explains the exact overwrite behavior and uses lifecycle. Tracked edits block switching with actionable Discard guidance; distinct untracked files remain. Incompatible and moved-target errors are handled by code.
- [ ] Differing status pin invokes reconciliation and refreshed UI; successful switches and discard refresh state. Each switch mentions conditional next-open permission review and retains the existing lifecycle and trust checks.
- [ ] New controls have stable names and accessible state, and script types and ai-vision describe and expose the same confirmed actions. All new strings are English catalog entries; styling is static and token-based.
- [ ] Model is at most 868 lines and view at most 750 lines including blanks; no protocol or board bridge additions. `npm run typecheck` and `npm run lint` (including `scripts/describe-tables-check.mjs`) and relevant manual checks pass after implementation, with no added tests or harnesses. Verify line ceilings with `git show HEAD:src/renderer/editors/board-info/BoardInfoEditorModel.ts | wc -l` and `git show HEAD:src/renderer/editors/board-info/BoardInfoEditorView.ts | wc -l` for baselines, then count the working files including blank lines.

## Files Changed

| File | Planned change |
|------|----------------|
| `src/renderer/editors/board-info/BoardSourceModel.ts` | New transient Git state, reads, reconciliation orchestration and confirmed lifecycle actions. |
| `src/renderer/editors/board-info/BoardZipVersionsModel.ts` | Extract existing ZIP versions state/actions. |
| `src/renderer/editors/board-info/BoardInfoInstallModel.ts` | Extract Git/ZIP install, progress, cancellation and offer handling. |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts` | Own collaborators, route by source, preserve ZIP behavior; at most 868 lines. |
| `src/renderer/editors/board-info/BoardInfoEditorView.ts` | Mount extracted source/ZIP children; at most 750 lines. |
| `src/renderer/editors/board-info/components/BoardSourceSectionView.ts` | Git status, lists, local changes and named controls. |
| `src/renderer/editors/board-info/components/BoardSourceSection.css` | Scoped static presentation, only theme tokens for colors. |
| `src/renderer/editors/board-info/components/BoardZipVersionsSectionView.ts` | Extract unchanged ZIP version presentation. |
| `src/renderer/api/types/board-info-editor.d.ts` | Typed copied source state and confirmed actions. |
| `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` | Project state, delegate actions, update ai-vision members, elements and help. |
| `src/shared/i18n/en/board.ts` | Board Info English copy; change `gitTrackedChanges` to point at Discard. |
| `doc/tasks/US-2297-board-info-git-lists/README.md` | This plan. |

## Files that need no change

- `src/main/board-catalog/board-checkout.ts`, `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts`: consume the landed US-2295 API; no protocol work here.
- `src/shared/board/board-checkout.ts`, `src/shared/board/board-offer.ts`, `src/renderer/api/boards/board-install-registry.ts`, `src/renderer/api/boards/board-git-install.ts`, `src/renderer/api/boards/board-git-catalog.ts`: US-2295/2296 own rules, registry, reconciliation and mirror; reuse their landed contracts.
- `src/renderer/api/boards/board-lifecycle.ts`: existing entry points and `notifyGitError` already select the `board.gitTrackedChanges` key; change that key in `board.ts`.
- `src/renderer/api/boards/published-boards.ts`: preserve `getVersions` for ZIP; no Git version policy here.
- `src/renderer/scripting/api-wrapper/register-editor-facades.ts`, `src/renderer/api/types/page.d.ts`: existing facade registration and `IBoardInfoEditor` union already expose Board Info.
- `src/ipc/board-bridge/` and `src/shared/board-bridge-version.ts`: no `window.persephone` change; bridge version/history only if that scope changes.
- `src/renderer/uikit/`: existing primitives suffice. `assets/languages/`: translation is deferred to epic completion. `doc/active-work.md` and `doc/epics/EPIC-227.md`: explicitly excluded.
