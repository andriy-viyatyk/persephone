# US-2565: An archive entry is a source with one writer per archive

**Epic:** [EPIC-275](../../epics/EPIC-275.md) · **Findings:** CORE2-2, CORE2-B2
([04-renderer-core.md](../../reviews/code-review-2026-12-24/04-renderer-core.md)) · **Status:** Done

## Read first: one consequence of the epic's design

Windows refuses a rename over a file that **any** process has open, also when the handle allows delete sharing
(measured with Node 24: `EPERM`; a plain Node read handle is enough). So a program that holds the archive open for
reading (and allows writing) lets today's in-place save succeed, and will make the new save fail. The plan follows
the epic ("fully saved or unchanged"): the save is retried for 400 ms (`renameWithRetry`), then fails with a message
that says the archive is open in another program; the edit stays in the tab. It does **not** fall back to an in-place
write. That fallback would be a change of the epic's design.

No other point contradicts the epic. Two additions to it: `ArchiveTransformer.write` gets the same "names cannot be
kept" refusal, and `provider.stat()` of an entry keeps a one-item cache.

## Goal

Every write of an archive entry goes through `archiveService`, one at a time per archive (also across windows), and
leaves the archive either fully written or unchanged. A pipe on an entry has one source, `ArchiveEntryProvider`; its
stored form does not change.

## Background

### Writers of an archive file today (verified)

| Writer | Writes an entry? | After this task |
|---|---|---|
| `archiveService.writeFile / deleteFile / renameFile / mkdir / removeDir` | yes | `rewrite` |
| `app.fs.write / writeBinary / delete / rename / mkdir / removeDir` on `x.zip!y` (`api/fs.ts`) | yes, through `archiveService` | no change |
| `ContentPipe._writeBinary` with `FileProvider` + `ArchiveTransformer` (document save, `io.createPipe`) | yes, **outside the queue** | the matching pair becomes `ArchiveEntryProvider` → `archiveService.writeFile` |
| `copyPipeContent`, `ProxyTreeProvider.createEmptyFile` | refuse transformed pipes today | an entry pipe has no transformer: they write it with `writeBinary` → `archiveService` |
| `ArchiveTreeProvider` | no (`writable = false`) | no change |
| `app.fs.copyFile`, `fs.write("x.zip")`, `FileProvider` on the archive path, save-as, downloads | whole archive file, not an entry | no change; the stamp check of `rewrite` notices them |
| Board RPC `files.writeFile` (`main/board-host/rpc/files.ts`) | no: `x.zip!y` is a literal file name there | no change |
| Main process, script worker | no archive writes | no change |
| A script's own pipe: `ArchiveTransformer` over another path or provider, or added later with `addTransformer` | through its own provider | unchanged generic behavior, not queued |

### Other facts

- `archiveService.enqueue` keys the queue with the raw path, so `C:\x.zip` and `c:/x.zip` are two queues.
- Every write ends in `nodefs.writeFileSync(archivePath, …)`: a crash leaves a cut file.
- JSZip 3.10.2 calls `decodeFileName` for every name **and comment** of the central directory that lacks the UTF-8
  flag (bit 11) and has no valid Unicode path extra field (`zipEntry.js` `handleUTF8`), and for the archive comment.
  The default `utf8decode` turns bytes that are not UTF-8 into U+FFFD, and the rewrite stores that name.
- JSZip refuses an encrypted ZIP on load ("Encrypted zip are not supported"), so such an archive is already never
  rewritten. Unchanged.
- libarchive-wasm throws for a cut entry or for garbage, but returns **no entries** for an empty file or a file cut
  inside the first header. "Entry not found" alone does not prove that an entry is missing.
- `PathWatchService` classifies a rename over a watched file as `changed` (file exists, even number of `rename`
  events) or `created`; `FileProvider.watch` turns both into a re-read. The move-by-identity check runs only when the
  path is gone, and the identity is re-read after `created`/`changed`. Open tabs keep their watch. The watcher of the
  folder sees the temporary file appear and disappear.
- Data files already use Web Locks across windows: `CatalogInstallRegistry.underWindowLock`.
- `FileProvider.readBinary` + `ArchiveTransformer.read` read the archive twice.

### Owners (guardrail 4)

| Rule | Owner | Reuses |
|---|---|---|
| One writer per archive | `archiveService.rewrite` | `KeyedSerialQueue`, `fpNormalizeForCompare` |
| One task at a time across windows | new `core/utils/window-lock.ts` | the code of `CatalogInstallRegistry` |
| Replace an existing file, never create it | new `replaceExistingFile` in `shared/node/durable-file.ts` | `linkedFile`, `temporaryFor`, `renameWithRetry`, `syncHandle` |
| Stored pair ↔ provider | new `content/archive-entry-form.ts` | |

`writeFileAtomic` is not used: it creates a missing folder and a missing file. `replaceFile` does not follow links.

## Implementation plan

### 1. `src/renderer/core/utils/window-lock.ts` (new)

```ts
import { errMessage } from "../../../shared/utils";

/** Runs `task` once, alone across windows. An error of the task is thrown; a lock that cannot be requested is skipped. */
export async function underWindowLock<R>(name: string, task: () => Promise<R>): Promise<R> {
    if (!navigator.locks) return task();
    let started = false;
    try {
        return await navigator.locks.request(name, () => { started = true; return task(); }) as R;
    } catch (error) {
        if (started) throw error;
        console.warn(`Could not lock ${name} across windows: ${errMessage(error)}`);
        return task();
    }
}
```

`api/catalog/catalog-install-registry.ts`: delete the private `underWindowLock`; `exclusive` becomes
`this.changes.run(() => underWindowLock(`persephone:${this.options.fileName}`, task))`. The lock names stay.

- [x] Done

### 2. `src/shared/node/durable-file.ts`: add `replaceExistingFile` and `NotReplaceableError`

`replaceExistingFile(target, data, beforeReplace)` replaces an existing file through a sibling that starts as a copy
of it, is flushed, and is renamed over it. A missing target throws `ENOENT`; nothing is created. A symbolic link stays
a link.

**An archive is never written in place** (change of the plan, made during implementation: a crash during an in-place
write leaves a half-written archive without a word). A file with several hard links, or in a folder where the sibling
cannot be created, throws `NotReplaceableError` before anything is touched. `archiveService` turns it into
`editors.archiveNotReplaceable` with the reason (`editors.archiveHasHardLinks`, or the error of the copy). The archive
keeps its bytes and the edit stays in the tab.

Known limits (in the function's comment): explicit ACL entries of the file are not copied (the new file inherits the
folder's); on Linux the owner becomes the saving user; after a crash a `<name>.<pid>.<uuid>.tmp` can stay beside the
archive; an archive deleted in the instant between `beforeReplace` and the rename comes back; an archive with hard
links or in a folder without create rights cannot be saved.

- [x] Done

### 3. `src/renderer/api/archive-service.ts`

a. Queue key for **all** operations (reads and writes):

```ts
// before
return this.queues.run(archivePath, fn);
// after
return this.queues.run(fpNormalizeForCompare(archivePath), fn);
```

b. Export two module functions, used here and by `ArchiveTransformer.write` (replace `loadZipArchive` and the private
`generateZip`):

```ts
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Load a ZIP that will be written back. Refuses names or comments that the rewrite would damage. */
export async function loadZipForWrite(data: Buffer, archivePath: string) {
    const JSZip = (await import("jszip")).default;
    return JSZip.loadAsync(data, {
        decodeFileName: (bytes) => {
            try {
                return strictUtf8.decode(bytes as Uint8Array);
            } catch {
                throw new Error(t("editors.archiveNamesNotUtf8", { name: fpBasename(archivePath) }));
            }
        },
    });
}
export async function generateZip(zip: JSZip): Promise<Buffer> { /* DEFLATE level 6, as now */ }
```

c. One private writer:

```ts
private static readonly REWRITE_ATTEMPTS = 3;

/** The only write of an archive: alone per archive (all windows); fully written or unchanged. */
private rewrite(archivePath: string, change: (zip: JSZip) => void | Promise<void>): Promise<void> {
    return this.enqueue(archivePath, () => underWindowLock(
        `persephone:archive:${fpNormalizeForCompare(archivePath)}`, async () => {
            this.assertZipFormat(archivePath);
            // Refuse a missing, locked or read-only archive before anything is built.
            await (await nodefs.promises.open(archivePath, "r+")).close();
            for (let attempt = 1; ; attempt++) {
                const before = await this.fileStamp(archivePath);
                const zip = await loadZipForWrite(await nodefs.promises.readFile(archivePath), archivePath);
                await change(zip);
                const output = await generateZip(zip);
                let changed = false;
                try {
                    await replaceExistingFile(archivePath, output, async () => {
                        changed = before !== await this.fileStamp(archivePath);
                        if (changed) throw new Error("The archive changed during the save.");
                    });
                    return;
                } catch (error) {
                    if (changed) {
                        if (attempt < ArchiveService.REWRITE_ATTEMPTS) continue;
                        throw new Error(t("editors.archiveKeepsChanging", { name: fpBasename(archivePath) }));
                    }
                    if (["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) {
                        throw new Error(t("editors.archiveInUse",
                            { name: fpBasename(archivePath), reason: errMessage(error) }));
                    }
                    throw error;
                }
            }
        }));
}

private async fileStamp(archivePath: string): Promise<string> {
    const stats = await nodefs.promises.stat(archivePath); // ENOENT: the archive is gone, never create it
    return `${stats.mtimeMs}|${stats.size}|${stats.ino}`;
}
```

The five write methods become calls of `rewrite`; each body is the current code between load and generate. `change`
runs again on a fresh zip after a redo, so it must not keep state outside the zip. Example:

```ts
writeFile(archivePath: string, innerPath: string, content: Buffer): Promise<void> {
    return this.rewrite(archivePath, (zip) => { zip.file(innerPath, content); });
}
```

After this, `grep writeFileSync archive-service.ts` finds only `extractTo`. Reads take no window lock.

d. "Not found" is trusted only for a complete ZIP:

```ts
/** libarchive answers "no entries" for some cut files: a ZIP without its end record cannot be judged. */
private assertCompleteZip(archivePath: string): void {
    if (!isZipBasedArchive(archivePath)) return;
    // Read the last 65557 bytes (openSync/fstatSync/readSync); the end record is always inside them.
    // No "PK\x05\x06" there → throw new Error(t("editors.archiveDamaged", { name: fpBasename(archivePath) })).
}
```

Call it in `stat` before the final `exists: false`, and in `listDir` when `allEntries` is empty. Not in `exists` or
`readEntryData` (they keep their answers).

e. Damaged archive message: in `readAllEntries`, read the file first (outside the `try`, so `EBUSY`/`ENOENT` stay as
they are), then wrap `new ArchiveReader(...)` and the entry loop: a throw from libarchive becomes
`t("editors.archiveDamaged", { name })` (today e.g. "memory access out of bounds").

Update the file's header comment (one writer, window lock).

f. (Plan review) The first `open(archivePath, "r+")` fails with the same codes for a read-only or exclusively locked archive: map
them to `editors.archiveInUse` too (one small function for both places).

- [x] Done

### 4. `src/renderer/content/providers/ArchiveEntryProvider.ts` (new)

```ts
export class ArchiveEntryProvider implements IProvider {
    readonly type = "archive-entry";
    readonly restorable = true;
    /** The archive file, as `FileProvider.sourceUrl` was: callers derive folders, watches and links from it. */
    readonly sourceUrl: string;
    readonly displayName: string;          // fpBasename(archivePath), as now
    private readonly file: FileProvider;   // stat and watch of the archive file
    private known: { key: string; entry: IFileStat } | undefined;

    constructor(readonly archivePath: string, readonly entryPath: string) { ... }

    get writable(): boolean { return isZipBasedArchive(this.archivePath); }

    async readBinary(options?): Promise<Buffer>   // abort check, archiveService.readFile, abort check
    writeBinary(data: Buffer): Promise<void>      // archiveService.writeFile(archivePath, entryPath, data)

    async stat(): Promise<IProviderStat> {
        const archive = await this.file.stat();
        if (!archive.exists) return { exists: false };
        const key = `${archive.mtime}|${archive.size}`;
        if (this.known?.key !== key) {
            // Throws when the archive cannot be read or is damaged: that is not "missing".
            this.known = { key, entry: await archiveService.stat(this.archivePath, this.entryPath) };
        }
        const { entry } = this.known;
        if (!entry.exists || entry.isDirectory) return { exists: false };
        return { exists: true, size: entry.size, mtime: archive.mtime,
            stamp: { mtime: archive.mtime, size: archive.size } };
    }

    watch(callback, label) { return this.file.watch(callback, label); }
    toDescriptor() { return { type: this.type, config: { archivePath, entryPath } }; }  // for clone() only
}
```

No `createReadStream`, `beginWrite`, status or `dispose`. Error texts of a read stay those of `archiveService`.

`content/registry.ts`: next to the `file` registration add
`registerProvider("archive-entry", (c) => new ArchiveEntryProvider(c.archivePath as string, c.entryPath as string), { origin: "platform" });`

- [x] Done

### 5. `src/renderer/content/archive-entry-form.ts` (new) and `ContentPipe.ts`

```ts
/** A file pipe whose first stage extracts from that same file is one source: the entry. */
export function toEntrySource(provider: IProvider, transformers: ITransformer[]) {
    const [first, ...rest] = transformers;
    if (!(provider instanceof FileProvider) || !(first instanceof ArchiveTransformer)
        || fpNormalizeForCompare(first.config.archivePath as string) !== fpNormalizeForCompare(provider.sourceUrl)) {
        return { provider, transformers };
    }
    return { provider: new ArchiveEntryProvider(provider.sourceUrl, first.config.entryPath as string), transformers: rest };
}

/** The stored form of a provider. An entry keeps the form of the released versions: `file` + `archive`. */
export function toStoredSource(provider: IProvider): { provider: IProviderDescriptor; transformers: ITransformerDescriptor[] } {
    if (!(provider instanceof ArchiveEntryProvider)) return { provider: provider.toDescriptor(), transformers: [] };
    const { archivePath, entryPath } = provider;
    return {
        provider: { type: "file", config: { path: archivePath } },
        transformers: [{ type: "archive", config: { archivePath, entryPath } }],
    };
}

/** The pipe reads a local file: a plain file, or an entry inside an archive (`sourceUrl` is the file). */
export function isFileBackedPipe(pipe: IContentPipe): boolean {
    return pipe.provider.type === "file" || pipe.provider instanceof ArchiveEntryProvider;
}
```

`ContentPipe.ts`:

- `createPipeFromDescriptor` and `createPipe`: pass provider and transformers through `toEntrySource` before
  `new ContentPipe`.
- `toDescriptor`:
  ```ts
  const source = toStoredSource(this.provider);
  return { provider: source.provider, transformers: [...source.transformers,
      ...this._transformers.filter((t) => t.persistent).map((t) => t.toDescriptor())], encoding: this._encoding };
  ```
- `logicalPathFor`: take `entryPath` from the `ArchiveEntryProvider` when the provider is one, else from the archive
  transformer as now. An empty entry path still gives the source path.
- `cloneForMovedSource`: the transformer mapping stays; the provider is
  `this.provider instanceof ArchiveEntryProvider ? new ArchiveEntryProvider(newPath, this.provider.entryPath) : new FileProvider(newPath)`.
- `clone` (works through the registration), `cloneWithProvider`, `_writeBinary` / `readOriginal`, `stat`,
  `createReadStream`: no change. `readOriginal` stays for script transformers and for the generic pairs.
  `stat` of an entry now returns the entry's size from the listing, without extracting it.

`transformers/ArchiveTransformer.ts` `write`: replace the own JSZip load/generate with `loadZipForWrite(original,
this.archivePath)`, `zip.file(...)`, `generateZip(zip)`.

- [x] Done

### 6. `source-watch.ts`

```ts
// renamedPipe, new first branch: the file stays, the entry changes; cipher stage and encoding are kept
if (pipe.provider instanceof ArchiveEntryProvider) {
    const { archivePath, innerPath } = parseArchivePath(logicalPath);
    return pipe.cloneWithProvider(new ArchiveEntryProvider(archivePath, innerPath));
}
```

The rest of `renamedPipe` stays (generic script pairs). Without this branch a tab rename builds a wrong pipe.

```ts
// rebaseSourceLink
before: ...(moved || pipe.provider.type === "file" ? { pipeDescriptor: descriptor } : {}),
after:  ...(moved || isFileBackedPipe(pipe) ? { pipeDescriptor: descriptor } : {}),
```

- [x] Done

### 7. Callers of the provider type and the archive stage

| Place | Change |
|---|---|
| `editors/explorer/page-explorer.ts` (both `provider.type === "file"` tests) | `isFileBackedPipe(pipe)`; without it the Explorer root becomes `x.zip!folder` |
| `api/pages/PageModel.ts` `canOpenNavigator` | `isFileBackedPipe(pipe)` |
| `editors/image/ImageEditor.ts` `restore`, `else if (this.pipe.provider.type !== "file")` | `!isFileBackedPipe(this.pipe)` |
| `editors/base/EditorStatusBarView.ts` `renderProvider` | `const stored = pipe.toDescriptor();` use `stored.provider.type` for the badge meta and `stored.transformers` for `isArchive` |
| `content/board-pipe-utils.ts` `contentTypeForPipe` | `pipe.toDescriptor().transformers.some(...)` |

- [x] Done

### 8. `stamp`

`src/renderer/api/types/io.provider.d.ts`, in `IProviderStat`:

```ts
/** Stamp of the stored file when `size` describes something inside it (an archive entry). Used to see changes. */
stamp?: { mtime?: string; size?: number };
```

`assets/editor-types/io.provider.d.ts` is a tracked copy made by the `editorTypesPlugin` of
`vite.renderer.config.ts` (dev start or build); commit the regenerated file.

`editors/content-host/SourceSync.ts` `probe`:

```ts
// before
const stamped = stat.mtime !== undefined || stat.size !== undefined;
return { exists: true, stamp: stamped ? { mtime: stat.mtime, size: stat.size } : undefined };
// after
const { mtime, size } = stat.stamp ?? stat;
return { exists: true, stamp: mtime !== undefined || size !== undefined ? { mtime, size } : undefined };
```

A `sourceStamp` stored by the released version is the archive's `mtime` and `size`, so it still matches.

What `exists: false` does when the entry is gone and the archive is there: the tab is marked deleted, keeps its text,
is drafted, and Ctrl+S opens Save As, as for a deleted file. Today the tab keeps the old text with no sign (a failed
re-read is swallowed). If the entry returns, the mark is removed and the text is read again (existing code in
`handleSourceChanged`). Opening a missing entry now shows a deleted tab instead of a normal empty one. An archive that
is locked or damaged makes `stat` throw: `probe` answers `exists: true` without a stamp, and a save asks
("unreadable").

- [x] Done

### 9. `ArchiveTreeProvider.list`: a damaged archive is not empty

Backlog item "A damaged archive looks empty". Include it: `TreeProviderViewModel` and `CategoryViewModel` already
show a thrown error with Retry.

```ts
// before
let entries;
try { entries = await archiveService.listDir(this.sourceUrl, innerDir); } catch { return []; }
// after
const entries = await archiveService.listDir(this.sourceUrl, innerDir);
```

- [x] Done

### 10. Messages, backlog, docs

- `src/shared/i18n/en/editors.ts` (translate into every pack in `assets/languages/` at completion):
  - `archiveNamesNotUtf8`: "{name} was not saved: it has file names that are not UTF-8, and writing it would damage them."
  - `archiveDamaged`: "{name} is damaged or incomplete and cannot be read."
  - `archiveInUse`: "{name} was not saved: it is read-only or open in another program. {reason}"
  - `archiveKeepsChanging`: "{name} was not saved: another program keeps changing it."
  - `archiveNotReplaceable`: "{name} was not saved: it cannot be replaced safely. {reason}"
  - `archiveHasHardLinks`: "The file has other hard links."
- `doc/tasks/backlog.md`: remove "A crash while writing a ZIP damages all its entries" and the row
  "A damaged archive looks empty".
- At `/document`: `doc/architecture/content-pipeline.md` (provider list, write flow, transformer table),
  `doc/architecture/key-files/content-files.md` (archive-service, new provider and form module).

- [x] Done

### 11. UI tests: `integration-test/tests/core/documents/archive-save.test.mjs` (new)

Build archives with `JSZip` in the test host, each in its own `ctx.fixture("us-2565/<name>")` folder, as
`save-reload.test.mjs` does. "Big" = plus 8 MB of `randomBytes`, so a rewrite takes long enough to overlap. Close
pages and remove the folder in `finally`.

| Test name | Steps | Expected | On today's code |
|---|---|---|---|
| `archive save: two entry tabs saved together keep both edits` | big zip `a.txt`, `b.txt`; open both; in one `ctx.script` set both contents and `await Promise.all([a.save(), b.save()])` | both entries new on disk; both tabs keep their text after `watcherSettled` | one edit is lost |
| `archive save: script writes and pipe writes at once all stay` | big zip; one script, `Promise.all`: `app.fs.write` with `C:\…` spelling, `app.fs.write` with forward slashes and lower case, two `io.createPipe(new io.FileProvider(zip), new io.ArchiveTransformer(zip, name)).writeText` | all four entries on disk | entries are lost |
| `archive save: two windows keep each other's entries` | `windows.createTestWindow`; a script in each (`windows[i].script.execute`) waits for the same wall-clock start, then writes three own entries in turn | all six entries | entries are lost |
| `archive save: a held archive is refused and unchanged` (`requires: ["windows"]`) | `lockFile(zip, "Read")`, save an edited entry tab; release; then `lockFile(zip, "ReadWrite")` and save again; release and save | each held save: bytes equal the old ones, tab still modified, no `.tmp` in the folder; last save succeeds | the `"ReadWrite"` case writes the file (the `"Read"` case passes) |
| `archive save: names that are not UTF-8 refuse the save` | zip with entry `XX.txt`, patch both name occurrences to bytes `82 A0` (flag not set); `app.fs.write` another entry | rejects with "not UTF-8"; bytes unchanged | the write succeeds and the name is damaged |
| `archive save: a change during the save is kept` | gate renderer `fs.promises.copyFile` for the archive (same pattern as `GATE` in `save-reload.test.mjs`); start `app.fs.write` of `a.txt`; when held, rewrite the zip from the host with an added `e.txt`; release | `a.txt` new and `e.txt` present | fails: no copy is made (the gate is never reached) |
| `archive save: hard link and a folder without new files` (`requires: ["windows"]`) | `fs.link` a second name, edit an entry tab and save; then the same for a zip in a folder with `denyAccess(folder, "(WD)")`; `restoreAccess` in `finally` | both saves refused with "cannot be replaced safely": files unchanged byte for byte, no `.tmp`, tab still modified | both saves succeed |
| `archive entry: stored form, Back and a removed entry` | open `z.zip!a.txt`; `savedState` host pipe is `{provider:{type:"file",…}, transformers:[{type:"archive",…}]}`; navigate the page to a text file, `Alt+ArrowLeft`; edit and save; then rewrite the zip from the host without `a.txt` | restored from the stored form and saved; tab marked deleted (`tabDeleted`) | only the deleted mark fails |
| `archive entry: a damaged archive shows an error` | open a file `bad.zip` of random bytes as an archive page | `[data-name="tree-provider-error"]` is shown | an empty tree |

Run: `npm run test:ui -- --area core/documents --test "archive "` (the new names start with "archive save:" or
"archive entry:"). Then run `--area core/documents --test "ZIP"` once for the existing ZIP tests (they pin restore,
rename and encrypted entries). Never a full area.

- [x] Done

## Seams with other tasks

- **US-2566** (runs first) changes `findArchiveSeparator`, `isPlainLocalPath`, `git.ts` and
  `TextFileIOModel.ensurePipe`. This task needs one thing from `ensurePipe`: it must build the pipe with
  `createPipe(...)`, not `new ContentPipe(...)`, or an entry gets the old unqueued pair. Change that constructor call
  here if US-2566 left it.
- **US-2567** changes `FileProvider.stat`, `SourceSync` and `TextFileIOModel.readSource`.
  `ArchiveEntryProvider.stat` delegates the archive file to `FileProvider.stat`, so it inherits "throw when not really
  missing". This task changes only `SourceSync.probe`.

## Concerns

- **Rename refused while another program holds the archive:** see the top.
- **Scripts that inspect their pipe:** a matching `createPipe` pair now has no `archive` transformer
  (`removeTransformer("archive")` returns `undefined`, `stages` shows one provider). Accepted by the epic; add one
  sentence to the `ArchiveTransformer` comment in `api/types/io.d.ts` (and its `assets/editor-types` copy).
- **Queue key** is lexical: two different paths to one file (mapped drive and UNC, a junction) are two queues. The
  stamp check covers most of that, not the instant before the rename.
- **Encrypted ZIP:** writing is refused by JSZip as now. Reading such an entry is unchanged.

## Unchanged cases and how each is checked

| Case | Why unchanged | Check |
|---|---|---|
| RAR, 7z, TAR | `writable` false (`isZipBasedArchive`); `assertZipFormat` in `rewrite`; `assertCompleteZip` skips them | read the code; open one entry if a sample is at hand (read-only badge) |
| `.asar` | not an archive path (`findArchiveSeparator`), stays `FileProvider` | open a file under an `.asar` once |
| Nested `a.zip!b.zip!c` | entry name `b.zip!c` is not found, as now; the tab now shows deleted | smoke |
| Entry in another encoding | `ContentPipe` / `SourceSync` decode as before | existing `exact-decoding` rules; save a Windows-1251 entry in the smoke test |
| Encrypted (`ENC-`) entry | provider gives cipher bytes, `decrypt` is the only transformer | existing `encryption` ZIP test |
| Stored data (page session, history, `sourceLink`, link collections, recent, pinned, boards) | paths are strings; descriptors keep `file` + `archive` | test "stored form" |

## Files that need no change

`api/fs.ts`, `editors/archive/ArchiveEditor*.ts`, `content/link-utils.ts`, `resolvers.ts`, `parsers.ts`,
`rebuild-pipe.ts`, `open-handler.ts`, `scheme-registry.ts`, `builtin-schemes.ts`,
`providers/FileProvider.ts`, `pipe-resource-server.ts` (authorizes the stored descriptor; an entry is buffered as
before), `tree-providers/copy-pipe-content.ts` and `ProxyTreeProvider.ts` (see the writers table),
`editors/board/**` (`BoardContentResources` authorizes the stored `file` + `archive` form and rebuilds through
`createPipeFromDescriptor`; `BoardEditorModel`), `editors/video/VideoStreamSession.ts`, `editors/html/HtmlEditor.ts`
(still returns no base URL for an entry), `content-host/save-errors.ts` (an entry is still not a "plain file"),
`TextFileIOModel.ts` except the seam above, `TextFileModel.ts`, `TextFileEncryptionModel.ts`, `document-state.ts`,
`api/pages/PagesLifecycleModel.ts`, `PageNavigator.ts`, `open-request.ts`, `descriptor-migrations.ts`,
`api/boards/board-page-router.ts` (`sourceUrl` is the archive, as before), `scripting/api-wrapper/IoNamespace.ts`,
`src/main/**`, `src/ipc/**`. No `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump.

## Acceptance criteria

- [x] Saves of several entries of one archive from tabs, scripts, path spellings and two windows all reach the disk.
- [x] A failed or refused save leaves the archive byte-for-byte unchanged and no temporary file.
- [x] A missing archive is never created.
- [x] A read-only, locked, or unwritable-names archive is refused with a readable message; the edit stays in the tab.
- [x] Hard-linked archives and archives in a folder without create rights are refused with a reason and left unchanged.
- [x] The stored descriptor of an entry is the same as in the released version, and an old session restores.
- [x] Status bar badge, Explorer root, content type and tab rename behave as before for an entry.
- [x] A removed entry marks its tab deleted; an unreadable or damaged archive is never reported as "missing".
- [x] `npm run typecheck`, `npm run lint`, the new tests and the existing ZIP tests pass.

## Results

UI tests (`core/documents`), before = unfixed code:

| Test | Before | After |
|---|---|---|
| `archive save: two entry tabs saved together keep both edits` | failed: one edit lost | passed |
| `archive save: script writes and pipe writes at once all stay` | failed: entries lost | passed |
| `archive save: two windows keep each other's entries` | failed: "Corrupted zip" | passed |
| `archive save: a held archive is refused and unchanged` | failed: saved under a `ReadWrite` handle | passed |
| `archive save: names that are not UTF-8 refuse the save` | failed: written | passed |
| `archive save: a change during the save is kept` | failed: no copy is made | passed |
| `archive save: hard link and a folder without new files` | failed: saved | passed |
| `archive entry: stored form, Back and a removed entry` | failed: no deleted mark | passed |
| `archive entry: a damaged archive shows an error` | failed: empty tree | passed |

- Existing tests: `source change: a renamed archive entry keeps its archive and stays editable` passed; `--test "ZIP"`
  6 passed, 0 skipped.
- `npm run typecheck` exit 0; `npm run lint` exit 0.
- Smoke (a temporary UI test, removed afterwards): the status bar badge says Archive, the Explorer lists `s.zip`, and a
  Windows-1251 entry is read, edited and saved in its encoding. RAR/7z/TAR, `.asar` and nested entries were not tried.

Differences from the plan:

- No in-place write of an archive (step 2): hard-linked archives and archives in a folder without create rights are
  refused. The epic's design text for US-2565 says the same.
- Test 4: `save()` answers `false` for a failed write (it does not throw); the test also checks the message.
- Test 8: the stored pipe is `host.pipe` in the window state.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/core/utils/window-lock.ts` | new: `underWindowLock` |
| `src/renderer/api/catalog/catalog-install-registry.ts` | uses it |
| `src/shared/node/durable-file.ts` | `replaceExistingFile`, `NotReplaceableError` |
| `src/renderer/api/archive-service.ts` | `rewrite`, normalized key, `loadZipForWrite` / `generateZip`, damaged checks |
| `src/renderer/content/providers/ArchiveEntryProvider.ts` | new |
| `src/renderer/content/archive-entry-form.ts` | new: pair ↔ provider, `isFileBackedPipe` |
| `src/renderer/content/ContentPipe.ts` | factories, `toDescriptor`, `logicalPathFor`, `cloneForMovedSource` |
| `src/renderer/content/registry.ts` | register `archive-entry` |
| `src/renderer/content/transformers/ArchiveTransformer.ts` | shared ZIP load/generate |
| `src/renderer/content/source-watch.ts` | `renamedPipe`, `rebaseSourceLink` |
| `src/renderer/content/board-pipe-utils.ts` | stored transformers |
| `src/renderer/content/tree-providers/ArchiveTreeProvider.ts` | `list` throws |
| `src/renderer/editors/base/EditorStatusBarView.ts` | badge from the stored form |
| `src/renderer/editors/explorer/page-explorer.ts`, `api/pages/PageModel.ts`, `editors/image/ImageEditor.ts` | `isFileBackedPipe` |
| `src/renderer/editors/content-host/SourceSync.ts` | `probe` uses `stamp` |
| `src/renderer/api/types/io.provider.d.ts`, `io.d.ts` and `assets/editor-types/` copies | `stamp`, comment |
| `src/shared/i18n/en/editors.ts` (+ `assets/languages/` at completion) | six messages |
| `doc/tasks/backlog.md` | two items removed |
| `integration-test/tests/core/documents/archive-save.test.mjs` | new tests |
