# EPIC-275: Documents and archives (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.2 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md). Every open, load, save and draft goes through the content
pipe and the text document. This epic gives an archive one writer, makes a failed load a visible state of the document, and gives the question "is
this `!` an archive separator" one answer.

## Goals

- An archive is either fully saved or unchanged, also when several pages, windows, scripts or agents save entries of it at the same time.
- A file that cannot be read shows the reason and Retry in every editor. It is never shown, saved or drafted as an empty text.
- A real file or folder with `!` in its name works everywhere; one function decides, by looking at what exists.
- `file://` links to a network share open when the user clicks them, and nothing contacts a share only because a document is shown.
- Text that never pauses reaches its draft.
- Sessions, drafts, history, link collections, boards and scripts written for the released version keep working.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2565](../tasks/US-2565-archive-entry-source/README.md) | An archive entry is a source with one writer per archive | CORE2-2, CORE2-B2 | Done |
| [US-2566](../tasks/US-2566-bang-in-names/README.md) | One rule for `!` in names | NAV2-B3 | Done |
| [US-2567](../tasks/US-2567-failed-load-state/README.md) | A failed load is a state of the document | CORE2-3, CORE2-B4 | Done |
| [US-2568](../tasks/US-2568-file-links-to-shares/README.md) | `file://` links to a network share | CORE2-B6 | Done |
| [US-2569](../tasks/US-2569-drafts-and-remembered-encoding/README.md) | Drafts of text that never pauses; strict UTF-8 before a remembered codec | CORE2-B7, rest of CORE2-4 | Done |
| [US-2570](../tasks/US-2570-ts-project-and-curl/README.md) | Large files in a TypeScript project; options of a pasted cURL command | CORE2-B8, CORE2-B9 | Done |

## Design (binding for the tasks)

### US-2565: archive entries

- `ArchiveEntryProvider(archivePath, entryPath)` in `content/providers/` reads and writes through `archiveService`. A pipe on an archive entry has
  this provider and no `archive` transformer, so every read loads the archive once.
- **`archiveService` is the only writer of an archive.** Its write methods share one private `rewrite(archivePath, change)`, which runs in the
  queue of the archive (`fileIdentity`-like normalized key) and, across windows, under a Web Lock of the same key (`navigator.locks`, as
  `CatalogInstallRegistry` does; extract the shared part). Reads take no window lock.
- **Fully saved or unchanged.** `rewrite` opens the archive for writing first (a locked or read-only archive is refused, as today), reads it with
  its stamp, builds the new bytes, checks that the stamp is still the same (else it starts again from the new content, at most a few times, then
  fails), writes a complete sibling file, flushes it and renames it over the archive. This decides the open backlog item "a crash while writing a ZIP
  damages all its entries": for an archive safety goes before file identity. Text files are still written in place. An archive with several hard
  links, or in a folder where no file can be created, is refused with a message and the edit stays in the tab: an archive is never written in place.
- An archive that is gone is never created again. An archive whose other entry names cannot be kept (not UTF-8 and without the ZIP flag) is refused
  with a message instead of rewritten with damaged names.
- **Stored form unchanged.** `IPipeDescriptor` of an archive entry stays `{ provider: file } + [ { type: "archive" } ]`. One pair of functions
  converts between that form and the provider; `createPipeFromDescriptor` and `createPipe` (scripts: `FileProvider` + `ArchiveTransformer` with the
  same path) use it. Older versions, boards and link collections see no new form. `ArchiveTransformer` and `write(data, readOriginal)` stay for
  scripts.
- `provider.stat()` of an entry answers for the entry (`exists`, `size`) with the `mtime` of the archive. An optional `stamp` in `IProviderStat`
  carries `mtime` and `size` of the archive file; `SourceSync` uses it, so a stamp stored by the released version still matches.

### US-2566: `!` in names

- `file-path.ts` keeps the one decision, `findArchiveSeparator`. A `!` counts only after an archive extension (as now). When there is such a `!` and
  the path is an absolute local path, the function looks at the disk: a path segment that exists under its full name is a real name and holds no
  separator; else the separator is the `!` of that segment whose left side is an existing file, else the first one. A missing archive is therefore
  still an archive path.
- **No look at the disk for a UNC or device path or a URL:** the text rule applies, because these functions run while a document is shown. Known limit:
  a real name like `data.zip!old` on a UNC path is still taken for an archive entry.
- The answer is remembered at most until the end of the current turn, so it cannot go stale.
- `isPlainLocalPath`, `git.ts` and `TextFileIOModel.ensurePipe` use the owner. No other `!` test stays in `src/`.

### US-2567: failed load

- `SourceSync` publishes `loadError` (observable): the source exists or cannot be judged, and was never read. **A missing file is not a load error**: it
  stays "deleted" as now. A drive or share that is away is not "missing": `FileProvider.stat` answers `exists: false` only when the file is really not
  there, and throws otherwise (also when the root of the path does not exist).
- The document keeps its editor, path, link and pipe. The page shows the existing loading shell with the reason and Retry instead of the editor as
  long as `loadError` is set; this is decided in `PageContentView`, once for all editors, content-host boards included. The editor or board does not
  mount, so nothing can write into the empty text.
- Retry, a watcher event, "available" of a provider and opening the same file again load it again; the watch is set up again.
- While `loadError` is set, every save is refused with a message (`SaveRefusedError` for scripts), nothing is drafted, and a script that reads or
  writes the content gets an error with the reason. A page with a draft shows the draft as now.
- A restored tab, Back/Forward, navigation in a tab, Compare and "Open Diff" use the same state.
- "Mneme is not connected yet" stays a waiting state.
- One field instead of `providerError`, `unread` and `contentHostError` for the callers (boards, board variables, bookmarks).

### US-2568: share links

- `normalizeFileUrl` uses Node's `fileURLToPath`, with today's code for the forms that Node refuses. A literal `#` or `?` stays part of the path as now.
- Every caller is listed with the answer to "does this run without a click?". A caller that runs by itself must not start to contact a host.

### US-2569: drafts and encoding

- A draft and the window state wait for a pause, but at most about 10 seconds. One rule in the shared debounce and in `EditorDraftStore.schedule`.
- A *remembered* legacy encoding is used only when the bytes are not valid UTF-8. An encoding that a script passes is still obeyed.

### US-2570

- A file over the per-file limit is skipped and named; only the count and total limits stop the project.
- A small table of curl options that take a value; `-u` becomes `Authorization: Basic`; several `-d` are joined with `&`.

## Order

US-2566 and US-2570 first, then US-2568, US-2565, US-2567 and US-2569 (they share `link-utils.ts`, `TextFileIOModel.ts` and `SourceSync.ts`).

## Notes

### 2026-12-24

- No decision D1-D6 of the review applies here.
- Not in scope: CORE2-5 (roadmap 1.5), the grid (1.3), trees and links beyond NAV2-B3 (1.4), one record per URL scheme (NAV2-2).

### Result

- All bugs still existed and were reproduced by the new tests on the unfixed code, for the expected reason; the tests pass now. The tests for the
  content board, Back, bookmarks and Open Diff were added after the fix and have not run on the unfixed code.
- **Added to the plan:** a removed archive entry marks its tab deleted; a damaged archive shows an error instead of an empty tree; a link tile with
  an unreadable archive image froze the window; a link tile and `content.open()` refuse a `file://` link with a host, because they read by
  themselves; a file converted to UTF-8 under unsaved edits is saved as UTF-8.
- **Decisions made in the owner's place:** an archive is replaced by a rename, so its explicit ACL entries and file identity are not kept, and a save
  is refused while any program holds it open (400 ms of retries), when it has other hard links, when its folder takes no new file, and when entry
  names are not UTF-8; the edit stays in the tab. A missing file stays "deleted"; a drive or share that is away is a load error. Retry and opening
  again load a file; nothing polls for a lock that ends. A `curl` command with headers or data opens as content.
- **Not checked:** loading of a waiting Mneme page on connect, losing a drive while a document is open, files over 512 MB, a failing draft write
  under a stream, RAR (tar and 7z were read), Linux.
- **Known limits** are in the [backlog](../tasks/backlog.md#follow-ups-from-epic-275-documents-and-archives). Two paths to one archive (mapped drive and UNC) are
  two queues; only the check before the rename protects them.
