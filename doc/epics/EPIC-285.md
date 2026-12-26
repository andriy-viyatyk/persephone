# EPIC-285: Snip tool and launcher (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-25
**Completed:** 2026-12-25

## Overview

Roadmap item 1.12 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details: [12-native-crates.md](../reviews/code-review-2026-12-24/12-native-crates.md)):
NAT-4 and NAT-5 with the bugs of the native programs that are still open: NAT-B21 to B24, B26 and B28 to B31.

**The rule of this epic:** a file that the user names opens, and a native program that fails says so and leaves nothing behind: no hidden window, no process, no wrong picture.

## Goals

- The launcher knows only how to find Persephone. What an argument means is decided in one place, in main, for every way to start.
- Every one-shot call of the native helper has one runner, a limit (except the snip) and an honest result.
- A cancelled or failed snip always brings the windows back, and a picture holds exactly the marked area.
- Every Mneme document can be linked, whatever its name is, and old links keep working.
- Mneme answers large searches, sees every save, listens only on this computer and ends with Persephone.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2634](../tasks/US-2634-launcher-arguments/README.md) | The launcher sends the arguments, main resolves them | NAT-4, NAT-B23, NAT-B31 | Done |
| [US-2635](../tasks/US-2635-native-helper-runner/README.md) | One runner for the native helper; the snip always ends | NAT-5, NAT-B21, NAT-B22, small items | Done |
| [US-2636](../tasks/US-2636-mneme-addresses/README.md) | One form of the `mneme://` address | NAT-B24, small items | Done |
| [US-2637](../tasks/US-2637-mneme-search-index/README.md) | Mneme: search limits and quick saves | NAT-B28, NAT-B29, small items | Done |
| [US-2638](../tasks/US-2638-mneme-service-end/README.md) | Mneme ends with Persephone and listens only on loopback | NAT-B26, NAT-B30, `--locked` | Done |

Not here: NAT-7 (roadmap 2.1); NAT-6 (backlog).

## Design (binding for the tasks)

### US-2634: the launcher

- One new line: `ARGS <json>` with `{ "cwd": …, "args": [...] }`, followed by `END`. The JSON is pure ASCII (every other UTF-16 unit is written as `\uXXXX`), so no file name can break the line.
  Arguments are read with `args_os`: an argument that is not valid Unicode must not end the launcher.
- **Main answers** `OK` when it opens the line (not while a quit holds it). An old app does not know the line, closes the connection at `END` without an answer, and the launcher then starts `persephone.exe` with the
  arguments and the folder, which hands them to the running app. No answer at all within a limit means that the app is busy and has the message: the launcher ends and does not start a second time.
- Main keeps `OPEN`, `BOARD`, `DIFF` and `SHOW` for old launchers (shortcuts, terminal aliases).
- No argument, or only a profile: `SHOW` as today.
- The launcher keeps `--profile` and `--profile-dir`. It has one more rule: an argument that starts with `-` and is not one of the known options is a file name and is written as `.\-name`, so that
  Chromium never reads it as a switch. The pipe and the cold start get the same list.
- In main, one function turns the arguments into operands (`--board x`, `--board=x`, `diff`), and `parseLaunchArguments` resolves them against the folder. The pipe is untrusted text: a wrong shape, a
  wrong type or a line above a limit is refused with one log line; no option other than those that open something has an effect; what an `OPEN` line could not do, an `ARGS` line cannot do either.

### US-2635: the native helper

- `src/main/processes/native-helper.ts`: `getNativeHelperPath()` and `runNativeHelper(args, options)`. The result says how it ended: finished with a code and output, could not start, or timed out.
  Callers keep their own parsing. Every call except the snip passes a limit. A timeout ends the process with `processTree`. A running helper is ended when the app quits.
- `quiet`: neither stdout nor stderr nor the arguments (a sign-in address can hold data) appear in any log line or error text, also not on a timeout or a parse error.
- One JSON string escape in Rust (`json.rs`), used by all commands.
- The snip: `WM_CLOSE` cancels like Escape; when the last overlay is gone, the loop ends; when no overlay could be created, it fails. A cancel and a failure have different exits, as on Linux: 0 without output
  is a cancel, everything else that is not a picture is a failure. The user sees a failure as a message. A second snip while one is open does nothing: no second overlay, no message, and the windows stay as the first one wants them.
- The selection is a pure function (start, end, size of the monitor) with Rust tests; the highlight and the picture use the same one.
- The hidden windows come back on every way out.
- The overlay takes the focus as well as Windows allows, so that Escape works at once.

### US-2636: `mneme://` addresses

- **Every text that starts with `mneme://` is a link and is encoded; `{root}/{path}` is an address and is not.** `src/shared/mneme-link.ts` (moved from `renderer/content/`, because
  `core/` needs it) is the only place that encodes and the only one that decodes. `toMnemeHref` and `toMnemeAddress` stop being "idempotent": each has one input form.
- Encoded are only the characters that need it (space, `%`, `#`, `?`, brackets, `<`, `>`, `"`, `\`, control characters). Letters of every language stay readable.
- **Old links** hold the raw name. A link without `%` decodes to itself. A `%` that does not start a valid sequence is a plain `%`. When the decoded document does not exist and the raw text names one that does,
  the raw one is opened (`a%20b.md`, and `C# notes.md` when the part before `#` does not exist). That rule stands in one place.
- The task document lists every producer and every consumer first: tree, search results, drag and drop, copy link, recent files, link collections, session files and stored pipes, bookmarks, `rewriteLink`,
  Markdown wiki links, icons, boards (`BoardSourceInbox`, permissions), scripts and agents, the notices of the server (`resources/updated` uses its own form).
- Privacy and permission checks compare the same form on both sides.

### US-2637: search and index

- `k` never goes above the limit of `sqlite-vec` (4096). The filter goes into the SQL as a subquery, so its size has no limit.
- **A time that is younger than two seconds is not trusted:** a document whose time of change is that close to the moment of reading (or later) is stored with "unknown time" and is read again by the next pass. The
  content hash decides then, so nothing is embedded again. The schema version stays; an existing index is not rebuilt and costs nothing.
- `LIKE` over paths becomes a range, as `move_below` already does.

### US-2638: the service

- `serve --exit-with-parent` ends Mneme cleanly when its stdin reaches the end. Without the flag nothing reads stdin. Persephone passes it only to a Mneme that knows it.
- A bind address that is not loopback is refused with a clear message that names the line and the file. `token` is accepted, has no effect, and gives one warning. Loopback addresses in all their forms still start.
  The user must see the reason in Persephone, not only an exit code.
- The workflow builds the crates with `--locked`.

## Decisions of the review that this epic uses

None of D1 to D6 applies here.

## Notes

### 2026-12-25

- Models: Opus 5.6 owns the epic, Sonnet 5.6 subagents plan, implement and run the completion skills.
- All findings existed, except the small item about `normPath` in `MnemeRootEditorModel.ts` (gone before) and four Rust small items that EPIC-273 and EPIC-274 had fixed (rename and parent folders, vectors without a
  chunk, letter case and `//` in an address, `persist_roots`). NAT-B26 stays unproven on Linux: the new Rust test proves the end of Mneme at the end of stdin, on Windows, also with a parent that was killed.
- Found on the way and fixed: a vector search with a filter that matches exactly one chunk found nothing; a syntax error in `mneme.toml` quoted the line of the file; one window that cannot be shown again after a snip
  no longer keeps the others hidden; `mneme.toml` with a `token` that is not text stopped the service.
- **Decisions made in the owner's place:** the launcher still attaches `--board x` and turns `-name` into `.\-name` and `/name` into `\name`, because Chromium moves switches in the command line of a second start;
  `OK` is sent only when the launch runs, so a file is not lost when a quit goes through within 5 s; relative names are no longer changed to their spelling on the disk; a launch that opens nothing brings the window
  to the front; a second snip and a display change during a snip are silent cancels; a window that was hidden or minimized before a snip stays so; Mneme refuses an address of the network instead of falling back to
  loopback; an old link `a%20b.md` opens `a b.md` when both files exist; `editor.results[].uri` of a Mneme page is now an encoded link (it was the address).
- **New owners:** `ARGS` with `readArgsRequest` / `takeArgsLine` (`pipe-server.ts`), `argumentOperands` and `resolveOperand` (`core/utils.ts`), `withoutLongPathPrefix` (`platform.ts`), `runNativeHelper` with
  `nativeHelperProblem` (`src/main/processes/native-helper.ts`), `hideVisibleWindows` (`open-windows.ts`), `appLifecycle.onQuitStarted`, `allowForegroundHandover` (`src/main/os/windows-foreground.ts`),
  `src/shared/mneme-link.ts` (address, link and resource URI of a Mneme document), `SidecarProcess.failureReason`. Rust: `selection.rs` and `json.rs` (snip-tool), `push_scope_sql`, `MAX_SEARCH_RESULTS`,
  `stored_mtime`, `loopback_host` / `listen_host` (mneme).
- No bridge change (1.91.0), no new messages, no change of the index schema.
- **Checks at the end:** 19 new UI tests by name, 0 failed, 0 skipped; 3 of them again with `--prod`. `cargo test`: launcher 2, snip-tool 10, mneme 238 passed. The overlay was shown once and closed with `WM_CLOSE`: exit
  code 0, no output, no process left. An old launcher opened files in the new app; the new launcher was tried against a stand-in for an old app, not against the released one. The full suite has not run on this code.
- **Not verified:** Linux; Escape directly after a real "Snip Screen" (the focus is best effort); a snip over two real monitors (the arithmetic has tests); a model-backed vector search; copying a file with a leading
  space through the real clipboard; `publish.yml` with `--locked`.
