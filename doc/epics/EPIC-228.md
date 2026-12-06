# EPIC-228: `persephone-boards` and the site

## Status

**Status:** Completed (2026-12-07)
**Created:** 2026-12-07

## Overview

The publish automation in `persephone-boards` learns to release a board from a tag Persephone pushed: it creates the
missing GitHub release, ZIP and manifest entries from the tagged commit, runs on tag pushes, and starts the site's
deploy when it released something. This is epic 6 of the [git board catalogs roadmap](../reviews/git-board-catalogs-roadmap.md)
(section 8, changes 2-5; change 1, `catalog.json`, was done in [EPIC-226](EPIC-226.md)). It must be live before epic 5
(Publish and release from Persephone) ships. Origin: [US-2288](../tasks/US-2288-built-in-git-board-catalogs/README.md).
All code is in the `persephone-boards` repo (`scripts/publish-board.mjs`, `.github/workflows/publish-boards.yml`);
Persephone itself and the site do not change.

## Goals

- A tag `<id>-v<semver>` with no GitHub release gets one, on the existing tag, with the ZIP built from the tagged
  commit's board folder, plus its `boards-manifest.json` entry and `versions-manifest.json` line on main. The skip
  check is "a GitHub release exists for the tag", not "the tag exists".
- The workflow also runs on `push: tags: ['*-v*']`, checks out main, and commits the manifests to main.
- A run that released something starts `deploy.yml` in `andriy-viyatyk/andriy-viyatyk.github.io`, through a secret the
  user creates; without the secret the step leaves a notice.
- `boards-manifest.json` stays for good as the site's board list, and its entries carry `size`.
- A normal run on today's repo (158 tags, all with releases) publishes nothing.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| US-2298 | Publish script: release tags without a GitHub release, `size` field (`persephone-boards/scripts/publish-board.mjs`) | Done (staged in `persephone-boards`, not pushed) |
| US-2299 | Publish workflow: tag pushes, manual runs, site deploy; repo docs (`.github/workflows/publish-boards.yml`, `CLAUDE.md`, `README.md`) | Done (staged in `persephone-boards`, not pushed) |

No task folders: both tasks are one script and one workflow in another repo, done directly by Claude (as US-2292 was in
EPIC-226), and this document holds their details. Codex was not used: the work is network-bound testing against GitHub,
which Codex cannot run.

## What the script does now

`node scripts/publish-board.mjs` (CI or local; `--dry-run` prints the plan and changes nothing):

1. Lists the tags on **origin** (`git ls-remote --tags`, annotated tags peeled to their commit), keeps the ones that are
   exactly `<id>-v<semver>` for a board folder on main, and lists the repo's GitHub releases (`gh api --paginate`,
   drafts included).
2. Candidates: every such tag with no release (released from the tagged commit, `--verify-tag`), plus every board whose
   `version` on main has no tag (released at HEAD with `--target <HEAD sha>`, `gh` creates the tag, as before).
   A local-only tag is never released.
3. For each candidate, oldest first per board: `board-manifest.json` at the release commit must have the tag's version
   (otherwise the tag is reported and skipped); the board folder is extracted with `git archive` (repo bytes, autocrlf
   off) and zipped with the same exclude list and zip tools as before; `gh release create`.
4. Manifests on main: the `boards-manifest.json` entry is replaced only when the version is not older than the entry
   there; the `versions-manifest.json` line is inserted in semver order without reordering the others.
5. Every entry gets `size` (below); entries without it are filled in from their release tag.
6. Commits only the changed manifest paths and pushes to the checked-out branch; a rejected push fetches, rebases the
   commit once and pushes again. Writes `published=true` to `$GITHUB_OUTPUT` when a non-pre-release was released.

## Decisions

Made by the agent running this epic (the user delegates such decisions); the roadmap links here.

1. **One release path for both cases.** The ZIP is always built from a commit (`git archive <commit>:boards/<id>`),
   not from the working tree, for main-tip versions too. In CI the bytes are the same as before (Linux checkout = repo
   bytes, no `.gitattributes`); the release, the manifest entry and a later git install now describe exactly the same
   files, and the tag created at HEAD is pinned with `--target` instead of "whatever main is on GitHub at that moment".
2. **Tags come from origin, not the local clone.** Found in testing: a local run picked up a tag that was never pushed.
   The script now reads `ls-remote` and fetches a tagged commit it does not have.
3. **`size` added now, with a one-time backfill.** It is harmless: Persephone's zip-catalog reader
   (`validateBoard()` in `src/main/published-boards-service.ts`) copies named fields only, and the site casts the JSON
   to its `Board` type, which ignores extra fields. `size` is the sum of blob sizes at the release commit under
   `boards/<id>`, without the names the ZIP leaves out: the ZIP's unpacked size (checked: `chess-v1.2.2` gives 280,875
   bytes both ways). It is not the ZIP's size, which is what the site shows today. Filling in the 27 current entries
   now means the site can switch to `size` whenever the ZIPs go, without waiting for every board to release again.
4. **An older version keeps the newer entry.** A tag below the board's current `boards-manifest.json` version (a late
   release of an old version, or main's folder already ahead) adds its history line but leaves the entry alone, and is
   released with `--latest=false` so GitHub's repo-wide "Latest" badge does not move to it. A main version below the
   entry (not expected) is handled the same way.
5. **Pre-releases get a GitHub release but no manifest entry or history line.** Persephone versions that read
   `boards-manifest.json` have no pre-release opt-in and would offer it as an update; git-capable Persephone reads the
   tag directly. They are released with `--prerelease` and do not start the site deploy.
6. **Main's board folder is never touched by a tag release.** Only `boards-manifest.json`, `versions-manifest.json`
   and `catalog.json` are written. When the tag is ahead of main's `version`, main's next run finds that version
   released (or tagged) and does nothing.
7. **Concurrency: one group, queued, every run does the whole job.** Each run scans all boards and tags, so the first
   run does the work and later ones publish nothing. GitHub keeps one pending run per group and cancels an older
   pending one when a newer one arrives; that is harmless for the same reason.
8. **`workflow_dispatch` added.** GitHub starts no run for a push of more than three tags at once, nor for a tag on a
   commit whose tree has no tag trigger (any commit before this change); a manual run catches up.
9. **Site deploy failures never fail the publish.** The step runs only when `published == 'true'`, has
   `continue-on-error`, leaves a notice when `SITE_DEPLOY_TOKEN` is empty and a warning when `gh workflow run` fails
   (an expired token). The site's `deploy.yml` already has `workflow_dispatch`.
10. **A lost manifest commit never comes back**, because the next run sees the releases and skips them. So the
    manifest push retries once with a rebase, and a release that fails (a `gh` error) skips only that board: the run
    still commits the manifests of the releases made before it, then fails. (The per-release failure path was not
    exercised in testing.)

## For epic 5 (Publish and release from Persephone)

- **Push the release commit and its tag in one `git push --atomic <remote> <branch> <tag>`.** If the commit arrives
  first, the branch run can see the new `version` with no tag and create a lightweight tag at HEAD itself; Persephone's
  annotated tag push is then rejected. With both refs in one push, the run sees the tag and releases it as is.
- If a tag push is still rejected because the tag exists **at the same commit**, treat it as success.
- After the tag push the GitHub release, ZIP and `boards-manifest.json` entry follow within a minute or two (one
  workflow run), and the site within a few more minutes once `SITE_DEPLOY_TOKEN` is set.
- The tagged commit must be one whose tree has the new workflow (any commit on main after this epic is merged), or the
  tag push starts no run; the next push to main or a manual run then releases it.

## User action: site deploy token

Until this is done the workflow publishes normally and the site picks up releases at its daily 03:17 UTC build.

1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
   Resource owner `andriy-viyatyk`; Repository access **Only select repositories** → `andriy-viyatyk.github.io`;
   Repository permissions → **Actions: Read and write** (Metadata read-only is added automatically). Nothing else.
2. `persephone-boards` → Settings → Secrets and variables → Actions → New repository secret: name
   **`SITE_DEPLOY_TOKEN`**, value the token.
3. When the token expires, the step leaves a warning on the run; create a new token and update the secret.

## Site: future change (not made now)

When the release ZIPs go (a later Persephone release, roadmap section 8 "Order"): in
`andriy-viyatyk.github.io/src/lib/boards.ts` the `Board` type gets `size?: number` and `archive?` becomes optional;
`src/pages/boards/[id].astro` (line 124, `board.archive.size`) reads `board.size` and its label changes from a download
size to the board's size. Nothing else on the site reads `archive`.

## Testing

On the private test repo `andriy-viyatyk/persephone-catalog-test`, branch `publish-test` (synthetic boards `alpha`,
`beta`; the workflow copy targets `publish-test` instead of `main`):

- **Branch push as today:** alpha 1.0.0 and beta 1.0.0 released at HEAD with `--target`, manifests and `catalog.json`
  committed, `size` written; deploy step left the "SITE_DEPLOY_TOKEN is not set" notice.
- **Tag without a release, ahead of the branch:** annotated `alpha-v1.1.0` on a side commit (not on the branch, with an
  extra `marker-1.1.0.txt`); released on the existing tag, ZIP holds the side commit's files, entry moved to 1.1.0,
  history line added, the branch's `board-manifest.json` still says 1.0.0.
- **Older tag:** `beta-v0.9.0`, `beta-v1.0.3`, `beta-v1.0.4` below the entry: entry kept at the newer version, history
  lines inserted in semver order. `beta-v1.0.3` (released before the `--latest=false` fix) took GitHub's "Latest"
  badge; `beta-v1.0.4`, released after it, left the badge where it was.
- **Pre-release:** `alpha-v1.2.0-beta.1` released as a pre-release, no manifest change, no deploy step.
- **Bad tag:** `alpha-v9.9.9` on a commit whose manifest says 1.0.0: reported and skipped on every run (tag deleted
  afterwards).
- **Branch and tags together:** `git push --atomic` of the branch with beta 1.1.0 plus `beta-v1.1.0` and
  `alpha-v1.1.0`: the branch run released both tags as they were (`beta-v1.1.0` stayed an annotated tag), the queued
  `alpha-v1.1.0` run was cancelled by the newer pending `beta-v1.1.0` run, which published nothing.
- **Re-run:** `gh run rerun` of a finished run published and committed nothing.
- **Tag on a commit without the workflow:** no run started; the next branch run released it.
- **Windows local fallback:** run from PowerShell (`tar.exe` = bsdtar, `Compress-Archive`): released `beta-v1.0.2`
  from its tag with LF bytes and a nested folder, ignored a local-only tag.
- **Size backfill:** an entry with `size` removed got it back on the next branch push ("Update boards-manifest.json"),
  no deploy.
- **Branch moved during a run:** local run with the clone one commit behind: push rejected, rebased, pushed.
- **Real repo, read-only:** `gh api` lists 158 releases for the 158 tags (none draft or pre-release), every board
  version is plain semver, and `--dry-run` on `persephone-boards` reports nothing to release and only the `size`
  backfill of all 27 entries.

Not tested: the deploy step with a real token (needs the user's token), `workflow_dispatch` (the test repo's default
branch has no copy of the workflow), a push of more than three tags, and the first real run on `persephone-boards`.

## What merging `persephone-boards` develop → main triggers

One Publish Boards run (branch push): no release (every tag has one), no site deploy, and one commit to main,
"Update boards-manifest.json", adding `size` to all 27 entries. `catalog.json` is unchanged. From then on the workflow
also runs on every pushed `*-v*` tag.

## Notes

### 2026-12-07
- Epic written, implemented and tested in one autonomous run; completion skills skipped (nothing in Persephone changed
  except these docs and the roadmap: no code for `/review`, no developer doc describes the publish workflow for
  `/document`, no guide covers it for `/userdoc`).
