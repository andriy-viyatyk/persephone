# US-2564: Mneme: reindex limit, status, `stat` and reasons in Persephone

Epic: [EPIC-274](../../epics/EPIC-274.md). Findings: NAT-B10 and B12, and the UI half of B7, B11, B14 and B20
([review](../../reviews/code-review-2026-12-24/12-native-crates.md)). TypeScript and UI tests only.

## Goal

A long reindex is not cut off, a save over a text that an agent changed always asks, "Ready" is true, and the config page shows why
the model or an indexing pass failed.

## Background

All paths are under `src/renderer/` unless they start with `src/`, `assets/`, `mneme/` or `integration-test/`.

- `api/mneme/mneme-client.ts` is the one place that calls Mneme tools. `reindex` passes only `signal` and `onprogress`, so the MCP SDK
  (1.32.2) ends it after 60 s (`DEFAULT_REQUEST_TIMEOUT_MSEC`). With `resetTimeoutOnProgress: true` each progress notice restarts the
  `timeout` timer; with no `maxTotalTimeout` there is no total limit. Abort of `signal` sends `notifications/cancelled`.
- `content/providers/MnemeProvider.ts` has no `stat`. `SourceSync.probe` (`editors/content-host/SourceSync.ts`) then answers
  `{ exists: true }` without a stamp, so a change is known only from a `resources/updated` notice, which arrives about 0.5 s after the
  write (measured 532 ms).
- `api/mneme/mneme-status.ts` (header indicator, every 30 s) drops a `refresh()` that arrives while a probe runs, and one failed probe
  turns the dot yellow. `MnemeConfigEditorModel.refreshStatus` (every 1.5 s while busy, 10 s limit) has no guard: calls overlap and an
  older answer can replace a newer one.
- `isModelReady` (`mneme-types.ts`) is `model.complete`. Users: `mneme-status.ts` (dot and automatic opening of the config page),
  `MnemeConfigView.ts` (warning banner), `ModelPanel.ts` (label and button), `MnemeConfigEditorModel.ts` (`modelReady`, toast of
  `updateModel`), and through it `MnemeConfigEditorFacade.modelReady`. The **Mneme Root page does not use it**; it only shows the
  service's search note.
- "Reindex all": the per-row **Cancel** calls `cancelReindex(<root>)`, but only `_aborts.__all__` exists, so **Cancel does nothing**
  today.
- `dispose` aborts a running reindex; its `catch` then shows "Reindex cancelled" and calls `refreshStatus`, which can start a poll timer
  on a disposed model.

### Facts checked against the current service (own `mneme.exe`, own config, port and folders)

| Case | Today |
|------|-------|
| `stat` call | the tool does not exist yet (`tool not found`) |
| Agent writes an open document | `resources/updated` after about 530 ms |
| A folder with a subscribed document is renamed away | only `list_changed`; the document hears nothing |
| Unreadable folder + locked file in a root | `tree` (every folder), `glob`, `grep` fail; the pass ends with `error`; search finds nothing |
| Another connection holds `BEGIN IMMEDIATE` on the index | `write` and `delete` change the file and answer `database is locked` **at once** (about 15 ms) |
| Filters changed while an explicit `reindex` runs | the excluded folder stays in search, also seconds later |
| `resources/read` size of a UTF-8 document with a BOM | equals the file size |

The write lock does **not** make Mneme wait 5 s: an index transaction that starts with a read gets `SQLITE_BUSY` without the busy
handler. So the idea "15 new files under a held lock take more than 60 s" does not work and is not used below.

## What this task needs from US-2561 to US-2563

1. `reindex` sends a progress notice at least every 5 s from the start of the call, also **before** the first progress snapshot (while
   it waits for a running pass, and while rows are removed).
2. The pass `error` names the document or path that failed (the UI test and the user need it).
3. `stat` of a root that is not ready is an error, never `exists: false`.
4. A row that a pass could not write because the index was busy is retried in the background within 30 s, also when no further file
   event arrives (test 3). A write transaction may start with `BEGIN IMMEDIATE`: a file call then waits up to 5 s before it answers
   with the named problem, and the test accepts both.
5. Folder notices reach a subscribed document when its folder is renamed or moved **out** of the root (test 4).

## Decisions

**1. Reindex limit.** `timeout: REINDEX_SILENCE_MS = 120_000`, `resetTimeoutOnProgress: true`, no `maxTotalTimeout`. 120 s is 24 times
the repeat interval of the service, a wide margin for a busy machine. **Cancel**
and a closed page abort the signal as today. "All roots" is one request: the service indexes the roots one after another and prefixes
each notice with `<root>: `, so every notice restarts the one timer. A root row appears when its first notice arrives, is removed at
`done` (in "all" mode only), and its **Cancel** ends the whole request.

**2. `MnemeProvider.stat`.** No support for a service without the tool: `mneme.exe` ships in the same installer as Persephone. A
failing tool call throws. New `status` fields stay optional in the types.

```ts
async stat(options?: { signal?: AbortSignal }): Promise<IProviderStat> {
    const stat = await mnemeClient.stat(this.requireClient(), this.path, options?.signal);
    return stat.exists && !stat.isDir ? { exists: true, size: stat.size, mtime: stat.mtime } : { exists: false };
}
```

**`SourceSync` needs no change.** The existing rules give:

| Case | Result |
|------|--------|
| Open | `probe` then read; the stamp is stored and persisted |
| Own save | `write` probes after writing; the later notice has the same stamp and is a no-op |
| Agent change just before a save (notice not yet there) | stamp differs → read → **Overwrite / Reload / Compare** (the NAT-B10 fix) |
| Document deleted, or its folder binned | `exists: false` → page marked deleted; a save opens **Save As**, as for a deleted local file |
| Disconnected, or root `opening` / `unavailable` | `stat` throws → no stamp → the save asks "cannot be read … overwrite?"; nothing is written silently. Today it fails with a toast and asks "differs" at the next save |
| Failed write | the stamp is unchanged, so the document is no longer treated as maybe cut off |
| Draft restored at start | `markIfSourceDeleted` catches the "not connected" error; on connect `refreshAllWatchers` checks stamp and existence. A persisted draft without a stamp compares on the first save, as today |

**Other `provider.stat` users** (searched): `TextFileIOModel.markIfSourceDeleted` and the `catch` of `readSource` now mark a missing
Mneme document as deleted. `ContentPipe.stat` (used by `pipe-resource-server.ts`, `BoardContentResources.ts`, `VideoStreamSession.ts`,
`copy-pipe-content.ts`) returns the service's size without reading the document; without `createReadStream` the reads stay buffered;
`copyPipeContent` no longer refuses a Mneme source. `ContentPipe._writeBinary` can read the original under a cipher stage, which
`DecryptTransformer` does not ask for. None of these files changes.

**3. `MnemeTreeProvider.stat`** is one call. The root itself is still answered without a call. Letter case is as today, because the
service resolves on the file system: ignored on Windows, significant on Linux. The segment walk through `tree` is removed.

**4. Model readiness.**

```ts
export function isModelReady(status: WikiStatus | null): boolean {
    const model = status?.model;
    return !!model && model.complete === true && model.engine !== "failed";
}
/** No complete model on disk: there is something to download. */
export function isModelMissing(status: WikiStatus | null): boolean { return !status?.model?.complete; }
```

`idle` and `loading` count as ready (epic). The automatic opening of the config page and the "No embedding model…" banner use
`isModelMissing`: a failed engine must not pop up a page later in a session, and that text would be wrong. The header dot and the panel
use `isModelReady`. The button label follows `isModelReady` as today.

What the user sees after **Load model**, with no restart:

| Step | Header dot | Config page |
|------|-----------|-------------|
| before | yellow | banner, "not loaded", button **Load model** |
| `downloading` | yellow | toast "Model download started", progress bar, button **Downloading…** |
| `verifying` | yellow | "verifying…" |
| done, engine `idle` / `loading` / `loaded` | green | "ready", banner gone, **Update model** |
| engine `failed` | yellow | "not loaded" and `engineError` below it |
| download `error` | yellow | "download failed" and `download.error`, button **Load model** again |

So that the last steps appear: `isStatusBusy` counts `engine === "loading"`; when a poll sees the download end, the 30 s grace window
starts again; when readiness changes, the config model calls `mnemeStatusModel.refresh()` (else the header waits up to 30 s).

**5. Status polling.** Both pollers use one new helper, `core/utils/coalesced-request.ts` (guardrails 9 and 13): at most one call; a
`run` during a call asks for exactly one more after it; `cancel` drops the answer under way. It is built on `LatestRequest`. A poll tick
is skipped while a call runs; an explicit refresh asks for the follow-up. The header keeps its last value after **one** failed probe and
turns yellow after the second in a row; a missing client or a stopped service turns it yellow at once.

**6. Reasons.** Service text is shown as received (English). One new message.

| Reason | Where | Text |
|--------|-------|------|
| `engineError` (engine `failed`) | `ModelDetailsView`, line under the status dot, `data-name="mneme-engine-error"` | raw |
| `download.error` (phase `error`) | `DownloadProgressView`, line under "download failed", `data-name="mneme-download-error"` | raw |
| `roots[].reindex.error` (any phase, also `done`) | `RootRowView.errorText`, `data-name="mneme-root-pass-error-<root>"` | `mneme.indexProblem` |

```ts
indexProblem: { message: "Indexing problem: {error}", note: "Last problem of an indexing pass of a Mneme root; {error} is the service's English reason." },
```

Phase `error` without a reason keeps `mneme.backgroundIndexingFailed`. The `errors` count is not shown (a plural
message in 17 packs for little value); scripts read it.

**7. Not changed:** the second text block of `write` / `edit` / `delete` / `rename` (index problem) is ignored by the UI, because the
service repairs the index itself and reports a lasting problem in the pass error. `skipped` of `glob` / `grep` has no UI caller.

## Implementation plan

### Step 1: UI tests first

- [x] New `integration-test/tests/tools/mneme/indexing.test.mjs`, four tests, using `withMneme`, `openRootPage`, `findTreeRowRef`,
  `freshFolder`, `mustCall`, `tool` of `helpers.mjs`, and `withRoot` moved from `documents.test.mjs` into `helpers.mjs` (with the
  fixture base as a parameter). All fixtures under `ctx.fixture("e274/…")`; no clipboard, native dialog or user folder.
- [x] Run each by name before any fix (`npm run test:ui -- --area tools --test "<name>" --with mneme`, 0 skipped) and record the
  failure here.

| # | Test | Steps | Fails today because |
|---|------|-------|---------------------|
| 1 | Mneme asks before saving over an agent's change | Open `garden.md` from the root page, switch to Monaco, type a line. Agent `write`s another text, then **at once** `Ctrl+S`. Wait until a dialog shows or the file changes. Expect "changed on disk" with **Overwrite** and the agent's text on disk. **Cancel**; `Ctrl+S`; **Overwrite**: the user's text is on disk, page not modified. Type and save once more: no dialog | no `stat`: the save overwrites with no question |
| 2 | Mneme keeps working around an unreadable folder and a locked file (`requires: ["mneme","windows"]`) | Before start: `good.md`, `open/b.md` (word `plumtree`), `noaccess/x.md` with `denyAccess(folder, "(RD)")`, `locked.md` held by `lockFile(file, "None")`. Root page: the tree lists, `open` expands and shows `b.md`. Agent `grep plumtree` and `glob **/*.md` answer, their `skipped` names `noaccess`; `grep` also names `locked.md`. Text search finds `plumtree`. Config page: `mneme-root-pass-error-<root>` contains `locked.md`. `finally`: release the lock, `restoreAccess`, then remove | walk error for `tree`, `glob`, `grep`; search finds nothing; no pass-error element |
| 3 | Mneme reports a write as done while the index is locked | Wait until search finds the seed documents; open `open.md` and type a line. `new DatabaseSync(<root>/.mneme/gte-multilingual-base-int8/index-v2.db)`, `exec("BEGIN IMMEDIATE")` (`node:sqlite`, Node 24; checked). Agent `write new.md`, agent `delete old.md`, user `Ctrl+S`; wait up to 20 s for each (a call may take 5 s; the agent's tool timeout is the SDK's 60 s). `ROLLBACK` and `close()` **after** both answers and the finished save (also in `finally`, before any folder removal). Expect: both answers ok with a second text naming the problem, no warning, page not modified, files as written. Within **60 s** search finds the new and the saved text and not the deleted text (a background retry may come 30 s after the failed pass) | both calls and the save fail with `database is locked` |
| 4 | Mneme shows that an open document is gone with its folder | Open `notes/inner.md` from the tree. `fs.renameSync(<root>/notes, <base>/moved)` (outside the root, as the Recycle Bin does). Expect the tab's `data-deleted` within 15 s, the text kept, and no file written on its own. Rename the folder back: the mark goes, nothing is modified. No `Ctrl+S`: a deleted document opens the native Save As dialog | only `list_changed`; no `stat` |

- Test 1 can pass on old code only if the key press takes longer than 500 ms; on fixed code timing does not matter.

### Results on the unfixed code

Dev target, old `mneme.exe`, `--with mneme,virtual-desktop --desktop 2`, 0 skipped each. All four failed for the expected reason.

| Test | Failure |
|------|---------|
| `Mneme asks before saving over an agent's change` | no dialog; the file holds the user's text, the agent's text is gone |
| `Mneme keeps working around an unreadable folder and a locked file` | the tree shows no rows (`walk error: … noaccess … Access is denied`), the pass ends with the same error; stopped at the 15 s wait for the tree row |
| `Mneme reports a write as done while the index is locked` | `write` and `delete` answer `sqlite error: database is locked` although the files are changed |
| `Mneme shows that an open document is gone with its folder` | the tab is not marked deleted after 15 s |

Not covered by a UI test:

| Finding | Why | Covered by |
|---------|-----|-----------|
| B7 (model used without restart), B14 (hash on every status), B20 (download limits) and the engine / download reasons in the UI | needs the real 357 MB model or a download; no network, and no config key changes the URL | cargo tests of US-2563 (injected manifest and loader). The client lines: typecheck and review. **Not run with a real model** |
| B8 (filter changed during a pass) | a UI test needs a large fixture and races the running pass | a cargo test with a gate in US-2562 |
| B12 (more than 60 s) | a pass of over a minute without a model needs gigabytes of fixtures | the one-time live check below |
| B13 (batches, one bad document) | needs a model | cargo tests of US-2562 |

### Step 2: client

- [x] `api/mneme/mneme-types.ts`: `WikiReindexProgress` gets `errors?: number; error?: string;`; `WikiModelStatus` gets
  `engine?: "missing" | "idle" | "loading" | "loaded" | "failed"; engineError?: string;`; `WikiModelDownload` gets `error?: string;`;
  new `MnemeStat { exists: boolean; isDir: boolean; size?: number; mtime?: string }`; `isModelReady`, `isModelMissing` (Decision 4);
  `isStatusBusy` adds `status.model?.engine === "loading"`.
- [x] `api/mneme/mneme-client.ts`: `stat` and the reindex options.

```ts
/** Longest silence of a reindex before Persephone gives up; there is no total limit. Mneme repeats its progress every 5 s. */
const REINDEX_SILENCE_MS = 120_000;
async stat(client: Client, path: string, signal?: AbortSignal): Promise<MnemeStat>
// Called with { timeout: 10_000, signal }. A tool error, and an unreadable result, throws.

// reindex, before → after
{ signal, onprogress }
{ signal, onprogress, timeout: REINDEX_SILENCE_MS, resetTimeoutOnProgress: true }
```

- [x] `content/providers/MnemeProvider.ts`: `stat` (Decision 2) and a private `requireClient()` used by `readBinary`, `writeBinary` and
  `stat`. `IProviderStat` comes from `api/types/io.provider`.
- [x] `content/tree-providers/MnemeTreeProvider.ts`: the segment loop of `stat` is replaced:

```ts
async stat(path: string): Promise<ITreeStat> {
    const address = toMnemeAddress(path);
    if (!address.includes("/")) return { exists: true, isDirectory: true };
    const stat = await mnemeClient.stat(this.requireClient(), address);
    return { exists: stat.exists, isDirectory: stat.exists && stat.isDir, size: stat.size, mtime: stat.mtime };
}
```

  `fpNormalizeForCompare` leaves the imports if nothing else uses it.
- [x] New `core/utils/coalesced-request.ts`:

```ts
/** At most one load at a time. A `run` during a load asks for one more after it and resolves with that one. */
export class CoalescedRequest<T> {
    constructor(load: () => Promise<T>, apply: (value: T) => void, fail: (error: unknown) => void);
    get busy(): boolean;
    run(): Promise<void>;
    /** Drops the answer under way and the follow-up; a later `run` starts a new load. */
    cancel(): void;
}
```

  It holds a `LatestRequest`; its loop (`do { again = false; await latest.run(load, apply, fail) } while (again)`) also ends when
  `cancel` ran since it started, so a cancelled loop never takes the follow-up of a newer one.

- [x] `api/mneme/mneme-status.ts`: replace `probing` with a `CoalescedRequest<WikiStatus | null>` (load: `null` without a client).
  Apply: reset `failures`; `modelReady = isModelReady(status)`; auto-open when `status && isModelMissing(status)`, and the 500 ms timer
  checks a new private field `modelMissing` (set by every apply) instead of `current.modelReady`. Fail: `if (++failures >= 2) modelReady = false`. `cancel()` and
  `failures = 0` where the service stops or Mneme is disabled (`applySidecar`, the `else` of `sync`).
- [x] `editors/mneme-config/MnemeConfigEditorModel.ts`:
  - `statusRequest: CoalescedRequest<WikiStatus | null>`, `notifyStatusFailure`, `disposed`.
  - `refreshStatus(silent)`: return when disposed or without a client; silent → `statusRequest.run()`; else set `refreshing` and
    `notifyStatusFailure` around `await statusRequest.run()`. `fail` shows `mneme.statusFailed` only when `notifyStatusFailure`.
  - `applyStatus(status)`: store it; if a download was active and is not now, set `_pollUntil = Date.now() + POLL_GRACE_MS`; if
    `isModelReady` changed, `mnemeStatusModel.refresh()`; `syncPolling()`.
  - `pollTick`: return while `statusRequest.busy`.
  - `applyConnectionStatus`, disconnected / error branch: `statusRequest.cancel()` first.
  - `cancelReindex`: `(this._aborts[key] ?? this._aborts[REINDEX_ALL_KEY])?.abort()`.
  - `reindex` progress callback: in "all" mode `phase === "done"` clears that root's entry instead of setting it. `catch`: return at once
    when disposed.
  - `dispose`: set `disposed`, `statusRequest.cancel()`, then the existing steps.
- [x] `editors/mneme-config/MnemeConfigView.ts`: `needsHealth = connected && isModelMissing(state.status)`.
- [x] `editors/mneme-config/ModelPanel.ts`: in `ModelDetailsView` an error-colored line for `engine === "failed"` with `engineError`,
  hidden otherwise; in `DownloadProgressView` the same for `phase === "error"` with `error`. The warning "Model not loaded — semantic
  search unavailable" in the header stays tied to `!ready`.
- [x] `editors/mneme-config/RootsPanel.ts`, `RootRowView.sync`:

```ts
// before
errorText.hidden = !( !manual && bg?.phase === "error");
// after (bg is already undefined for a root that is not ready)
const problem = manual ? undefined : bg?.error;
errorText.textContent = problem ? t("mneme.indexProblem", { error: problem })
    : t("mneme.backgroundIndexingFailed", { product: untranslated("Mneme") });
errorText.hidden = !problem && !(!manual && bg?.phase === "error");
```

  and `errorText.dataset.name = \`mneme-root-pass-error-${root.name}\`` in `onMount`.
- [x] Scripting: `api/types/mneme-config-editor.d.ts`: `errors?`, `error?` on `IMnemeReindexProgress`; `engine?`, `engineError?` on
  `IMnemeModelStatus`; `error?` on `IMnemeModelDownload`; comment on `modelReady`: "complete and the engine has not failed".
  `scripting/api-wrapper/MnemeConfigEditorFacade.ts`: copy the new fields in `copyReindexProgress`, `copyModelStatus`,
  `copyModelDownload`; summaries: `roots` adds "reindex.error (last problem of a pass)", `model` adds "engine, engineError",
  `modelReady` = "Whether the model is complete and its engine has not failed."
- [x] `src/shared/i18n/en/mneme.ts`: `indexProblem`. The 17 packs in `assets/languages/` (be, de, es, et, fr, hu, it, ja, ko, lt, lv,
  pl, pt-BR, ro, sk, uk, zh-CN) at epic completion.

### Step 3: guides and checks

- [x] `assets/guides/mneme.md`:
  - **Reindex** bullet: add "It runs as long as it needs; **Cancel** stops it. A filter change also takes effect during indexing."
  - **Embedding model** bullet: add "A downloaded model is used without a restart. When the download or the model fails, the panel shows
    the reason."
  - New "Config & monitoring editor" bullet: "**Indexing problems** — a folder or file that cannot be read is skipped; the rest of the
    root is listed and searched, and the root's row names the problem."
  - New "Browsing & organizing documents" bullet: "**Changes by agents** — saving a document that an agent or another program changed
    asks **Overwrite / Reload / Compare**; a document that was removed is marked deleted."
- [x] `assets/guides/whats-new.md`, 5.0.26 Bug Fixes: "**Mneme indexes in the background.** A long Reindex no longer stops after a
  minute, writes are reported as done while indexing runs, a downloaded model works without a restart, one unreadable folder or file no
  longer breaks its root, and a save asks before it overwrites an agent's change."
- [ ] `npm run typecheck`, `npm run lint`, `npm run guides:check`, `npm run i18n:check`; the four tests and the existing
  `tools/mneme` tests that use `withRoot`, each by name.
- [ ] One-time live check of the limit (own dev profile, own root, on the service of US-2562):
  1. Set `REINDEX_SILENCE_MS` to `2_000` (HMR). Make a throwaway folder with 8,000 documents of 2 KB (16 MB). On today's service a
     pass over it takes about 4.6 s, with less than 50 ms between progress notices; change the count if the new one is not near 5 s.
  2. Add it as a root and click **Reindex** on its row at once. It must run well over 2 s (waiting, then progress) and end with
     "Reindexed". Record once the peak working set of `mneme.exe` (`(Get-Process -Id <pid>).PeakWorkingSet64`) here; today's service
     reaches 35 MB (no model loaded).
  3. Rewrite the files, click **Reindex**, then **Cancel**: "Reindex cancelled". Again with **Reindex all** and the row's **Cancel**.
  4. Rewrite, **Reindex**, close the config page: no toast, no further status calls in `mneme.log` from the page.
  5. Remove `resetTimeoutOnProgress` for one run of step 2: it fails with "Request timed out". Restore both lines, remove the root and
     the folder.

## Concerns (resolved)

- A save while Mneme is down now asks before it fails. This is the existing rule for a source that cannot be read; a special case for
  Mneme in `SourceSync` is not worth it.
- An agent that writes between Persephone's write and the `stat` after it is not noticed by that `stat`; its notice then has the same
  stamp. The same window exists for local files.
- "Reindex complete" is still shown when one root of "all" failed; that root's row shows why.
- `stat` adds one request per open, save and notice.

## Acceptance criteria

- A reindex longer than a minute finishes; **Cancel** (also in "Reindex all") and closing the page end it.
- A save over a change that no notice has reported yet asks; an own save asks nothing.
- A removed Mneme document, also one of a removed folder, is marked deleted.
- "Ready" and the green dot are false for a failed engine; engine, download and pass reasons are visible.
- No overlapping status calls from one poller; one failed probe does not change the header.
- A `status` without the new optional fields is shown as before this task.
- The four tests pass with 0 skipped; typecheck, lint and guides check pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/mneme/mneme-types.ts` | new fields, `MnemeStat`, readiness, busy while loading |
| `src/renderer/api/mneme/mneme-client.ts` | `stat`, reindex limit |
| `src/renderer/api/mneme/mneme-status.ts` | coalesced probe, failure rule, auto-open condition |
| `src/renderer/core/utils/coalesced-request.ts` | new |
| `src/renderer/content/providers/MnemeProvider.ts` | `stat` |
| `src/renderer/content/tree-providers/MnemeTreeProvider.ts` | `stat` with one call |
| `src/renderer/editors/mneme-config/MnemeConfigEditorModel.ts` | polling, Cancel for "all", dispose |
| `src/renderer/editors/mneme-config/{MnemeConfigView,ModelPanel,RootsPanel}.ts` | readiness, reasons |
| `src/renderer/api/types/mneme-config-editor.d.ts`, `scripting/api-wrapper/MnemeConfigEditorFacade.ts` | new members |
| `src/shared/i18n/en/mneme.ts`, `assets/languages/*.lang.json` | one key |
| `assets/guides/mneme.md`, `assets/guides/whats-new.md` | texts |
| `integration-test/tests/tools/mneme/indexing.test.mjs` | new, four tests |
| `integration-test/tests/tools/mneme/{helpers,documents.test}.mjs` | `withRoot` moves to the helpers |

**No change needed:** `SourceSync.ts`, `TextFileIOModel.ts`, `save-questions.ts`, `ContentPipe.ts`, `pipe-resource-server.ts`,
`copy-pipe-content.ts`, `BoardContentResources.ts`, `VideoStreamSession.ts`, `mneme-connection.ts`, `mnemeLinkTraits.ts`,
`mneme-root/` (all files), `HeaderStatusIndicatorsView.ts` (its "without an embedding model" tooltip also fits a failed engine),
`mneme-root-editor.d.ts`, `McpConnectionManager.ts`, `src/main/`, `src/ipc/`, `mneme/`.
