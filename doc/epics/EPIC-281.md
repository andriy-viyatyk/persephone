# EPIC-281: REST Client and Excalidraw (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.8 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md). The two bundled content boards get what
[EPIC-272](EPIC-272.md) left: one reader and writer of cURL and fetch commands for the app and the board, REST Client views that update instead
of being rebuilt, and an Excalidraw board in modules that never changes a drawing which the user did not change.

## Goals

- A command that is copied and imported again gives the same request, for every body type, in every format that can carry it.
- A copied command never runs a part of the request, and never makes curl read a part of it as an option or a local file.
- What the user types, the caret, the selection, the scroll position, open menus and the split survive every change of the model.
- An edit reaches the request that it was typed for, also when another request is shown a moment later.
- A response is binary or text by what it is, and every response can be saved.
- A drawing that cannot be read is never overwritten; one that was only opened is never marked as modified.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2609](../tasks/US-2609-http-commands-one-owner/README.md) | cURL and fetch commands have one owner | BRD-4, BRD-B10, BRD-B11, rest of EPIC-272, BRD-6 | Done |
| [US-2610](../tasks/US-2610-rest-client-views-update/README.md) | REST Client views update in place | BRD-2 (views), BRD-B6, BRD-B7, BRD-B8 | Done |
| [US-2611](../tasks/US-2611-rest-client-responses/README.md) | Responses are text or binary by what they are | BRD-B12, small items | Done |
| [US-2612](../tasks/US-2612-excalidraw-board-modules/README.md) | The Excalidraw board in modules | BRD-3 | Done |
| [US-2613](../tasks/US-2613-excalidraw-scene-safety/README.md) | A drawing changes only when the user changes it | BRD-B13, BRD-B14, BRD-B15 | Done |

Order: US-2609, US-2610, US-2611 (they share files) and US-2612, US-2613 beside them. UI tests run one at a time.

## Design (binding for the tasks)

### US-2609: `src/shared/http-command/`

- **One source, two consumers.** The TypeScript source lives in `src/shared/http-command/` (no Node, no DOM: `Buffer` and `document` are not allowed).
  The renderer imports it. The board is a sandboxed page, so `scripts/build-rest-client-lib.mjs` bundles it with esbuild into the committed file
  `assets/boards/rest-client/lib/http-command.js`, readable (not minified), with a banner that names the source and the build command. A check
  in `npm run lint` builds it in memory and fails when the committed file differs. The same check compares the bundled copies of `board-base.css` and
  `dialog.css` with their source (BRD-6). `src/renderer/core/utils/curl-parser.ts` and the parser and serializers in the board are deleted.
- **One shape for both directions:** `HttpCommand` = method, URL, headers as a list, body (none, text, multipart entries, or a file). `parseHttpCommand(text)`
  returns the command and the options that were ignored. `writeHttpCommand(command, format)` returns the text or throws a refusal with a code; the
  caller translates the code. The board has one small adapter for its request fields in both directions. The renderer has one for its header record.
- **Reading:** first the shell, then curl. One tokenizer per shell (bash with `'…'`, `"…"`, `$'…'` and `\`; cmd as two steps: `cmd.exe`, then the C
  runtime rule for arguments; PowerShell with its quotes and the backtick), a named rule that recognizes the shell, then one table of curl options
  with their value. fetch options are read by a small reader of JavaScript literals. Nothing is evaluated.
- **Writing:** one list of curl arguments for all shells, then the quoting of the shell. `-g` for brackets, `Name;` for an empty header, `--form-string` for
  a text field, `-F name=@"…"` and `--data-binary @…` for files. A value that curl would read as an option or a local file, a line break in a URL,
  method or header, and a character that the shell or its input line cannot carry are refused with a reason. In bash a control character
  is written as `$'…'`, so a paste cannot act as a key press.
- **Not added:** a "Copy as PowerShell" format. No such command exists today, and Windows PowerShell 5.1 and PowerShell 7.3 pass a quote inside
  an argument to a program in two different ways, so one text cannot be right for both. PowerShell commands are read.
- **A command is untrusted text.** A command opened as a link in the app sends a request at once, so there a part that needs a local file is not read:
  the app says so and does not open it. In the board the file shows as the body of the request; it is read only when the user presses Send.

### US-2610: views that update

- `main.js` builds the views once. A change of the model calls `update()`; each part compares what it shows with the model and changes only
  the difference. Fields that hold the text already are not touched. Only the parts that depend on the selected request change with the selection.
- **Every edit carries the id of the request that it was typed for**, captured when the field was bound, also in the callbacks that wait (file dialog,
  question). No view edits "the selected request". An uncommitted text is handed over before the field shows another request, and before a flush.
- One component for editable rows (headers, form fields, multipart), which keeps its inputs and changes them in place.
- An outside change of a text that the user edits becomes the smallest change of the editor, so the caret, the selection and the undo history stay.
- The draft of the JSON header view and its error belong to one request id, in the model. Only that request is blocked.
- The Requests view keeps collapsed groups, scroll position, focus, an open menu and a running drag.
- Rules that exist several times get one owner in the model: content type of a body, body of `GET` and `HEAD`.

### US-2611: responses

- One function decides text or binary: known text types and the suffixes `+json` / `+xml` are text; a known binary type is binary; for an unknown or
  missing type the bytes decide (a NUL or invalid UTF-8 means binary). The declared charset is used. **Save to file** is offered for every response
  and writes the bytes that were received.

### US-2612 and US-2613: Excalidraw

- US-2612 moves code only: `src/main.js`, `scene-sync.js`, `export.js`, `intents.js`, `toolbar.js`, `library-install.js`; `library-store.js` stays the
  owner of the library file. `index.html` keeps the styles for the first paint, the import map between its markers and one script tag. The texts go to
  `lang/en.json` and all packs. The manifest id, format, capabilities and `data-name`s do not change.
- US-2613: **one function reads a scene**, for the first content, a change from outside and the text after an error. It checks the shape, then uses
  Excalidraw's own `restore*` functions. What cannot be read shows the reason and a way to the text, and blocks every write until the content can be
  read again. One fingerprint covers the elements, the files and the stored part of `appState`; its baseline is the restored scene, so the repair is not an edit.

## Measured before the change

- Tracked files of both boards: 8,676,813 bytes (Excalidraw 7.89 MB, almost all of it the vendored `lib/`).
- Time from `openFile` until the board's model answers, dev app, warm: Excalidraw 150 to 180 ms, REST Client 140 to 240 ms (30 requests).
- An old drawing without `index` (written by hand) is marked as modified by opening it: Excalidraw adds the index and raises every version.
- The same drawing gives the same SVG and PNG on every opening, so the exports can be compared before and after the move.

After the change: 8,816,909 bytes (140 KB more: 18 language files of the Excalidraw board with 42 texts each, and the readable `http-command.js`); opening takes the same
time (Excalidraw 160 to 185 ms, REST Client 150 to 180 ms). The old drawing gives byte-identical SVG and PNG after the move and at the end, and is no longer
marked as modified.

## Notes

### 2026-12-24

- Decision used: D1 (order of the phases). No other decision of section 6 applies to this area.
- **All bugs were reproduced** by new tests that failed for the expected reason on the unfixed code. BRD-B15: the raw elements do not crash the drawing; the board writes the
  document back with `"version": null`.
- **Proof of the commands:** besides the tests, a throwaway script sent random requests with hostile values through all four formats and back (320,000 round trips), and 960
  commands typed into the real Git bash and `cmd.exe` against a loopback server: no difference, and no marker command ran.
- **Decisions made in the owner's place:** no "Copy as PowerShell" (see the design); a command without any mark of a shell is read as `cmd`; a drawing with a shape that Excalidraw would drop
  without a word (an unknown type, no size) is refused; a change from outside clears the drawing's Undo; a header JSON text that does not parse wins over
  other header changes when it parses again, except over a pasted command; disabled headers are not in the JSON view; the drawing follows the app theme until its own button picks the other one.
- **Send joins repeated header names** (it sent only the last one), so that it gives the server what a copied command does.
- **Found by the review skill and fixed:** the JSON headers editor disappeared at the keystroke that repaired an old draft; `-d ''`, `--json` with `-d` and `-G` with a fragment were read differently than
  curl does; a finished request of another row scrolled the response back; the drawing subscribed to outside changes after its first read.
- **No `window.persephone` change**, so the bridge version stays 1.90.0.
- **Not checked:** a paste by hand into a real console window (it needs the user's clipboard), commands typed into PowerShell 7 (not installed here), the screen snip into a drawing, the message about a
  re-encoded text after a page reload, the boards in another language.
