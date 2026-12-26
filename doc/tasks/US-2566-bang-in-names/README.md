# US-2566: One rule for `!` in names

Epic: [EPIC-275](../../epics/EPIC-275.md). Finding: NAV2-B3 in
[11-navigability.md](../../reviews/code-review-2026-12-24/11-navigability.md). Implement before US-2568.

## Decisions that differ from the epic or the task brief

1. **`fs.removeDir` keeps its `originalFs.existsSync` test.** The rule does not look at the disk for UNC paths, so without
   the test a real folder `\\server\share\data.zip!old` would be removed as an entry of `data.zip`. Only the comment
   changes. For local paths the test is now redundant and harmless.
2. **When several left sides of one segment are existing files, the longest wins** (the last `!`). With the files `x.zip`
   and `x.zip!y.zip` side by side, the hrefs of the tree of `x.zip!y.zip` must lead into `x.zip!y.zip`.
3. **One extra probe:** the folder that holds the segment is looked at first. When it is not there (dead mapped drive,
   removed folder), nothing else is looked at, so a tree of thousands of entries costs one call in a turn.

## Goal

A real file or folder with `!` in its name works everywhere. `file-path.ts` alone decides whether a `!` is an archive
separator.

## Background (verified in the code)

- `findArchiveSeparator` (`src/renderer/core/utils/file-path.ts`) returns the first `!` whose left side ends in an archive
  extension. It never looks at the disk. A real folder `data.zip!old` is taken for the archive `data.zip`.
- Three places write their own test: `isPlainLocalPath` (`file-path.ts`, `p.includes("!")`), `detectRepoForFile`
  (`src/renderer/api/git.ts`, `filePath.includes("!")`), `TextFileIOModel.ensurePipe` (`indexOf("!")`). No other `!` test
  in `src/` decides what a path is (see "No change").
- `ensurePipe` runs when a text model has a `filePath` and no pipe. `BoardEnvStore` (`new TextFileModel`, then
  `restore()`), `BrowserBookmarks` and `newTextFileModel(path)` callers reach it.
- `file-path.ts` is loaded only in app window renderers. No file under `src/main`, `src/shared`, `src/ipc`,
  `src/board-shim`, the hosts, `boards-assets` or a web worker imports it (`dtln-cleaning-worker.ts` does not). So
  `require("fs")` is always there.
- The main process does not test paths for `!`. `path-watch-service.ts` only has a comment (a subscribe to a path that does
  not exist is rejected). `launch-operand.ts` passes operands through. `board-file-access.ts` gets the archive file path of
  a board pipe, not `archive!entry`.

## Design

Owner: `findArchiveSeparator` in `file-path.ts`. All of `isArchivePath`, `parseArchivePath`, `isArchiveFile`,
`isAsarFile` users and the `fp*` functions build on it.

1. Candidates: every `!` whose left side has an archive extension. None: `-1`, **no disk access**.
2. Not an absolute local path: first candidate (today's answer). Absolute local means, on Windows, `^[A-Za-z]:[\\/]`;
   elsewhere it starts with `/` and not with `//`. So UNC, device paths, URLs and relative paths are never looked at.
   A mapped drive letter counts as local.
3. Else go through the candidates from left to right, one path segment at a time. The segment is the text between the
   separators (`/` or `\`) around the candidate.
   - The folder before the segment is not a folder: return the first candidate of the segment.
   - The path up to the end of the segment exists: the segment is a real name. Continue after it.
   - Else return the last candidate of the segment whose left side is an existing file; when none is, the first candidate
     of the segment.
4. No candidate left: `-1`.

**Disk access:** `require("fs").statSync(p, { throwIfNoEntry: false })` in a `try` (any error means "not there"). The
patched Electron `fs` is right here: an archive inside an `.asar` stays readable, and `.asar` is not in
`ARCHIVE_EXTENSIONS`.

**Memory until the end of the turn:** worth it. Tree, link and icon code calls `isArchivePath`, `fpBasename`,
`fpDirname` for the same path several times in one loop, and all entries of one archive share the folder probe and the
left-side probe. Cache the probed path, not the question. The map is cleared by one `queueMicrotask`, so it is gone before
any code that waited runs again. Paths without a candidate never reach it. A dead mapped drive can still block once in a
turn; so does every other access to that drive.

## Implementation plan

- [x] **1. `src/renderer/core/utils/file-path.ts`**

```ts
const nodefs = require("fs") as typeof import("fs");
```

Before:

```ts
function findArchiveSeparator(filePath: string): number {
    let idx = -1;
    while ((idx = filePath.indexOf(ARCHIVE_SEPARATOR, idx + 1)) !== -1) {
        const left = filePath.substring(0, idx);
        const ext = getArchiveExtension(left);
        if (ARCHIVE_EXTENSIONS.has(ext)) return idx;
    }
    return -1;
}
```

After (rewrite the doc comment with the rule of "Design"):

```ts
function findArchiveSeparator(filePath: string): number {
    const candidates = archiveSeparatorCandidates(filePath); // [] for almost every path
    if (!candidates.length) return -1;
    if (!isLocalAbsolutePath(filePath)) return candidates[0];

    let next = 0;
    while (next < candidates.length) {
        const first = candidates[next];
        const start = Math.max(filePath.lastIndexOf("/", first), filePath.lastIndexOf("\\", first)) + 1;
        const offset = filePath.slice(first).search(/[\\/]/);
        const end = offset < 0 ? filePath.length : first + offset;
        const inSegment = candidates.filter((index) => index >= first && index < end);

        if (probeKind(filePath.slice(0, start)) !== "dir") return first;
        if (probeKind(filePath.slice(0, end)) === null) {
            for (let i = inSegment.length - 1; i >= 0; i--) {
                if (probeKind(filePath.slice(0, inSegment[i])) === "file") return inSegment[i];
            }
            return first;
        }
        next += inSegment.length; // a real name: this segment holds no separator
    }
    return -1;
}

type ProbeKind = "file" | "dir" | null;
/** Answers of this turn only; a later turn looks again. */
const probes = new Map<string, ProbeKind>();

function probeKind(probePath: string): ProbeKind {
    let kind = probes.get(probePath);
    if (kind !== undefined) return kind;
    if (!probes.size) queueMicrotask(() => probes.clear());
    try {
        const stats = nodefs.statSync(probePath, { throwIfNoEntry: false });
        kind = !stats ? null : stats.isDirectory() ? "dir" : "file";
    } catch {
        kind = null;
    }
    probes.set(probePath, kind);
    return kind;
}
```

`archiveSeparatorCandidates` is today's loop collecting all matches. `isLocalAbsolutePath` uses the imported `isWindows`.

- [x] **2. Same file, `isPlainLocalPath`:** `if (p.includes("!")) return false;` becomes `if (isArchivePath(p)) return false;`.
  Update the doc comment ("no archive entry").
- [x] **3. `src/renderer/api/git.ts`, `detectRepoForFile`:** `filePath.includes("!")` becomes `isArchivePath(filePath)`;
  import it next to `fpDirname`; update the comment.
- [x] **4. `src/renderer/editors/content-host/TextFileIOModel.ts`, `ensurePipe`:**

```ts
// Legacy compatibility: create pipe from filePath
const descriptor = resolveUrlToPipeDescriptor(filePath);
this.installPipe(descriptor
    ? createPipeFromDescriptor(descriptor)
    : new ContentPipe(new FileProvider(filePath)));
```

Import `resolveUrlToPipeDescriptor` from `../../content/link-utils` and `createPipeFromDescriptor` from
`../../content/ContentPipe`; remove the `ArchiveTransformer` import. An `http(s)` or `data:` `filePath` now gets its real
provider instead of a `FileProvider`. US-2565 changes what `createPipeFromDescriptor` builds for an archive; `ensurePipe`
follows without a change. Do not touch `readSource` (US-2567).
- [x] **5. `src/renderer/content/parsers.ts`:** delete the "Archive parser" subscriber and the `isArchivePath` import. It
  tests `isArchivePath` on a `file://` URL before the URL is a path. The file adapter does the same work: it converts the
  URL, and `resolveFilePipeDescriptor` splits the archive afterwards. The only difference: a relative or unusable string
  with `.zip!` now gets the "invalid file path" notice instead of nothing.
- [x] **6. `src/renderer/api/fs.ts`, `removeDir`:** code unchanged. New comment:
  `// The name rule does not look at a share: a real folder named like "data.zip!old" there is found here.`
- [x] **7. Docs:** `doc/architecture/content-pipeline.md`: remove the "Archive fallback" row of the parser table and
  "plain-file/archive" in the key files table. `doc/standards/coding-style.md`, exception list: change the first entry to
  "`file-path.ts` itself: wraps `require("path")`, and `statSync` for the archive `!` rule (`fs.ts` imports it)".
- [x] **8. Test** (below), `npm run typecheck`, `npm run lint`, live smoke test.

## Effect on callers

| Caller | Effect of the new rule |
|---|---|
| `fs.ts` (`read`, `readFile`, `readBinary`, `write`, `writeBinary`, `exists`, `delete`, `stat`, `rename`, `listDir`, `mkdir`, `listDirWithTypes`, `watch`) | Real names reach the disk. Right. `rename` tests only the old path. |
| `fs.removeDir` | Same result as today. |
| `file-watcher.ts`, `FileProvider.watch`, `FileTreeProvider.watch`, `library-service.ts` watch | A real `data.zip!old` is now watched. Right. |
| `link-utils.ts` `resolveFilePipeDescriptor`, `effectivePathOf`; `resolvers.ts` folder test | A real name is a file or folder, not an entry. Right. |
| `PageWrapper.workspaceFolder`, `board-editor-source.ts`, `BoardEditorModel`, `BoardFrameSession`, `BoardSourceInbox`, `image-pages.ts`, `forms.ts`, `ts-project-registry.ts`, `VideoStreamSession`, `PagesModel.openPath`, `icon-elements.ts`, `link-importer.ts`, `page-session-privacy.ts` (all `isPlainLocalPath`) | `Report!.xlsx` and `C:\!dev\...` count as local. Right. A path with `!` and no archive extension never touches the disk. For privacy such a path is now "own content", as every local path. |
| `BoardWorkingFolder`, `LibrarySetupDialog` | A real folder is accepted or left alone. Right. |
| `editor-matchers.ts` (`isArchiveFile`), `PageWrapper` | A real `a.zip!old.zip` is an archive file. Right. |
| `LinksTilesView`, `pipe-image-src.ts` | An image in a real `!` folder is loaded natively. Right. |
| `fpBasename`, `fpExtname`, `fpDirname`, `fpJoin` (all users) | `fpDirname("C:\d\data.zip!old.txt")` of a real file is `C:\d`. |
| `ContentPipe.logicalPathFor`, `ArchiveTreeProvider`, `ArchiveEditor`, `ArchiveTreeProvider` hrefs (`buildArchivePath`) | Unchanged. The hrefs are read back by the rule. |
| `source-watch.ts` `renamedPipe`, `movedSource` | Only for pipes that have an `archive` transformer. Unchanged. |

**Paths that do not exist yet.** `TextFileIOModel.renameFile` asks `appFs.exists(newPath)` before the rename. With a new
name like `data.zip!old.txt` next to `data.zip` it asks the archive for the entry `old.txt`, and the local rename then
works. Save As uses `new FileProvider(savePath)`, and the Explorer writes new files with `nodefs`; neither asks the rule.

**Stored paths of the released version** (sessions, recent, pinned, links, history): the form `archive!entry` is not
changed. An existing archive gives the same split as today; a missing one too.

## Concerns (all settled; known limits)

- UNC and device paths: a real name `data.zip!old` is still taken for an entry (epic).
- A new item named like `x.zip!y` through `app.fs.write` or `mkdir` is still an entry of `x.zip`, as today.
- When `x.zip!old` exists on disk, the entry `old/...` of `x.zip` cannot be addressed by a path string.
- A real `!` file that was removed, next to the archive, is read as an entry again and reports that error.

## No change

- `!` tests with another meaning: `main/git/working-copy-status.ts` (Git status code), `terminal-launcher-windows.ts`
  (shell characters), `TextInputDialogView.ts` and `log-view/logTypes.ts` (button marker), `cdp-request-routes.ts`.
- `ArchiveEditor.openEntry` (`startsWith(prefix)`): strips the prefix of its own archive from an argument.
- All of `src/main`, `src/shared`, `src/ipc`; `buildArchivePath`; `createPipeFromDescriptor`; `resolveUrlToPipeDescriptor`.

## Tests

New file `integration-test/tests/core/path-links/bang-names.test.mjs`. All files under `ctx.fixture("us-2566/...")`, ZIPs
built with `jszip` in the test host, pages closed and `board-vars.file` restored in `finally`.

| Test | Steps | On today's code |
|---|---|---|
| `a variables file in a folder "!work" is read` | Write `us-2566/!work/vars.env.json` with one variable for `boardVars.namespaceFor(fixtureBoard(ctx, "bridge/bridge-board"))`; set `board-vars.file` to `""`, then to the file; call `boardVars.list(namespace)`. | Fails: "could not be read" (`ensurePipe` reads `...\us-2566\` as an archive). |
| `a project under "!dev" has a workspace folder` | `mkdir us-2566/!dev/project`; `pages.openFolder`; read `workspaceFolder`. | Fails: `undefined`. |
| `a real folder "data.zip!old" next to data.zip is a folder` | Create `data.zip` and `data.zip!old/a.txt`. `pages.openFile(a.txt)`: content equals the file. Set content, `editor.saveFile()`, read with `node:fs`. Rename to `b.txt` with the tab menu dialog (as `shell/tabs/tabs.test.mjs`). `pages.openFolder(data.zip!old)`: Explorer shows `b.txt`. `fs.removeDir` of the folder. `data.zip` has the same bytes after every step. | Fails at the open: `data.zip` has no entry `old\a.txt`. |
| `entries of archives in a "!" folder and with "!" in the archive name open, save and restore` (`requires: ["launch"]`) | `!arch/box.zip` and `own/a.zip!b.zip`, each with `note.txt`. Open `<zip>!note.txt`, set content, save, check the entry with `jszip`; set a second unsaved text, `ctx.restartApp()`, check content and save again. | `a.zip!b.zip` fails at the open (archive `a.zip` does not exist). The `!arch` case passes today and guards the rule. |

## Acceptance criteria

- [x] The four tests pass.
- [x] `grep` finds no `!` test on a path outside `findArchiveSeparator`.
- [x] A path without an archive extension before a `!` causes no disk access; a UNC path causes none.
- [x] A missing archive is still an archive path.
- [x] `npm run typecheck` and `npm run lint` pass.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/core/utils/file-path.ts` | The rule with the disk look and the turn memory; `isPlainLocalPath` uses it |
| `src/renderer/api/git.ts` | `detectRepoForFile` uses `isArchivePath` |
| `src/renderer/editors/content-host/TextFileIOModel.ts` | `ensurePipe` uses the descriptor functions |
| `src/renderer/content/parsers.ts` | Archive adapter removed |
| `src/renderer/api/fs.ts` | Comment in `removeDir` |
| `doc/architecture/content-pipeline.md` | Parser tables |
| `doc/standards/coding-style.md` | `fs` exception for `file-path.ts` |
| `integration-test/tests/core/path-links/bang-names.test.mjs` | New |

## Results

| Test | Before the fix | After |
|------|----------------|-------|
| `a variables file in a folder "!work" is read` | failed: "could not be read" | passed |
| `a project under "!dev" has a workspace folder` | failed: `null` | passed |
| `a real folder "data.zip!old" next to data.zip is a folder` | failed: the page stays empty | passed |
| `entries of archives in a "!" folder and with "!" in the archive name open, save and restore` | failed at an open: the page stays empty | passed |

- `npm run typecheck` exit 0; `npm run lint` exit 0.
- No separate live smoke test: the UI tests use the feature the way a user does.

Differences from the plan:

- `isLocalAbsolutePath` is `isAbsoluteLocalPath` in `src/shared/platform.ts` (a platform module). In `file-path.ts` it was a third
  platform check, and the lint allowlist of that file only shrinks.
- `doc/architecture/content-pipeline.md` also had a sentence about the archive adapter in the scheme section; rewritten.
