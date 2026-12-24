# US-2569: Drafts of text that never pauses; strict UTF-8 before a remembered codec

**Epic:** [EPIC-275](../../epics/EPIC-275.md) · **Findings:** CORE2-B7, rest of CORE2-4
([review](../../reviews/code-review-2026-12-24/04-renderer-core.md)) · **Status:** Done
· **Implement last in the epic** (after US-2565 and US-2567).

No conflict with the epic's design. One refinement: "used only when the bytes are not valid UTF-8" is read as
"gives way only to valid UTF-8 **with non-ASCII characters**". A pure ASCII file keeps the remembered codec.

## Goal

A draft and the window state are written within about 10 seconds also when the text never pauses. An open
windows-1251 (or other legacy) file that another program rewrites as UTF-8 is read and saved as UTF-8.

## Background (verified in the code)

### Drafts and window state (CORE2-B7, still present)

- `api/editor-draft-store.ts`: `schedule()` calls `arm(delayMs ?? 1000)`, which cancels the timer and starts it
  again. No maximum wait.
- `shared/utils.ts` `debounce`: the same. `api/pages/PagesPersistenceModel.ts`
  `saveStateDebounced = debounce(this.saveState, 500, () => this.restored)`.
- `saveStateDebounced` runs for every host state change (`editor.descriptorChanged`, `PagesModel.attachPage`), so a
  stream with gaps under 500 ms writes neither the session nor, through `saveState`'s `flushOnce()`, a draft.
- Log view appends go to the host content at once (`LogViewEditor.addEntry` → `appendToContent`), so they reach
  `schedule()`.

### Remembered encoding (rest of CORE2-4, still present)

- `core/utils/text-encoding.ts` `decodeBuffer(buffer, encoding)` obeys `encoding` (after BOM and cipher checks).
- Two callers pass a *remembered* encoding: `ContentPipe.readDecoded` (`this._encoding`, from the descriptor or an
  earlier read) and `SourceSync.readSource` (`this.sourceEncoding ?? pipe.encoding`).
- Callers that pass an *asked* encoding: `app.fs.read` / `readFile` (`api/fs.ts`), and `pipe.clone({ encoding })`.
  There is no "reopen with encoding" command in the app.
- `decodeLegacyDraft` already tries strict UTF-8 first.
- `SourceSync.compare`, "same text" branch: it takes `disk.fileEncoding` into `sourceEncoding` but leaves
  `pipe.encoding`. With the new decode, a converted file under unsaved edits would compare equal and the save would
  write the old codec back. The plan handles this (step 5).

## Design

Owners:
- **"at most this long"** = `limitedDelay` in `shared/utils.ts`, used by `debounce` and `EditorDraftStore`.
- **"a remembered codec gives way to UTF-8"** = `rememberedEncoding` in `core/utils/text-encoding.ts`.
- **"was this pipe's encoding asked for"** = `ContentPipe`.
- **"the file was converted"** = `SourceSync`.

Decisions:

- The first-dirty time starts at the first change that no write has taken. It is reset when the timer fires, when a
  write **starts**, and by `clear()`. So changes during a write start a new window, and a failed write leaves no old
  time behind (no retry on every change). After a failure under a stream there is one attempt per 10 s at most; the
  5 s retry stays for a document that is quiet.
- The store keeps its own timer (it has a queue, a retry and `clear`). It does not use `debounce`.
- `debounce` gets an optional 4th argument `maxWait`. The other callers do not change. The `canRun` gate works as
  before: the gated run is retried after `delay`.
- A remembered `utf-*` encoding is never re-judged. BOM files are decided by the BOM before any of this. A BOM-less
  UTF-16 file keeps its remembered `utf-16le`.
- The rule also works above 20 MB, because `rememberedEncoding` then returns `"utf-8"` and `decodeLarge` takes its
  strict branch. It uses the native `isAscii` / `isUtf8` of `buffer`, so it allocates no string.
- `exact` needs no change: valid UTF-8 is exact.
- The pipe remembers that a caller asked (`clone({ encoding })`). A descriptor's encoding counts as remembered.

## Implementation plan

### 1. `src/shared/utils.ts`

```ts
/** `delay`, shortened so that the action runs at most `maxWait` ms after `since`. */
export function limitedDelay(delay: number, since: number, maxWait: number): number {
    return Math.max(0, Math.min(delay, since + maxWait - Date.now()));
}
```

`debounce(func, delay, canRun?, maxWait?)`:

```ts
let waitingSince: number | null = null;
// in run(), in the branch that calls func, before the call:
waitingSince = null;
// instead of the last `timeoutId = setTimeout(run, delay)`:
waitingSince ??= Date.now();
timeoutId = setTimeout(run, maxWait === undefined ? delay : limitedDelay(delay, waitingSince, maxWait));
// cancel(): set waitingSince = null first, also when no timer runs
```

### 2. `src/renderer/api/editor-draft-store.ts`

In the constants block:

```ts
/** The longest a change waits for a pause: text that never pauses is written this often. */
const DRAFT_MAX_WAIT_MS = 10_000;
```

New field `private dirtySince: number | undefined;`.

```ts
// before
this.revision++;
this.arm(this.options.delayMs ?? DRAFT_WRITE_DELAY_MS);

// after
this.revision++;
this.dirtySince ??= Date.now();
this.arm(limitedDelay(this.options.delayMs ?? DRAFT_WRITE_DELAY_MS, this.dirtySince, DRAFT_MAX_WAIT_MS));
```

Set `this.dirtySince = undefined`:
- first line of the timer callback in `arm()` (next to `this.timer = undefined`), so a long running write does not
  make every later change arm a 0 ms timer;
- in `writeDirty()`, right after the early return;
- in `clear()`, next to `cancelTimer()`.

`ImageAnnotationStore` uses this class (250 ms) and gets the limit with no change.

### 3. `src/renderer/api/pages/PagesPersistenceModel.ts`

```ts
const SESSION_SAVE_DELAY_MS = 500;
/** The longest a change waits for a pause before the window state is written. */
const SESSION_SAVE_MAX_WAIT_MS = 10_000;

saveStateDebounced = debounce(this.saveState, SESSION_SAVE_DELAY_MS, () => this.restored, SESSION_SAVE_MAX_WAIT_MS);
```

Put the constants next to `SESSION_READ_RETRIES`.

### 4. `rememberedEncoding` and the pipe

`core/utils/text-encoding.ts`:

```ts
/**
 * The encoding to decode with when `remembered` comes from an earlier read (not from a caller who asked for
 * it): a legacy codec gives way to UTF-8 text with non-ASCII characters, because the file was converted.
 */
export function rememberedEncoding(buffer: Buffer, remembered: string | undefined): string | undefined {
    if (!remembered || /^utf-?(8|16|32)/i.test(remembered)) return remembered;
    const { isAscii, isUtf8 } = require("buffer") as typeof import("buffer");
    return !isAscii(buffer) && isUtf8(buffer) ? "utf-8" : remembered;
}
```

Check once in the running app that `require("buffer")` gives Node's module (it has `isUtf8`), not a polyfill.

`content/ContentPipe.ts`:

```ts
/** A caller chose `_encoding` with `clone({ encoding })`: obey it. */
private encodingAsked = false;

// readDecoded
const hint = this.encodingAsked ? this._encoding : rememberedEncoding(buffer, this._encoding);
const decoded = decodeBuffer(buffer, hint);
```

`clone()` sets `copy.encodingAsked = options?.encoding !== undefined || this.encodingAsked`; `cloneWithProvider()` and
`cloneForMovedSource()` copy the flag. The constructor signature does not change (US-2565 works on it).

`api/types/io.pipe.d.ts`, comments only: `readDecoded` - "a remembered legacy encoding gives way to bytes that are
UTF-8"; `clone` - "`encoding` replaces the clone's text encoding and is obeyed by its reads".

### 5. `editors/content-host/SourceSync.ts`

`readSource`:

```ts
// before
const decoded = decodeBuffer(bytes, this.sourceEncoding ?? pipe.encoding);
// after
const decoded = decodeBuffer(bytes, rememberedEncoding(bytes, this.sourceEncoding ?? pipe.encoding));
```

The normal reload needs nothing more: `apply` → `encryption.applySource` installs a `utf-8` pipe and sets
`state.encoding`.

The save path must follow a conversion also when the document is not replaced. New field
`private convertedToUtf8 = false;`.

- `compare()`: after a successful `readSource`:
  `this.convertedToUtf8 = disk.fileEncoding === "utf-8" && !/^utf/i.test(pipe.encoding ?? "utf-8");`
  (A legacy document after Encrypt has a `utf-8` pipe, so it is not affected.)
  Plan review: not when the source holds cipher text (`shell.encryption.isEncrypted(disk.raw)`); that is not a conversion.
- `attempt()`: `const pipe` becomes `let pipe` (`fresh` is computed from it as before). The conflict is returned
  after the "moved" check and the follow step, so Overwrite on a converted file also writes UTF-8:

```ts
// before
if (!target) {
    const source = await this.probe(pipe);
    if (source.exists) {
        const conflict = await this.compare(pipe, source, document);
        if (conflict && !this.covers(consent, conflict)) return { problem: conflict };
    }
    if (this.model.pipe !== pipe) { /* changeSeen, return { saved: false } */ }
}

// after
if (!target) {
    const source = await this.probe(pipe);
    this.convertedToUtf8 = false;
    const conflict = source.exists ? await this.compare(pipe, source, document) : undefined;
    if (this.model.pipe !== pipe) { /* changeSeen, return { saved: false } */ }
    if (this.convertedToUtf8) pipe = this.followConversion(pipe);
    if (conflict && !this.covers(consent, conflict)) return { problem: conflict };
}
```

```ts
/** Another program rewrote a legacy file as UTF-8: the document keeps it UTF-8. */
private followConversion(pipe: IContentPipe): IContentPipe {
    const next = pipe.clone({ encoding: "utf-8" }); // keeps decrypt and the other stages
    this.model.io.setSource({ pipe: next });
    this.model.state.update((s) => { s.encoding = "utf-8"; });
    return next;
}
```

  The `finally` block of `attempt` disposes only a `fresh` pipe, which this path never is.

### 6. Documents

- `doc/architecture/content-pipeline.md`: the draft paragraph (maximum wait) and "Encoding Detection" (a remembered
  legacy encoding gives way to UTF-8; an asked one is obeyed).
- `doc/tasks/backlog.md`: remove the row "A reload decodes with the remembered encoding".

## Other places that wait for a pause (named, not changed)

- `LogViewEditor.updateEntryAt`: 300 ms without a limit; only for edits inside dialog entries.
- `ScriptPanel.saveStateDebounced` (300 ms).
- Bundled boards: `rest-client/src/collection-document.js` has its own save timer; a content board may debounce
  `persephone.host.setContent` itself.

## Seams with other tasks

- US-2565 changes `ContentPipe` (`stat`, `_writeBinary`, `createPipeFromDescriptor`). This task touches only
  `readDecoded`, the three clone methods and one private field.
- US-2567 changes `SourceSync.load` and `FileProvider.stat`. This task touches `compare`, `attempt`, `readSource`.
- US-2566 changes `TextFileIOModel.ensurePipe`; not touched here.

## Cost and concerns

- A 20 MB log under a stream is written every 10 s, at most twice (draft timer and session save), about 4 MB/s at
  worst. Accepted. The write and `fsync` are asynchronous (`fs.promises`, temporary file and rename); only the
  conversion of the string to UTF-8 runs on the renderer thread (tens of ms).
- An unlocked encrypted document is encrypted for each draft. `crypto.subtle` is asynchronous, but
  `arrayBufferToBase64` (`api/shell/encryption.ts`) is a synchronous loop: seconds for 20 MB. It runs today at each
  pause; a large encrypted document that changes without a pause is not a real case. Not changed.
- A write that takes more than 10 s is followed by the next one at once. Accepted.
- A legacy text whose bytes happen to be valid UTF-8 (only isolated pairs such as `é»` in windows-1252) would be
  reloaded as UTF-8. Real text in a legacy codec is practically never valid UTF-8.
- Stored stamps and drafts of the released version: the new decode differs only for a file whose bytes are UTF-8
  and whose stored encoding is legacy, which the released version showed as garbage. A question there is correct.
  An unchanged stamp does not compare at all.
- Save As over the document's own path writes the document's encoding, converted file or not (as today: the native
  dialog confirmed the replacement).

## Tests

Run only these: `npm run test:ui -- --area core --test "<name part>"`.

### `integration-test/tests/core/documents/drafts.test.mjs`

`drafts: text that never pauses reaches its draft and the session`

1. `openBytes` a small text file; `hostId` (waits for the saved session); `content` is the file text.
2. Before the loop get the paths once: `draftPaths(ctx, hostId).current` and
   `ctx.app.fs.resolveDataPath("openFiles0.json")`.
3. For at most 14 s: `setContent(ctx, id, base + "tick\n".repeat(++n))`, sleep 150 ms, then read both files with
   `node:fs` (ignore a missing or half-written file). Stop as soon as the draft contains `tick` **and** the session
   page has `modified: true`. Keep the largest gap between two `setContent` calls.
4. Expect both found, and the largest gap under 450 ms (else the run proves nothing). Close the page.

Today: neither file changes while the loop runs, so the test fails after 14 s.

### `integration-test/tests/core/documents/exact-decoding.test.mjs`

Use a windows-1251 Cyrillic text long enough for detection (as `cyrillicSource` in `drafts.test.mjs`). Read the
shown encoding from the visible `[data-part="encoding-label"]` with `ctx.app.window.screen.evaluate`.

| Test | Steps | Today |
|------|-------|-------|
| `remembered encoding: a windows-1251 file rewritten as UTF-8 reloads and saves as UTF-8` | open; write another Cyrillic text as UTF-8 from the test host; wait for the content to equal it; label `utf-8`; `setContent`, `pressSave`, file bytes equal UTF-8 of the text | content is mojibake |
| `remembered encoding: a conversion under unsaved edits saves UTF-8 without a question` | open; `setContent(edit)`; write the **same** source text as UTF-8; `pressSave`; no dialog; file bytes equal UTF-8 of `edit`; label `utf-8` | dialog "File Changed on Disk" |
| `remembered encoding: a second read of a pipe follows the file, an asked encoding is obeyed` | script: `io.createPipe(new io.FileProvider(file))`, `readText()`, `app.fs.write(file, next, "utf-8")`, `readText()` again, then `pipe.clone({ encoding: "windows-1251" }).readText()` and `app.fs.read(file, "windows-1251")`; second read = `next`, both asked reads = `next`'s UTF-8 bytes decoded as windows-1251 | second read is mojibake |
| `remembered encoding: an ASCII rewrite keeps windows-1251` | open; write ASCII text; wait; `setContent` adds Cyrillic; save; file bytes are windows-1251 | passes (guard) |

## Files that need no change

- `api/fs.ts`, `api/editor-cache.ts`, `api/watched-data-file.ts`, `api/data-file-report.ts`: no remembered encoding.
- `editors/content-host/TextFileIOModel.ts`, `TextFileModel.ts`, `TextFileEncryptionModel.ts`: they already take the
  encoding from the read.
- `content/source-watch.ts`: deletes the descriptor encoding already.
- `editors/image/ImageAnnotationStore.ts`, `editors/log-view/LogViewEditor.ts`.
- The other callers of `debounce`.
- i18n files: no new message. No bridge change.

## Acceptance criteria

- [x] With changes every 200 ms, the draft and the session are on disk within about 10 s.
- [ ] A failing draft write under a stream is tried at most once per 10 s and reported once. (Read in the code only.)
- [x] The other callers of `debounce` behave as before.
- [x] A legacy file rewritten as UTF-8 reloads correctly, and the next save writes UTF-8, with and without edits.
- [x] A pure ASCII rewrite keeps the legacy codec.
- [x] `app.fs.read(path, encoding)` and `pipe.clone({ encoding })` obey the encoding.
- [x] `npm run typecheck`, `npm run lint` and the new tests pass.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/utils.ts` | `limitedDelay`; optional `maxWait` of `debounce` |
| `src/renderer/api/editor-draft-store.ts` | `DRAFT_MAX_WAIT_MS`, first-dirty time |
| `src/renderer/api/pages/PagesPersistenceModel.ts` | named delays, maximum wait |
| `src/renderer/core/utils/text-encoding.ts` | `rememberedEncoding` |
| `src/renderer/content/ContentPipe.ts` | asked or remembered encoding |
| `src/renderer/editors/content-host/SourceSync.ts` | use the rule; follow a conversion on save |
| `src/renderer/api/types/io.pipe.d.ts` | comments |
| `doc/architecture/content-pipeline.md`, `doc/tasks/backlog.md` | documentation |
| `integration-test/tests/core/documents/drafts.test.mjs`, `exact-decoding.test.mjs` | tests |

## Results

2026-12-24, dev target, `npm run test:ui -- --area core --test "<name part>"`.

| Test | Before the fix | After |
|------|----------------|-------|
| `drafts: text that never pauses reaches its draft and the session` | failed (no draft while the loop ran) | passed |
| `remembered encoding: a windows-1251 file rewritten as UTF-8 reloads and saves as UTF-8` | failed (mojibake) | passed |
| `remembered encoding: a conversion under unsaved edits saves UTF-8 without a question` | failed ("File Changed on Disk") | passed |
| `remembered encoding: a second read of a pipe follows the file, an asked encoding is obeyed` | failed (second read mojibake) | passed |
| `remembered encoding: an ASCII rewrite keeps windows-1251` (guard) | passed | passed |

0 skipped. `npm run -s typecheck` exit 0, `npm run -s lint` exit 0. The passing tests show that `require("buffer")`
in the renderer is Node's module (`isUtf8`).

Not checked live: the once-per-10-s limit of a failing draft write under a stream (by the code only), and no smoke
test beyond these UI tests.

### Deviations from the plan

- `clone` also takes `remembered: true` ("this encoding was read, not asked for"), and
  `TextFileEncryptionModel.applySource` passes it: without it the reloaded pipe would be marked as "asked" and a later
  read of it would keep a legacy codec. `applySource` still clones, so non-persistent stages and a script's own
  transformer types are kept.
- `assets/editor-types/io.pipe.d.ts` got the same comments as `api/types/io.pipe.d.ts`.
- The other two `clone({ encoding: "utf-8" })` calls mark the pipe as asked; a `utf-*` encoding is never re-judged,
  so it changes nothing.

After the `remembered` change (same day): the 5 tests above passed again, and so did the `core/documents` tests that
reload an encrypted document: `an unlocked encrypted document asks, and Compare keeps the disk text encrypted in its
draft` and `after Encrypt, a changed windows-1251 file reloads with its own encoding`. 0 skipped; typecheck and lint
exit 0. No test in `encryption.test.mjs` reloads an open document after an outside change, so none of it was run.

