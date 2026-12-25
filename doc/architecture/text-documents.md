# Text documents

How a text host holds its pipe, keeps unsaved work, saves, encrypts and detects the encoding, and what happens when
its file moves or its provider is missing. The pipe, providers and the open pipeline are in the
[content delivery pipeline](content-pipeline.md).

## Text document: pipe, drafts, save and encryption

A text host (`TextFileModel`) has one pipe, to its source, owned by `TextFileIOModel`. A change of the
document's source goes through its `setSource()`, which sets the pipe, `filePath`, `title` and the rebased
`sourceLink`. Unsaved work
and the knowledge of what the source holds are kept beside it. Four rules hold for every operation:

- A document is `{ content, password }`, its **snapshot** (`document-state.ts`). A result computed
  asynchronously is applied only while the snapshot it was made from is still current, so text typed
  meanwhile stays. There is no version counter.
- Save, reload, watcher events and encryption changes of one document run in one queue
  (`SourceSync.queue`). No dialog is open inside the queue.
- An editor that writes into the host late (debounce) overrides
  `TextHostEditorModel.flushPendingEdits()`. It is called before a save, a reload and an encryption
  change. Text held in another frame is asked for first, through `TextFileModel.remoteEdits`
  (see [the content bridge](editors/content-host-boards.md)).
- An unlocked encrypted document never reaches the disk as plain text.

### Drafts

`EditorDraftStore` (`api/editor-draft-store.ts`) owns one draft file, `{id}_{name}.txt` in the cache
folder: `{id}_draft.txt` for text, `{id}_annotations.txt` for image annotations. It takes the text and
password when the write starts, writes UTF-8 to a temporary file and renames it, and encrypts when
there is a password, with no plain-text fallback. A failed write is reported once per failure streak
and retried. `flush()` rejects when the text cannot be written; `dispose()` waits for a running write,
so no file appears after the page's cache files were deleted. For a session-only page the id is kept
in memory (`editorCache.keepInMemory`) and no file is written. Hosts without a page (`skipSave`)
write no draft.

A draft waits for a pause, but at most 10 seconds after the first change that no write has taken, so a
text that never pauses (a streaming log) is written too. The window state follows the same rule
(`debounce`'s `maxWait`, `limitedDelay` in `shared/utils.ts`).

Restore reads the draft of a `modified` host; a draft never changes `state.encoding`. A draft that
exists but cannot be read throws `DraftReadError`, and the page becomes the "restore failed"
placeholder. A missing draft loads the source and tells the user. A `{id}.txt` draft, the old form, is
read when the new file does not exist (`decodeLegacyDraft`) and is deleted only after the new form is
written.

The other cache files of a page belong to `editorCache` (`api/editor-cache.ts`).

### Source state and save

`SourceSync` (`editors/content-host/SourceSync.ts`) owns the **baseline** (the snapshot equal to the
source, in memory only) and the **stamp** (`mtime` and `size`) with the source's own encoding, both
persisted in the host descriptor. A stamp without `mtime` cannot prove that a file is unchanged.

A watcher event with the known stamp is ignored, which is how our own save stays quiet. A document
without edits is reloaded; one with edits keeps its text and remembers that the source changed. A
deleted source marks the document modified and keeps the draft. A reload keeps an unlocked document
unlocked when its password opens the new cipher text, and never unlocks a locked one.

`SourceSync.loadError` is set while the source exists, or cannot be judged, and was never read: the text is
unknown, not empty. A missing file is not a load error; the document is marked deleted. A `stat` that throws never
marks a document deleted or modified. While `loadError` is set the page shows its loading shell with the reason and
Retry instead of the editor (`api/pages/page-load-state.ts`), nothing is shown, drafted, saved or encrypted, and a
script that reads or writes the content gets the reason as an error (`TextFileModel.assertLoaded`). Retry, a
watcher event, a provider becoming available and opening the file again load it again. A Mneme document that is not
connected yet has the `waiting` kind. A page with a draft shows the draft.

A save compares the stamp first and reads the source when the stamp is suspect. Text equal to the
baseline or the document is no conflict. After the
write, `modified` and the draft are cleared only if the snapshot is still current. Characters the
encoding cannot hold also stop the save. So does a save over a source that was not read exactly (bytes shown as
`U+FFFD`): `SourceSync` keeps that fact beside the baseline and asks before the first save that would change those
bytes. What happens to a stopped save depends on the caller:

| `saveFile` mode | Used by | On a problem |
|---|---|---|
| `ask` (default) | keyboard, menus, close question, visible board page | Dialog: Overwrite, Reload, Compare or Cancel; "Save as UTF-8" or Cancel for encoding; save anyway or Cancel for text not read exactly |
| `notify` | bookmarks autosave, board page that is not visible | Toast that opens the dialog when clicked |
| `throw` | scripts, agents, board variables | `SaveRefusedError`; nothing is written |

The dialogs are in `save-questions.ts`, the Compare page in `api/pages/document-pages.ts`, the script-facing messages in
`save-errors.ts`. Compare opens the disk version in a grouped page in compare mode, unlocked with the
same password when the document is encrypted.

### Encryption

Encryption is document state: `state.password` set means **unlocked** (content is plain text),
cipher content without a password means **locked**, anything else is **plain** (`documentKind`).
`TextFileEncryptionModel` computes every change from the text in memory and applies pipe stage,
content, password, flags and encoding in one synchronous transition. Only a save writes the file.
Lock and unlock leave `modified` as it was; Encrypt, Change Password and Make Unencrypted set it.
Encrypted documents are UTF-8 (`pipeForDocument`), and Save As of an unlocked document stays
encrypted. A locked document is not writable by its editors, and view settings of a document that is
not plain stay out of the session file.

`api/shell/encryption.ts` is the only reader and writer of the format: one table from version to reader. It writes `ENC-v002:`
(salt 16, IV 12, AES-256-GCM cipher text and tag; PBKDF2-SHA-256 600,000 rounds; the prefix is additional data) and reads
`ENC-v001:` (fixed salt, 100,000 rounds, no additional data) too. A new format is a new entry; an old entry never changes.

## Encoding Detection

[`decodeBuffer()`](../../src/renderer/core/utils/text-encoding.ts) detects text encoding with this priority:

1. **BOM detection** (O(1)) -- UTF-8-BOM (`EF BB BF`), UTF-16LE (`FF FE`), UTF-16BE (`FE FF`)
2. **Above 20MB** -- its own path, so that the cost of detection stays bounded: ASCII cipher text; a given encoding
   other than UTF-8; strict UTF-8; damaged UTF-8 (more valid non-ASCII characters than replacements); jschardet on a
   sample of the lines that are not ASCII; the fallback of step 7
3. **ASCII cipher text** (`ENC-v…`) -- UTF-8, whatever the override says; its random Base64 must not be guessed at
4. **Explicit override** -- if encoding was previously detected and passed in. A *remembered* legacy encoding
   (from an earlier read, not asked for by a caller) is first passed through `rememberedEncoding()`: bytes that are
   UTF-8 with non-ASCII characters are read as UTF-8, because another program converted the file. A pure ASCII file
   keeps the legacy codec. `app.fs.read(path, encoding)` and `pipe.clone({ encoding })` are asked, and obeyed. When
   `SourceSync` finds such a conversion under unsaved edits, the next save writes UTF-8.
5. **jschardet** -- statistical detection when confidence is above `DETECTION_MIN_CONFIDENCE` (`0.05`). jschardet 4 uses lower scores for valid single-byte encodings than earlier releases, so the threshold is intentionally low; UTF-8 and ASCII usually score much higher.
6. **UTF-8 probe** -- decode as UTF-8 and check for replacement characters (`U+FFFD`)
7. **Fallback** -- Windows-1251 on Windows. Elsewhere, use a supported legacy charset parsed from
   `LC_ALL`, `LC_CTYPE`, or `LANG`; if none is supported, use UTF-8.

The result's `exact` is false when the text holds `U+FFFD` and encoding it again does not give the same bytes; a
real `U+FFFD` in a file is exact.

The detector recognizes Windows-1252 and BOM-less UTF-16 when jschardet identifies them. The detected encoding is stored on the pipe (`pipe.encoding`) and persisted in `IPipeDescriptor` so that write-back uses the same encoding. `encodeString()` handles the reverse, including BOM insertion for UTF-8-BOM and UTF-16 variants, and `canEncode()` tells whether an encoding can hold a text unchanged. The threshold is defined in `text-encoding.ts` as `DETECTION_MIN_CONFIDENCE`.

## Following moved file sources

Local file watches are owned by the main process's path watch service (`src/main/os/path-watch-service.ts`);
renderer providers subscribe through the shared path-watch client. The service reports a `moved` change only after validating
that the old path is missing and the destination exists. Moves initiated by Persephone register
an intent before the filesystem operation. External file renames can be followed when the same OS
watcher reports the destination and its file identity (`dev` and `ino`) matches the subscribed
file. The board bridge translates this internal event to its existing deleted/created contract.

A lost watch is recovered by main, for every renderer consumer. A subscription whose watcher ends (folder
deleted, or a drive or share away) keeps its record and waits; `PathWatchRecovery`
(`/src/main/os/path-watch-recovery.ts`) checks it again, serially per volume, with growing delays and no timer
when nothing waits. A deleted target gives a `deleted` change, a target that cannot be reached gives nothing,
and a target that is there again gives `rescan`. `probePath` (`/src/main/os/path-watch-paths.ts`) is the one rule
for deleted versus unreachable. A subscription made while its volume is away is accepted and waits. Board `watch`
is the exception: it sets `endOnLoss` and still ends with `removed` or `error`. `ended` for renderer subscriptions
means only "no more" (`error` when the subscription could not start, `revoked`). The path-watch diagnostics summary
shows how many subscriptions wait (`waitingCount`).

`FileProvider.watch()` forwards a confirmed move as `("moved", { newPath })`. Pipe owners use
`watchPipeSource()` (`src/renderer/content/source-watch.ts`) to handle it separately from ordinary change/recovery notifications. They
rebind with `IContentPipe.cloneForMovedSource(newPath)`, which creates a provider for the new path
and updates path-aware transformers such as `ArchiveTransformer` while preserving other
transformers and encoding. Text editors change their source through `TextFileIOModel.setSource()`,
which disposes the old pipe and watches the new source. Text and image editors rebase `sourceLink` with `rebaseSourceLink()` and do not
reread the open content.

## Missing providers and recovery

`createProviderFromDescriptor()` preserves a valid descriptor even when its provider type is not
currently registered. It returns a restorable `MissingProvider` whose `toDescriptor()` returns the
original descriptor unchanged; an operation rejects with a typed error naming the provider and,
when available, its declaring board. A malformed descriptor (not an object or without a string
`type`) still throws immediately.

The placeholder waits for provider declarations to finish their initial load, then resolves a
trusted or bundled board's registered factory on demand and caches the resulting delegate. This
lets a pipe restored while its board was untrusted recover on a later operation after registration
is refreshed, without replacing the pipe or its descriptor. The delegate's optional capabilities
are forwarded dynamically: `stat()` falls back to reading and measuring when needed, and ranged
stream support appears only after the delegate exposes it. Registry availability notifications
remain available to watchers so persisted pages can retry after declarations change. `ProxyProvider`
owns lazy service acquisition; the registry does not acquire a service lease or impose an additional
deadline on provider reads.

## Pipe Serialization

Pipes serialize to `IPipeDescriptor` for session persistence (stored in `IEditorState.pipe`):

```typescript
interface IPipeDescriptor {
    provider: IProviderDescriptor;       // { type, config }
    transformers: ITransformerDescriptor[]; // [{ type, config }, ...]
    encoding?: string;                   // detected encoding
}
```

Key rules:
- Only transformers with `persistent === true` are included. `DecryptTransformer` (password) is excluded.
- `createPipeFromDescriptor()` in `ContentPipe.ts` reconstructs a pipe from its descriptor using registered factories.
- Provider and transformer types are registered at module load time in `registry.ts` (e.g., `registerProvider("file", ...)`, `registerTransformer("archive", ...)`). Script-owned provider registrations can replace earlier script-owned entries; platform-owned entries remain first-wins and report a duplicate.
