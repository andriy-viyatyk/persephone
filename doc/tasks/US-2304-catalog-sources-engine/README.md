# US-2304: Catalog sources engine: registry v2, add/remove/order/enable, URL cleanup, error codes

[EPIC-230](../../epics/EPIC-230.md) · Planned · prerequisite for [US-2305](../US-2305-settings-board-catalogs/README.md) and US-2306.

## Goal

Provide the main-process source lifecycle and typed board IPC needed to manage ordered catalog sources, including safe first refresh and useful errors. No Settings UI or multi-source published-list implementation is part of this task.

## Background

[EPIC-230 decisions 1–5 and 11](../../epics/EPIC-230.md#decisions) are binding. The [roadmap](../../reviews/git-board-catalogs-roadmap.md) sections 3, 4, 7 and [EPIC-226](../../epics/EPIC-226.md), [EPIC-227](../../epics/EPIC-227.md), [EPIC-229](../../epics/EPIC-229.md) describe the existing engine. `src/main/board-catalog/source-registry.ts` persists v1, checks a SHA-256-derived 16-hex key and unique normalized identity, requires the default, uses `SerialQueue` and fails closed on invalid files. `CatalogService` coalesces refreshes, serializes source operations with `catalogOperationQueue`, waits for refresh before removing the source folder, and already prohibits removing the default. `CatalogRefreshFlow` saves a successful result or preserves it with `lastError`; `result-store.ts` validates persisted states. `catalog-scheduler.ts` refreshes all sources at startup after 5 seconds and daily, except in test mode.

`src/main/git-binary.ts` forces bundled Git for `catalogGit`, strips inherited `GIT_*`, sets `GIT_TERMINAL_PROMPT=0`, and configures `core.hooksPath=` and `core.autocrlf=false`. It sets neither GCM interactivity nor `credential.interactive`; `catalog-git-runner.ts` adds no such setting. Terminal prompting is disabled, but this alone does not suppress Git Credential Manager's graphical window: with an interactive desktop, configured GCM and no overriding user/system GCM policy, a fetch can open it. The bundled configuration noted in the roadmap enables `useHttpPath` for dev.azure.com. These settings do not guarantee a window on every machine. `catalog-repository.ts` uses its own `catalogGit`, not `runCatalogGit`: clone, fetch and missing-blob fetch each have a 120,000 ms deadline; `CATALOG_PUSH_DEADLINE_MS` in `catalog-git-runner.ts` is 300,000 ms. Extending only the runner would not affect refresh.

`listBoardCatalogSources` currently returns `{ key, url, branch, isDefault }`; `board-git-catalog.ts` reads the list and each last result and starts default ZIP adoption from cached results as well as refresh events. `board-install.ts` and `board-published-install.ts` also call `adoptDefaultSource`; the latter calls it from two paths. The source list must serve Settings and US-2306 without breaking these consumers.

## Implementation plan

- [x] **Source rules — `src/shared/board/catalog-source.ts`.** Retain `CatalogSource` as identity `{ url, branch }` so result snapshots and checkout requests remain compatible; add a shared display-name helper accepting optional user name. Trim/validate a nonempty name at the registration boundary; otherwise derive the last owner/repo path components (remove a trailing `.git`), including SSH/scp forms, falling back to host/repository when only one path component exists. Append ` · <branch>` when branch is not `main`; explicit name wins. Preserve URL/branch normalization and key identity. Change HTTPS parsing to inspect the raw authority: allow exactly one nonempty username-only userinfo, reject a colon even with an empty password and reject malformed/multiple `@`; then clear the parsed username and preserve all current host/path/query/fragment checks. Percent-encoded password separators or ambiguous userinfo must not bypass the password refusal. For example:

  ```ts
  // before
  if (!authority || authority.endsWith(":") || authority.includes("@")) return undefined;
  // after (alongside raw-userinfo validation, before returning the sanitized URL)
  if (!authority || authority.endsWith(":")) return undefined;
  // reject password-bearing or ambiguous userinfo; discard a validated username
  ```

- [x] **Persistence — `src/main/board-catalog/source-registry.ts`.** Change persisted records to `{ key, url, branch, name?, enabled }`, version 2, array order is priority. Validate both versions, preserving v1 keys/order and deriving `enabled: true` with no name; save upgraded v2 on load before exposing it. Seed v2 default enabled. Reject invalid v2 types, duplicate normalized identity/key, and a missing default without overwriting the file. Keep normalized identity/key independent of name/enabled. Add atomic queued register, remove, set-enabled and move-by-one operations using the existing `SerialQueue` and `JsonFileStore`; validate inputs and boundaries, preserve default deletion prohibition, make duplicate registration a specific failure (never return an existing key that a failed add could delete). Only publish in-memory state after successful save. Order changes affect the default too.
  `validateRegistry` currently returns v1 directly (`source-registry.ts:30-48`). Implement the v1/v2 decoding while retaining all existing identity, key and default-source checks. Use `JsonFileStore`'s existing `markDirty()` validation context to signal that `loadStore` (`source-registry.ts:112`) must persist a migration before returning it:

  ```ts
  // before (inside validateRegistry)
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.sources)) return null;
  // ... key, identity and default checks ...
  sources.push({ ...source, key: entry.key });
  return { version: 1, sources };

  // after (same checks remain inside the existing loop)
  if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2)
      || !Array.isArray(raw.sources)) return null;
  const wasV1 = raw.version === 1;
  // After checking key, normalized source, identity and collisions for each entry:
  if (!wasV1 && (typeof entry.enabled !== "boolean"
      || (entry.name !== undefined && (typeof entry.name !== "string"
          || entry.name.length === 0 || entry.name !== entry.name.trim())))) return null;
  sources.push({ ...source, key: entry.key,
      enabled: wasV1 ? true : entry.enabled as boolean,
      ...(!wasV1 && typeof entry.name === "string" ? { name: entry.name } : {}) });
  // After the unchanged required-default check:
  if (wasV1) ctx.markDirty();
  return { version: 2, sources };
  ```

  Pass the store validator context into `validateRegistry(raw, ctx)` and call its `markDirty()` only on v1. In `loadStore`, await `store.save(loaded.value)` when `loaded.dirty`, before caching/returning. The store serializes only the v2 value. If validation or saving fails, propagate the error without replacing invalid data. Default seeding writes v2 directly.

- [x] **Lifecycle — `src/main/board-catalog/catalog-service.ts`.** Add typed `addSource({ url, branch, name? })`, `removeSource(key)`, `setSourceEnabled(key, enabled)`, `moveSource(key, direction)`; distinguish invalid, duplicate and removal-in-progress input before any network work. The add operation owns the newly created key until first refresh has completed: serialize competing adds/removes/enable/refresh against it, do not let scheduler or another window coalesce with its interactive call, stage the validated source in memory under a pending-identity set rather than writing a provisional registry entry. Refresh the staged source under its source lock, then persist and broadcast it only on success. On startup, clean up staging orphans using the bounded initialization procedure below; this leaves the specified v2 registry format unchanged. Reserve the identity, perform the first refresh under the existing source lock with the interactive/long deadline option, inspect `lastError` (refresh normally returns failure rather than throwing), and on *any* failure delete only the staged source’s `board-sources/<key>` folder, clear result/cache, then return a typed failure `{ ok: false, code, message }`; success returns `{ ok: true, source: BoardCatalogSourceEntry }`. Make rollback failure explicit in the returned error and logs, never report a clean rollback if cleanup failed. Avoid re-entering `runSource` or awaiting one's own in-flight promise during rollback. Persist before broadcast; send `openWindows.send("eBoardCatalogSourcesChanged", {})` on committed add/remove/order/enable changes. Reuse `errMessage`, existing removal guards and `catalogOperationQueue`; no new IPC protocol.
  `refreshWhileSourceLocked` currently requires `registry.getSource(key)` (`catalog-service.ts:108-113`), so staged sources need an explicit private staged-source path: only the owning add operation may pass the staged record, under `catalogOperationQueue.runSource`; ordinary callers continue to require a registered, enabled source. Do not make an arbitrary caller-supplied `CatalogSource` bypass registry checks. Illustrative control flow (helper methods are private on `CatalogService` and use the existing registry/queues):

  ```ts
  // before: registration returns a key; refresh and removal are separate operations
  async registerSource(input: unknown): Promise<string> {
      const source = normalizeCatalogSource(input);
      // ... removal guard ...
      return this.registry.registerSource(source);
  }

  // after: one add owns the identity and lock until commit or cleanup
  async addSource(input: CatalogSourceInput): Promise<AddCatalogSourceResult> {
      await this.initialize();
      const staged = await this.reserveNewSource(input); // validates and excludes duplicates/removals
      try {
          return await catalogOperationQueue.runSource(staged.key, async () => {
              try {
                  const state = await this.refreshWhileSourceLocked(staged.key, staged, {
                      stagedAdd: true, deadlineMs: CATALOG_PUSH_DEADLINE_MS,
                  });
                  if (state.lastError) throw new CatalogAddFailure(state.lastError);
                  const registered = await this.registry.commitStagedSource(staged);
                  // Commit is the point of success; notification failure must not undo it.
                  this.broadcastSourcesChanged();
                  return { ok: true, source: await this.toSourceEntry(registered, state) };
              } catch (error) {
                  // This path runs only before a successful commit. Remove the staged folder
                  // and result cache directly while already holding the lock; do not call removeSource.
                  return await this.rollbackStagedAdd(staged, error);
              }
          });
      } finally {
          this.releaseStagedSource(staged);
      }
  }
  ```

  Arrange the real implementation so `broadcastSourcesChanged` catches/logs delivery errors and entry construction occurs before commit or cannot throw afterward; otherwise the catch must track the commit point and never delete an already committed source. `commitStagedSource` rechecks uniqueness under the registry mutation queue. Reservation and release are serialized against other source lifecycle mutations. Rollback redacts and classifies the original failure, cleans the result-store cache and folder, and reports cleanup failure; it must not delete a pre-existing registry entry or reacquire the held source lock.

- [x] **Startup cleanup — `src/main/board-catalog/catalog-service.ts` and `catalog-scheduler.ts`.** Add a memoized `CatalogService.initialize()` calling `cleanupOrphanSourceDirectories()` after a successful registry load. Enumerate only direct children of `<data>/board-sources` with `fs.readdir({ withFileTypes: true })`; remove only actual directories (not symlinks) whose entire name matches `/^[a-f0-9]{16}$/` and is absent from the loaded registry. Resolve each path under that fixed parent, use the existing removal queue, and log every deleted key/path. Ignore a missing parent; fail closed and report other enumeration, registry or deletion errors, rather than starting adds with partial cleanup. Gate `addSource` and the scheduler's `refreshSources` on the *same* initialization promise, so neither can race cleanup. Call the gate at the beginning of `CatalogScheduler.refreshSources()` in `src/main/board-catalog/catalog-scheduler.ts:34` (before `listSources` and the first refresh); `CatalogScheduler.start()` at `:13-15` only schedules that work, and its existing service registration is `src/main/main-services.ts:361`. Calling the same gate at the start of `CatalogService.addSource` also protects an add arriving before the five-second timer. Do not scan or delete nonmatching names, files, symlinks, or registered keys.

- [x] **Disabled semantics.** In `CatalogService.refresh` and `refreshWhileSourceLocked`, re-read enabled state inside the source lock, and refuse disabled sources without network, without replacing the previous result or emitting a successful-refresh event. Filter in `catalog-scheduler.ts` as well, retaining the service check for races. Guard `BoardCheckoutService.adopt` in `src/main/board-catalog/board-checkout.ts` inside its source lock with a dedicated `CatalogService` enabled assertion, so already queued/direct adoption cannot run after disable; do not change the general availability assertion used by installed-board operations. In `src/renderer/api/boards/board-git-adoption.ts`, recheck `listBoardCatalogSources()` before processing and before recording each adoption, and stop if the source is disabled/removed. This central helper covers cached startup adoption and all three direct callers, but the main guard is the authority. Do not remove installed files or existing cached results on disable.
- [x] **Network and sign-in — `catalog-repository.ts`, `refresh-flow.ts`, `git-binary.ts`.** Pass explicit first-refresh options from service through flow, including the corrupt-repository retry, into `CatalogRepository.refresh`, `readSnapshot`, `fetchMissingBlobs`, and `withNetworkGit`; apply 300,000 ms to *each* network command in that first refresh, including missing blobs, and retain 120,000 ms elsewhere. Reuse `CATALOG_PUSH_DEADLINE_MS` / `CATALOG_FETCH_DEADLINE_MS` from `catalog-git-runner.ts` without a cycle. Preserve `GIT_TERMINAL_PROMPT=0` and do not set `GCM_INTERACTIVE=never` or `credential.interactive=never`; these would block GUI sign-in. If adding an explicit first-refresh interactivity option, ensure it does not override an administrator's configured credential policy and affects only the requested operation. No implicit `await import()`.
- [x] **Errors — new `src/shared/board/catalog-error.ts`, `catalog-result.ts`, `catalog-repository.ts`, `refresh-flow.ts`, `result-store.ts`.** Define `CatalogErrorCode` values `sign-in-failed`, `repository-not-found`, `branch-not-found`, `invalid-catalog`, `network`, `other` and a single classifier of Git/GCM output with ordered specific patterns (authentication/cancellation, missing remote branch, repository not found, DNS/connectivity/timeout; fallback `other`). Do not claim that indistinguishable host responses reliably identify a private repo versus bad credentials; preserve detail. Explicitly tag missing/invalid `catalog.json` at the read/parse boundary as `invalid-catalog` rather than guessing from unrelated errors; preserve the underlying message. Extract Git output with the existing `catalogGitErrorOutput` where available and `errMessage` otherwise. Searches for `redact` and `sanitiz` in `src/main/board-catalog/` and `src/shared/` found no reusable URL-userinfo redactor. Add `redactCatalogErrorDetail(text)` in new `src/shared/board/catalog-error.ts`: replace the entire authority userinfo of every HTTP/HTTPS URL, including encoded, malformed or multiple-`@` userinfo, with `[redacted]@` before any detail is persisted, logged or returned. Operate on the raw text, not only `new URL()`, so malformed URLs cannot evade redaction; conservatively redact to the last `@` in the authority, including ports and URL punctuation, without consuming the hostname/path. If an authority cannot be parsed safely, redact the whole URL in the diagnostic. Do not retain the original detail in causes exposed or logged. Apply this helper at the classifier boundary for fresh failures, add/rollback failures and legacy `lastError.message` loaded by `result-store.ts`; classify the sanitized text (or classify transient raw output without storing it) and persist/return only sanitized message. Check multiple URLs, encoded separators, embedded username/password and malformed authorities manually. Save `lastError: { at, message, code }` and return the same code/message for failed add; `result-store.ts` must accept older `{ at, message }` records and classify them on read, not reject the whole previous result. Broadcast refresh completion on failures too, so Settings in every window observes status. In `src/renderer/api/boards/board-git-catalog.ts` change `onRefreshed` to adopt only when the pulled state has a result and no `lastError`; a failed event must not trigger adoption from the old cached result. Keep its registry reload in `finally`. For example:

  ```ts
  // before
  const failure = { at: new Date().toISOString(), message: errMessage(error) };
  // after
  const message = redactCatalogErrorDetail(catalogGitErrorOutput(error));
  const failure = { at: new Date().toISOString(), message, code: classifyCatalogError(message) };
  ```

- [x] **Contract — `src/shared/board/board-checkout.ts`, `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts`.** Extend `BoardCatalogSourceEntry` with `name?`, `enabled`, `displayName`, `lastRefreshedAt?`, `lastError?: { at, code, message }`; construct it in `CatalogService.listBoardCatalogSources` by combining registry records and `getLastResult`, preserving order and `isDefault`. Expose the four operations above as typed `BoardsApi` methods, bind them to service methods, add the existing timeout-exemption entry for long add/cleanup, and add `eBoardCatalogSourcesChanged: EventObject<{}>` next to `eBoardCatalogRefreshed`. Use typed return values rather than relying on IPC preserving custom Error properties. Before → after:

  ```ts
  listBoardCatalogSources: () => Promise<BoardCatalogSourceEntry[]>;
  // plus
  addBoardCatalogSource: (input: CatalogSourceInput) => Promise<AddCatalogSourceResult>;
  setBoardCatalogSourceEnabled: (key: string, enabled: boolean) => Promise<void>;
  moveBoardCatalogSource: (key: string, direction: "up" | "down") => Promise<void>;
  removeBoardCatalogSource: (key: string) => Promise<void>;
  ```

  `listBoardCatalogSources` is an IPC API, not `window.persephone`; no bridge version change is expected. Confirm no bridge surface changes during implementation.

### Refresh event listener audit

`rg -n "eBoardCatalogRefreshed" src` finds three occurrences: the event declaration at `src/ipc/contracts/boards.ts:101`, the sender at `src/main/board-catalog/catalog-service.ts:115`, and exactly one subscriber at `src/renderer/api/boards/board-git-catalog.ts:40`. The subscriber invokes `onRefreshed` (`:47-57`), pulls the stored result, adopts the default source if a cached result exists, then reloads the install registry in `finally`. On a failed refresh the store retains that old result, so the current listener would wrongly adopt it; gate adoption on the newly pulled state having no `lastError` while still pulling and reloading. If a source has been removed before the pull, handle the missing-source error without resurrecting its cached result. There are no other current listeners to adjust. US-2305 adds a new listener that re-reads the source list for either success or failure and must not assume success.

## Concerns

- A completed refresh broadcast must include failed refreshes for status; verify existing listeners do not treat the event as proof of success. Guard against refresh/remove/disable races and cross-window events arriving after deletion. The add/rollback and remove file operations can themselves fail; surface that failure rather than silently losing evidence.
- A password must never enter the registry or error text. GCM interaction is subject to host, machine and credential configuration; verify with a signed-out Azure DevOps account. The deadline applies per network Git process, not to the complete multi-command refresh.
- US-2306 owns published-list filtering, updates and picker behavior. This task exposes enabled/order and prevents refresh/adoption; it must not expand that scope. No EPIC-230 decision is made impossible by the inspected code.

## Acceptance criteria

- v1 upgrades to v2 with identical keys/order; invalid registry fails closed. Name, enable and priority persist; default can move/disable but cannot be removed.
- HTTPS username-only URLs normalize without username, password-bearing URLs are refused; identity and duplicates use sanitized URL/branch.
- First add performs an interactive-capable 300-second-per-command refresh and either commits one source or rolls it and its folder back; duplicate/add/remove concurrency cannot erase an existing source. Failed cleanup is reported.
- Disabled sources perform no on-demand, scheduled or adoption work, including queued races; previous successful results survive failure/disable. Re-enable allows refresh and adoption again.
- Error codes and detail reach add and persisted last-refresh status, including old records; success/failure and source-list changes reach all windows. Existing source and release callers remain compatible.
- Manual verification: migrate a copied v1 file; exercise ordering, disable, duplicate, rollback, restart, two windows, old refresh state and each classified failure; try signed-out Azure DevOps GCM, ordinary failure and timeout. Run `npm run typecheck` and `npm run lint`; no unit tests or harnesses.

## Files changed

| Path | Change |
|---|---|
| `src/shared/board/catalog-source.ts`, `catalog-error.ts`, `catalog-result.ts`, `board-checkout.ts` | Shared source/name/error and RPC data rules |
| `src/main/board-catalog/source-registry.ts`, `catalog-service.ts`, `catalog-scheduler.ts`, `refresh-flow.ts`, `result-store.ts`, `catalog-repository.ts` | Registry, lifecycle, refresh and status |
| `src/main/board-catalog/board-checkout.ts`, `src/renderer/api/boards/board-git-adoption.ts`, `src/renderer/api/boards/board-git-catalog.ts` | Enforce disabled adoption |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | Typed calls and event |
| `src/main/git-binary.ts` | Only if a scoped explicit interactivity option is required after verifying GCM behavior |

**No change:** `src/main/board-catalog/catalog-git-runner.ts` already exports both deadline constants; `src/ipc/board-bridge/` and `BOARD_BRIDGE_VERSION` need no change; `src/renderer/editors/settings/` is US-2305; `src/renderer/api/boards/published-boards.ts` and source selection are US-2306. No tests or test harnesses. Keep strict-folder null fixes type-only, and do not grow a roadmap section 2.3 god file or add protocol/board rules outside their owners.
