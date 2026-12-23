# US-2508: Search over unreadable files, `.asar` changes, Tor port

Epic: [EPIC-264](../../epics/EPIC-264.md). Findings MAIN-B5, MAIN-B24, MAIN-B6 in
[01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md). All three still exist in the code.

## Goal

A file search skips what it cannot read and says how many; a change to an `.asar` file reaches path watchers; Tor
listens on the port of the "Tor SOCKS port" setting, and pages use the port of the running Tor.

## Differences from the epic design

1. **Search counts folders too.** A subfolder that cannot be listed hides a whole subtree, so it is counted and the
   one message says "file or folder".
2. **An unreadable searched folder fails the search** ("Search failed: …"). Today it reads "No results".
3. **B24 needs `original-fs` as well as the split.** Electron's patched `fs` throws on a `.asar` file that is not a
   valid archive, and keeps a valid archive **open** after a `stat`, so the user's file cannot then be renamed or
   deleted (measured, see B24 Background).
4. **B24: moves and trash stop refusing `.asar` items.** They call the same function, and they are not watch
   subscriptions.
5. **Tor: two more rules.** After a new daemon starts, every live Tor partition gets the proxy again. A `torrc` in
   which an earlier `SocksPort` line already uses the setting's port is left as it is.

---

## Bug 1 (MAIN-B5): one unreadable file stops the whole search

### Background

- `src/main/search-worker.ts`, `executeSearch()`: `readdirSync` (folder) and `statSync` have a `catch` and skip
  silently; `isLikelyTextFile()` returns `false` on any error; `searchFileContent()` has none, so its `readFileSync`
  error reaches the outer handler, which posts `error` and ends the walk.
- A file locked without sharing (`EBUSY`) or denied "read data" (`EPERM`) passes `statSync` and fails in
  `readFileSync`. An extensionless one fails earlier, in `isLikelyTextFile()`.
- Consumers: `FileSearchModel` / `FileSearchView` (used only by `editors/explorer/SearchSecondaryView.ts`), the saved
  `searchState` in `ExplorerEditorModel`, and the agent's `panels.search` (`scripting/ai-vision/page-panels.ts`,
  `api/types/page-panels.d.ts`). `search-service.ts` only relays. No script API runs this search
  (`ITreeProvider.search` in `io.tree.d.ts` is declared and not implemented).

### Rules (owner: `search-worker.ts`)

| Case | Result |
|---|---|
| Searched folder cannot be listed (missing, denied, not a folder) | search fails with that error |
| Subfolder cannot be listed | counted |
| `stat`, binary check or content read fails | counted, file skipped, walk goes on |
| Any of the above with `ENOENT` / `ENOTDIR` below the root | not counted (deleted during the walk) |
| Excluded, wrong extension, binary, too large, empty | not counted (chosen, not failed) |

### Implementation

- [x] `src/ipc/search-ipc.ts`, `SearchComplete`: add `unreadableCount: number` ("files and folders that could not be
  read").
- [x] `src/main/search-worker.ts`:
  - `complete` message type: add `unreadableCount`.
  - `let unreadableCount = 0;` and `const skip = (error: unknown) => { if (!isGone(error)) unreadableCount++; };`
    (`isGone`: code `ENOENT` or `ENOTDIR`).
  - `readdirSync` catch: `if (currentDir === rootPath) throw error; skip(error); continue;` (the outer handler already
    turns a throw into `error`).
  - `isLikelyTextFile()`: remove its `try`/`catch` so it throws, close the descriptor in `finally`; the call site
    becomes `try { if (!isLikelyTextFile(fullPath)) continue; } catch (e) { skip(e); continue; }`.
  - `statSync` catch: `skip(error)`.
  - Content read:

```ts
// before
const found = searchFileContent(fullPath, query, caseSensitive);
// after
let found: ReturnType<typeof searchFileContent>;
try { found = searchFileContent(fullPath, query, caseSensitive); }
catch (error) { skip(error); flushIfDue(); continue; }
```

- [x] `src/main/search-service.ts`, `case "complete"`: copy `unreadableCount`.
- [x] `src/renderer/components/file-search/FileSearchModel.ts`:
  - `FileSearchState`: `unreadableCount?: number` (optional: older saved state has none), so the line survives a panel
    remount and a restart. Add it to `defaultFileSearchState` (0).
  - Set it from the `complete` handler; reset to 0 in `sendSearch`, the empty-query branch of `setQuery` and
    `clearSearch`; include it in `emitStateChange`.
- [x] `src/renderer/editors/explorer/ExplorerEditorModel.ts`, `openSearch()`: `unreadableCount: 0` in the new state.
- [x] `src/shared/i18n/en/menus.ts`, next to `truncatedResultSummary`:

```ts
unreadableSearchItems: { message: { one: "{count} file or folder could not be read.", other: "{count} files or folders could not be read." }, note: "Second line under the file search result summary." },
```

- [x] `FileSearchView.ts`: add `unreadableCount` to `ChromeState` and the `bind` projection. In `applyChrome`, after
  setting `statusHost.textContent`, append a `div.fs-status-unreadable` with
  `t("menus.unreadableSearchItems", { count })` when `count > 0`, the query is not empty, and the search is neither
  running nor failed. It is shown under the summary and also under "No results" (two elements, no joined sentence).
  No CSS is needed.
- [x] Agents: `page-panels.ts` — `unreadableCount` in `panelState()`, in `panelSpecificMembers("search")` (summary:
  "Files and folders the last search could not read.") and as a getter; `page-panels.d.ts` `ISearchPanel`:
  `readonly unreadableCount: number | undefined;` (`assets/editor-types/page-panels.d.ts` is copied by the build).
- [x] `/userdoc` at completion: one sentence next to "A search that fails shows…" in
  `assets/guides/tabs-and-navigation/file-explorer-and-panels.md`. Translations of the new key at completion.

---

## Bug 2 (MAIN-B24): changes to `.asar` files are dropped

### Background

- `src/main/path-watch-service.ts`, `normalizePath()` both refuses targets and computes keys. `handleRawEvent()` calls
  it on the event path (line 563), so for `x.asar` it throws before any subscriber is told; the call is `void`, so the
  rejection is unhandled.
- Measured with the project's Electron (`ELECTRON_RUN_AS_NODE`):

| On a `.asar` **file** | patched `fs` | `original-fs` |
|---|---|---|
| `stat` / `lstat`, not a valid archive | throws "Invalid package" with no `code` | file |
| `stat` / `lstat`, valid archive | **directory** | file |
| rename after such a `stat` | `EBUSY` (archive kept open) | works |
| `realpath.native`, not a valid archive | throws | works |

  So after the split alone, `statPath()` would report a new text `x.asar` as deleted, and lock a real archive.

### Callers of `normalizePath`

| Caller | Input | Needs |
|---|---|---|
| `createSubscription` (input and canonical result) | subscription target | validate target (refuses `.asar`) |
| `canonicalPath` (also used by `beginMove`, `releaseWatchersInside`) | any local item | local-path check, no `.asar` rule |
| `releaseWatchersInside` (`resolved`), `beginMove` (both results) | item being moved or trashed | key |
| `recordRecentRenamePath`, `scopeAccepts`, `enqueue`, `intentMatchesPath`, `handleRawEvent`, `flushSubscription` | event paths | key |
| `findWatcher` (parent), `openWatcher` (root) | derived from a validated target | key |

### Implementation (owner: `path-watch-service.ts`)

- [x] Replace `normalizePath` with three functions:

```ts
/** Refuses what is not a path on a local disk (URL schemes, device prefixes). */
function assertLocalPath(input: string): void
/** A subscription target: a local path that is not an `.asar` file or inside one. */
function assertWatchTarget(input: string): void   // assertLocalPath + today's hasArchiveBoundary
/** Resolved path and comparison key. Never throws for a path. */
function pathKey(input: string): { path: string; key: string }
```

  Keep today's error text for both asserts. Every "key" row of the table calls `pathKey`.
- [x] `canonicalPath()`: `assertLocalPath(input)`, then resolve with `pathKey`.
- [x] `createSubscription()`: `assertWatchTarget(targetPath)` before `canonicalPath`, and on its result (a link may
  lead into an archive) before `pathKey`.
- [x] Disk facts come from the real disk: `const originalFs = createRequire(__filename)("original-fs") as typeof fs;`
  and use it for every `stat`, `lstat`, `statSync` and `realpath.native` in this file. `fs.watch` stays.
  `createRequire` keeps the build scripts unchanged (a static import would need `original-fs` added to `external` in
  `scripts/dev.mjs` and `build-prod.mjs`, and a restart of the running dev server). Verified:
  `createRequire(...)("original-fs")` works in this Electron.
- [x] Lost rejections. `handleRawEvent` can reject only through `normalizePath` today (lines 563, 569, and
  `scopeAccepts` outside the `try`); the same throw inside `flushSubscription` (also `void`) would lose a batch whose
  pending entries are already deleted. `pathKey` removes that cause; `stat` calls and `onBatch` already catch. Add one
  helper and use it at the `void` calls of `handleRawEvent`, `handleWatcherError` and `flushSubscription`, so a later
  fault is logged with its source:

```ts
const report = (work: Promise<void>): void => {
    void work.catch((error: unknown) => console.warn(`Path-watch event handling failed: ${errMessage(error)}`));
};
```

---

## Bug 3 (MAIN-B6): changing the Tor SOCKS port breaks Tor pages

### Background

- `src/main/tor-service.ts`: `ensureTorrc(port)` writes `<userData>/tor/torrc` only when missing. `armPartition`,
  `startForPartition` and `acquireFetch` write `this.socksPort` before they know whether a daemon already runs, and
  `setProxyForPartition` uses it. So (a) after a setting change Tor starts on the old port while pages use the new one,
  and (b) a change while Tor runs moves newly armed pages to a port nothing listens on, while they read "connected".
- `startForPartition` evaluates `ensureTorrc` outside any `try`: a write error rejects the IPC call with the partition
  left in `activePartitions`.
- The renderer (`BrowserTorModel`, `api/node-fetch.ts`) sends the setting; `acquireFetch` answers with the port to
  use. `restart()` reuses `this.socksPort` and `torExePath`.
- `SidecarProcess.start`/`restart` set `pending` synchronously. No change there.
- `fake-tor.mjs` does **not** honor `torrc`: the fake is `bash -f <torrc>`, so `torrc` is a shell script; the SOCKS
  server is a separate one in the test process. A `SocksPort` line is only a "command not found" on stderr.

### Edit the user's `torrc` or give Tor a copy

**Recommendation: edit the line in place.** It is what the epic design and the requirement say; the file the user
opens shows the port Tor really uses; there is no second generated file that can drift. A derived copy would leave the
user's file byte-identical and could neutralize extra `SocksPort` lines, but `torrc` would then state a port that is
ignored, which is the confusion behind this bug, and a user looking for Tor's configuration would find two files. The
edit touches one token and writes only when that token differs, so a read-only `torrc` with the right port still
works.

### Rules for the edit (owner: new `src/main/tor-torrc.ts`)

`prepareTorrc(torDir: string, socksPort: number): string` returns the `torrc` path or throws an `Error` for the user.

- No file (`ENOENT`): generate as today (`SocksPort`, `DataDirectory`).
- Any other read error: `Could not read <path>: <reason>`. Unreadable is not missing.
- Read and write as `latin1`, so every byte outside the replaced token survives (UTF-8 comments, BOM, `\r\n`, a
  missing final newline). Split with `/(\r\n|\n)/` and keep the separators.
- A SocksPort line is `^(BOM)?[ \t]*\+?SocksPort[ \t]+"?value"?rest$`, case-insensitive. Comment lines never match.
- **The last SocksPort line is the one** (what the drop-in reads):

| Last `SocksPort` line | Action |
|---|---|
| `[address:]port`, `port` = setting | nothing, no write |
| `[address:]port`, other number, `0` or `auto` | replace only the port; address, quotes, flags, comment kept |
| `unix:…` or a value without a port | leave it, append `SocksPort <port>` |
| no line | append `SocksPort <port>` |

- Append with the file's own line ending (`\n` if it has none); a file without a final newline stays without one.
- When an earlier SocksPort line already has that port on the same address (no address = `127.0.0.1`; `0.0.0.0`
  overlaps), the file stays as it is: a real Tor listens on every line, and binding one port twice would stop it. (A
  drop-in that reads only the last line is not served by such a file, as before.)
- Write with `writeFileAtomicSync` (`src/shared/node/durable-file.ts`); on failure
  `Could not update SocksPort in <path>: <reason>`.

### The running port (owner: `tor-service.ts`)

`socksPort` means: the port of the daemon that runs or is starting; only while there is none, the port armed pages
wait on.

- [x] `armPartition()`: `if (!this.sidecar.isRunning && !this.sidecar.pending) this.socksPort = socksPort;`
- [x] Add the one spawn path, and replace `ensureTorrc` with it:

```ts
private async spawnDaemon(executable: string, port: number, restart = false): Promise<SidecarStartResult> {
    let args: string[];
    try { args = ["-f", prepareTorrc(path.join(app.getPath("userData"), "tor"), port)]; }
    catch (error: unknown) { return { success: false, error: errMessage(error) }; }
    this.socksPort = port;
    const result = await (restart ? this.sidecar.restart(executable, args) : this.sidecar.start(executable, args));
    // A partition of a daemon that died may still point at its port.
    if (result.success) await Promise.all([...this.activePartitions].map((p) => this.setProxyForPartition(p)));
    return result;
}
```

  It must stay synchronous up to the `sidecar` call, so two callers cannot both spawn (an `async` function runs
  synchronously until its first `await`).
- [x] `startForPartition()`: remove `this.socksPort = socksPort`;
  `const result = this.sidecar.isRunning ? { success: true } : await (this.sidecar.pending ?? this.spawnDaemon(exe, socksPort));`
  then `settleStart(result, partition)` in every case.
- [x] `acquireFetch()`: the running and pending branches return `this.socksPort` (drop `runningPort`); otherwise
  `spawnDaemon`; remove its own write of `socksPort`; keep the lease release on failure and the `try`.
- [x] `runRestart()`: `spawnDaemon(this.torExePath, this.socksPort, true)`; its own re-apply loop goes (keep the log
  line). A restart keeps the running port.
- [x] `src/main/tor-service.ts` comment on `socksPort`: rewrite to the meaning above. Remove the now unused
  `writeFileAtomicSync` / `toForwardSlashPath` imports (they move to `tor-torrc.ts`).
- [x] `settings-schema.ts`, `tor.socks-port` comment: add "Applies when Tor next starts; it is written to the
  SocksPort line of tor/torrc."

A failed preparation goes through the existing failure path: the partition keeps its SOCKS proxy, the overlay shows
"failed", the message and **Reconnect**; `app.fetch(..., { tor: true })` throws the message. Nothing is ever set to
direct.

### Another program has the port

Tor exits before "Bootstrapped 100%". The page shows the failed overlay with Tor's own log lines ("Could not bind …
Address already in use"), "Tor exited with code N" and **Reconnect**. After the setting is changed, Reconnect (or a
new Tor page) starts Tor on the new port.

---

## Tests

UI tests are written and run for this task only, once before and once after the fix.

### `integration-test/tests/sidebar/search/search.test.mjs`

1. **Rewrite** "a failed search says it failed" (it denies a file, which no longer fails a search): the searched
   folder is the unreadable one. Fixture `locked/inside.txt`; **Search in Folder** on `locked`;
   `denyRead(folder)`; type the query; status starts with "Search failed:" and contains `deniedReadCode`. Restore,
   press Enter, the result appears. Before the fix: "No results".
2. **New** "a search skips what it cannot read and says how many": `a-first.txt`, `b-locked.txt`, `c-noext` (no
   extension), `d-last.txt`, all with the token; `denyRead` on `b-locked.txt` and `c-noext`. Expect file rows for
   `a-first.txt` and `d-last.txt`, `panels.search.unreadableCount` 2, and the status containing
   "2 files or folders could not be read.". Restore in `finally`. Before the fix: "Search failed:".
   `denyRead` uses `icacls` deny "read data" (no administrator rights; `chmod 0` elsewhere). An exclusive lock
   (`helpers/lock-file.mjs`) also makes `readFileSync` fail (`EBUSY`, `stat` still works); it is Windows only and not
   needed.

Deterministic: access is denied before the query is typed; the test waits for the result rows.

### `integration-test/tests/sidebar/watching/watching.test.mjs`

3. **New** "an .asar file created and deleted in an open folder shows in the Explorer": open and expand `watched/`;
   write only `watched/made.asar` (plain text, from the test process) and wait for its tree row; delete it and wait for
   the row to go. Before the fix the create event is dropped. Plain text content reproduces the worse case (patched
   `stat` throws) and leaves no archive handle open. Creating no other file keeps a second event from masking the loss.

### `integration-test/tests/browser/tor/tor-port.test.mjs` (new), fake Tor on loopback only

`fake-tor.mjs`: `installFakeTor(ctx, socksPort, torrc = FAKE_TORRC)` writes the given text. The custom script is
CRLF, so each shell line ends with ` #` (the `\r` falls into the comment):

```
echo "Bootstrapped 100%" #
while :; do /usr/bin/sleep 1; done #
# SocksPort 1 stays a comment #
SocksPort 1111 #
SocksPort 127.0.0.1:2222 IsolateDestAddr # my flags
```

(The lines after the loop are never executed.) Two fake SOCKS servers A and B; A's port replaces 2222.

4. "Tor follows the port setting before a start and keeps the running port": set the setting to B; open a Tor page on
   `http://tor-port.test/first`; wait for B's hit; `torrc` equals the script byte for byte with only the last port
   replaced by B. Set the setting to A; open a second page on `/second`: B gets it, A nothing,
   `main.tor.status.socksPort` = B, file unchanged. Close both, wait for Tor to stop, open `/third`: A gets it and the
   file has A. Before the fix: the file is never changed and `/second` goes to A.
5. "a torrc that cannot be updated fails the Tor start" (`requires: ["windows"]`; POSIX allows renaming over a
   read-only file): setting B, `chmod(torrc, 0o444)`; `app.fetch(url, { tor: true })` through `app.script.execute`
   fails with "Could not update SocksPort"; neither server got a hit; no Tor runs. Restore the mode in `finally`
   **before** `restore()`. Before the fix: the fetch succeeds.

Teardown follows `withTor` in `private-sessions.test.mjs`: close pages, wait for Tor idle, `restore()`, close servers.
Guards that must stay green, run by file if touched by the change: the route test that rejects `setProxy` in
`browser/profiles/route.test.mjs` (not rewritten, so not run by this task).

Not covered by UI tests: the case of two lines, `unix:` and append cases (string rules; a fake Tor adds nothing),
and moving or trashing an `.asar` item (see Concerns).

## Test results

Each test ran alone, by file area and name, on Windows.

| Test | Unfixed code | Fixed code |
|---|---|---|
| a failed search says it failed | failed: status "No results" | passed |
| a search skips what it cannot read and says how many | failed: "Search failed: EPERM …" | passed |
| an .asar file created and deleted in an open folder shows in the Explorer | failed: the row never appears, unhandled rejections | passed |
| Tor follows the port setting before a start and keeps the running port | failed: `torrc` not changed | passed |
| a torrc that cannot be updated fails the Tor start | failed: the fetch succeeds | passed |

The `.asar` test removes its file with `process.noAsar` set: the test process runs on Electron's Node, whose patched
`fs` refuses such a file. The torrc test reads the response body, so that the fetch releases Tor.

`npm run typecheck` and `npm run lint` pass. The route and private-session tests that use the fake Tor were not run.

## Concerns (resolved)

- **A foreign program on the Tor port (existing, not changed here).** Pages are armed on the configured port before
  Tor is ready and stay there after a failed start, so a tab with a saved URL, hidden under the overlay, sends its
  requests to whatever listens there. That is not direct from the app, but that program may forward directly. Closing
  it means arming on a closed route until the spawned Tor is ready, which changes the arm contract and the route
  tests. Out of scope; **report to the user as a new finding**.
- **Non-loopback address in `SocksPort`** (`192.168…:9050`, `[::1]:…`): kept as asked; the app connects to
  `127.0.0.1`, so requests fail closed. No check added.
- **`%include` and line continuations** are not followed. With no SocksPort line in the main file the port is appended.
- **`.asar` elsewhere (existing, not fixed here).** `file-trash.ts` (`isMissing`) and the renderer's `app.fs.stat`,
  `FileTreeProvider.stat` still use patched `fs` on `.asar` files, so trashing or opening one can still fail or hold it
  open. This task fixes only the watch service, including its refusal that blocks `releaseWatchersInside` and
  `beginMove`. **Name it in the report.**
- **Drive-root searches** count system folders that deny listing. That is correct: they were not searched.
- **Guardrail 3:** the torrc rules go to a new module; `tor-service.ts` shrinks.

## Acceptance criteria

- A search over a folder with unreadable items finds everything else and shows their number; an unreadable searched
  folder says "Search failed".
- `panels.search.unreadableCount` returns the same number.
- Creating, changing and deleting an `.asar` file in a watched folder reaches the Explorer; no rejection is logged;
  the file is not held open by the watch service. Watching a path inside an `.asar` is still refused.
- After the port setting changes, the next Tor start uses it, with every other byte of `torrc` kept; a running Tor
  and its pages keep the old port; a `torrc` that cannot be read or updated stops the start with a message and no
  page goes direct.
- `npm run typecheck` and `npm run lint` pass; tests 1-5 fail before and pass after.

## Files changed

| File | Change |
|---|---|
| `src/ipc/search-ipc.ts` | `SearchComplete.unreadableCount` |
| `src/main/search-worker.ts` | per-item catch, count, root failure |
| `src/main/search-service.ts` | relay the count |
| `src/renderer/components/file-search/FileSearchModel.ts`, `FileSearchView.ts` | state and second status line |
| `src/renderer/editors/explorer/ExplorerEditorModel.ts` | initial count |
| `src/shared/i18n/en/menus.ts` | `unreadableSearchItems` |
| `src/renderer/scripting/ai-vision/page-panels.ts`, `src/renderer/api/types/page-panels.d.ts` | `unreadableCount` |
| `src/main/path-watch-service.ts` | three path functions, `original-fs`, logged rejections |
| `src/main/tor-torrc.ts` (new) | `prepareTorrc` |
| `src/main/tor-service.ts` | one spawn path, running port |
| `src/renderer/api/settings-schema.ts` | setting comment |
| `integration-test/tests/sidebar/search/search.test.mjs`, `sidebar/watching/watching.test.mjs` | tests 1-3 |
| `integration-test/tests/browser/tor/fake-tor.mjs`, `tor-port.test.mjs` (new) | `torrc` parameter, tests 4-5 |

## Files that need no change

`src/ipc/main/search-handlers.ts`, `SearchSecondaryView.ts`, `FileSearch.ts`, `FileSearch.css`,
`FileSearchRowView.ts`, `src/ipc/main/path-watch-handlers.ts`, `board-host/rpc/watch.ts`, `renderer/api/path-watch.ts`,
`src/main/sidecar-process.ts`, `src/main/tor-executable.ts`, `src/ipc/tor-ipc.ts`, `src/ipc/main/tor-handlers.ts`,
`BrowserTorModel.ts`, `BrowserEditor.ts`, `api/node-fetch.ts`, `scripts/dev.mjs`, `scripts/build-prod.mjs`.
