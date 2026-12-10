# US-2321: Board catalog bugs (BUG-9, BUG-13, BUG-14)

**Epic:** [EPIC-233](../../epics/EPIC-233.md) (roadmap item 0.2) · **Status:** Planned
**Source:** [refactoring review 2026-12](../../reviews/refactoring-review-2026-12.md) §2.2 and
[01-board-catalogs.md](../../reviews/refactoring-2026-12/01-board-catalogs.md) ("Bugs found in passing" B1-B3)

## Goal

Fix two real board-catalog bugs with the smallest local change each: `app.boards.downloadPublished` must install an
older version of a board that lives in a custom catalog (BUG-9), and a non-UTF-8 board manifest must be rejected
during catalog refresh (BUG-13). BUG-14 was investigated and is **not a bug**; nothing is planned for it.

## Background

### BUG-9 — confirmed

`downloadPublished` in `src/renderer/api/boards.ts` (~line 372):

```ts
const entry = publishedBoards.resolveEntry(id, opts?.sourceKey);
...
let resolved = entry;
if (opts?.version && opts.version !== entry.version) {
    const vm = await publishedBoards.getVersions(id);                       // :384
    const v = vm?.versions.find((x) => x.version === opts.version);
    if (!v) throw new Error(`Version not found for "${id}": ${opts.version}`);   // :386
    resolved = { ...entry, version: v.version, minAppVersion: v.minAppVersion, archive: v.archive };
}
if (!publishedBoards.isCompatible(resolved.minAppVersion)) throw ...         // :389
const dir = opts?.dir ?? (await defaultInstallDir());
const source = boardGitCatalog.getSource(entry.sourceKey);
if (opts?.version && !source?.isDefault) {                                   // :395, custom-catalog branch
    const release = (await api.listGitBoardReleases(entry.sourceKey, id)).find(...);
    ...
    return (await installGitBoardRelease({ ... })).root;
}
```

`publishedBoards.getVersions(id)` is `api.getBoardVersions(id)` (`src/renderer/api/boards/published-boards.ts:106`),
which reads the **default catalog's** versions manifest. For a board that exists only in a custom catalog it returns
`null`, so any `opts.version` different from the catalog-latest throws "Version not found" at :386 and the correct
custom-catalog branch at :395 is never reached for older versions. (It works only when `opts.version` equals the
latest, because :383 is then skipped.)

Corroboration: the sibling `getPublishedVersions` (same file, :346-358) is already source-aware — it lists custom
catalog releases via `api.listGitBoardReleases(entry.sourceKey, id)` when `!source?.isDefault`. So an agent or the UI
can be shown older versions of a custom board that `downloadPublished` then cannot install. `installPublished` is
already correct for the same case (`reg.source` → `listGitBoardReleases`, :422-431).

Secondary effect of the same ordering: for a board id present in both the default and a custom catalog, with
`sourceKey` selecting the custom one, the version is looked up in the default catalog's history, so the default
catalog's `minAppVersion`/`archive` are used for the compat pre-check at :389 (the Git branch later ignores
`archive`).

The reusable resolve path is the one already written at :395-403: `api.listGitBoardReleases(sourceKey, id)` (main
`boardCheckoutService.listReleases`) filtered on `version`, `!prerelease`, `!error`, then `installGitBoardRelease`
(`src/renderer/api/boards/board-git-install.ts`), which itself performs the installed-board conflict check, the
target-folder-exists check, the main-side install, and the registry record. Main re-validates the chosen release and
asserts app compatibility against **that release's own manifest** (`board-checkout.ts` `resolve()` → `assertCompatible`,
:325). `selectBoardOffer` is for the latest-version offer and is not needed here.

### BUG-13 — confirmed

`readManifestTexts` (`src/main/board-catalog/catalog-repository.ts:457-489`) runs `cat-file --batch` through
`runWithInput`, which returns `git.raw(...)` — a `string`. simple-git decodes the stdout bytes with
`toString("utf-8")` (its internal `U(...)` helper), so invalid bytes are already U+FFFD (3 bytes each) in the string.
`parseManifestBatch(output: string, ...)` (:177-201) then does `Buffer.from(output, "utf8")`, so:

- The "valid UTF-8" check at :194-195 (`content.toString("utf8")` then re-encode and compare) is a round trip of
  already-decoded text and can never fail.
- A non-UTF-8 manifest instead changes the byte length (U+FFFD is longer than most invalid bytes), so the header size
  no longer matches and :192 throws "inconsistent object sizes". The `catch {}` at :483 swallows that and the fallback
  at :484-487 re-reads each blob with `run(git, ["cat-file", "blob", id])`, again via `git.raw` (a string, with
  replacement characters). The manifest is accepted with corrupted text.

Documentation: the only statement of the rule is the thrown message at :195 ("Git returned a manifest that is not
valid UTF-8.") and the review's B2/BUG-13. `doc/` and `assets/guides/` have no text describing manifest encoding
(grep for "UTF-8" in architecture, standards and guides finds only unrelated limits), so no doc changes are needed. The
intended behaviour is therefore: a manifest that is not valid UTF-8 is rejected.

How a rejection should surface: `refresh-flow.ts` `releaseError()` (:12-29) already reads `data.manifestErrors` first;
an error there becomes `CatalogRelease.error`, and renderer code ignores releases with `error` (e.g.
`getPublishedVersions` filters `!release.error`). Other already-handled blob problems (missing blob, size limit) use
the same `errors` map (:469-471), so a non-UTF-8 manifest should be an `errors` entry too: it marks only that release
invalid instead of failing the whole refresh.

simple-git 4.0.2 (the version installed) has `binaryCatFile(options: string[])`, which runs `cat-file <options>` and
returns a `Buffer` (`git.binaryCatFile(["--batch"])`, `git.binaryCatFile(["blob", id])`). It goes through the same
task runner as `raw`, so the `input` option that `catalogGit()` (`src/main/git-binary.ts:275-291`) installs for
`runWithInput` applies to it as well.

### BUG-14 — NOT a bug (plan nothing)

`BoardCatalogsSection.ts` (~:171-188) calls `boardInstallRegistry.removeBySource(sourceKey, confirmedIds)` and only
then `api.removeBoardCatalogSource(sourceKey)`. This order is deliberate and consistent with the shipped behaviour:

- The user-visible contract is "removing a catalog source keeps its installed board folders and makes those boards
  local" (`assets/guides/boards/published-boards.md:35-37`; confirm dialog `settings.boardCatalogRemoveConfirm`:
  "These installed boards will become local and will no longer receive updates").
- The failure path is handled and worded for exactly this order: `settings.boardCatalogRemoveEngineFailed` —
  "Installed boards are now local, but the catalog could not be removed: {error}. Retry removal from this list."
  The source stays in the list (main only removes it from the source registry at the end of `removeSource`,
  `catalog-service.ts:112-114`), so retrying is possible, and the retry confirmation then shows "No boards are
  installed from this catalog".
- Main does not depend on the renderer registry: `CatalogService.removeSource` deletes the source directory and the
  registry entry, never reading installed boards. Renderer code treats a missing or disabled source as "unavailable"
  but has no repair path for a board entry pointing at a source that no longer exists.
- Reversing the order would produce the worse failure: main removal succeeds, then `removeBySource` throws
  (`BoardInstallRegistryChangedError` race, or a persist error). The boards would be left tracked against a source
  that no longer exists, with no row in Settings from which to retry. The current order leaves the system in a
  consistent, explained, recoverable state ("local boards + source still listed").

The review's claim that the boards "are no longer tracked as catalog installs, but the source, its clone and their
installed pins remain" describes the failure state accurately; it is the intended, messaged degraded state, not a
defect. A truly atomic "detach boards + remove source" operation belongs to the structural work (CAT-9, below).

## Implementation plan

### BUG-9: resolve a custom-catalog version before consulting the default manifest

- [x] `src/renderer/api/boards.ts`, `downloadPublished`: move `dir`, `source` and the custom-catalog branch **above**
  the default version-history lookup, and keep the default-catalog code path as it is.

Before:

```ts
let resolved = entry;
if (opts?.version && opts.version !== entry.version) {
    const vm = await publishedBoards.getVersions(id);
    const v = vm?.versions.find((x) => x.version === opts.version);
    if (!v) throw new Error(`Version not found for "${id}": ${opts.version}`);
    resolved = { ...entry, version: v.version, minAppVersion: v.minAppVersion, archive: v.archive };
}
if (!publishedBoards.isCompatible(resolved.minAppVersion)) {
    throw new Error(`This board version requires Persephone ≥ ${resolved.minAppVersion}.`);
}

const dir = opts?.dir ?? (await defaultInstallDir());
const source = boardGitCatalog.getSource(entry.sourceKey);
if (opts?.version && !source?.isDefault) {
    ...custom branch...
}
if (opts?.version) {
    const result = await downloadPublishedVersion(resolved, dir, opts.version);
    if (result.handled) return result.root;
}
return downloadBoard(resolved, dir, undefined, !!opts?.version);
```

After:

```ts
const dir = opts?.dir ?? (await defaultInstallDir());
const source = boardGitCatalog.getSource(entry.sourceKey);

// An explicit version from a custom catalog is resolved from that catalog's own Git releases. The ZIP
// version history below exists only for the default catalog, so it must not be consulted here. Main
// asserts the release's own minAppVersion (board-checkout.ts resolve), so no renderer pre-check is needed.
if (opts?.version && !source?.isDefault) {
    ...custom branch, body unchanged...
}

let resolved = entry;
if (opts?.version && opts.version !== entry.version) {
    ...default version-history lookup, unchanged...
}
if (!publishedBoards.isCompatible(resolved.minAppVersion)) {
    throw new Error(`This board version requires Persephone ≥ ${resolved.minAppVersion}.`);
}
if (opts?.version) {
    const result = await downloadPublishedVersion(resolved, dir, opts.version);
    if (result.handled) return result.root;
}
return downloadBoard(resolved, dir, undefined, !!opts?.version);
```

Notes for the implementer:

- Behaviour for the default catalog is byte-for-byte the same sequence (version lookup, compat check, then
  `downloadPublishedVersion` / `downloadBoard(forceZip)`); `dir` was already resolved before the downloads and
  `defaultInstallDir()` is a pure path join, so computing it earlier changes nothing.
- Behaviour for a custom catalog with no `opts.version` is unchanged (falls through to `downloadBoard` → Git offer).
- For a custom catalog with `opts.version`, the only removed step is the renderer compat pre-check against the
  catalog-**latest** manifest's `minAppVersion` (which was wrong for older versions and ran before the Git branch).
  Compatibility is still enforced, per release, by main at install time (`BOARD_INCOMPATIBLE`), and the error now comes
  from there instead of the renderer message. This is acceptable and is the same trade-off `installPublished`'s custom
  branch already makes.
- Do not route the custom branch through `downloadPublishedVersion`; that would add install-into-existing-root
  switching semantics to a "download" call and is the unification the later epic owns (CAT-2).

### BUG-13: read manifest blobs as bytes and reject invalid UTF-8

- [x] `src/main/board-catalog/catalog-repository.ts`:
  - Add a strict decoder and helper next to the other module-level helpers:

```ts
// ignoreBOM: true keeps a leading BOM in the text, exactly as Buffer#toString did, so JSON.parse still rejects it.
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeManifest(content: Uint8Array): string | undefined {
    try { return STRICT_UTF8.decode(content); } catch { return undefined; }
}
```

  - Change `parseManifestBatch` to take the raw `Buffer` and return raw contents (no decoding or re-encoding inside it):

Before:

```ts
function parseManifestBatch(output: string, objectIds: string[]): Map<string, string> {
    const bytes = Buffer.from(output, "utf8");
    const texts = new Map<string, string>();
    ...
        const content = bytes.subarray(contentStart, contentEnd);
        const text = content.toString("utf8");
        if (!Buffer.from(text, "utf8").equals(content)) throw new Error("Git returned a manifest that is not valid UTF-8.");
        texts.set(objectId, text);
```

After:

```ts
function parseManifestBatch(bytes: Buffer, objectIds: string[]): Map<string, Buffer> {
    const contents = new Map<string, Buffer>();
    ...
        contents.set(objectId, bytes.subarray(contentStart, contentEnd));
```

  (header, size and trailing-data checks stay as they are; they now compare real byte lengths.)

  - Add a private method beside `runWithInput` that returns bytes (same `catalogGit` options, so stdin input,
    `GIT_NO_LAZY_FETCH` and the hardened config are identical):

```ts
private async binaryWithInput(key: string, args: string[], input: string): Promise<Buffer> {
    const git = await catalogGit(catalogRepositoryDirectory(key), { noLazyFetch: true, input: () => input });
    return Buffer.from(await git.binaryCatFile(args) as Buffer);
}
```

  - In `readManifestTexts` replace the batch read, the fallback and the text assignment:

Before:

```ts
const git = await catalogGit(catalogRepositoryDirectory(key), { noLazyFetch: true });
const batch = await this.runWithInput(key, ["cat-file", "--batch"], `${availableIds.join("\n")}\n`);
try {
    const parsed = parseManifestBatch(batch, availableIds);
    for (const [objectId, text] of parsed) texts.set(objectId, text);
} catch {
    for (const objectId of availableIds) {
        texts.set(objectId, await run(git, ["cat-file", "blob", objectId]));
    }
}
return { texts, errors };
```

After:

```ts
const git = await catalogGit(catalogRepositoryDirectory(key), { noLazyFetch: true });
let contents: Map<string, Buffer>;
try {
    contents = parseManifestBatch(await this.binaryWithInput(key, ["--batch"], `${availableIds.join("\n")}\n`), availableIds);
} catch {
    contents = new Map();
    for (const objectId of availableIds) {
        contents.set(objectId, Buffer.from(await git.binaryCatFile(["blob", objectId]) as Buffer));
    }
}
for (const [objectId, content] of contents) {
    const text = decodeManifest(content);
    if (text === undefined) errors.set(objectId, "board-manifest.json is not valid UTF-8.");
    else texts.set(objectId, text);
}
return { texts, errors };
```

  An invalid blob lands in `errors` (not `texts`), so `releaseError()` in `refresh-flow.ts` reports it as that
  release's error and the rest of the refresh proceeds.

  `runWithInput` stays (other callers use it for text output). If `binaryCatFile` turns out not to honour the `input`
  hook when verified (see acceptance), the fallback implementation is: keep reading text, but treat any `�` in the
  result as invalid; document the trade-off (a manifest that legitimately contains U+FFFD would also be rejected).
  Prefer the Buffer approach.

### BUG-14

- [ ] No code change. Record in the EPIC-233 notes that BUG-14 was confirmed as intentional ordering with a messaged,
  retryable failure state (reasons in Background). The completion step should also mark it so in the roadmap
  (`doc/reviews/refactoring-review-2026-12.md` BUG-14 row) if that file tracks status.

## Concerns / open questions

- No open questions. Decisions taken: custom-catalog versions use the existing inline Git branch (not
  `downloadPublishedVersion`); an invalid manifest is a per-release `errors` entry, not a refresh failure; BUG-14 is not
  fixed.
- **Out of scope, owned by later epics:** the catalog-source owner that gives one place to resolve "which source owns
  this board and which version offers exist" (CAT-1, CAT-2, CAT-9 → epic 2.1). That epic should also make source
  removal a single main-side operation that detaches the boards and removes the source together (CAT-9), which would
  replace today's two-step "drop registry entries, then remove engine" and make the failure state unnecessary. The
  duplicated bounded Git runners and string-vs-bytes handling (CAT-3 and following → epic 1.2) should adopt one runner
  that can return `Buffer`; the same text-decoding gap exists at install time in `board-checkout.ts` `resolve()` (:322,
  `cat-file blob` read as a string, then `parseBoardCheckoutManifest`). It is not reachable for a non-UTF-8 manifest
  after this fix because refresh marks the release as errored and listing/installing filters errored releases, so it is
  left for epic 1.2.
- Guardrail 8 (a rule used twice gets a name): nothing here introduces a rule that is used twice; `decodeManifest` is
  used in one place.
- No unit tests are added (project decision). Verification is by typecheck, lint and the live checks below.

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` pass; `npm run build-prod` passes.
2. BUG-9 (needs a live check): with a custom catalog source that contains a board with at least two stable release
   tags (e.g. v1.0.0 and v1.1.0) and that board uninstalled, `app.boards.getPublishedVersions(id, sourceKey)` lists both
   versions, and `app.boards.downloadPublished(id, { sourceKey, version: "1.0.0", dir })` resolves to the installed
   root with the manifest version `1.0.0` and a registry entry whose `source` is the custom source key (before the fix
   it rejected with "Version not found for ...").
3. BUG-9 regression checks: downloading the latest version of the same board still works; downloading an older version
   of a default-catalog board (ZIP history) still works and an unknown version still reports
   `Version not found for "<id>": <version>` (default) / `... in source <key>: <version>` (custom); a custom older
   version whose manifest `minAppVersion` is above the app version is refused with the main-process compatibility error.
4. BUG-13 (can be checked without the UI via a scratch Node script, not committed): in a temporary local Git repo,
   write a `board-manifest.json` blob containing invalid UTF-8 (for example a Latin-1 byte 0xE9) and a valid one; the
   new byte path, applied to `cat-file --batch` output via simple-git `binaryCatFile` with stdin input, returns correct
   byte lengths, and `decodeManifest` returns `undefined` for the invalid blob and the exact text for the valid one,
   including a manifest with multi-byte UTF-8 characters. This also confirms `binaryCatFile` accepts the `input`
   option installed by `catalogGit`.
5. BUG-13 (live check, needs the same custom catalog): a release tag whose manifest is not valid UTF-8 is shown as an
   invalid release (`error` set; not offered in `getPublishedVersions`), other releases and boards of that catalog are
   unaffected, and refresh does not fail as a whole; a normal manifest (including one with non-ASCII text) still parses.
6. No English message in `src/shared/i18n/en/` changes (the new main-process error string is not a catalog message, like
   its neighbours at `catalog-repository.ts:469-471`), so no translation work. `window.persephone` is not touched, so no
   `BOARD_BRIDGE_VERSION` bump (`app.boards` is the scripting API, not the board bridge).
7. BUG-14: confirmed unchanged; no code touched.

### Setting up the live check

Custom catalog sources accept only `https://` and `ssh://` URLs (`src/shared/board/catalog-source.ts`
`normalizeHttpsUrl`/`normalizeSshUrl`; `localhost` is rejected), so a local file path cannot be used. A throwaway
catalog is needed: either a private/test repository on GitHub, or a bare repo reachable over `ssh://` (for example on
the Persephone test VM, noting the one-at-a-time RAM rule). The repository needs the catalog file and a board folder
with release tags in the catalog's tag format; follow `assets/guides/boards/published-boards.md` and the publish flow
in Board Info to produce a correctly tagged repository. The invalid-UTF-8 release for criterion 5 can be made by
committing a manifest whose bytes are not UTF-8 and tagging it. Codex cannot launch Persephone, so live checks are done
by the agent that owns the task via MCP.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/api/boards.ts` | `downloadPublished`: custom-catalog explicit-version branch moved before the default version-history lookup and compat pre-check |
| `src/main/board-catalog/catalog-repository.ts` | `parseManifestBatch` takes/returns bytes; new `STRICT_UTF8`/`decodeManifest`; new `binaryWithInput`; `readManifestTexts` decodes strictly, invalid blobs go to `errors`, fallback reads bytes |

## Files that need NO changes

- `src/renderer/editors/settings/sections/BoardCatalogsSection.ts`, `src/renderer/api/boards/board-install-registry.ts`,
  `src/main/board-catalog/catalog-service.ts` (BUG-14 is not a bug).
- `src/renderer/api/boards/board-published-install.ts`, `board-git-install.ts`, `board-install.ts`,
  `published-boards.ts` (already correct; reused as is). `getPublishedVersions` and `installPublished` already handle
  custom sources.
- `src/main/board-catalog/refresh-flow.ts` (`releaseError` already honours `manifestErrors`),
  `src/main/board-catalog/board-checkout.ts` (install-time manifest read is epic 1.2; see Concerns).
- `src/shared/i18n/en/*`, `assets/languages/*`, `assets/guides/*`, `src/renderer/api/types/boards.d.ts`,
  ai-vision descriptors, `BOARD_BRIDGE_VERSION` (no API shape or text change).
