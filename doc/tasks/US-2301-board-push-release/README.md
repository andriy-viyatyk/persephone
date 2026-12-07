# US-2301: Push, Release and pull requests (main)

## Goal

Add Push and Release for installed Git boards, including a pull-request branch option, without moving the board folder. This is task 2 of [EPIC-229](../../epics/EPIC-229.md); Board Info controls and script facade are US-2302.

## Background

US-2300 is implemented and live-verified; its [task and Verification section](../US-2300-board-publish-engine/README.md) document the builder and blob-less-clone defects. `BoardPublishService` in `src/main/board-catalog/board-publish.ts` already reviews files, checks identity, builds commits and retries Publish. `buildCommit()` calls `buildCommitAtLocation()`: it reads the tip into a scratch index, removes the path, inserts `ls-tree -r` entries via `update-index -z --add --index-info`, and uses `write-tree --missing-ok`. Never use `read-tree --prefix` on the populated index; missing blobs make it fail. Put `-z` before `--index-info` and `--stdin`. The builder accepts an optional catalog edit; Push/Release omit it.

`board-index-location.ts` hashes `BoardRoot.key` for the private index and `refs/persephone/installed/<digest>` pin. `BoardCheckoutService.currentCheckout()` in `src/main/board-catalog/board-checkout.ts` prefers the pin, falls back to recorded commit/tree, validates them and calls `ensureIndex()`, which can rebuild the real index and write the pin. `readStatus()` refreshes its index and returns modified, deleted and untracked paths. These mutations must not occur on a conflict or PR path. Checkout resolves board path from the last catalog result, rechecks it under the root/source queue, and handles non-source branches with `BRANCH_NAMESPACE` (`refs/persephone/board-branches/`): `listBranches()` fetches there and `resolve()` reads that private ref. Do not assume `boards/<id>` for an existing board.

`catalogRepository.preparePublishTip()` prepares a blob-less clone and fetches the **source** branch to `refs/heads/<branch>`. `boardCatalogService.refreshWhileSourceLocked()` avoids re-entering the source queue and returns a state whose `lastError` must be checked. `refreshAndLink()` currently requires the Publish-proposed path, validates the source branch tree, and returns the source branch; it cannot directly link a non-source branch. `runCatalogGit()` bounds output and accepts input/deadlines (120 s fetch, 300 s push); `catalogGit()` uses bundled Git and disables terminal prompts. `listPublishFiles()` uses isolated review indexes, board `.gitignore`, default unchecked exclusions and collapsed excluded directories; selection expansion validates paths and rejects symlinks.

`codedError()` in `src/shared/coded-error.ts` carries only `code`; `toWireError()` in `src/shared/wire-error.ts`, used by `src/ipc/main/endpoint-registry.ts`, serializes only `{ code, message }`. Use a typed result union for conflict and refusal rather than inventing an error envelope: remote and local file lists must survive RPC. Keep ordinary failures as coded errors. `boardInstallRegistry.isValidEntry()` accepts a tag without branch, a branch without tag, or neither; `switchGitBoardFiles()` and `sameInstalledGitEntry()` in `src/renderer/api/boards/board-git-install.ts` show registry updates and concurrency checks.

The bundled Windows `.cache/dugite-git/win32-x64/etc/gitconfig` configures Git Credential Manager and `credential.https://dev.azure.com.useHttpPath=true`, not GitHub specifically. Effective user/repository configuration may enable it for GitHub. `src/main/version-service.ts` and `src/main/board-download-service.ts` use Electron `net.fetch`, which uses Electron's network stack and proxy settings. [EPIC-228, For epic 5](../../epics/EPIC-228.md#for-epic-5-publish-and-release-from-persephone) requires atomic branch/tag push to preserve the annotated tag and trigger the release workflow.

## Implementation Plan

1. [x] **Shared rules and contract — `src/shared/board/board-publish.ts`.** Own request/result types, strict version validation, manifest text replacement, GitHub HTTPS URL parsing and PR branch naming here. Reuse `parseStrictSemVer()` and `compareVersions()` from `src/shared/version-utils.ts` (its arguments are current, latest), `parseBoardCheckoutManifest()`, `isValidCatalogBranch()` and `classifyBoardPushRejection()`. Accept exact current version for recovery; otherwise require strictly greater semver precedence, including prereleases (different build metadata alone is not greater). Parse JSON and locate the single top-level `version` string token without altering whitespace, line endings, escapes or nested values; reject ambiguous duplicate top-level keys and validate the resulting manifest. Parse only a safe normalized `https://github.com/<owner>/<repo>` source, including an optional `.git` suffix; encode path components for the API. Form and validate `persephone/<id>-<first 7 commit hex>`.

   Before → after contract (illustrative types, use named interfaces):

   ```ts
   // Before: PublishGitBoardResult is a single successful result.
   // After: Push and Release use an explicit result for UI-actionable outcomes.
   type BoardPushResult =
       | { kind: "done"; commit: string; treeHash: string; version: string; branch?: string; tag?: string }
       | { kind: "conflict"; remote: string[]; local: string[] }
       | { kind: "refused" }
       | { kind: "pull-request"; branch: string; url?: string; reason?: string };
   ```

   Define discriminated done variants so Push always has `branch` and Release always has `tag`; define typed requests containing source, board ID, root, recorded commit/tree, optional current branch, selected untracked paths and PR option; Push also accepts message, Release version/notes. Validate all fields again in main. `remote` and `local` are board-relative paths, including deletions; local includes tracked edits and selected untracked files. No token in any result.

2. [x] **Extract reusable checkout and publish plumbing.** Keep `board-publish.ts` focused on Publish and its existing builder, avoiding growth far beyond ~400 lines. Add `src/main/board-catalog/board-release.ts` as the Push/Release transaction owner. Extract only genuinely shared operations into focused collaborators in `src/main/board-catalog/`: checkout location/path validation, pin-or-recorded resolution, private-index preparation, status and omissions from `board-checkout.ts`; review and safe selection expansion from `board-publish.ts`; and post-success index/pin linking from `refreshAndLink()`. Reuse those helpers from their existing callers, rather than duplicating rules. Extractions are moves: Publish and checkout behavior (including the US-2300 verification fixes: `ls-tree -r` + `update-index -z --add --index-info` instead of `read-tree --prefix`, `write-tree --missing-ok`, one `hash-object --no-filters --stdin-paths`) must stay exactly as it is. Make the preparation used by Push/Release read-only with respect to the real index and pin: copy an existing index to a unique temporary file, or reconstruct a temporary index from the validated base tree with checkout's omission/skip-worktree behavior. Never call `currentCheckout()`/`ensureIndex()` in a way that mutates real state before an outcome is known. Clean temporary files in `finally`.

   Extend `catalog-repository.ts` to prepare/fetch the registered source and, when target differs, fetch the validated target branch into the same private branch namespace used by checkout; extract/share the namespace and fetch helper with `listBranches()`/`resolve()`. Resolve its fresh commit; never overwrite source identity or use a renderer-supplied URL. Recheck source and catalog path while holding `catalogOperationQueue.runRootAndSource()`. Source branch is `entry.branch ?? source.branch`, including tag and detached entries; push only to `refs/heads/<branch>`.

3. [x] **Review and snapshot — `board-release.ts`.** Add `listBoardPushFiles` using the extracted `listPublishFiles` review machinery against the installed board's temporary index: list only untracked candidates, respect board `.gitignore`, keep default exclusions unchecked and excluded directories as one row. Revalidate requested rows and expand selected directories safely. Copy the per-board index, update *all* tracked modified/deleted files from the work tree, and add only selected untracked files; preserve tracked omissions and handle filenames with NUL-delimited Git plumbing and literal paths. Hash work-tree bytes without filters, preserving modes and the existing safety checks. Produce folder tree and local changes from the same snapshot; do not mutate the work tree, real index or pin. Compare snapshot against the base tree for the local list, including the staged manifest bump on Release.

4. [x] **Push transaction — `board-release.ts`.** Under the locks prepare base (pin first, recorded commit/tree fallback) and fresh target tip. In this exact order: (a) if tip's tree at the catalog path equals the folder tree, refresh and link to tip without committing or pushing; (b) otherwise if tip's path tree differs from base's, return conflict with `diff-tree` between the two path trees and the local snapshot list; treat missing/obstructed paths as changes and enumerate safely; (c) otherwise require identity using the extracted US-2300 check, call `boardPublishService.buildCommit()` with no catalog edit and the user's message or `Update <id>`, then push. Use `classifyBoardPushRejection(catalogGitErrorOutput(error))`: `[remote rejected]` returns `refused`; a moved branch refetches and repeats **all** checks once, then throws `BOARD_PUSH_REJECTED`; other errors propagate. No refresh/link on conflict or refusal. For PR mode run the same tip and conflict checks, then push the built commit to its PR branch instead of the target; do not link. Identical content may use the normal re-link outcome.

5. [x] **Release transaction — `board-release.ts`.** Read and validate the folder manifest, apply the shared version rule in memory, hash the replacement text into the temporary index, and leave the disk untouched until the branch push (or PR branch push) succeeds. Query `ls-remote` for both tag and peeled tag before push; an existing tag at another commit is an error. Decide the intended commit after the tip checks, including conflict check before any branch/tag push. If tip tree equals the bumped folder tree and its manifest is that version, release the tip with a tag-only push. Otherwise build `Release <id> <version>` on the tip. Require configured identity for commits and annotated tags; reuse `setGitIdentity`/`BOARD_GIT_IDENTITY_MISSING`. Create an annotated local tag in catalog.git with notes or `<name> <version>`; recreate it when a moved-branch retry rebuilds the commit, without deleting remote tags. Push new commit and tag together with `git push --atomic origin <commit>:refs/heads/<branch> refs/tags/<tag>`; do not silently fall back to non-atomic. On a tag rejection re-query remote and accept only when its peeled commit equals the intended commit and the branch update is established; otherwise apply the same moved/refused classification or report the tag collision. A pre-existing identical tag is success only when the intended commit and target branch state satisfy the release; do not skip a needed branch update.

   After successful direct push or tag-only success, write the exact bumped manifest, refresh the prepared index against the work tree, refresh the source, then install the index and pin and return the tag. Preserve edits made concurrently: compare the disk manifest with the originally read bytes before replacing it; if changed, report the remote success and reconciliation steps rather than overwrite it. On PR branch push, write only that manifest bump; leave index, pin and registry unchanged, so the bump remains a tracked local change. On any failure before branch push leave the manifest unchanged.

6. [x] **Post-success linking — extracted link collaborator.** Reuse `refreshWhileSourceLocked()` and require a fresh successful result. For a source-branch target, verify the refreshed catalog's actual board path and tree; for a non-source branch refresh the source for catalog metadata, then independently fetch/verify the target branch tree at the actual path. Do not demand the non-source tree match the source branch. Prepare and refresh the index with checkout's omission rules, atomically replace it and update the pin only after successful remote operation and verification. Handle a failure after a remote push explicitly as a partial success requiring retry/reconciliation, as Publish does; do not misclassify it as a push rejection. Return `{ commit, treeHash, version, branch }` for Push and `{ commit, treeHash, version, tag }` for Release.

7. [x] **Host pull request — new `src/main/board-catalog/host-pull-request.ts`.** After pushing the new branch, use the shared URL parser. Other hosts return the branch without URL. For GitHub, run `git credential fill` through bundled `catalogGit()` (with `--git-dir=<catalog.git>` so repository config applies) with stdin `protocol=https\nhost=github.com\npath=<owner>/<repo>.git\n\n`. Always pass `path`: git itself drops it unless the effective `credential.useHttpPath` for that URL is true, so no config query is needed. Give the lookup the 300 s push deadline: Git Credential Manager may open its sign-in window. Keep the credential output and token in memory for one request; do not pass through `runCatalogGit`'s captured error output, logging, exception causes or renderer. Bound credential lookup and sanitize all failures. Use Electron `net.fetch` with bounded time, GitHub JSON headers, bearer authorization and `POST https://api.github.com/repos/{owner}/{repo}/pulls`; supply title, head, base target branch and body from the operation. Validate the returned HTTPS GitHub PR URL. Any failed lookup or HTTP request, including 422 already exists, returns the pushed branch and a safe reason; never include raw response/credential text. A Release PR has the bumped manifest but no tag; a later tag-only Release after merge creates it.

8. [x] **Typed RPC and renderer coordination.** Add `listBoardPushFiles`, `pushGitBoard`, `releaseGitBoard` and timeout exemptions to `src/ipc/contracts/boards.ts`; bind them through `src/ipc/main/board-handlers.ts` using existing typed RPC and wire error. In `src/renderer/api/boards/board-git-publish.ts`, reload `boardInstallRegistry`, validate the selected entry and pass recorded fields and branch. After a `done` result, reload and compare with the entry captured before the call using `sameInstalledGitEntry`; if changed, report reconciliation rather than overwrite. Verify the manifest/result, record commit/tree/version and exactly one of branch or tag, then refresh catalog/display/board registries following `switchGitBoardFiles()` and existing Publish. On conflict, refusal or PR result do not write the registry. Concurrent registry or disk changes after remote success must be reported as reconciliation, not silently lost.

   ```ts
   // Before: only api.publishGitBoard(request) and record a new entry.
   // After: const result = await api.pushGitBoard(request);
   //        if (result.kind === "done") record the revalidated updated entry;
   //        return every other result unchanged for US-2302.
   ```

9. [ ] **Verification.** npm run typecheck and npm run lint pass. Manual live checks remain for Claude. Claude runs live checks through `src/main/mcp/ai-vision/main-script.ts` main-process script context, exposing the new service there if needed. No unit tests or test harnesses. Run `npm run typecheck` and `npm run lint`; exercise tracked modification/deletion and selected/unselected untracked files with ignore and default exclusions. Push a change and inspect remote commit, real index, pin, registry and clean tracked status. Race a same-board remote change and verify both lists plus unchanged disk/index/pin/registry; race an unrelated change and verify rebuild, then a second rejection and refusal classification. Merge a PR and verify identical-tree re-link without a push. On test repo `andriy-viyatyk/persephone-catalog-test` branch `publish-test`, release with atomic branch/tag push, inspect the annotated tag and workflow's GitHub release; repeat with the tag already peeled to the same commit. Exercise Release PR then merged tag-only Release, and open a GitHub PR against the test repository; verify failed/422 and non-GitHub outcomes retain the branch without exposing credentials. Check non-source branch routing and failure/recovery after remote success. Record observations in this task document.

## Concerns

- Remote push, disk write, index/pin and renderer registry cannot be one atomic transaction. Report which remote action succeeded and make identical-tree/tag retries recoverable; never silently overwrite a concurrent manifest or registry edit.
- A PR intentionally leaves the board pinned to its original commit; the Release manifest bump remains a local change until merge and re-link. A tag at another commit is never overwritten. Respect the effective credential configuration and redact all credential-bearing failure paths.
- No new protocol code, board rules outside `src/shared/board/` and board registries, or growth of a roadmap §2.3 god file. Use direct imports consistent with `eslint.config.mjs` zones; no `await import()` or wrapper to evade a zone. Any `window.persephone` change requires a `BOARD_BRIDGE_VERSION` bump and history line in `src/shared/board-bridge-version.ts`. This task plans no such change. Strict-folder null-check fixes are type-only unless separately recorded as behavioral changes.

## Acceptance Criteria

- [x] Push targets the selected/current branch or source fallback, includes all tracked edits and selected eligible untracked files, and links identical merged content without a push.
- [x] Base-to-tip board conflict returns both accurate file lists and changes no disk, real index, pin or registry; unrelated branch movement retries once, refusal is actionable, second movement is coded.
- [x] Release validates strict semver and tags, preserves manifest formatting, protects concurrent edits, and pushes annotated tag atomically with a new commit; same-commit tag and tag-only recovery work.
- [x] PR branch contains the intended tree without a tag, provides a GitHub URL or safe reason where applicable, and leaves pin/index/registry unchanged; Release writes only its manifest bump after the branch push.
- [x] Typed RPC and renderer coordinator preserve structured outcomes and update valid registry state only on direct success. Live checks and typecheck/lint pass; observations are recorded.

## Files Changed Summary

| File | Planned change |
|------|----------------|
| `src/shared/board/board-publish.ts` | Shared rules, request and result types. |
| `src/main/board-catalog/board-branch-ref.ts`, `board-index-location.ts`, `board-index-omissions.ts`, `board-publish-review.ts` | Shared branch refs, pin resolution, omission handling, post-success index/pin installation and file review. |
| `src/main/board-catalog/board-release.ts` | New Push/Release transaction and retry owner. |
| `src/main/board-catalog/host-pull-request.ts` | New credential lookup and host API owner. |
| `src/main/board-catalog/board-publish.ts`, `board-checkout.ts` and focused collaborators in the same directory | Extract and reuse builder-adjacent review, checkout and link plumbing without duplicating rules. |
| `src/main/board-catalog/catalog-repository.ts` | Prepare target branch via private refs. |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | Typed RPCs, exemptions and bindings. |
| `src/renderer/api/boards/board-git-publish.ts` | Coordinate Push/Release and registry updates. |
| `src/main/mcp/ai-vision/main-script.ts` | Expose new service for live verification if necessary. |
| `doc/tasks/US-2301-board-push-release/README.md` | Track implementation and live verification. |

No changes planned: `doc/epics/EPIC-229.md`, `doc/active-work.md`, Board Info UI/facade (US-2302), `src/shared/wire-error.ts`, `src/shared/coded-error.ts`, `src/renderer/api/boards/board-install-registry.ts`, `src/main/git-binary.ts`, or workflow files in the catalog repository.

## Verification (Claude, 2026-12-07)

Live through the main-process script context (`boardReleaseService`), private test repo:

- Push review lists only untracked candidates; Push of an `index.html` edit made `Update pubtest` with that one file.
- Same-file edit on the remote and here: `conflict` with `remote: [index.html]`, `local: [index.html]`; pin, index and
  files unchanged. Folder made equal to the tip: Push linked to the remote commit without a push.
- Release 0.2.0: one commit (`Release pubtest 0.2.0`, manifest only, formatting kept) and an annotated tag with the
  multi-line notes, pushed with `--atomic`; the manifest on disk bumped afterwards, status clean. Release 0.2.0 again:
  the remote tag already at the commit counts as success.
- Release 0.3.0 as a pull request: branch `persephone/pubtest-382a756` and a real pull request through the GitHub REST
  API (token from `git credential fill`, bundled Git Credential Manager); manifest bumped on disk, pin unchanged. After
  `gh pr merge`, Release 0.3.0 tagged the merge commit only.
- Rebase: a remote change to another file of the board (a `versions-manifest.json`, as the persephone-boards workflow
  writes after each release) plus a local edit: the remote file came into the folder and the push went on top.
- End to end on `publish-test` with the EPIC-228 workflow copy: Publish `relcheck` 0.1.0 (the branch run released
  0.1.0 at HEAD and committed `boards/relcheck/versions-manifest.json`), then Release 0.2.0 from Persephone rebased over
  that commit and pushed commit plus annotated tag atomically; the tag run released `relcheck-v0.2.0` with its ZIP and
  kept the annotated tag.

Changes made in verification: the review dropped tracked files (they always go in); `hash-object --stdin-paths -z`
does not exist (back to newline-separated paths); the folder `write-tree` runs with `--missing-ok` (a zip-adopted
board's omitted files have no local blob); Publish prepares the source clone before its review (a never-refreshed
source failed with "Cannot use simple-git on a directory that does not exist"); **rebase of non-overlapping remote
changes** (`updateFolderToTip`): without it every Push after a release to `persephone-boards` would stop as a
conflict, because the workflow rewrites `boards/<id>/versions-manifest.json`; the stale-registry check
(`recorded tree != pin tree` threw) was dropped because the pin is the truth (EPIC-227 Decision 10) and a rebase moves
the pin before the push.

Not verified: a second consecutive rejection, a refused Release (same classifier as Publish, verified there), a non-source
branch target, a non-GitHub host, the renderer coordinator (US-2302 exercises it).
