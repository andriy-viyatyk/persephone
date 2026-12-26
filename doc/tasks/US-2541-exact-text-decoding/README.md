# US-2541: Text that was not decoded exactly asks before a save

**Epic:** [EPIC-270](../../epics/EPIC-270.md) · **Findings:** CORE2-B3, CORE2-4
([review](../../reviews/code-review-2026-12-24/04-renderer-core.md)) · **Status:** Done
· **Implement after** [US-2540](../US-2540-one-document-source/README.md) (both edit `SourceSync.ts`)

## Goal

A file above 20 MB that is not UTF-8 is read in its own encoding, and no save replaces bytes that could not be read
as text without asking.

## Background

- `core/utils/text-encoding.ts` `decodeBuffer` returns `buffer.toString("utf-8")` above `LARGE_FILE_THRESHOLD`,
  before the `encoding` argument, with no check. Every non-UTF-8 byte becomes `U+FFFD`; a save writes `EF BF BD`.
- `canEncode` returns `true` for UTF encodings, so the existing "Characters Cannot Be Saved" question never runs.
- Documents decode in two places: `ContentPipe.readText` (load, through `TextFileIOModel.readSource`) and
  `SourceSync.readSource` (reload, watcher, compare).
- The save question: `SaveProblem` in `SourceSync.ts`, `askSaveProblem` (`save-questions.ts`), `saveRefused`
  (`save-errors.ts`), the toast in `SourceSync.save` for `notify`.

## Design

Owners: **"was this decoded exactly"** = `decodeBuffer`; **"may this save replace the source"** = `SourceSync`.
Reused: `encodeString`, `defaultTextEncoding`, `jschardet` with `DETECTION_MIN_CONFIDENCE`, `fileIdentity`, the
save-question loop, `DialogButton.overwrite`.

### 1. `DecodedText.exact` (`text-encoding.ts`)

`DecodedText` gets `exact: boolean`. Rename the present body to a private `decodeText` (returns
`{ content, encoding }`) and wrap it, so the rule exists once:

```ts
export function decodeBuffer(buffer: Buffer, encoding?: string, diagnostic?: CodecDiagnostic): DecodedText {
    const decoded = decodeText(buffer, encoding, diagnostic);
    // A real U+FFFD in the file encodes back to the same bytes.
    const exact = !decoded.content.includes("\ufffd") || encodeString(decoded.content, decoded.encoding).equals(buffer);
    return { ...decoded, exact };
}
```

The rule covers replacement characters only (as the epic says). A codec that maps two byte sequences to one character,
or drops a last odd byte of UTF-16, is not flagged.

### 2. Large files

In `decodeText`, `if (buffer.length > LARGE_FILE_THRESHOLD) return decodeLarge(buffer, encoding, diagnostic);`
(BOM checks stay above it). `decodeLarge`:

1. `isAsciiCipherText` → `utf-8` (as for small files).
2. A given `encoding` other than `utf-8`/`utf8` → `iconv.decode`; on a throw, go on. A remembered `utf-8` takes
   step 3: on valid data the result is the same, and on invalid data it could never be exact. (Sessions of older
   versions remember `utf-8` for every large file.)
3. Strict UTF-8: `new TextDecoder("utf-8", { fatal: true }).decode(buffer)` → `utf-8`.
4. `const sample = nonAsciiSample(buffer)`. When the sample read as UTF-8 has more valid non-ASCII characters than
   `U+FFFD`, the file is damaged UTF-8 → `utf-8` (inexact, asks). Without this, one bad byte in a large UTF-8 file
   would show the whole file in a legacy codec.
5. `jschardet.detect(sample)` above the threshold (`ascii` → `utf-8`), else `defaultTextEncoding()`.

`nonAsciiSample` collects only the lines that hold a byte ≥ `0x80`: from each such byte, at most 256 bytes back and
forward to the line ends; then continue after that segment; stop at 1 MB. `LARGE_FILE_THRESHOLD` keeps limiting the
cost of detection only. Small files are decoded exactly as today.

**Why not "first and last megabyte".** Measured with the repository's `jschardet` 4.1 and `iconv-lite` on generated
24 MB English log text (scripts run outside the repository):

| Sample | windows-1251 (Cyrillic lines) | windows-1252 (German lines) |
|---|---|---|
| first + last MB, 1 line in 20 | `Windows-1252@0.085` (wrong) | `Windows-1252@0.091` |
| first + last MB, one line in the middle | `ascii@1.0` (would end in lossy UTF-8) | `ascii@1.0` |
| non-ASCII lines, 1 line in 20 | `Windows-1251@0.437` | `Windows-1252@0.188` |
| non-ASCII lines, one line in the middle | `Windows-1251@0.439` | `Windows-1252@0.189` |
| non-ASCII lines, no newlines in the file | `Windows-1251@0.147` | `Windows-1252@0.087` |

A sample of the failed bytes is never ASCII-only, so the fallback to lossy UTF-8 cannot happen. A damaged UTF-8 file
gave 25499 valid against 2 replacement characters in step 4; real 1251/1252 text gave 0 valid. (A *small*, mostly
English 1251 file is still detected as 1252 by the unchanged small-file path: shown wrong, but its bytes round-trip.)

**Cost for a 25 MB file** (same machine, measured): strict UTF-8 check 50 ms when valid, under 1 ms when it fails at
once; sample 40 ms; detection 10–55 ms; decode 55–80 ms. Only when the text holds `U+FFFD`: re-encoding about 40 ms.
Memory: the file buffer (25 MB) and the string (up to 50 MB) as today, plus a 1 MB sample, plus, only for an inexact
text, a temporary re-encoded buffer of up to three times the file size.

### 3. Carry the flag

- `ContentPipe.readDecoded(options): Promise<DecodedText>`: the body of today's `readText`; `readText` returns
  `(await this.readDecoded(options)).content`. Declare it on `IContentPipe` (`api/types/io.pipe.d.ts`; type the result
  inline as `{ content: string; encoding: string; exact: boolean }`).
- `SourceSync.load`: the `read` callback returns `Pick<DecodedText, "content" | "exact"> | undefined`;
  `TextFileIOModel.readSource` uses `pipe.readDecoded` and passes the pair (`content || ""` as today).
- `SourceText` gets `exact`; `SourceSync.readSource` copies `decoded.exact`.
- `SourceSync` gets `private inexact = false` and a getter. It is set **wherever the baseline or the source encoding
  is taken from a read**: `accept(document, stamp, encoding, exact)` (load: `read.exact`; `apply`: `read.exact`;
  `write`: `true`, the file now holds what was written), the `keepContent` branch of `load`, and the "same text"
  branch of `compare` (`disk.exact`).
- Persist it: `TextFileModel.getDescriptor` adds `metadata.sourceInexact = true` when set; `applyRestoreData` passes it
  to `restoreSource(stamp, encoding, inexact)`. So **after a restart with a draft the flag is known** without reading
  the source.

### 4. The question

A new kind, not a variant of `"encoding"`: the answer and the text differ, and "Save as UTF-8" restores nothing.

```ts
| { kind: "inexact"; encoding: string };          // SaveProblem
interface SaveConsent { …; inexact?: boolean; }
```

In `attempt`, after the source comparison and before the `canEncode` check:

```ts
const current = this.model.pipe;
const replacesSource = !!current && fileIdentity(pipe.logicalPath) === fileIdentity(current.logicalPath);
if (this.inexact && replacesSource && !consent.inexact) {
    return { problem: { kind: "inexact", encoding: this.sourceEncoding ?? pipe.encoding ?? "utf-8" } };
}
```

- The identity test covers a Save As that names the source file in another spelling.
- It asks also when the user removed every `�`, or after Encrypt (the cipher text hides them): the bytes change.
- `askSaveProblem`: title `editors.inexactTitle`, message `editors.inexactMessage`, buttons
  `[DialogButton.overwrite, DialogButton.cancel]`, default Cancel; returns `"overwrite"` or `"cancel"`.
- `askUntilSettled`: `choice === "overwrite" && problem.kind === "inexact"` → `consent.inexact = true`; the existing
  overwrite branch and `covers()` exclude `"inexact"` as well as `"encoding"` (they read `problem.disk`).
- `save` with `notify`: toast `editors.notSavedInexact`.
- `saveRefused`: new code `"decoding-inexact"`, message:
  `Not saved: "<title>" holds bytes that are not valid <encoding> text; the page shows them as U+FFFD and saving would replace them. Nothing was written. Ask the user to press Ctrl+S in Persephone and choose.`

New English messages, `src/shared/i18n/en/editors.ts`:

| Key | Text |
|---|---|
| `editors.inexactTitle` | `File Was Not Read Exactly` |
| `editors.inexactMessage` | `"{title}" holds bytes that are not valid {encoding} text. The page shows them as "�", and saving replaces them for good. To keep the file, use Save As. Overwrite it?` |
| `editors.notSavedInexact` | `"{title}" was not saved: some of its bytes could not be read as text. Click to choose.` |

They go to every pack in `assets/languages/` at completion.

## Behaviour

| Case | Inexact document |
|---|---|
| Save (Ctrl+S, menu, close question, visible board) | Asks. Overwrite writes and clears the flag; Cancel writes nothing, the page stays modified |
| Save As to another file | No question (the source is untouched); the copy has `�`; the flag clears |
| Save As that picks the source file | Asks |
| Background save (`notify`) | Toast; nothing written |
| Script or agent `save()` (`throw`) | `SaveRefusedError` `decoding-inexact`; nothing written |
| Reload, external change, "Reload" answer | The flag follows the new read |
| Encrypt / lock / unlock | The flag stays; the next save asks |
| Restart with a draft | The persisted flag; asks on the first save |
| Source encoding cannot hold the text too | After Overwrite, the existing "Save as UTF-8" question follows |
| File with a real `U+FFFD` | `exact`; no question |

## Implementation plan

- [x] `core/utils/text-encoding.ts`: `exact`, `decodeText`, `decodeLarge`, `nonAsciiSample`; update the order comment.
- [x] `content/ContentPipe.ts`, `api/types/io.pipe.d.ts`: `readDecoded`.
- [x] `editors/content-host/SourceSync.ts`: flag, `load` signature, `SourceText.exact`, problem, consent, toast.
- [x] `TextFileIOModel.readSource`, `TextFileModel.getDescriptor` / `applyRestoreData`.
- [x] `save-questions.ts`, `save-errors.ts`, `shared/i18n/en/editors.ts`.
- [x] Tests (below); `npm run typecheck`, `npm run lint` (it regenerates and checks editor types); smoke test.
- [x] Documentation step: `doc/architecture/content-pipeline.md` (detection order for files above 20 MB, the inexact
      question beside the encoding question).

## Tests

Run on the changed code on 2026-12-24: 5 passed, 0 skipped.

New module `integration-test/tests/core/documents/exact-decoding.test.mjs`, with the dialog, key and Save As helpers
that US-2540 moves into `core/documents/helpers.mjs`. Bytes are written by the test under `ctx.fixture`. The inexact
small file is a UTF-8 BOM file with one `0xFF` byte (deterministic, no detector involved).

| Test | Steps and expectation | Today |
|---|---|---|
| A large windows-1251 file keeps its letters | 21 MB of English lines with one Cyrillic line in the middle (`iconv-lite`); open; change the first line through `page.content` in a script (do not return the text); Ctrl+S; no dialog; bytes equal `iconv.encode(expected, "windows-1251")` | every Cyrillic letter becomes `EF BF BD` |
| Saving bytes that are not text asks | open the BOM file; type; Ctrl+S; dialog title and buttons `["Overwrite","Cancel"]`; Cancel: bytes unchanged, modified; script `save()` rejects with "not valid"; Ctrl+S, Overwrite: written; a second edit saves with no dialog | saves at once |
| Save As needs no question and keeps the source | open the BOM file; edit; Save As (tab menu, answered dialog) to a copy; no dialog; source bytes unchanged | passes (guard against over-asking) |
| A real U+FFFD does not ask | UTF-8 file with `EF BF BD`; edit; Ctrl+S writes, no dialog | passes (guard) |
| The question survives a restart (`requires: ["launch"]`) | open the BOM file; type; `ctx.restartApp()`; Ctrl+S asks; Cancel; bytes unchanged | saves at once |

Baseline on the unfixed code (before the source change): the large-file, asking and restart tests failed as
expected; the two guards (Save As, real U+FFFD) passed. Results after the change: not run yet.

## Concerns (decided)

- **Drafts left by 5.0.25** of a large non-UTF-8 file carry no flag; if the file on disk is unchanged, the first save
  writes the draft without asking, as that version would have. Not worth a second detection path.
- **A large file without any usable detection** (binary data) opens in the platform default codec; the bytes
  round-trip for every byte that codec defines, and the rest are inexact.
- **Large BOM-less UTF-16** with non-ASCII text is not detected reliably from a line sample; today it is read as
  UTF-8, and now it is at least flagged when that loses bytes.
- **"Try strict UTF-8 before a remembered legacy codec"** (backlog item named in CORE2-4) is not part of this task.
- `app.fs` and data stores also receive `exact` and ignore it.

## Acceptance criteria

- A large 1251/1252 file is shown and saved in its encoding.
- No save that replaces the source of an inexact document writes without the answer "Overwrite".
- A file with a real `U+FFFD` behaves as before.
- The new tests pass.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/core/utils/text-encoding.ts` | `exact`, large-file decoding |
| `src/renderer/content/ContentPipe.ts`, `src/renderer/api/types/io.pipe.d.ts` | `readDecoded` |
| `src/renderer/editors/content-host/SourceSync.ts` | flag and question |
| `src/renderer/editors/content-host/TextFileIOModel.ts`, `TextFileModel.ts` | pass and persist the flag |
| `src/renderer/editors/content-host/save-questions.ts`, `save-errors.ts` | new problem kind |
| `src/shared/i18n/en/editors.ts` | three messages |
| `integration-test/tests/core/documents/exact-decoding.test.mjs` | tests |

**No change:** `dialog-buttons.ts` (reuses Overwrite), `TextFileEncryptionModel.ts`, `editor-draft-store.ts`,
`api/fs.ts`.
