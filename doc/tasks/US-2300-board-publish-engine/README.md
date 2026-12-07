# US-2300: Publish engine: commit build, push and rebuild (main and shared)

## Goal

Implement in-place publication of a local board to a registered git catalog, with a reusable commit builder for later Push and Release. This task is part of [EPIC-229](../../epics/EPIC-229.md); Board Info and pull requests belong to US-2302 and US-2301 respectively.

## Background

EPIC-229 targets the source branch for Publish, preserves the board root, requires a refresh before linking the index and pin, and retries a branch-moved rejection once. EPIC-227 makes the per-root pin the checked-out commit and the private index a rebuildable cache; registry writes reload first. The implementation below must preserve those contracts.

Verified starting points: `parseCatalog()` in `src/shared/board/catalog-format.ts` enforces schema version 1, unique IDs and paths, safe path segments, an exact ID final segment and size limits. `BoardCheckoutService.location()` derives both the private index and `refs/persephone/installed/` suffix from SHA-256 of `BoardRoot.key`; it currently requires the board in the last catalog result. `boardCatalogService.refresh()` itself acquires the source queue, so calling it inside `runRootAndSource` would deadlock. `catalogRepository.readSnapshot()` currently rejects a branch without `catalog.json`; publishing to such a branch must handle that explicitly.

The sibling repository's `C:/projects/persephone-boards/scripts/publish-board.mjs` `writeGitCatalog()` sorts IDs with `localeCompare`, writes `{ schemaVersion: 1, boards: [{ id, path }] }` using two-space JSON indentation and a final newline. Preserve existing entries' paths when inserting. The roadmap tested a folder-tree replacement using a scratch index and a push from a sparse blob-less clone; it does not establish whether that push used `GIT_NO_LAZY_FETCH=1`.

`catalogGit()` always selects bundled Git, keeps user/global config, strips inherited `GIT_*`, sets `GIT_TERMINAL_PROMPT=0`, `core.hooksPath=` and `core.autocrlf=false`; `GIT_NO_LAZY_FETCH=1` is opt-in. The bundled Windows Git config provides GCM; its graphical prompt can work even though terminal prompts are disabled. `catalogRepository.refresh()` clones a bare, blob-less, single-branch repository and fetches the source branch explicitly to `refs/heads/<branch>`; its blob fetch helper can materialize catalog blobs by object ID. `catalog-operation-queue.ts` serializes source and root operations. Checkout bounds output to 64 MiB and network operations to 120 seconds.

`CatalogRefreshFlow.refresh()` returns a `lastError` state instead of necessarily throwing; the link must require a fresh successful result, not merely a retained older result. `publishedBoards.listEntries()` maps the ZIP catalog, so a newly published untagged board is present in the Git catalog result but is not necessarily a new row in the existing published list; catalog-derived display entries are outside this task. `board-editor-source.ts` and `SearchBoardsTab.ts` subscribe to the Git mirror and install registry for existing list projections.

## Implementation Plan

1. [x] **Shared publish rules — new `src/shared/board/board-publish.ts`.** Own the default exclusion patterns (`node_modules/`, `.env*`, `*.log`, `data/`, `*.db`, `*.sqlite`, `*.sqlite3`, `*.db-journal`, `*.db-wal`, `*.db-shm`, `.git`) and matcher, path proposal and validation, catalog insertion, push classification, request/result types and publish error codes. Match directory components and basenames at any depth; `.env*` and extension patterns apply to basenames. Directory rows end in `/`; `.git` is never publishable even if selected. Reuse `isSafeBoardId`, `boardDataIdFromRoot` and `parseCatalog`: extract the existing catalog path validator into an exported shared helper in `catalog-format.ts` so the reader and writer enforce the same limits and safe relative path rule. Require the proposed ID to equal the actual board data ID and the last path segment. Insert into parsed existing catalog or an empty schema-1 catalog when absent, sort by ID as the script does, serialize as two-space JSON plus newline, and validate the result again for size and duplicate limits. Reject malformed catalogs, never overwrite them as empty.
   - Put `BOARD_PUBLISH_CONFLICT`, `BOARD_PUSH_REJECTED`, `BOARD_PUSH_REFUSED`, `BOARD_ID_TAKEN`, and `BOARD_GIT_IDENTITY_MISSING` here rather than in checkout: these are publish-specific decisions consumed by main and renderer; keep existing checkout errors in `board-checkout.ts`. Throw with `codedError` from `src/shared/coded-error.ts`. Classify Git's `[rejected]` with `fetch first` or `non-fast-forward` as moved and `[remote rejected]` as refused; preserve all other errors, including authentication and network failures. Capture bounded stderr as well as stdout without logging credentials.
2. [x] **Shared main plumbing — new `src/main/board-catalog/catalog-git-runner.ts` and `board-index-location.ts`; shrink `src/main/board-catalog/board-checkout.ts`.** Move `raw`, `rawInput`, `runBounded`, `networkRaw`, their output cap and deadline machinery into the runner, retaining behavior and support for `--git-dir`, work tree, index, stdin, abort and lazy-fetch choice. Add a 300-second push deadline, distinct from the 120-second fetch deadline. Extract the SHA-256 root-key derivation, index path and pin ref into `board-index-location.ts`; checkout and publish both use it. Keep checkout's catalog lookup and current-path validation intact. Extract the existing omission/refresh-index operations into a shared checkout-index collaborator only if needed by both callers; no copied root/index rules.
3. [x] **Repository preparation — `src/main/board-catalog/catalog-repository.ts`.** Extract a reusable clone/health check and explicit source-branch fetch from `refresh()` so publish can prepare even when no last result exists and the branch has no `catalog.json`. Reuse `fetchObjectBlobs()` for a tip's catalog blob after checking its tree entry, type and size. Do not relax ordinary refresh's missing-catalog error. Resolve source through the registered source registry, validate source availability and branch, fetch `origin` into `refs/heads/<branch>`, and resolve the full tip commit. Do not accept a URL from the renderer; use the clone's configured `origin`. A missing branch or empty repository is an error, not an invented root commit.
4. [x] **File review — new `src/main/board-catalog/board-publish.ts`.** Export `boardPublishService.listPublishFiles({ sourceKey, root, boardId })`. Validate the source, absolute `BoardRoot`, root data ID and folder; use its `catalog.git`, preparing it as above if needed, and an isolated empty temporary index. Enumerate using `ls-files --others --exclude-standard -z` with `--git-dir`, `--work-tree` and the temporary index. Apply the board's own `.gitignore` at every depth, and suppress ambient global/repository excludes for this operation so those cannot silently change the review. Collapse each default-excluded directory to a single unchecked row and do not walk it; use Git's directory/ignore facilities or a pruned asynchronous traversal with Git ignore checks, not a full recursive listing followed by filtering. A selected directory must be expanded safely at publish time under the same ignore rules; reject `.git`, unsafe, missing, changed-to-directory or escaping paths and symlinks that could traverse outside the root. Use NUL-delimited Git input/output and literal path handling, not shell interpolation. Cleanup temporary indexes in `finally`.
5. [x] **Publish transaction — `board-publish.ts`.** Define `publish({ sourceKey, root, boardId, path, include })` returning `{ commit, treeHash, version, branch }`. Run the Git work under `catalogOperationQueue.runRootAndSource(root.key, sourceKey, ...)`, revalidate all inputs in main and ensure included paths are a subset of the current eligible review entries, with directory expansion explicitly selected. Require `board-manifest.json` in the selection, parse its content with `parseBoardCheckoutManifest`, and return its version. Do not write the board's files. Build a temporary board index from empty using `update-index --add` for selected files, then `write-tree`; do not replace the installed per-root index until push/link succeeds. Unselected files remain untracked. Extract a reusable commit builder in this service or a dedicated main collaborator: it takes a tip, board path and folder tree plus an optional catalog edit, initializes a scratch index with `read-tree <tip>`, removes the existing path using NUL-safe indexed paths, uses `read-tree --prefix=<path>/ <folder tree>`, writes the optional catalog blob with `hash-object -w --stdin` and `update-index --add --cacheinfo`, then `write-tree` and `commit-tree -p <tip> -m <message>`. US-2301 reuses that builder for Push and Release, supplying its own base-vs-tip board conflict check and tag logic. Always clean scratch files; never use the clone's default index. The publish commit message is `Publish <id> <version>` (the builder takes the message as a parameter; US-2301 uses `Update <id>` / `Release <id> <version>` or the user's text). Files keep their bytes (catalog git runs with `core.autocrlf=false`), so a CRLF file is committed as CRLF; this is intended, installs give back the same bytes.
   - At the freshly fetched tip inspect both parsed catalog entries and Git tree, including a file blocking a parent path and existing descendants. An existing ID at a different path gives `BOARD_ID_TAKEN`; an occupied path or incompatible entry gives `BOARD_PUBLISH_CONFLICT`. If the ID is already listed at exactly the path and the tip's path is a tree identical to the selected folder tree, link that tip without a commit or push: US-2301 needs this after a merged pull request. Same ID/path with different content is a conflict, never an overwrite. Recheck these rules after a fetch on retry.
   - Before `commit-tree`, read effective `user.name` and `user.email` via catalog Git, reject missing/blank values with `BOARD_GIT_IDENTITY_MISSING`; do not substitute a fabricated identity. `setGitIdentity(name, email)` validates nonblank single-line values and runs bundled `git config --global` for each. Catalog's command config overrides only hooks and autocrlf, not identity. Identity is unnecessary for the identical-tree link.
   - Push `<commit>:refs/heads/<branch>` to `origin` with the longer deadline and **lazy fetch enabled** (`noLazyFetch: false`), allowing pack-objects to obtain a genuinely missing object in a partial clone; keep it disabled for local inspection and fetch. Do not force push. On a classified moved rejection fetch the branch and rebuild once from its new tip, rechecking occupancy; a second moved rejection becomes `BOARD_PUSH_REJECTED`. A remote refusal becomes `BOARD_PUSH_REFUSED`; do not create a PR here. Verify partial-clone push live; the roadmap's sparse push alone does not prove no-lazy behavior.
6. [x] **Refresh and link — `src/main/board-catalog/catalog-service.ts`, `board-publish.ts`.** A successful push must refresh and persist the source result, confirm it contains this ID and path, install the prepared private index and update the pin to the commit before returning. Extract a lock-aware internal refresh operation from `boardCatalogService.refresh()` that performs the same refresh flow, success broadcast and availability checks while the caller already holds the source lock; public `refresh()` retains coalescing and acquires the lock. Do not call public `refresh()` while holding that lock. Protect the index/pin ordering and clean temporary files on failure; report a pushed-but-not-linked failure clearly, so retry uses the identical-tree link. If another remote update follows the push, only link when the refreshed tip still contains this exact tree and entry; otherwise report conflict. The link case follows the same refresh and pin path. Apply `boardZipOmissionPaths` / skip-worktree only to tracked omission paths actually absent, as `markOmissions` does; a newly built index normally contains only present files, so excluded paths must not be marked tracked. An index or pin failure after push must not falsely report success; preserve enough state for an identical-content retry.
7. [x] **Typed RPC — `src/ipc/contracts/boards.ts` and `src/ipc/main/board-handlers.ts`.** Add `listBoardPublishFiles`, `publishGitBoard`, `setGitIdentity` with shared request/result types, route to the singleton service via the existing `bindDomain<BoardsApi>` and add appropriate `boardTimeoutExemptions` for queued file enumeration, publish and identity configuration. Existing `src/ipc/renderer/api.ts` derives calls from `Api`; `src/ipc/main/endpoint-registry.ts` already sends `toWireError`. No new IPC protocol, error envelope or board bridge API.
8. [x] **Renderer — new `src/renderer/api/boards/board-git-publish.ts`.** Reload `boardInstallRegistry`, check `getById` with `BoardRoot.equals`, and refuse `BOARD_ID_TAKEN` before main when another root owns that ID; reject an existing ZIP or Git install at the same root as an inappropriate Publish target, consistent with EPIC-229 Decision 1. Call main, reload/recheck the registry after the RPC, and avoid overwriting an entry that changed during the operation. Record `{ id, root, version, installedAt: Date.now(), source, branch, commit, treeHash }`, without `tag`; `isValidEntry()` already accepts a branch-only Git ref. `record()` reloads again but is not a cross-window transaction. Use `boardGitCatalog.load()` as needed to pull the new result, and the install pattern's `invalidateBoardDisplayText`, `boardRegistry.reload()` and `customEditorRegistry.refresh()` where required; no trust/grant mutation or move. `BoardSourceModel` and `BoardInfoEditorView` already subscribe to `boardInstallRegistry.subscribeInstalled`, while `board-git-catalog.ts` handles the refresh broadcast and registry reload; confirm those subscriptions show the new source and the published-list consumers receive the catalog mirror update. No UI or facade in this task.
9. [x] **Verification and guardrails.** Run `npm run typecheck` and `npm run lint`. No unit tests or test harnesses. Keep all board rules in shared board modules or registries; no growth in roadmap §2.3 god files, no import-zone workaround via `await import()` or wrapper, no new protocol. Any strict-folder null fix is type-only unless explicitly recorded as a behavioral change. This task adds no `window.persephone` surface; if implementation changes it, bump `BOARD_BRIDGE_VERSION` and add its history line in `src/shared/board-bridge-version.ts`.

### Before → after examples

```ts
// src/main/board-catalog/board-checkout.ts, before
const digest = createHash("sha256").update(root.key, "utf8").digest("hex");
// After: both services obtain the same index and pin from board-index-location.ts.
const { index, pin } = boardIndexLocation(repo, root);
```

```ts
// src/ipc/main/board-handlers.ts, before
installGitBoard: async (_event, request) => boardCheckoutService.install(request),
// After: add alongside the existing typed handler; wire error handling stays shared.
publishGitBoard: async (_event, request) => boardPublishService.publish(request),
```

```ts
// src/main/board-catalog/catalog-service.ts, before
catalogOperationQueue.runSource(key, async () => this.refreshFlow.refresh(key, source));
// After: public refresh queues a shared lock-aware refresh; publish calls it while holding the source lock.
catalogOperationQueue.runSource(key, () => this.refreshWhileSourceLocked(key, source));
```

## Concerns / Decisions

- A push is irreversible once accepted; a subsequent refresh, index, pin or renderer registry failure must be reported as an incomplete link, never as a failed push that can safely be repeated blindly. Identical-content linking makes recovery possible; the registry recheck remains best effort across windows, as in EPIC-227.
- `ls-files --exclude-standard` ordinarily includes global and repository exclude sources as well as `.gitignore`; isolate those extra sources to implement Decision 8. A directory exclusion must not require traversing a large dependency tree. Explicit opt-in still respects `.gitignore` and `.git` is never included.
- Global Git configuration may be locked or unwritable; propagate that failure. GCM and host policy can refuse independently of the missing identity check. Never log credentials or parse host-specific refusal messages.
- An existing catalog entry is not evidence that its folder exists or is the same content. Only exact ID, path and tree equality permit linking. Parent path obstructions and malformed catalogs fail safely.
- A source refresh currently broadcasts before the renderer writes its new install entry. The renderer must record and trigger its own local updates after the RPC; do not assume the earlier broadcast alone refreshes the new entry in every window.

## Acceptance Criteria

- [x] Shared rules validate IDs/paths and catalog edits, preserve the script's sorted schema-1 format, reject malformed input, and classify moved versus remote-refused push output. The private index and pin use exactly checkout's root digest.
- [x] Manual live check in the private `andriy-viyatyk/persephone-catalog-test` source on `publish-test`, through the main-process script context importing `boardCatalogService` and `boardPublishService`: publish a synthetic local board including its manifest, a `.gitignore`-ignored file, a default-excluded file and an excluded directory. Review shows expected rows without walking the directory; remote commit changes only its folder and catalog; root and trust remain; registry, refresh, index, pin, version and branch agree; excluded files appear untracked. Verify first publication to a branch lacking `catalog.json` and identical-content re-link without a commit. Use only the test repo, never `persephone-boards`.
- [x] Live partial-clone push with the bundled Git succeeds while other boards' blobs are missing; verify unrelated tree content remains intact and record whether any blobs were fetched. Confirm GCM can prompt within the longer deadline, and missing identity produces the coded error; setting identity through the service enables commit creation.
- [x] Live someone-else-pushed-first check: advance an unrelated path after the first tip is read and before push, observe rejection, fetch and one rebuilt commit on the new tip, with the unrelated change preserved. A second rejection yields `BOARD_PUSH_REJECTED`. A server refusal yields `BOARD_PUSH_REFUSED`, not a retry or host-specific classification.
- [x] Live conflict check: advance the same ID or path before retry; observe `BOARD_ID_TAKEN` or `BOARD_PUBLISH_CONFLICT`, no overwrite and no successful link. Check a parent-file obstruction and same ID/path with different tree. Registry duplicate ID at another root is refused before main.
- [x] Success refreshes the catalog before pin/index link; a simulated post-push refresh or link failure reports incomplete state and an identical-content retry recovers. Checkout status can read the new pin/index. Cross-window registry writes retain the existing reload-before-write limitation.
- [x] `npm run typecheck` and `npm run lint` pass; no tests or harnesses, UI, release/tag/PR, new protocol or bridge surface were added. Follow all refactoring and strict-null guardrails above.

## Files Changed

| Path | Planned change |
|---|---|
| `src/shared/board/board-publish.ts` | New publish rules, contracts and coded errors. |
| `src/shared/board/catalog-format.ts` | Share existing catalog entry/path validation with the writer. |
| `src/main/board-catalog/catalog-git-runner.ts`, `board-index-location.ts` | New shared bounded runner and per-root index/pin derivation. |
| `src/main/board-catalog/board-checkout.ts` | Extract runner and location logic; preserve checkout behavior and shrink the file. |
| `src/main/board-catalog/board-publish.ts` | New review, commit builder, push, retry and link service. |
| `src/main/board-catalog/catalog-repository.ts`, `catalog-service.ts` | Reusable clone/fetch and source-lock-aware refresh. |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | Typed RPCs, handlers and timeout exemptions. |
| `src/renderer/api/boards/board-git-publish.ts` | New renderer registry/link coordinator. |
| `src/main/git-binary.ts`, `src/shared/board/board-checkout.ts`, `src/renderer/api/boards/board-install-registry.ts`, `board-registry.ts`, `board-git-catalog.ts` | No changes expected; reuse existing configuration, rules, registries and mirror. |
| `src/renderer/editors/board-info/`, board bridge and protocol files | No changes; UI and script facade belong to US-2302. |
| `doc/active-work.md`, `doc/epics/EPIC-229.md` | No changes for this document, per request. |

## Verification (Claude, 2026-12-07)

Live in dev Persephone through the main-process script context (`boardPublishService` added to its scope in
`src/main/mcp/ai-vision/main-script.ts`), against the private test repo, sources `epic229` and `epic229-nocat`:

- Review list of a synthetic board: `.gitignore`-listed file hidden; `.env`, `sample.db`, `ui.log` unchecked;
  `data` and `node_modules` one unchecked row each.
- Publish with a competing commit pushed to the branch between the fetch and the push (gated through a patched
  `requireIdentity`): rejected, refetched, rebuilt once on the new tip, pushed. The remote commit `Publish pubtest 0.1.0`
  adds only `boards/pubtest/*` and changes `catalog.json` (script format, sorted); the competing change stayed. An
  explicitly selected excluded file (`ui.log`) went in. Pin ref written; `BoardCheckoutService.status()` reads the new
  index (excluded files untracked).
- Push from the blob-less clone fetched no blob (14 blobs still missing afterwards), so lazy fetch was not needed.
- Publishing the identical folder again linked without a commit; a changed folder gave `BOARD_PUBLISH_CONFLICT`; a
  path other than `boards/<id>` is refused by the validator.
- First publish to a branch without `catalog.json` created it and the refresh after it succeeded.
- `[remote rejected]` (push URL pointed at a local bare mirror with a locked branch ref) gave `BOARD_PUSH_REFUSED`.

Defects found and fixed during verification: `update-index --index-info -z` (git requires `-z` first); every existing
parent tree (`boards`) counted as an obstruction; `read-tree --prefix` needs every blob already in the index, which a
blob-less clone does not hold (replaced by `ls-tree -r` of the folder tree fed to `update-index --index-info` under the
prefix); `write-tree` now runs with `--missing-ok`; one `hash-object --stdin-paths --no-filters` process instead of one
per file.

Not verified: a second consecutive rejection (`BOARD_PUSH_REJECTED`), the missing-identity error and
`setGitIdentity` (would change the user's global git config), the renderer coordinator `board-git-publish.ts`
(exercised through Board Info in US-2302), a Git Credential Manager sign-in prompt.
