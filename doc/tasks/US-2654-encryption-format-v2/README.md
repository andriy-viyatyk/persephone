# US-2654: Encryption format `ENC-v002`

Epic: [EPIC-288](../../epics/EPIC-288.md) (its Design section is binding). Finding: UI2-B5 in
[10-uikit-shell.md](../../reviews/code-review-2026-12-24/10-uikit-shell.md), decision D4.

## Goal

New encryptions use `ENC-v002` (random 16-byte salt, 600,000 PBKDF2 rounds, authenticated prefix). Every `ENC-v001` text stays
readable, and no file changes format without a save.

## Background

[`encryption.ts`](../../../src/renderer/api/shell/encryption.ts) is the only reader and writer of the format. It writes
`ENC-v001:` + Base64(IV 12, cipher text, tag 16), with a key from a fixed salt and 100,000 rounds. All other code calls
`encrypt`, `decrypt` and `isEncrypted`; none of them parses a version. It runs only in renderer windows (no worker and no
main-process module imports it), so importing `src/shared/i18n/t.ts` is safe.

`integration-test/fixtures/encryption/v001.json` was made with the old code (staged already). **Never regenerate or edit it.** It
holds `cases[]` (`name`, `password`, `text`, `cipher`; the last case has two layers, whose inner values are the top-level
`innerPassword` and `innerText`) and `large` (`password`, `line`, `repeat`, `iv`, `cipherLength` 2,720,049, `cipherSha256`). The large
cipher is `line.repeat(repeat)` in v001 with that IV; the hash is over the whole cipher string, prefix included (checked with
`node:crypto`).

## Implementation plan

- [x] 1. `src/renderer/api/shell/encryption.ts`, and `TextFileEncryptionModel.change` (below).
- [x] 2. Catalog keys in `src/shared/i18n/en/editors.ts` (below).
- [x] 3. Comment in `src/renderer/api/board-vars/types.ts:7`: `(ENC-v001: prefix)` -> `(an ENC-v…: prefix)`.
- [x] 4. `src/renderer/api/types/shell.d.ts`, `ai-vision/namespaces/shell.ts`, guides, architecture page (Documents).
- [x] 5. Tests and existing test literals (Tests).
- [x] 6. `npm run typecheck`, `npm run lint`, live smoke test (encrypt, save, unlock; open one v001 text).
- [x] 7. At completion: the three new keys in all 17 packs of `assets/languages/` (`be de es et fr hu it ja ko lt lv pl pt-BR ro
  sk uk zh-CN`), with `source` hashes; `npm run i18n:check`.

### 1. `encryption.ts`

Before (the parts that change):

```ts
const ENCRYPTION_VERSION_V1 = "ENC-v001:";

async function getKeyFromPassword(password: string): Promise<CryptoKey> {
    // importKey("raw", ..., "PBKDF2"), then deriveKey with
    //   salt: enc.encode("saltgggdd@#4d;lj)(hnl23674UU"), iterations: 100000, hash: "SHA-256"
}

async function encryptText(text, password) {
    // key = getKeyFromPassword; iv = 12 random bytes; AES-GCM, no additional data
    // return ENCRYPTION_VERSION_V1 + base64(iv | encrypted)
}

async function decryptTextV1(encryptedText, password) {
    // key; combined = atob(encryptedText.substring(9)); iv = first 12; decrypt; new TextDecoder().decode
}

async function decryptText(encryptedText, password) {
    switch (encryptionVersion(encryptedText)) {
        case 1: return await decryptTextV1(encryptedText, password);
        case undefined: throw new Error("Text is not encrypted");
        default: throw new Error("Unsupported encryption version");
    }
}
```

After (`algorithm`, `arrayBufferToBase64`, `EncryptionService` and `export const encryption` stay; `getKeyFromPassword`,
`decryptTextV1`, `ENCRYPTION_VERSION_V1` and the `try`/`console.error` around the writer go):

```ts
import type { MessageKey } from "../../../shared/i18n/en";
import { englishMessage } from "../../../shared/i18n/t";
import type { IEncryptionService } from "../types/shell";

const algorithm = { name: "AES-GCM", length: 256 };

const VERSION_PREFIX = /^ENC-v(\d+):/;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

interface EncryptionFormat {
    /** Not in the text: a changed file could name a count that blocks the app, or a low one. */
    iterations: number;
    /** Set for a format that has no salt in the text. */
    fixedSalt?: string;
    /** The prefix is the additional data of AES-GCM. */
    authenticatesPrefix: boolean;
}

export type DecryptionMessageKey = Extract<MessageKey,
    "editors.decryptWrongPassword" | "editors.decryptDamaged" | "editors.decryptNewerVersion">;

/** Why a text did not decrypt. The message is English (scripts, agents); the UI shows `t(messageKey)`. */
export class DecryptionError extends Error {
    constructor(readonly messageKey: DecryptionMessageKey) {
        super(englishMessage(messageKey));
        this.name = "DecryptionError";
    }
}

/** Never change a format: files on disk depend on it. */
const FORMAT_V1: EncryptionFormat =
    { iterations: 100_000, fixedSalt: "saltgggdd@#4d;lj)(hnl23674UU", authenticatesPrefix: false };
const FORMAT_V2: EncryptionFormat = { iterations: 600_000, authenticatesPrefix: true };

/** Version -> reader. */
const FORMATS: Record<number, EncryptionFormat | undefined> = { 1: FORMAT_V1, 2: FORMAT_V2 };

/** The only format that is written is `FORMAT_V2`. */
const WRITE_PREFIX = "ENC-v002:";

function encryptionVersion(content: string): number | undefined { /* unchanged */ }

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
    const keyMaterial = await crypto.subtle.importKey(
        "raw", new TextEncoder().encode(password), { name: "PBKDF2" }, false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        keyMaterial, algorithm, false, ["encrypt", "decrypt"]);
}

/** `prefix` is the text's own, so a changed version number never decrypts. */
function cipherParameters(format: EncryptionFormat, prefix: string, iv: Uint8Array<ArrayBuffer>): AesGcmParams {
    return format.authenticatesPrefix
        ? { name: algorithm.name, iv, additionalData: new TextEncoder().encode(prefix) }
        : { name: algorithm.name, iv };
}

async function encryptText(text: string, password: string): Promise<string> {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
    const key = await deriveKey(password, salt, FORMAT_V2.iterations);
    const encrypted = await crypto.subtle.encrypt(
        cipherParameters(FORMAT_V2, WRITE_PREFIX, iv), key, new TextEncoder().encode(text));

    const combined = new Uint8Array(SALT_LENGTH + IV_LENGTH + encrypted.byteLength);
    combined.set(salt, 0);
    combined.set(iv, SALT_LENGTH);
    combined.set(new Uint8Array(encrypted), SALT_LENGTH + IV_LENGTH);
    return WRITE_PREFIX + arrayBufferToBase64(combined.buffer);
}

/** `atob` as before: whitespace inside the Base64 is accepted. `undefined`: not Base64. */
function decodeBase64(data: string): Uint8Array<ArrayBuffer> | undefined {
    try {
        return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    } catch {
        return undefined;
    }
}

async function decryptText(encryptedText: string, password: string): Promise<string> {
    const match = encryptedText.match(VERSION_PREFIX);
    if (!match) throw new Error("Text is not encrypted");
    const format = FORMATS[parseInt(match[1], 10)];
    if (!format) throw new DecryptionError("editors.decryptNewerVersion");

    const saltLength = format.fixedSalt === undefined ? SALT_LENGTH : 0;
    const combined = decodeBase64(encryptedText.substring(match[0].length));
    if (!combined || combined.length < saltLength + IV_LENGTH + TAG_LENGTH) {
        throw new DecryptionError("editors.decryptDamaged");
    }
    const salt = format.fixedSalt === undefined
        ? combined.slice(0, saltLength)
        : new TextEncoder().encode(format.fixedSalt);
    const iv = combined.slice(saltLength, saltLength + IV_LENGTH);
    const key = await deriveKey(password, salt, format.iterations);
    try {
        const decrypted = await crypto.subtle.decrypt(
            cipherParameters(format, match[0], iv), key, combined.slice(saltLength + IV_LENGTH));
        return new TextDecoder().decode(decrypted);
    } catch (error) {
        // AES-GCM cannot tell a wrong password from changed bytes.
        if ((error as DOMException).name !== "OperationError") throw error;
        throw new DecryptionError("editors.decryptWrongPassword");
    }
}
```

- `isEncrypted` is unchanged: true for every version above 0, so a newer format stays locked.
- v001 is as before: same salt, rounds, no additional data, `atob`, `TextDecoder` defaults (a leading BOM is dropped). The only
  difference is the error for a text that could not open before anyway.
- No key cache.

### 2. Errors and catalog

`decrypt` rejects with a `DecryptionError`. As `doc/standards/localization.md` asks (English for scripts and agents, `t()` in the
UI, one catalog key), its `message` is English and only the UI translates. `MessageKey` comes from `src/shared/i18n/en`; none of
the three messages has a placeholder, so `t(error.messageKey)` type-checks.

`content-host/TextFileEncryptionModel.ts`, the `catch` of `change` (import `DecryptionError` from
`../../api/shell/encryption`):

```ts
// before
this.warn(errMessage(error, "Unknown encryption error"));
// after
this.warn(error instanceof DecryptionError ? t(error.messageKey) : errMessage(error, "Unknown encryption error"));
```

Add to `editors.ts`, next to `fileAlreadyEncrypted`:

```ts
decryptWrongPassword: { message: "Wrong password, or the encrypted text was changed or cut off.", note: "An unlock failed. The app cannot tell these causes apart." },
decryptDamaged: { message: "The encrypted text is damaged or incomplete. No password can open it.", note: "The encrypted text is not valid Base64 or is too short." },
decryptNewerVersion: { message: "This text was encrypted by a newer Persephone. Update Persephone to open it.", note: "The encrypted text has a format that this version does not know." },
```

Who catches them:

| Caller | Effect |
|---|---|
| `TextFileEncryptionModel.change` (unlock; also bookmarks, board variables and the env-vars page, which unlock through it) | **changes**: warning toast with `t(error.messageKey)`; the page stays locked |
| `SourceSync.readSource` | swallowed; the text stays locked |
| `DecryptTransformer.read` | propagates to the reader of the pipe |
| Scripts: `app.shell.encryption`, `io.DecryptTransformer` | the call rejects with the English message |

A search for `decrypt(`, `readText(` and `readDecoded(` finds one other UI route: `TextFileIOModel.readSource` reads through the
pipe, and `toLoadError` (`content/source-errors.ts`) would show the English `message` on the failed-load page. The pipe holds a
`DecryptTransformer` only after an unlock in this session (it is not persisted), so this needs the file to stop decrypting before a
reload of that same pipe. No change.

A text cut off so that it is still valid Base64 of at least the minimum length (v001 28 bytes, v002 44) cannot be told from a
wrong password; hence "or cut off" in the first message.

### Callers and containers

| File / symbol | Verdict |
|---|---|
| `content/transformers/DecryptTransformer.ts` (also archive entries) | no change, because it calls `encrypt`/`decrypt`; an entry becomes v002 at its save |
| `api/editor-draft-store.ts` `write` | no change, because it calls `encrypt`; new drafts are v002; `read` returns text as stored |
| `content-host/TextFileEncryptionModel.ts` `change` | **changes** (error message, above) |
| same, lock (`encryptWithCurrentPassword`) | no change, because it calls `encrypt`; the text in memory becomes v002, the file is not written |
| same, unlock (`decrypt`) | no change, because `decrypt` reads both versions |
| same, `encrypt` (Change Password) | no change, because only the password in memory changes until a save |
| same, `makeUnencrypted` | no change, because no cipher call |
| `SourceSync.compare` | no change, because an unlocked document compares decrypted text; see below |
| `SourceSync.handleSourceChanged`, `readSource`, `covers` | no change, because `covers` compares the disk `raw` with itself and `readSource` uses `decrypt` |
| `content-host/document-state.ts` `documentKind` | no change, because `isEncrypted` is unchanged |
| `content-host/save-questions.ts` | no change, because it only asks `isEncrypted` |
| `content-host/TextFileIOModel.ts` | no change, because no cipher call; `createSaveAsPipe` uses `DecryptTransformer` |
| `api/board-vars/BoardEnvStore.ts` | no change, because it unlocks through the model; `change` saves through the pipe |
| `api/board-vars/types.ts` | **changes** (comment) |
| `editors/browser/BrowserBookmarks.ts` | no change, because the same as board variables |
| `core/utils/text-encoding.ts` `isAsciiCipherText` | no change, because `^ENC-v\d+:` covers v002, so charset detection never sees it |
| `editors/grid`, `env-vars`, compare, tab lock icon | no change, because they read document state or `isEncrypted` |
| `src/main`, `src/ipc`, `launcher/`, `mneme/`, `assets/boards` | no change, because a search for `ENC-v`, `encryption.encrypt` and `.decrypt` finds nothing there |

**Unchanged-content checks.** The IV is random today, so two encryptions of one text already differ. No check compares a new cipher
text with the file's: an unlocked document compares plain text (`disk.content`); after Lock, `rebase` moves the baseline to the text
in memory, as today. So a v001 file that gives v002 text in memory causes nothing new.

**Writes without a user's Save.** A v001 file of the user is never rewritten by opening, unlocking, locking or restarting. Two files
are saved by the app itself, after a change the user (or a board or script) makes: the board variables file
(`BoardEnvStore.change`) and a bookmarks file (`BrowserBookmarks.saveDebounced`, when the collection's data changes). Both are then
v002. Drafts in the cache folder are written as v002; they are not user files.

**Save without an edit.** Ctrl+S (`editors/base/TextPageKeymap.ts`), the Save menu item and `saveFile` of a script all reach
`TextFileIOModel.saveFile` -> `SourceSync.save` -> `attempt`. None of them tests `modified`, so saving an unlocked, unmodified v001
file writes it as v002. The guide's advice relies on this.

### Drafts and quit

- Order: each `EditorDraftStore` has its own `SerialQueue`; `write` encrypts inside the queued task, so writes of one draft cannot
  overtake each other.
- Close and quit: `saveWindowStateForShutdown` (`api/internal/save-window-state.ts`) runs `page.saveState()` for all pages together
  (`TextFileIOModel.saveState` -> `drafts.flush()`), limited by `SAVE_LIMIT_MS` = 30 s. Main (`windows/window-close.ts`) allows
  40 s per saving step. WebCrypto works through the key derivations one after another: 20 unlocked modified pages add about 1.1 s;
  the limit would need about 500. No change.
- `flush()` repeats while the text keeps changing. A script that changes an unlocked encrypted page more often than every ~60 ms
  (before: ~10 ms) keeps it running until the 30 s limit. Accepted: same behaviour as today, at a longer interval. The same holds
  for the retry loop of `TextFileEncryptionModel.change` (Lock waits for a pause).

### What 5.0.25 and earlier do with an `ENC-v002` file

Read from `git show v5.0.25:<path>`. The `encryptionVersion` check exists in every version since encryption was added
(`7d58b0278`, v1.0.x; also checked in v4.0.22, v5.0.0, .12, .20, .24).

| Action | Result |
|---|---|
| Open | locked and read-only (`isEncrypted` is true; Monaco `readOnly`); nothing is written |
| Unlock | toast **"Unsupported encryption version"** (`decryptText` -> `alertEncryptionError`); page and file unchanged |
| Encrypt | menu item disabled; through a script: "File is already encrypted"; nothing written |
| Ctrl+S while locked | writes the text back; identical bytes, except the case below |
| Board variables | same toast; a board gets "Board environment variables file is locked."; `set`/`delete` are not reached |
| Bookmarks | silent preload returns false; on use, password dialog, same toast, bookmarks not loaded; nothing written |

Two ways an old version can damage a file, both of them already true for v001 files:

1. 5.0.25 has no `isAsciiCipherText`. Charset detection reads some short cipher texts as UTF-7 (measured: 20 of 5,000 random
   v002 bodies of 74 bytes, 25 of 5,000 short v001 bodies, 0 of 5,000 at 600 bytes), and Ctrl+S on the locked page then writes
   different bytes: the file can no longer be decrypted.
2. A file that is open and unlocked in the old version while a newer one saves it as v002: the old version fails to re-read it,
   keeps its old text, and its next save writes v001 over the newer file.

The new format adds no code path to either. The guide names both.

## Tests

New module `core/documents/encryption`: `integration-test/tests/core/documents/encryption/format.test.mjs`. A folder beside
`encryption.test.mjs` is accepted (`lib/discovery.mjs` walks the tree and takes the folder path as the module id;
`--area core/documents` includes it). Imports: `../../../../lib/context.mjs`, `../helpers.mjs`. `scripts/test-helpers-check.mjs`
(part of `npm run lint`) refuses a helper copied from another test file: use `openBytes`, JSZip and the helpers below, or move
what is needed into `core/documents/helpers.mjs`.

Add to `core/documents/helpers.mjs`:

```js
export const CURRENT_PREFIX = "ENC-v002:";          // what the app writes now
export const isLocked = (text) => /^ENC-v\d+:/.test(text);
export function encryptV001(text, password, iv = randomBytes(12))  // pbkdf2Sync(password, "saltgggdd@#4d;lj)(hnl23674UU", 100000, 32, "sha256"), aes-256-gcm; "ENC-v001:" + base64(iv|data|tag)
export function decryptV002(cipher, password)                      // salt 16 | iv 12 | data | tag 16; 600000 rounds; setAAD(Buffer.from(CURRENT_PREFIX))
```

Read the fixture from the test host with `readFile(new URL("../../../../fixtures/encryption/v001.json", import.meta.url))`; write
files under `ctx.fixture("us-2654/...")`; close pages and remove the folder after each test. Old code: (guard) passes there, (bug)
fails there.

| Test name | Steps |
|---|---|
| `every old v001 text decrypts, also the inner layer and the large one` (guard) | Each case through `app.shell.encryption.decrypt` (in a `ctx.script` that returns `JSON.stringify(result)`, so empty text and line breaks stay exact); the two-layer result again with `innerPassword` -> `innerText`. Large: rebuild with `encryptV001` and the fixture IV, assert length and SHA-256, write it to a file; a script reads it with `app.fs.read`, decrypts, and returns length and `require("crypto")` SHA-256 of the text |
| `two encryptions differ in salt and IV, and an independent reader opens v002` (bug) | Same text and password twice: both start `ENC-v002:`; decoded bytes 0-16 differ, 16-28 differ; `decryptV002` returns the text; the same reader without `setAAD` throws |
| `a v001 file stays byte for byte until a save, and a save writes v002` (bug at the save; `requires: ["launch"]`) | Write the "plain ASCII" cipher. Open, unlock, Lock (content starts `ENC-v002:`), unlock: not modified, bytes unchanged. `restartApp`: content is the file's text, not modified. Unlock, edit, `pressSave`: file starts `ENC-v002:`, `decryptV002` gives the edit, `dialogs.count` 0, not modified. Keep the bytes; reopen, unlock: the edit is shown and the bytes are the same (no second write) |
| `saving an unlocked v001 file without an edit writes v002` (bug) | Write a fixture cipher. Open, unlock: not modified. `pressSave`: file starts `ENC-v002:`, `decryptV002` gives the fixture text, `dialogs.count` 0, not modified |
| `a v001 draft of an unlocked page is restored after an update and unlocks` (guard; `launch`) | As `drafts.test.mjs` "drafts in the old {id}.txt form": open a plain file, edit, `waitForSavedModified`, `waitForDraft`, `removeDrafts`, write `encryptV001(draftText, password)` to `(await draftPaths(ctx, hostId)).legacy` (5.0.25 wrote encrypted drafts there), `restartApp`; content is that cipher; unlock: `draftText`, modified |
| `decrypt says which fault it is: password or change, damage, newer format` (bug) | Table of (text, password, message) with `ctx.expect.rejects`, built from a long v001 fixture (JSON case) and an app v002 text. Password message: wrong password; v001 body with v002 prefix; v002 body with v001 prefix; one byte flipped in salt, IV, cipher text, tag (decode, flip, encode); v001 and v002 cut to 60 bytes. Damaged: `ENC-v002:!!!!`, `ENC-v001:!!!!`, v002 cut to 40 bytes, v001 cut to 20. Newer: `ENC-v003:` + body |
| `a refused unlock shows the reason and leaves page and file unchanged` (bug) | Three files: wrong password, `ENC-v002:!!!!`, `ENC-v003:`. Submit the dialog, `waitForAlert` with the message; page locked, not modified, content and file bytes as before |
| `two layers of v001 and v002, either way round, are rescued by the guide's steps` (bug) | v002 (new password) inside `encryptV001(..., old)`, then `encryptV001(PLAIN, new)` inside an app v002 (old): unlock old, `makeUnencrypted`, unlock new, save; file starts `ENC-v002:`, `decryptV002` gives the plain text |
| `an encrypted archive entry in v001 is v002 after its save` (bug) | JSZip with `notes.txt` = v001 cipher (`openBytes` with entry); unlock, edit, save; `fs.read` of `zip!notes.txt` starts `ENC-v002:` and decrypts |
| `v001 board variables open and are v002 after a change` (bug) | Write `encryptV001(json, pw)`; remember and set `board-vars.file`; `ctx.call("boardVars.set", [namespace, "ADDED", "made-up"], { dialog: true })`; answer the Decrypt password dialog; wait until the file starts `ENC-v002:`; `decryptV002` holds the old and the new value. Restore the setting |
| `edits made while a save and a draft write run are all kept` (guard) | Open a v001 file, unlock. `setContent` several texts in a row without waiting for a draft, call `editor.saveFile` between two of them (do not wait for its result before the next `setContent`), end with a last text. `waitForDraft` until `decryptV002` of the draft is the last text (or the draft is gone because the page is saved); then `pressSave`: `decryptV002` of the file is the last text, page not modified, `dialogs.count` 0 |
| `v001 bookmarks open and are v002 after a new bookmark` (bug) | Copy the flow of `browser/profiles/profiles.test.mjs` "bookmark star adds or edits...": point `browser-default-bookmarks-file` at `encryptV001('{"links":[],"state":{}}', pw)`; open a browser page on an `ctx.httpUrl` page; click `url-bookmark-toggle`; answer the password dialog; Save in "Add Bookmark"; wait for `ENC-v002:` and check the href in `decryptV002`. Restore the setting |

### Existing literals

`core/documents/helpers.mjs`: line 182 wait -> `text.startsWith(CURRENT_PREFIX)`; line 187 -> `!isLocked(text)`.

`core/documents/drafts.test.mjs`: line 166 `!text.startsWith("ENC-v001:")` -> `!text.startsWith(CURRENT_PREFIX)`; 484, 500, 534
`"ENC-v001:"` -> `CURRENT_PREFIX`; 525 `!text.startsWith("ENC-v001:")` -> `!isLocked(text)`.

`core/documents/encryption.test.mjs`: line 8 `const PREFIX = "ENC-v001:"` -> use `CURRENT_PREFIX`; the waits for "unlocked" or
"locked" (Links view test) use `isLocked`; the UTF-7 test keeps its fixed text, written as the literal `ENC-v001:MVU+...` instead
of `${PREFIX}...`; in the rescue test the comment "5.0.26 and earlier" -> "5.0.25 and earlier".

`core/files/files.test.mjs`: lines 244 and 293 `"ENC-v001:"` -> `"ENC-v002:"`.

No literal (only `encryptText`, unchanged): `save-reload.test.mjs`, `editors/grid/write-back.test.mjs`,
`editors/compare/compare.test.mjs`, `editors/env-vars/env-vars.test.mjs`.

### Rewritten tests to run by name

- `--area core/documents`: `drafts`: "survive Duplicate and a move", "typed into an unlocked encrypted file", "typed into an
  unlocked untitled page"; `encryption`: "a windows-1251 file survives encrypt", "a UTF-16LE file survives encrypt", "Lock right
  after an edit in the Links view", "locking after an unsaved edit", "charset detection reads as UTF-7", "Save As of an unlocked
  document", "encrypted twice by the old Change Password".
- `--area core/files`: "reopening an encrypted file shows locked content", "wrong encryption passwords are rejected".
- Every new test: `--area core/documents/encryption`.

## Test results

Module `core/documents/encryption` (`npm run test:ui -- --area core/documents/encryption`).

| Test | Kind | Source unchanged | After the change |
|---|---|---|---|
| every old v001 text decrypts, also the inner layer and the large one | guard | passed | passed |
| a v001 draft of an unlocked page is restored after an update and unlocks | guard | passed | passed |
| edits made while a save and a draft write run are all kept | guard | passed | passed |
| two encryptions differ in salt and IV, and an independent reader opens v002 | bug | failed: `ENC-v001:` | passed |
| a v001 file stays byte for byte until a save, and a save writes v002 | bug | failed: Lock gave `ENC-v001:` | passed |
| saving an unlocked v001 file without an edit writes v002 | bug | failed: file stayed `ENC-v001:` | passed |
| decrypt says which fault it is | bug | failed: `OperationError` | passed |
| a refused unlock shows the reason and leaves page and file unchanged | bug | failed: the message never appeared | passed |
| two layers of v001 and v002, either way round, are rescued | bug | failed: `ENC-v001:` | passed (see below) |
| an encrypted archive entry in v001 is v002 after its save | bug | failed: entry stayed `ENC-v001:` | passed |
| v001 board variables open and are v002 after a change | bug | failed: file stayed `ENC-v001:` | passed |
| v001 bookmarks open and are v002 after a new bookmark | bug | failed: file stayed `ENC-v001:` | passed |

Before: 3 passed, 9 failed, 0 skipped. After: 11 passed, 1 failed, then the failed one passed alone (1 passed, 0 skipped).
The failure was in the test: the second file of the layers test already starts `ENC-v002:` before the save, so the wait
returned the old text. It now waits for a changed file.

Rewritten existing tests, each by name, all 1 passed, 0 skipped: `drafts` (3), `encryption` (7), `files` (2).

Changes against the plan: the guard "edits made while a save and a draft write run" reads drafts and the file with
`decryptIndependent` (either format), because `decryptV002` could not pass on the old source. `helpers.mjs` also has
`submitPasswordDialog` and an exported `answerPasswordDialog`.

At the end of the epic: the new module 12 passed, 0 skipped, on the dev build and with `--prod`; the 12 rewritten tests again by name, all passed. `typecheck`, `lint`, `guides:check` and
`i18n:check` exit 0.

## Documents

### `assets/guides/encryption.md`

In "A file that rejects its new password", step 1, "The text shown begins with `ENC-v001:`." -> "The text shown begins with
`ENC-`."

Replace the whole "## Technical Details" section with:

```markdown
## File format

An encrypted file is text: a version prefix and Base64 data. The whole content is encrypted as one block with AES-256-GCM, and
the key comes from your password with PBKDF2 (SHA-256).

| | `ENC-v001` | `ENC-v002` |
|---|---|---|
| Written by | 5.0.25 and earlier | 5.0.26 and later |
| Key rounds | 100,000 | 600,000 |
| Salt | one fixed, public value for every file | 16 random bytes, new at every save |

Persephone opens both and writes only `ENC-v002`. A file changes format when it is saved, not when you open or unlock it.
A bookmarks or board variables file is saved by Persephone when you change a bookmark or a variable.

Because of the fixed salt, someone who has `ENC-v001` files can test one list of guessed passwords against all of them at once.
Save an important file again to move it. Copies, backups and version history made earlier keep the old format.

## Older versions of Persephone

Persephone 5.0.25 and earlier cannot open `ENC-v002`: unlocking shows **Unsupported encryption version** and the file stays as
it is. Update every computer that uses a file before you save it here. Until then, do not press `Ctrl+S` on it in the old version
(it can damage a short file), and do not keep it unlocked there while you change it here (a save there writes the old text back).
```

### Other files

- `assets/guides/whats-new.md`, 5.0.26 "Improvements": `- **Stronger file encryption.** Each save uses its own random salt and more
  key rounds (`ENC-v002`). Old files open as before and change at their next save. **5.0.25 and earlier cannot open a file saved
  this way:** update every computer that shares it.`
- `src/renderer/api/types/shell.d.ts`, `IEncryptionService` comments:
  - `encrypt`: "Encrypt text with a password. Returns an `ENC-v002:` string; salt and IV are new every time."
  - `decrypt`: "Decrypt an `ENC-v001:` or `ENC-v002:` string. Rejects for a wrong password or changed text, for damaged text, and
    for a format of a newer Persephone."
  - `isEncrypted`: "Whether text starts with an `ENC-v…:` prefix, of any version."
- `assets/editor-types/shell.d.ts` is a committed copy, made by `editorTypesPlugin` in `vite.renderer.config.ts` at dev start,
  on change and on build. Check that it equals the source.
- `assets/guides/scripting/api/shell.md`, "app.shell.encryption": `encrypt` row "Encrypt text. Returns an `ENC-v002:` string.";
  `decrypt` row "Decrypt `ENC-v001:` or `ENC-v002:` text. Rejects for a wrong password or changed text, damaged text, or a format
  of a newer Persephone."; below the table a link: "[File format and older versions](../../encryption.md#file-format)".
- `src/renderer/scripting/ai-vision/namespaces/shell.ts`, `ENCRYPTION_SERVICE_MEMBERS`: `encrypt` summary "Encrypt text with a
  password; returns ENC-v002 text."; `decrypt` summary "Decrypt ENC-v001 or ENC-v002 text; fails for a wrong password or changed
  text, damaged text, or a newer format."
- `doc/architecture/text-documents.md`, end of "### Encryption": "`api/shell/encryption.ts` is the only reader and writer of the
  format: one table from version to reader. It writes `ENC-v002:` (salt 16, IV 12, AES-256-GCM cipher text and tag; PBKDF2-SHA-256
  600,000 rounds; the prefix is additional data) and reads `ENC-v001:` (fixed salt, 100,000 rounds, no additional data) too. A new
  format is a new entry; an old entry never changes."
- No change: `content-pipeline.md`, `browser/links-and-bookmarks.md`, key-files pages (none names rounds or salt),
  `io.d.ts`, `scripting/api/io.md`, `agents/scripting/the-app-object.md`, `shortcuts.md`, `boards/env-vars.md`,
  `editors/env-vars.md`.

## Concerns / Open questions

None open. The accepted limits are under "Drafts and quit" (`flush` and Lock while a script keeps changing the text) and under
"Who catches them" (the English failed-load message).

## Acceptance criteria

- New cipher texts start `ENC-v002:`; two of the same input differ in salt and IV.
- Every fixture case, the large one included, decrypts.
- A v001 file stays byte for byte until a save; no question or second write follows the save.
- The three faults give their three messages (translated in the UI, English for scripts) and change nothing.
- Saving an unlocked v001 file, edited or not, writes v002.
- The three keys are in the English catalog and all 17 packs; guide, what's new, types and script help are updated.
- `typecheck` and `lint` pass; the new and rewritten tests pass with 0 skipped.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/api/shell/encryption.ts` | version table, v002 writer, `DecryptionError` |
| `src/renderer/editors/content-host/TextFileEncryptionModel.ts` | translated decrypt message |
| `src/shared/i18n/en/editors.ts`, `assets/languages/*.lang.json` | three keys |
| `src/renderer/api/board-vars/types.ts` | comment |
| `src/renderer/api/types/shell.d.ts`, `assets/editor-types/shell.d.ts` | comments |
| `src/renderer/scripting/ai-vision/namespaces/shell.ts` | summaries |
| `assets/guides/encryption.md`, `whats-new.md`, `scripting/api/shell.md` | text |
| `doc/architecture/text-documents.md` | format paragraph |
| `integration-test/tests/core/documents/encryption/format.test.mjs` | new |
| `integration-test/tests/core/documents/{helpers,drafts.test,encryption.test}.mjs`, `core/files/files.test.mjs` | prefixes, helpers |
| `integration-test/fixtures/encryption/v001.json` | added earlier; never edit |
