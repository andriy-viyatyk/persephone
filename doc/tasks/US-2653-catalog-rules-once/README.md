# US-2653: Catalog modules — each rule once, smaller modules

Epic: [EPIC-287](../../epics/EPIC-287.md). Finding: AUT2-1 (2) and (4) in
[06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md).

## Goal

Run each catalog rule once and split the large catalog modules, without losing a proof. Say why one Publish or Release click is slow, for the backlog.

## Background

### What is shared and what exists once for each kind

| Part | Code | Used by |
|------|------|---------|
| Publish flow | `publishCatalog`, `selectCatalogPublishFiles` (`src/main/catalog/catalog-publish.ts`) | boards, toolsets, site extensions |
| Push and release flow | `releaseCatalogFolder`, `pushCatalogFolderUpdate`, `planCatalogFolderUpdate`, `updateCatalogFolderToTip` (`catalog-release.ts`) | all three (site extensions and toolsets have no Push button) |
| Publish and release adapter | `CatalogPublishKindService` (`catalog-publish-kind-service.ts`) | **one class** for toolsets and site extensions |
| Board adapters | `BoardPublishService` (`board-catalog/board-publish.ts`), `BoardReleaseService` (`board-release.ts`), `BoardRemoteUpdate` | boards only |
| File changes | `materializeCheckout` (`catalog-materialize.ts`), `catalog-checkout.ts` | all three; boards enter through `board-checkout.ts` |
| Install, update, remove | `catalog-install-service.ts`, renderer `CatalogItemLifecycle` | toolsets and site extensions; per kind: `catalog-install-kinds.ts`, `toolset-catalog-item.ts`, `site-extension-catalog-item.ts` |
| Repository list | `catalog-source-registry.ts`, `catalog-source-service.ts` | all three |
| Dialog | `CatalogPublishCoordinator` (toolsets, site extensions); `BoardPublishModel` (boards); one shared view | |

So toolsets and site extensions share almost all publish and release code. Boards share the two flow functions, not their callers, errors or dialog model. Most board tests therefore reach board-only branches.

### Size now

The 13, 7, 5 and 4 minutes of the review (2026-12-23) are older than the EPIC-282 regression tests. The recorded times of separate runs (2026-12-23 to 12-25, many of them single-test runs, app start not counted) add up to about:
`tools/catalog` 37 min, `boards/catalog` 24 min, `browser/site-extensions` 8 min, `tools/tools-hub` 7 min. These are estimates, not one measured run. All estimates below use them.

## Implementation Plan

### 1. Take the "before" list

- [x] Save the script of [section 6](#6-proof-that-nothing-is-lost) in the scratchpad and run it before any change. Run it again at this point even if another EPIC-287 task already made a list.

### 2. Each rule once

Result for the 181 tests of the four modules: **179 stay, 1 is removed, 1 is merged.** 26 of the 181 are site-extension tests that are not about catalogs; they stay.

- [x] **Remove** `browser/site-extensions/catalog-publish-collision.test.mjs` (one test). Proof: `Toolset publish refuses an existing catalog id and path without changing the remote` runs the same `CatalogPublishKindService.publish`, then the same
  `occupiedPath` branch of `publishCatalog`. The kind only changes the file and key names, which the site-extension pass proves.
- [x] One assertion of that file is nowhere else: the dialog puts the keyboard on Cancel and opens no list. Move it into `Site Extensions tab publishes and releases a local extension ...`, after the first `waitDialog(ctx)` and before `explicitlySelectSource`:

```js
const focus = await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => ({ name: document.activeElement?.getAttribute('data-name') ?? '', options: Array.from(document.querySelectorAll('[role=\"option\"]')).filter((o) => o.getClientRects().length).length })"], { dialog: true }),
    (state) => state.name === "catalog-publish-cancel", { dialog: true, timeout: 5000 });
ctx.expect(focus.options).toBe(0);
```

- [x] In the same site-extension test, take out three checks that the toolset full test (`Tools tab publishes a local toolset ...`) proves on the same code. No test name changes.

| Out of the site-extension test | Same code in the toolset test |
|---|---|
| Ticked `.ENV` is refused (`togglePublishFile`, `refused`, close, reopen) | `CatalogPublishKindService.publish` → `selectCatalogPublishFiles` → `assertNotSecretPath` |
| Changed content under an existing tag is refused (the `retag` block) | `CatalogPublishKindService.release` → `releaseCatalogFolder` → `releaseTagConflict`; `CatalogPublishCoordinator.submit` words it |
| Overlapping remote edit gives Conflict (the `overlap` block) | `planCatalogFolderUpdate` → `updateCatalogFolderToTip`; `CatalogPublishCoordinator.asPolicy().outcomeText` |

  Keep: both Cancel paths (button and `siteExtensions.catalog.publish`), publish, record, unchanged hosts and trust, release with a disjoint remote edit, and "Remove keeps the folder". Drop the `togglePublishFile` import.
- [x] **Merge** `Board Info refuses an overlapping remote folder edit before release` into `Board Info publish and release preserve catalog behavior` (`boards/catalog/publish-release.test.mjs`) and delete the old test. Its setup costs one board, one source
  and one publish. At the end of the pass `publish.txt` is already changed locally (the retag step). Add after the retag assertions, before `ctx.expect(source.key)...`:

```js
await closePublishDialog(ctx);
git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
await writeFile(path.join(remote.work, boardPath, "publish.txt"), "remote overlapping edit\n", "utf8");
git(["-C", remote.work, "add", `${boardPath}/publish.txt`]);
git(["-C", remote.work, "commit", "-m", "overlapping remote edit"]);
git(["-C", remote.work, "push", "origin", "main"]);
const overlapCommit = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]);
await openRelease(ctx);
await typeReleaseVersion(ctx, "1.0.1");
await ctx.call("window.screen.click", ['[data-name="board-publish-dialog"] [data-name="board-info-release"]'], { dialog: true });
const conflict = await waitForPublishMessage(ctx, '[data-name="board-publish-outcome"]');
ctx.expect(conflict).toContain("Conflict.");
ctx.expect(conflict).toContain("publish.txt");
ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"])).toBe(overlapCommit);
ctx.expect(git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname)", "refs/tags"])).not.toContain(`${boardId}-v1.0.1`);
```

Kept on purpose, although they look alike:

- `Board Info refuses a catalog that already lists the board id at another path` is the only test of `sameIdAtOtherPath`.
- US-2617 "removed from the catalog" and "manifest cannot be written" exist for boards and for toolsets. The two services call `requireListedEntry` separately, and the two dialog models word the result separately.
- The board pass keeps its `.ENV` and retag checks: `BoardPublishService` and `BoardReleaseService` are other callers, with their own error text.

### 3. Cheaper setup (five tests only)

- [x] In the release tests add `withInstalledToolset(ctx, run, { files })` next to `withPublishedToolset`: the remote holds the catalog entry, `tools/<id>/` with `tools-manifest.json` (`"version": "1.0.0"`), `fixture.js`, the extra files, and the tag `tools/<id>/v1.0.0`;
  add the source; `tools.catalog.refresh`; `confirmedCall(ctx, "tools.catalog.install", [id], "Install toolset?", "Install…")`; read `root` from the record in `installedToolsets.json`; pass the same `{ id, root, remote, source, readRecord, tag, rev }` to `run`.
  Cleanup: the same steps, and remove the installed folder.
- [x] Use it in exactly these tests: `the Release dialog of a toolset has a notes field ...`, `Release again after a pushed release ...`, `US-2616 Release lists changed tracked files ...` (its `config.json` and `old.txt` go into the remote),
  `US-2616 a ticked ignored folder row is released`, `US-2617 an unreachable other repository ...`. Assertions do not change.
- Why it is safe: `CatalogPublishKindService.release` reads `sourceKey`, `root`, `path`, `ref`, `commit` and the pin of the record, never `origin`. A published record has `ref.branch` = `main`; an installed one has a release ref, so `branch` falls back to
  `source.branch`, also `main`. The other nine release tests and the toolset full test keep the published state.
- [x] Measure one of the five before and after. If it saves less than 5 s, drop this step and say so here. Measured (`a ticked ignored folder row is released`, one run each): 83 s with the published setup, 37 s with the installed one.

Not changed, because it is not clearly safe:

- Release tests that assert the exact tag list: an install needs a `v1.0.0` tag, so their assertions would change.
- Mode tests (shebang, repository mode, Linux disk mode), the equal-folder test, `US-2544` / `US-2472` records and `US-2617` board tests: publish or the published record is what they test, or the board has no equal install path.
- No state is made by writing records, pins and indexes with Git by hand. That copies product internals into tests.
- Fixed limits. The 24 s slow download must be longer than the 10 s silence limit of a test instance. The stall tests wait for that limit. The 25 s old pin lock could be 28 s, but then a slow install could pass without waiting at all. The 3 s sleep in
  `a failed catalog load ...` proves that nothing happens. The restarts in `restoreRepositories` (US-2620) reset a list that main has read; leave them.

### 4. Split the modules

Two or three workers balance well when no module is longer than about 8 to 10 minutes. Each more module costs one more app start (8.4 s). So 4 modules become 11, not more.

- [x] In `doc/standards/integration-tests.md`, "Layout and naming", change "A module stays under about 50 tests and 3 minutes" to "about 50 tests and 8 minutes", and give the reason: each module starts its own app, and modules of up to about 8 to 10 minutes already
  balance well between two or three workers. Change the same sentence in `.claude/skills/ui-tests/SKILL.md` ("Add a test"), so that the two agree.

New folders are submodules, so `--area tools/catalog` and `--area boards/catalog` still select everything. Test names do not change. A moved file goes one level deeper: `../../../lib/context.mjs` → `../../../../lib/context.mjs`,
`../../helpers/` → `../../../helpers/`, `../helpers.mjs` → `../../helpers.mjs`, `./helpers.mjs` → `../helpers.mjs`.

#### `tools/catalog/` (58 tests, about 37 min → 5 modules)

| Module | Files | Tests | Min |
|---|---|---|---|
| `tools/catalog/install` | `catalog-install`, `on-demand-catalog`, `item-lifecycle` | 16 | 7.1 |
| `tools/catalog/checkout` | `checkout-failures` (whole file) | 11 | 5.6 |
| `tools/catalog/records` | `install-record` (whole file) | 13 | 9.1 |
| `tools/catalog/publish` | `publish-release`, `publish-collision`, `release-modes` (new: the six file-mode tests of `release-dialog`) | 10 | 7.7 |
| `tools/catalog/release-dialog` | `release-dialog` (the review and finish tests) | 8 | 7.4 |

Only `release-dialog.test.mjs` is split. Its local helpers, with `withInstalledToolset`, move unchanged to the one new helper file `tools/catalog/release-helpers.mjs`, which keeps the `../../helpers/` depth. Both release files import it as `../release-helpers.mjs`.
Do not merge copies here: that is US-2651. The six tests for `release-modes` are those marked `publish (file-modes)` in section 7.

#### `boards/catalog/` (60 → 59 tests, about 24 min → 3 modules)

| Module | Files | Tests | Min |
|---|---|---|---|
| `boards/catalog/install` | `catalog`, `board-download-failure`, `board-replace-folder`, `kind-neutral-catalog`, `board-install-failures`, `board-interrupted` | 37 | 7.0 |
| `boards/catalog/publish` | `publish-release`, `board-uninstall` | 11 | 6.5 |
| `boards/catalog/push` | `push-linking` (whole file) | 11 | 10.0 |

`boards/catalog/helpers.mjs` stays where it is.

#### `browser/site-extensions/` (39 → 38 tests, about 8 min → 2 modules)

| Module | Files | Tests | Min |
|---|---|---|---|
| `browser/site-extensions` | `request-rules`, `saved-site-extensions`, `temporary-site-extensions` (unchanged) | 26 | 0.4 |
| `browser/site-extensions/catalog` | `catalog-install`, `catalog-publish`, `install-record`, `catalog-item-lifecycle` | 12 | 7.2 |

#### `tools/tools-hub/` (24 tests, about 7 min)

It stays one module.

### 5. Finding for the backlog: one Publish or Release click takes 11 to 13 s

Do not change the product in this task. The command counts are read from the code and are **not measured**. The wrapper cost below is measured.

- No fixed wait is on the path. The only waits are conditional: a lock file that exists (`clearAbandonedLocks`), a clone rename that fails (`renameClone`).
- One toolset Publish click starts about **55 Git commands, one after another, before the outcome shows**, and about 11 more before Cancel is enabled:

| Step (in order) | Commands |
|---|---|
| `preparePublishTip`: `assertHealthy` (`rev-parse` ×2, `fsck --connectivity-only`), `fetch`, `maintenance run --auto`, `rev-parse` | 6 |
| `selectCatalogPublishFiles`: review list and selection (`ls-files` ×2, `init --bare` ×2, `check-ignore` ×2) | 6 |
| `buildFolderTree` | 5 |
| `publishCatalog`: `preparePublishTip` again (6), read catalog, path checks, identity, `buildCommit` (8), `push` | about 23 |
| `linkCatalogCheckout`: full `refreshKind` of the source (health check again, `fetch`, `maintenance`, snapshot), `pathTree`, `installCatalogIndex` | about 15 |
| After the outcome: `CatalogPublishCoordinator.submit` → `afterPublish` → `OnDemandCatalog.refreshSource`, one more full refresh | about 11 |

- So one click runs `fsck` 4 times, `fetch` 4 times and `maintenance` 4 times. Release adds `ls-remote` for the tag twice, two snapshots and a tag.
- Each command is a new process (`runGit` → simple-git, or `runGitTransfer` for `fetch`, `push`, `ls-remote`). The catalog Git is always the bundled one, and `bundledExecutable` on Windows is `cmd\git.exe`, a small wrapper that starts `ucrt64\bin\git.exe`:
  two processes for each command.
- Measured by the orchestrator: `cmd\git.exe` costs 50 to 55 ms more than `ucrt64\bin\git.exe` for each command (about 145 ms against 92 ms, 15 runs each, twice). The two give the same config, `var -l` and exec path. Only the order of the user's own `bin` folder in PATH differs.
- **Done in this epic:** `git-binary.ts` starts the bundled `ucrt64\bin\git.exe` instead of the wrapper. Measured with the toolset publish test before and after: the Publish click 11.3 s to 9.3 s; releases 16.5 to 12.6, 13.9 to 11.0 and
  8.9 to 6.8 s; the whole test 131.5 s to 116.7 s. What is left for the backlog: about 66 Git commands for each click, with `fsck`, `fetch` and `maintenance` four times.
- EPIC-282 changed the path: it added `preparePublishTip` before a release review and a release, and runs `maintenance` as its own command after `fetch`. Its note says publish and release take as long as before, and a review about 2 s longer.
- To measure the rest: in an app of `npm run test:ui -- --open`, set `git config --file integration-test/.profile/test-gitconfig trace2.eventTarget <empty folder, absolute path>`. Git then writes one file for each process with start time and duration. Press Publish once.
  Compare the sum of the Git times, the gaps between processes and the click-to-outcome time.

### 6. Proof that nothing is lost

Save as `list-tests.mjs` in the scratchpad. Run `node list-tests.mjs <repo root> before.tsv` before the change and `... after.tsv` after it. It imports every test file, so a wrong relative import fails here.

```js
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const [root, out] = process.argv.slice(2);
const tests = path.join(root, "integration-test", "tests");
const rows = [];
for (const file of readdirSync(tests, { recursive: true }).filter((name) => name.endsWith(".test.mjs"))) {
    const module = await import(pathToFileURL(path.join(tests, file)));
    for (const item of [module.default].flat()) rows.push(`${file.replaceAll("\\", "/")}\t${item.name}\t${item.requires ?? ""}`);
}
writeFileSync(out, `${rows.sort().join("\n")}\n`);
```

- [x] Compare by name and tags, not by file: `cut -f2,3 before.tsv | sort > a; cut -f2,3 after.tsv | sort > b; diff a b`. The only lines allowed are the two names below, gone. No line is new.
- [x] Compare by file and name, and check every moved test against the "New module" column of the table in section 7.
- [x] Count: the four areas go from 181 to 179 tests.

| Name that goes | Account |
|---|---|
| `Site-extension publish refuses an existing catalog id and path without changing the remote` | Removed: `Toolset publish refuses an existing catalog id and path without changing the remote`; focus assertion moved to the site-extension pass |
| `Board Info refuses an overlapping remote folder edit before release` | Merged into `Board Info publish and release preserve catalog behavior` |

### 7. Every test

Code: `SH-P` = `publishCatalog`; `SH-R` = the flow functions of `catalog-release.ts`; `K` = `CatalogPublishKindService`; `B` = board publish or release service; `BCO` = board checkout and install records; `ZIP` = board ZIP install; `CO` = `materializeCheckout`
and checkout; `INS` = catalog install service; `IT` = `CatalogItemLifecycle`; `TS` / `SE` = toolset / site extension only; `REP` = `CatalogRepository`; `SRC` = repository list; `UI` = one view.

Cost: `P` publish clicks, `R` release or push clicks, `I` install or update calls, `B` app restarts, then the last recorded time. The counts are read from the source text and are approximate; steps inside local helpers can be missing. The time is the better number.
"—" in "New module" means the file does not move.

#### `tools/catalog/catalog-install.test.mjs` (10)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2614 "Remove from tools" | TS | Boards panel removal removes the catalog toolset | 1I, 16 s | Stays | install |
| US-2614 a registration | INS+TS | A registration that cannot be written is ended later | 2I, 23 s | Stays | install |
| US-2614 a toolset whose folder | INS+TS | Deleted folder or stale registration installs again | 2I 1B, 35 s | Stays | install |
| US-2614 removing | TS | Removal stops the running tool | 1I, 17 s | Stays | install |
| confirmed install | INS+TS | Confirmed install registers, runs, survives restart | 3I 1B, 23 s | Stays | install |
| offers only | IT+INS | Newer stable only; tracked edits block; pin kept | 3I, 39 s | Stays | install |
| refuses a release tree | TS | Tree that tracks the root .env is refused | 1I, 17 s | Stays | install |
| rejects a catalog toolset name | TS | Tool name claimed by another root | 1I, 12 s | Stays | install |
| rejects the same catalog id | INS | Same id from a second source | 2I, 28 s | Stays | install |
| source removal | INS+TS | Source removal detaches, keeps files and registration | 1I, 21 s | Stays | install |

#### `tools/catalog/checkout-failures.test.mjs` (11)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2615 Cancel | CO | Cancel leaves no file and no process | 1I, 20 s | Stays | checkout |
| US-2615 a fresh pin lock | CO | A young ref lock is waited out | 1I, 24 s | Stays | checkout |
| US-2615 a held index lock | CO | A held index lock is kept and explained | 2I, 22 s | Stays | checkout |
| US-2615 a partly removed | CO+UI | A partly removed install can be removed | 2I, 30 s | Stays | checkout |
| US-2615 a repository clone | REP | A stalled clone leaves no clone | —, 34 s | Stays | checkout |
| US-2615 a slow download | CO | A slow but live download completes | 1I, 52 s | Stays | checkout |
| US-2615 a stalled download | CO | A silent download ends, nothing changes | 3I, 53 s | Stays | checkout |
| US-2615 a tool folder | CO | An .asar file does not block removal | 2I 1B, 17 s | Stays | checkout |
| US-2615 an install that fails | CO | A failed install leaves nothing | 1I, 18 s | Stays | checkout |
| US-2615 an update that cannot | CO | A failed update is taken back | 3I, 40 s | Stays | checkout |
| US-2615 left-over lock | CO | Left-over locks do not block | 1I, 24 s | Stays | checkout |

#### `tools/catalog/install-record.test.mjs` (13)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2472 a record with the old tag | INS | Old tag format loads; unknown entry kept | 2I 2B, 40 s | Stays | records |
| US-2472 a toolset installed | K+SH-R | Release of an installed toolset | 1R 1I, 41 s | Stays | records |
| US-2472 installing from one | INS | Install fetches one repository | 1I, 25 s | Stays | records |
| US-2472 publish works again | K | Publish again after re-add and hand delete | 3P 2I, 93 s | Stays | records |
| US-2544 a record written | INS | Record without origin: published kept, installed deleted | 1P 1I 1B, 47 s | Stays | records |
| US-2544 a toolset published | INS+TS | Published folder is kept on removal | 1P 1I, 39 s | Stays | records |
| US-2618 a record that points | INS | A record that points to a user folder deletes nothing | 1I 1B, 21 s | Stays | records |
| US-2618 a release of a moved | K | Release of a moved item refused before push | 1R 1I, 24 s | Stays | records |
| US-2618 a release refuses | K | Release refuses a linked folder | 1R 1I, 24 s | Stays | records |
| US-2618 a toolset is published | K | Publish from behind a junction | 1P, 27 s | Stays | records |
| US-2618 a toolset moved | INS+CO | Update follows a moved path | 1R 2I, 55 s | Stays | records |
| US-2618 an update does not | CO | Update does not write through a junction | 1I, 38 s | Stays | records |
| US-2618 an update to a moved | INS+CO | A half-done moved update is finished | 2I 1B, 73 s | Stays | records |

#### `tools/catalog/item-lifecycle.test.mjs` (3)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2473 a failed catalog load | IT | A failed load is not repeated until Refresh | —, 13 s | Stays | install |
| US-2473 a toolset name | TS | Name conflict blocks only that item | 2I, 39 s | Stays | install |
| US-2473 installed items | IT | Disabled repository still shows its name (both kinds) | 2I, 27 s | Stays | install |

#### `tools/catalog/on-demand-catalog.test.mjs` (3)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| keeps source errors | SRC | Errors beside results; duplicate owner by order | —, 60 s | Stays | install |
| loads toolset and extension | REP | On-demand load, cache, explicit refresh | —, 33 s | Stays | install |
| prunes only tool tags | REP | Refresh prunes only its own tags and ref | —, 25 s | Stays | install |

#### `tools/catalog/publish-collision.test.mjs` (1)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Toolset publish refuses | K+SH-P | Occupied id and path refused, remote unchanged | 1P, 24 s | Stays | publish |

#### `tools/catalog/publish-release.test.mjs` (3)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Tools tab publishes | K+SH-P+SH-R | Full set: review, .env, publish, record, release, update, retag, conflict, remove | 2P 3R, 135 s | Stays | publish |
| US-2615 a push | SH-R+CO | A blocked rebase keeps local edits | 1P 2R, 73 s | Stays | publish |
| US-2624 | UI | Space changes one checkbox and keeps focus | —, 14 s | Stays | publish |

#### `tools/catalog/release-dialog.test.mjs` (14)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Release again after | SH-R | Retry finds its own tag | 1P 2R, 65 s | Stays | release |
| US-2616 Release lists | K+UI | Tracked changes listed, only ticked untracked sent | 1P 1R, 45 s | Stays | release |
| US-2616 a file changed | SH-R+UI | Change after review is not sent | 1P 2R, 66 s | Stays | release |
| US-2616 a new file with a shebang | K | Shebang decides the mode (Windows) | 1P, 26 s | Stays | publish (file-modes) |
| US-2616 a release keeps the mode | SH-R | Repository mode kept, also after rebase | 1P 1R, 56 s | Stays | publish (file-modes) |
| US-2616 a release without | SH-R | No change: tag only | 1P 1R, 58 s | Stays | publish (file-modes) |
| US-2616 a ticked ignored | K | Ticked ignored folder is released | 1P 1R, 48 s | Stays | release |
| US-2616 on Linux | K | Linux sends the disk mode | 1P 1R, not recorded | Stays | publish (file-modes) |
| US-2616 publishing a folder | SH-P | Equal folder is linked, no push | 1P, 26 s | Stays | publish (file-modes) |
| US-2617 a toolset release that cannot | SH-R+UI | Manifest not writable: says pushed, retry finishes | 1P 2R, 61 s | Stays | release |
| US-2617 a toolset removed | K | Removed item is not released (kind call of requireListedEntry) | 1P 1R, 34 s | Stays | release |
| US-2617 an unreachable | IT | A silent other repository holds nothing | 1P 1R, 66 s | Stays | release |
| US-2617 the dialog suggests | UI | Suggests raised version; finished after done | 1P 2R, 48 s | Stays | publish (file-modes) |
| the Release dialog | UI | Notes field, no repository list, notes on the tag | 1P 1R, 60 s | Stays | release |

#### `tools/tools-hub/repositories.test.mjs` (14)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Search distinguishes | UI | Absent kinds; Add opens the dialog | —, 5 s | Stays | — |
| Search keeps failed | UI+REP | Failed, absent, empty are distinct (tools tab) | —, 25 s | Stays | — |
| Search manages | SRC+UI | Order, counts, cache refresh | —, 29 s | Stays | — |
| Settings retains | UI | Settings entry navigates to Search | —, 1 s | Stays | — |
| Site extensions Search | UI | Failed source beside cards; retry (site tab) | —, 28 s | Stays | — |
| US-2620: a damaged | SRC | Damaged entry costs only itself | 2B, 30 s | Stays | — |
| US-2620: a failed add | SRC | Failed add keeps an existing clone | 2B, 17 s | Stays | — |
| US-2620: a locked list | SRC | Locked list is read again | 2B, 15 s | Stays | — |
| US-2620: a newer list | SRC | List without the default repository | 2B, 14 s | Stays | — |
| US-2620: a removal that cannot | SRC | Unmarked removal deletes nothing | 1B, 11 s | Stays | — |
| US-2620: a removal with a locked | SRC | Removal finished at next start | 2B, 23 s | Stays | — |
| US-2620: an unreadable | SRC | Unreadable list deletes no clone | 1I 3B, 45 s | Stays | — |
| US-2620: only a marked | SRC | Only a marked folder is cleaned | 2B, 14 s | Stays | — |
| opening Search | UI | Opening Search loads nothing | —, 0 s | Stays | — |

#### `tools/tools-hub/tools-hub.test.mjs` (10)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Editors tab | UI | Editors tab creates a page | —, 1 s | Stays | — |
| Hub toolbar | UI | Filters per tab, shared Search text | —, 1 s | Stays | — |
| Search boards shows | UI | No-catalog state (boards) | —, 1 s | Stays | — |
| Search site extension card | UI | Site extension card install and update | 2I, 41 s | Stays | — |
| Search sub-tabs | UI | Shared filter, partial failures | —, 44 s | Stays | — |
| Search toolset card | UI | Toolset card install and update | 2I, 36 s | Stays | — |
| Site Extensions tab | UI | Untrusted local fixture listed | —, 9 s | Stays | — |
| Tools & Editors | UI | Hub tabs follow API and buttons | —, 1 s | Stays | — |
| Tools tab lists | UI | Toolset listed and unregistered | —, 1 s | Stays | — |
| a duplicate catalog card | UI+IT | Update tied to the installed source | 2I, 32 s | Stays | — |

#### `boards/catalog/board-download-failure.test.mjs` (1)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| a board download | ZIP | Write failure gives a message | 2I, 8 s | Stays | install |

#### `boards/catalog/board-install-failures.test.mjs` (8)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2615 a board install into an empty | BCO | Install into an empty folder | —, 16 s | Stays | install |
| US-2615 a board installs into | BCO | Install with missing parents | 1I, 15 s | Stays | install |
| US-2615 a version switch | BCO+CO | Failed switch taken back | 1I, 41 s | Stays | install |
| a Git board removed | BCO | Uninstall and rename after catalog removal | 3I, 28 s | Stays | install |
| a ZIP install that fails | ZIP | Failed extract leaves nothing | 2I, 8 s | Stays | install |
| a ZIP update whose | ZIP | Backup not deletable: version still recorded | 2I, 4 s | Stays | install |
| an installed board stays | BCO | Missing parent keeps the record | 1I, 4 s | Stays | install |
| one unwritable | REP | One bad cache does not hide others | —, 24 s | Stays | install |

#### `boards/catalog/board-interrupted.test.mjs` (5)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2619 a switch | BCO | Lost record follows the moved folder | 1I, 49 s | Stays | install |
| US-2619 a version swap | ZIP | Swap cut between renames recovered | 1I, 4 s | Stays | install |
| US-2619 an install without | BCO | Unrecorded install finished | 1I, 18 s | Stays | install |
| US-2619 guard: a changed | BCO | Changed folder not taken over | 1I, 18 s | Stays | install |
| US-2619 guard: a leftover | ZIP | Backup alone restores nothing | 1I, 3 s | Stays | install |

#### `boards/catalog/board-replace-folder.test.mjs` (4)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2544 a failed Git | BCO | Failed Git replace keeps folder | —, 13 s | Stays | install |
| US-2544 a failed ZIP | ZIP | Failed ZIP replace keeps folder | —, 7 s | Stays | install |
| US-2544 a successful | ZIP | Replace leaves no old folder, no trust | —, 6 s | Stays | install |
| US-2544 an existing | ZIP | Folder that cannot move is left | —, 8 s | Stays | install |

#### `boards/catalog/board-uninstall.test.mjs` (6)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2619 Delete download | ZIP | Question names the path | —, 5 s | Stays | publish |
| US-2619 a Git record | BCO | Older Git record keeps folder | 2I, 20 s | Stays | publish |
| US-2619 a ZIP record | ZIP | Older ZIP record deleted | 2I, 4 s | Stays | publish |
| US-2619 a board published | B | Published folder kept | 1P 1I, 24 s | Stays | publish |
| US-2619 a failed record | BCO | Failed record write, retry works | 2I, 5 s | Stays | publish |
| US-2619 release keeps | B | Release keeps origin | 1P 1R 1I, 49 s | Stays | publish |

#### `boards/catalog/catalog.test.mjs` (11)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| a catalog screenshot | ZIP | Image or placeholder | —, 6 s | Stays | install |
| cancelling | ZIP | Cancel keeps board and registrations | 1I, 5 s | Stays | install |
| confirming | ZIP | Delete removes files, trust, record | 1I, 4 s | Stays | install |
| downloads a requested | ZIP | Older version | 1I, 4 s | Stays | install |
| downloads latest | ZIP | Latest, inert, recorded | 1I, 4 s | Stays | install |
| installs through Board Info | ZIP | Board Info install | —, 5 s | Stays | install |
| lists version | ZIP | Version history | —, 3 s | Stays | install |
| refuses an incompatible | ZIP | Incompatible version | 1I, 4 s | Stays | install |
| rejects the bad | ZIP | Bad checksum | 1I, 4 s | Stays | install |
| rolls back | ZIP | Rollback then update | 1I, 17 s | Stays | install |
| searches the fake | ZIP | Search annotations | —, 3 s | Stays | install |

#### `boards/catalog/kind-neutral-catalog.test.mjs` (8)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Search filters boards | UI | Repository filter, legacy tab alias | —, 16 s | Stays | install |
| US-2618 Discard | BCO | Discard spares a linked folder | 1I, 20 s | Stays | install |
| a repository with no commits | REP | Empty repository hint | —, 2 s | Stays | install |
| a source with no catalog | REP | No catalog file lists nothing | —, 10 s | Stays | install |
| board tags | REP | Board tags fetched and pruned | —, 13 s | Stays | install |
| malformed board | REP | Malformed board catalog is an error | —, 5 s | Stays | install |
| pre-existing | REP | Other kinds' refs survive | —, 10 s | Stays | install |
| tools-only | REP | Tools-only catalog accepted | —, 10 s | Stays | install |

#### `boards/catalog/publish-release.test.mjs` (6)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Board Info publish and release | B+SH-P+SH-R | Board publish-and-release pass | 2P 4R, 101 s | Stays; receives the overlap check | publish |
| Board Info refuses a catalog | B+SH-P | Same id at another path (only test of sameIdAtOtherPath) | 1P, 17 s | Stays | publish |
| Board Info refuses an overlapping | SH-R | Overlapping remote edit: Conflict, no tag | 1P 1R, 41 s | **Merged** into the pass above | publish |
| US-2616 Push refuses | B+UI | Change after review not pushed | 1P 2R, 56 s | Stays | publish |
| US-2616 Push shows | B | Changed, deleted, kept rows | 1P 1R, 47 s | Stays | publish |
| US-2616 listPushFiles | B | Facade lists and push | 1P 1R, 48 s | Stays | publish |

#### `boards/catalog/push-linking.test.mjs` (11)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2617 Publish says | B | Not linked: said once | 2P, 38 s | Stays | push |
| US-2617 Push and Release finish | B | Disabled repository | 1P 2R, 68 s | Stays | push |
| US-2617 Push works after | B | Push after failed refresh | 1P 1R, 45 s | Stays | push |
| US-2617 Release works | B | Release with no catalog result | 1P 1R 1B, 52 s | Stays | push |
| US-2617 a board removed | B | Removed board not pushed | 1P 1R, 30 s | Stays | push |
| US-2617 a board that its | B | Moved board refused | 1P, 33 s | Stays | push |
| US-2617 a pull-request | B+SH-R | PR release with read-only manifest | 1P 1R, 42 s | Stays | push |
| US-2617 a push that could | B+SH-R | Push finishes a failed link | 1P 2R, 61 s | Stays | push |
| US-2617 a release whose manifest | B+SH-R | Manifest not writable, retry | 1P 2R, 60 s | Stays | push |
| US-2617 a release whose record | B | Record not writable, retry | 1P 2R, 66 s | Stays | push |
| US-2617 a retried | B+SH-R | Retry on another branch links tag commit | 1P 3R, 106 s | Stays | push |

#### `browser/site-extensions/catalog-install.test.mjs` (4)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2544 | INS+SE | Record without origin keeps folder | 1I 1B, 20 s | Stays | catalog |
| cancel, foreign | INS+SE | Cancel, foreign folder, duplicate id | 4I, 32 s | Stays | catalog |
| confirmed install | INS+SE | Install, trust, restart, run, uninstall | 1I 1B, 19 s | Stays | catalog |
| updates block | INS+SE | Tracked edits, grants, source removal | 4I, 56 s | Stays | catalog |

#### `browser/site-extensions/catalog-item-lifecycle.test.mjs` (1)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2473 | IT+SE | Failed check or trust step rolls back | —, 40 s | Stays | catalog |

#### `browser/site-extensions/catalog-publish-collision.test.mjs` (1)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Site-extension publish refuses | K+SH-P | Occupied id and path refused; initial focus | 1P, 25 s | **Removed**: `Toolset publish refuses an existing catalog id and path without changing the remote` (same `CatalogPublishKindService.publish`, same `occupiedPath` branch). Its focus assertion moves to the site extension pass | — |

#### `browser/site-extensions/catalog-publish.test.mjs` (1)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Site Extensions tab publishes | K+SE | Site extension publish-and-release pass | 2P 3R, 94 s | Stays; 3 repeated checks out, focus check in | catalog |

#### `browser/site-extensions/install-record.test.mjs` (6)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| US-2472 a changed | INS+SE | Changed or copied extensions folder | 1I, 23 s | Stays | catalog |
| US-2472 a moved | INS+SE | Moved folder keeps record | 1I, 31 s | Stays | catalog |
| US-2472 a refused update | INS+SE | Refused update goes back | 1P, 46 s | Stays | catalog |
| US-2472 a site extension installed | K+SE | Release of an installed extension | 1R, 42 s | Stays | catalog |
| US-2618 an extensions folder | INS+SE | Junction folder updated and removed | 2I, 32 s | Stays | catalog |
| US-2618 an item folder | INS+SE | Item junction not touched | —, 21 s | Stays | catalog |

#### `browser/site-extensions/request-rules.test.mjs` (1)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| trusted block | SE | Block rules (not a catalog test) | —, 2 s | Stays | — |

#### `browser/site-extensions/saved-site-extensions.test.mjs` (12)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| Tools hub trust | SE | Saved extension (not a catalog test) | —, 3 s | Stays | — |
| create scaffolds | SE | Saved extension (not a catalog test) | —, 0 s | Stays | — |
| invalid action | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| listing reports | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| manifest host | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| matching HTTPS | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| reload reports | SE | Saved extension (not a catalog test) | —, 2 s | Stays | — |
| remove confirms | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| site actions | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| trust API | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| trusted extension | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |
| video choices | SE | Saved extension (not a catalog test) | —, 1 s | Stays | — |

#### `browser/site-extensions/temporary-site-extensions.test.mjs` (13)

| Test (start of name) | Code | Rule | Cost | Verdict | New module |
|---|---|---|---|---|---|
| a later | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| absolute | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| agent-opened | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| attach and | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| authority | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| closing | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| inline | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| invalid sources | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| matching rules | SE | Temporary extension (not a catalog test) | —, 2 s | Stays | — |
| multi-file | SE | Temporary extension (not a catalog test) | —, 0 s | Stays | — |
| ordered | SE | Temporary extension (not a catalog test) | —, 1 s | Stays | — |
| temporary extensions do | SE | Temporary extension (not a catalog test) | 1B, 4 s | Stays | — |
| temporary extensions inject | SE | Temporary extension (not a catalog test) | —, not recorded | Stays | — |

## Concerns

- **One worker gains little.** 4 modules become 11: 7 more app starts, about 1 min. The cuts save about 2 min. The gain is for US-2649 with 2 or more workers.
- `boards/catalog/push` is the longest module (about 10 min). If it is longer in a real run, it is the first one to split.
- **The saving from removed tests is small** (2 of 181). Toolsets and site extensions already share their tests almost nowhere, and boards have their own services. A larger cut would lose rules.
- The times are recorded times of separate runs on a busy computer. After the split, a module over 10 min in a real run is split again or the number here is corrected.
- US-2649 handles the fixed `.profile` in `helpers/git-catalog.mjs` and the fixed port in `boards/catalog/catalog.test.mjs`. Do not do it twice. Do US-2653 after it and after US-2652, and keep their edits.
- A saved `last-failed.json` or baseline report names the old files. It reports them as gone or missing once.
- `.claude/rules` and `agents-common.md` forbid full-area runs. The implementer runs only the tests in the acceptance criteria, so most moved tests are checked by import and `--list`, not by a run.

## Acceptance Criteria

- [x] The name lists differ by the two lines of section 6 only; every moved test is in the module of section 7.
- [x] `npm run test:ui -- --list --area tools/catalog,boards/catalog,browser/site-extensions --with git` shows the modules of section 4, no load failure, 155 tests (with `tools/tools-hub`, unchanged, the four areas have 179).
- [x] These run and pass alone, with `--with git` and 0 skipped (on Windows): the site-extension pass, the board pass, and the five tests of section 3.
- [x] One test of each new module runs and passes (`--area <module> --test "<name part>"`).
- [x] `npm run lint` and `npm run typecheck` pass. No source file under `src/` changed.
- [x] Section 3 has the measured saving, or the step is dropped.
- [x] The finding of section 5 has a line in [backlog.md](../backlog.md) (the orchestrator adds it, with the measured numbers if there are any).

## Results (2026-12-25)

All catalog modules ran with two workers at the same time (scale 2). Minutes of test time, without app starts:

| Module | Tests | Min | Module | Tests | Min |
|---|---|---|---|---|---|
| `tools/catalog/install` | 16 | 7.6 | `boards/catalog/install` | 37 | 7.2 |
| `tools/catalog/checkout` | 11 | 7.1 | `boards/catalog/publish` | 11 | 7.4 |
| `tools/catalog/records` | 13 | 10.2 | `boards/catalog/push` | 11 | 12.1 |
| `tools/catalog/publish` | 10 | 8.5 | `browser/site-extensions/catalog` | 12 | 8.1 |
| `tools/catalog/release-dialog` | 8 | 7.3 | | | |

Two tests failed in that run, both for reasons that are older than this epic, and passed after the fix:

- `US-2615 a partly removed install can be removed from Search`: since US-2633 the test commands use no system Git configuration, so `git add --all` keeps the entry whose name is too long to look up, and the second release
  still held it. The test now removes the entry itself.
- `US-2618 an item folder that became a junction is not touched`: the error notification of an earlier test covered the Refresh button. `finish()` of that file now closes the notifications.

`tools/tools-hub`: a cleanup waited 10 s for nothing. It removed the site extension while its update was still being recorded, which the app refuses ("The installed catalog items changed"). The test now waits for the record.

## Files Changed

Test paths are under `integration-test/tests/`.

| File | Change |
|---|---|
| `tools/catalog/catalog-install.test.mjs`, `on-demand-catalog.test.mjs`, `item-lifecycle.test.mjs` | move to `install/` |
| `tools/catalog/checkout-failures.test.mjs` | move to `checkout/` |
| `tools/catalog/install-record.test.mjs` | move to `records/` |
| `tools/catalog/publish-release.test.mjs`, `publish-collision.test.mjs` | move to `publish/` |
| `tools/catalog/release-dialog.test.mjs` | move to `release-dialog/` (not `release/`: `.gitignore` ignores that name); six tests go to `publish/release-modes.test.mjs` (new); install setup in five tests |
| `tools/catalog/release-helpers.mjs` | new |
| `boards/catalog/catalog.test.mjs`, `board-download-failure.test.mjs`, `board-replace-folder.test.mjs`, `kind-neutral-catalog.test.mjs`, `board-install-failures.test.mjs`, `board-interrupted.test.mjs` | move to `install/` |
| `boards/catalog/publish-release.test.mjs` | merge one test; move to `publish/` |
| `boards/catalog/board-uninstall.test.mjs` | move to `publish/` |
| `boards/catalog/push-linking.test.mjs` | move to `push/` |
| `browser/site-extensions/catalog-install.test.mjs`, `install-record.test.mjs`, `catalog-item-lifecycle.test.mjs` | move to `catalog/` |
| `browser/site-extensions/catalog-publish.test.mjs` | trim, add focus check, move to `catalog/` |
| `browser/site-extensions/catalog-publish-collision.test.mjs` | delete |
| `doc/standards/integration-tests.md`, `.claude/skills/ui-tests/SKILL.md` | module limit: 3 min → 8 min |

No change needed: `boards/catalog/helpers.mjs`, `tools/helpers.mjs`, `browser/site-extensions` non-catalog test files, `tools/tools-hub/*`, `tests/helpers/*`, `run.mjs`, `integration-test/README.md`, `src/`. Old paths also appear in finished epic and review documents and in `qa/runs/`; they are history and stay.
