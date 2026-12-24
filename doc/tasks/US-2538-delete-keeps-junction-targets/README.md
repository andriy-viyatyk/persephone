# US-2538: Permanent delete keeps what junctions point to

Epic: [EPIC-270](../../epics/EPIC-270.md). Finding: EDT2-B1 ([09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md)).

## Goal

"Delete permanently" in the Explorer removes a folder and the links in it, and nothing that a link points to.

## Background

- `FileTreeProvider.deleteItem` (`src/renderer/content/tree-providers/FileTreeProvider.ts`) calls
  `nodefs.rmSync(target, { recursive: true })`. In Electron 44.9.3's Node (24.22.0) recursive `rmSync` follows
  junctions, at any depth. Verified with `ELECTRON_RUN_AS_NODE`: `rmSync` deletes the target's files,
  `fs.promises.rm` keeps them. Plain Node 24.18.0 keeps them with both.
- Callers of `deleteItem`: `components/tree-provider/delete-actions.ts` (`trashOne`, `trashMany`, `removeItem`) and
  the provider's own `transfer.deleteEntry`. All await it. No caller changes.
- `fs.removeDir` (`src/renderer/api/fs.ts`) is the owner of recursive folder removal in the renderer. It uses
  `nodefs.promises.rm`, where `nodefs` is Electron's asar-patched `fs`. **That patched `promises.rm` fails with
  `EBUSY` on any folder that holds an `.asar` file** (verified with a 40-byte `.asar` and with
  `default_app.asar`; `rmSync` removes both). A JavaScript project has such files under `node_modules/electron`.
  Switching `deleteItem` to `removeDir` without a change there would turn this delete into an error.
- `require("original-fs")` is the unpatched `fs`. Its `promises.rm` removes `.asar` files and keeps junction targets
  (both verified). `src/main/os/path-watch-service.ts` already uses it.
- `removeDir` routes a path with an archive separator (`isArchivePath`, for example `data.zip!old`) to
  `archiveService.removeDir`. A real folder with such a name is legal, and the Explorer (which reads the disk
  directly) lists it. `deleteItem` must never turn it into an edit inside `data.zip`.

## Implementation plan

1. [x] `src/renderer/api/fs.ts`
   - Beside the `nodefs` require, add
     `const originalFs = require("module").createRequire(process.execPath)("original-fs") as typeof import("fs");`. A plain
     `require("original-fs")` works in dev, but the production build cannot resolve it (found by the `--prod` run).
   - In `removeDir`:

     ```ts
     // before
     if (isArchivePath(dirPath)) {
     // after: a real folder named like "data.zip!old" is a folder on disk
     if (isArchivePath(dirPath) && !originalFs.existsSync(dirPath)) {
     ```

     ```ts
     // before
     await nodefs.promises.rm(dirPath, {
     // after
     await originalFs.promises.rm(dirPath, {
     ```

     Keep the options and the retry comment. Add one line to it: Electron's patched `rm` fails on a folder that holds
     an `.asar` file.
2. [x] `FileTreeProvider.deleteItem`:

   ```ts
   // before
   nodefs.rmSync(target, { recursive: true });
   // after
   await fs.removeDir(target, true);
   ```

   `fs` is already imported from `../../api/fs`. The `lstatSync` check and `unlinkSync` for a file or a link stay, so
   a link that is itself the item is unlinked.
3. [x] `eslint.config.mjs`: add this block after the `platform-check` block. The file has no
   `no-restricted-syntax` entry today. In flat config a later entry for the same files **replaces** this one, so the
   comment says to extend this array.

   ```js
   // Electron's Node follows junctions in a recursive rmSync and deletes what they point to (US-2538).
   // This is the one `no-restricted-syntax` entry for src/: add further selectors to this array.
   {
       files: ["src/**/*.ts", "src/**/*.tsx"],
       rules: {
           "no-restricted-syntax": ["error",
               {
                   selector: "CallExpression[callee.name='rmSync']:has(Property[key.name='recursive'])",
                   message: "Recursive rmSync follows junctions in Electron. Use fs.removeDir or fs.promises.rm.",
               },
               {
                   selector: "CallExpression[callee.property.name='rmSync']:has(Property[key.name='recursive'])",
                   message: "Recursive rmSync follows junctions in Electron. Use fs.removeDir or fs.promises.rm.",
               },
           ],
       },
   },
   ```

   The first selector covers an imported `rmSync`, the second `fs.rmSync` and `nodefs.rmSync`. Check the rule once:
   `npm run lint` with the old line restored reports it.
4. [x] `integration-test/tests/tools/git/git-changes.test.mjs`: correct the comment of `caseFolder`
   ("`rmSync` removes a junction without following it" is false in the test host). The junction targets of that
   module are inside the folder being removed, so the code stays.

## Other recursive `rmSync` calls

The only other recursive `rmSync` calls are in `scripts/dev.mjs` and in `integration-test/`. `src/` has no other
one: the remaining `rmSync` calls there use `{ force: true }` on single files, and recursive removals in `src/main` and
`src/test-host` use the promise `rm`.

**The test modules do not run in plain Node.** `run.mjs` starts the Electron app, which forks `test-host` as a
`utilityProcess`, so a test's `rmSync` follows junctions. (This corrects the EPIC-270 design note.)

| Calls | Runtime | Can it meet a user's folder or a junction? | Verdict |
|---|---|---|---|
| `scripts/dev.mjs`, the five `.vite/*` removals | system Node (`npm start`) | Build output of the repository; no junctions | Stays |
| `tools/git/git-changes.test.mjs` (`caseFolder`, junction cases) | Electron Node | Meets its own junctions; every target is inside the folder being removed | Stays, comment fixed |
| `tools/git/{helpers,git-tree,file-diff-revisions}`, `editors/compare` (repositories) | Electron Node | Test-created folders, no junctions | Stays |
| `boards/permissions/{board-identity,permission-change}`, `boards/trees/transfer` | Electron Node | Test-created folders, no junctions | Stays |
| `sidebar/{search,watching}`, `shell/tabs/page-transfer`, `browser/downloads` | Electron Node | Test-created items, no junctions | Stays |

## Tests

Run on the changed code on 2026-12-24: the new test passed (1 passed, 0 skipped).

File: `integration-test/tests/sidebar/explorer/explorer.test.mjs`, `requires: ["windows"]` (it uses
`helpers/lock-file.mjs`).

"Delete permanently of a folder keeps what its junction points to":

1. `openExplorerFixture(ctx, "us-2538/root", { "project/a.txt": "a", "project/locked.txt": "held" })`.
2. In the test, create `ctx.fixture("us-2538/outside/keep.txt")` (outside the Explorer root) and, with `symlinkSync(target, link,
   "junction")`, `project/sub/link` pointing to `us-2538/outside`. Also write a minimal `project/app.asar` through
   `createRequire(import.meta.url)("original-fs")`: the 40-byte archive with an empty file list (two little-endian
   pickles: `4, headerLength`, then `payloadLength, jsonLength, {"files":{}}`, padded to 4 bytes).
3. Lock `project/locked.txt` with `lockFile(path, "Read")`. The test instance then cannot move the folder to its test
   trash, so the app offers the permanent delete. No real Recycle Bin and no large file is needed.
4. As in "Explorer asks before a permanent delete when there is no bin": `askToDelete(ctx, "project")`,
   `expectBinQuestion`, click `moveToTrashLabel`, wait for "permanently".
5. Release the lock, click "Delete permanently", `waitForGone` for `project`.
6. Assert that `us-2538/outside/keep.txt` still has its content.

On today's code step 6 fails: `rmSync` deletes `keep.txt` through the junction. The `.asar` file guards step 5: with
`removeDir` on the patched `fs` the folder stays. Cleanup: release the lock, close the dialog and the page, then
`ctx.app.fs.removeDir` on `us-2538`.

Run on the unfixed code on 2026-12-24: failed as expected.

- "Delete permanently of a folder keeps what its junction points to": `outside/keep.txt` read as `ENOENT` instead of
  `keep`.

## Concerns

- **`removeDir` changes for all its callers** (board install and removal, site extensions, scripts, moves). The change
  only makes `.asar` files ordinary files, which is what they are on disk.
- The verification above ran with `ELECTRON_RUN_AS_NODE`. The live smoke test repeats the junction and `.asar` case in
  the app.
- `catalog-install-service.ts` and other main-process `fs.rm` calls may meet the same `.asar` `EBUSY`. Not this task.
- Accepted: once a process has stat'ed an `.asar` through the patched `fs`, it holds the archive open, and the delete of
  a folder around it still fails with `EBUSY` in that process. Listing a folder does not open it.

## Acceptance criteria

- [x] Permanent delete of a folder with a junction leaves the junction's target complete.
- [x] Permanent delete of a folder with an `.asar` file removes the folder.
- [x] `npm run lint` rejects a recursive `rmSync` in `src/`; `npm run typecheck` and lint pass.
- [x] The new test passes.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/fs.ts` | `removeDir` uses `original-fs`; a real folder with `!` in its name is removed from disk |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `deleteItem` calls `fs.removeDir` |
| `eslint.config.mjs` | New `no-restricted-syntax` block for `src/` |
| `integration-test/tests/tools/git/git-changes.test.mjs` | Comment |
| `integration-test/tests/sidebar/explorer/explorer.test.mjs` | New test |

No change: `delete-actions.ts`, `src/main/os/file-trash.ts`, `scripts/dev.mjs`.
