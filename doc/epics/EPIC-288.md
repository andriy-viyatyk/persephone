# EPIC-288: File encryption with its own salt (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-25
**Completed:** 2026-12-25

## Overview

Roadmap item 2.3 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): [UI2-B5](../reviews/code-review-2026-12-24/10-uikit-shell.md), decision D4 (accepted by the user). Every encrypted file is protected with the same
salt, a constant in the public source, and 100,000 PBKDF2 rounds. One table of passwords tests the files of all users, and the same password always gives the same key.

**The rule of this epic:** no encrypted file that opens today may stop opening.

## Goals

- New encryptions use the format `ENC-v002`: a random salt for every encryption and 600,000 rounds.
- Every `ENC-v001` text stays readable: files, archive entries, board variables, bookmarks, drafts, texts inside each other.
- A file gets the new format only when the user saves it.
- A wrong password, a damaged text and a text from a newer Persephone each give their own clear message, and change nothing.
- The guide says exactly what each format does and what an older Persephone does with a new file.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2654](../tasks/US-2654-encryption-format-v2/README.md) | Encryption format `ENC-v002` | UI2-B5, D4 | Done |

## Design (binding for the task)

- **Owner:** `src/renderer/api/shell/encryption.ts` stays the only reader and writer of the format. No caller learns about versions.
- **Text:** `ENC-v002:` + Base64 of salt (16 bytes), IV (12 bytes), AES-256-GCM cipher text with its tag (16 bytes). Salt and IV come from `crypto.getRandomValues` for every encryption. Smallest valid body: 44 bytes.
- **Key:** PBKDF2-HMAC-SHA-256, 600,000 iterations, 256 bits. WebCrypto only.
- **The iteration count is a constant of the version** and is not in the file: a manipulated file could name a count that blocks the app, or a low one.
- **The prefix is authenticated.** `ENC-v002:` is the additional data of AES-GCM, so a changed version number never decrypts, also not in a future version that has the same layout. It costs nothing.
- **One table, version to reader.** `1` has the fixed salt, 100,000 rounds, no additional data and nothing else that changed; `2` as above. The writer knows only version 2: no code writes `ENC-v001` any more.
- **`isEncrypted` stays as it is:** true for every version above 0, so a text of a newer Persephone is locked, never plain.
- **Three errors in user words**, from the catalog, thrown by `decrypt` as `DecryptionError` (English for scripts and agents, translated in the UI, as [localization.md](../standards/localization.md) asks): wrong password or changed text (AES-GCM cannot tell them apart); a text that is cut off or not Base64 (no password can open it); a version that this Persephone does not know
  (made by a newer Persephone; update to open it).
- **No key is kept in memory.** See the measurement below. A key kept for later would need an owner and an end, and saves nothing that a user notices.

## Notes

### 2026-12-25

- **v001 fixtures were made before any code change**, with `encryption.ts` as of `f74654f53`: `integration-test/fixtures/encryption/v001.json` (six small texts, one of them in two layers, and the IV and hash of a text of 2.7 million characters that the
  test makes again).
- **Rounds:** the OWASP Password Storage Cheat Sheet, read today, recommends 600,000 for PBKDF2-HMAC-SHA256 and names no higher number.
- **Measured in the dev app on this computer:** deriving one key takes 9 to 11 ms with 100,000 rounds and 53 to 58 ms with 600,000. Ten at the same time take 556 ms, because the renderer works on them one after another, on another thread: a
  4 ms timer on the main thread was never more than 6 ms late. Drafts are written after a pause of one second, at the latest every ten seconds.
- **After the change, in the dev app:** encrypting or decrypting a short text takes 85 to 90 ms with everything around the key, 1 million characters 103 and 132 ms. Real typing in an unlocked file with four pauses gave
  four encrypted drafts, and the main thread was never blocked for more than 22 ms. For very large texts (5 million characters) the Base64 step holds the main thread, as before this epic.
- **Quit** waits up to 30 s for the drafts (`SAVE_LIMIT_MS`); 20 unlocked pages with new text need about 1.1 s more than nothing.
- **Decisions made in the owner's place:** the prefix is authenticated; no key in memory; the message for a wrong password also names a changed or cut text, because AES-GCM cannot tell; an unedited save of an unlocked old file writes the new
  format; bookmarks and board variables change format when the app saves them after a change; no switch that keeps writing `ENC-v001`.
- **What 5.0.25 does** (read in the source of the tag, not run): it shows a new file locked, unlocking says "Unsupported encryption version", and it writes nothing. Two old hazards of that version are in the guide: `Ctrl+S` on a locked short
  file whose Base64 looks like UTF-7, and a save of a document that was unlocked before a newer version wrote the file. Both exist for `ENC-v001` files too.
- **An agent that did not write the code tried to break it:** 304 random `ENC-v001` texts gave the same result in the old and the new reader; every changed byte, every cut, swapped salt and IV and 12 forms of the prefix were
  refused or read correctly; Lock, Save, Change Password, Make Unencrypted and writes of other programs at the same time left the right bytes on disk. It found one guide sentence that was not exact.
- **Known and left:** a leading U+FEFF of a text is dropped at decryption, as before; `decrypt("ENC-v000:...")` from a script names a newer version, although `isEncrypted` says false; Lock waits while a script changes the text all the time
  (before every 10 ms, now every 90 ms); `shell.encryption` arguments are in the in-memory request log of agent calls (older, in the backlog).
- **Checks:** the 12 new tests failed on the old code where they prove the bug (9; the 3 guards passed) and pass now, on the dev build and on the production build; the 12 rewritten tests pass, run by name; 0 skipped. typecheck, lint, `guides:check` and `i18n:check` exit 0.
- No bridge change (1.91.0). The full UI suite has not run on this code.
