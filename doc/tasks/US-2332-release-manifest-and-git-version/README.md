# US-2332: One release-manifest validator for checkout and refresh; Git version compare through `compareVersions`

**Epic:** [EPIC-235: Main Git plumbing](../../epics/EPIC-235.md)
**Findings:** CAT-11 and the `git-binary.ts` bullet of CAT-12 in
[01-board-catalogs.md](../../reviews/refactoring-2026-12/01-board-catalogs.md)
**Status:** Done (EPIC-235, 2026-12-10)

## Goal

The rules for a release's `board-manifest.json` (JSON, object, normalizable, version) live in one shared function that
both checkout and the catalog refresh call, and the refresh parses each manifest blob once. `git-binary.ts` checks its
minimum Git version with `compareVersions` instead of its own comparison loop. No behaviour, error text or persisted
value changes.

## Background

### CAT-11: two copies of the manifest rules

`parseBoardCheckoutManifest(text)` in `src/shared/board/board-checkout.ts` runs these checks in this order and throws
`new Error(<text>)` on the first failure:

1. `JSON.parse` fails: `board-manifest.json does not contain valid JSON.`
2. Not a plain object (null, array, primitive): `board-manifest.json must contain a JSON object.`
3. `parseBoardManifest(raw)` returns `null`: `board-manifest.json could not be normalized.`
4. `version` is not a string or not strict SemVer (`parseStrictSemVer`): `board-manifest.json must contain a valid version.`

It then returns `{ version, screenshot?, minAppVersion? }` (screenshot via `safeBoardAssetName(record.screenshot)`,
`minAppVersion` from the normalized manifest).

`releaseError(data, location)` in `src/main/board-catalog/refresh-flow.ts` first runs four lookup checks that are about
the Git data, not the manifest (they stay in the flow):

1. `location.error` (from the repository layer)
2. no `location.manifestBlobId`: `board-manifest.json blob was not found.`
3. `data.manifestErrors.get(blobId)` (repository read error for this blob)
4. `data.manifestTexts.get(blobId)` is `undefined`: `board-manifest.json blob is unavailable locally.`

and then repeats checks 1-3 above with the same texts, followed by a different version rule: the raw `version` must be
a string equal to `location.version` (the tag's version), else `` `Manifest version must exactly match tag version ${location.version}.` ``
(no SemVer check; a tag version such as `1.0` that is not strict SemVer is accepted by refresh if the manifest says the
same).

`createRelease` then parses the same text again (`parseBoardManifest(JSON.parse(manifestText))`, wrapped in a
try/catch that cannot fire for a valid release) to attach `release.manifest` for every error-free release. In
`refresh()`, for each board, every release that is the newest stable or newest prerelease gets `release.manifest`
re-assigned from a third `JSON.parse` + `parseBoardManifest`; every other release gets `delete release.manifest`.
So a selected release is parsed three times, a non-selected one twice.

Persistence: `CatalogRelease.error` is written to `refresh.json` through `CatalogResultStore` and shown in Board Info.
Every text above must stay byte-identical.

### Callers of `parseBoardCheckoutManifest` (all verified by search)

- `src/main/board-catalog/board-checkout.ts:53` (installed manifest after `read-tree`) and `:323` (release/commit
  resolution).
- `src/main/board-catalog/board-publish.ts:93`.
- `src/main/board-catalog/board-release.ts:121` and `:264`.
- `src/shared/board/board-publish.ts:105` and `:167` (`replaceBoardManifestVersion`).

All of them rely on a thrown `Error` with the four texts above, so the function stays throwing with the same messages.
The other places that contain the texts are only the two files being changed (search for `does not contain valid JSON`,
`could not be normalized`, `must contain a valid version`, `must exactly match tag`).

### CAT-12: Git version compare

`src/main/git-binary.ts` has `parseVersion(output)`: regex `/\bgit version\s+(\d+)\.(\d+)\.(\d+)(?:\.[^\s]+)?/i`, builds
`parts = [major, minor, patch]` as numbers and `text = parts.join(".")`. `isSupportedVersion(version)` compares `parts`
to `MINIMUM_GIT_VERSION = [2, 23, 0]` with a hand-written loop. It is used at three places: `probeExecutable` (system
version too old), `detectBundledGit`, `usable()`. `GitVersion.text` is used in the probe results (`version`,
`systemVersion`). `parts` is used nowhere else (verified: only `isSupportedVersion` reads it).

`compareVersions(current, latest)` in `src/shared/version-utils.ts` returns `1` if `latest` is newer, `-1` if older, `0`
if equal. When both strings are strict SemVer it compares major/minor/patch numerically by length then lexicographically
(correct for integers without leading zeros), otherwise it falls back to a numeric part-by-part compare. The module is
import-free, so main can use it (`version-service.ts` and `refresh-flow.ts` already do).

## Owners (guardrail 4)

| Rule | Owner | Reuses |
|------|-------|--------|
| "Is this `board-manifest.json` text a valid release manifest, and what does it normalize to" | new `parseReleaseManifest` in `src/shared/board/board-checkout.ts` (the existing home of the manifest-version rule; board rules live in `src/shared/board/`, guardrail 2) | `parseBoardManifest`, `parseStrictSemVer` |
| "Refresh needs the tag version to equal the manifest version" | the `tagVersion` argument of `parseReleaseManifest` | none |
| "Which Git versions are supported" | `src/main/git-binary.ts` (`MINIMUM_GIT_VERSION` plus `isSupportedVersion`) | `compareVersions` from `src/shared/version-utils.ts` |
| Extracting the version text from `git --version` output | `src/main/git-binary.ts` `parseVersion` (stays; it parses a process output line, not a version string) | none |

The refresh flow keeps owning the Git-data lookups (steps 1-4 of `releaseError`) because they read `CatalogRepositoryData`.

## Implementation plan

### Part 1: `parseReleaseManifest` (CAT-11)

- [x] **1.1 Add the shared function** in `src/shared/board/board-checkout.ts`, directly above
  `parseBoardCheckoutManifest`. It owns the four manifest checks, in the existing order, and takes an optional tag
  version selecting the version rule:

```typescript
export interface ReleaseManifestParse {
    /** The normalized manifest. */
    manifest: NormalizedBoardManifest;
    /** The raw top-level JSON object; `version` and `screenshot` are read from it. */
    record: Record<string, unknown>;
    /** The raw `version` string (strict SemVer, or equal to `tagVersion` when one was given). */
    version: string;
}

/**
 * Validate the text of a release's board-manifest.json. Without `tagVersion` the manifest version must be strict
 * SemVer (checkout, publish, release). With `tagVersion` it must be that exact string (catalog refresh).
 * The error texts are persisted in refresh.json and shown in Board Info; do not reword them.
 */
export function parseReleaseManifest(text: string, tagVersion?: string): ReleaseManifestParse | { error: string } {
    let raw: unknown;
    try { raw = JSON.parse(text) as unknown; } catch { return { error: "board-manifest.json does not contain valid JSON." }; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "board-manifest.json must contain a JSON object." };
    const record = raw as Record<string, unknown>;
    const manifest = parseBoardManifest(raw);
    if (!manifest) return { error: "board-manifest.json could not be normalized." };
    const version = record.version;
    if (tagVersion !== undefined) {
        if (typeof version !== "string" || version !== tagVersion) {
            return { error: `Manifest version must exactly match tag version ${tagVersion}.` };
        }
    } else if (typeof version !== "string" || !parseStrictSemVer(version)) {
        return { error: "board-manifest.json must contain a valid version." };
    }
    return { manifest, record, version };
}
```

  Type note: after the `if/else` TypeScript narrows `version` to `string` in both branches; if narrowing does not
  carry through the `else if`, assign `version as string` after the checks with a one-line reason (the checks above
  prove it).
  Import `NormalizedBoardManifest` as a type from `./board-manifest-schema` (check the exact export name there; it is
  the return type of `parseBoardManifest`).

- [x] **1.2 `parseBoardCheckoutManifest` becomes a wrapper** (same signature, same thrown texts, same result shape):

```typescript
// before
export function parseBoardCheckoutManifest(text: string): ParsedBoardCheckoutManifest {
    let raw: unknown;
    try { raw = JSON.parse(text) as unknown; } catch { throw new Error("board-manifest.json does not contain valid JSON."); }
    ...
}
// after
export function parseBoardCheckoutManifest(text: string): ParsedBoardCheckoutManifest {
    const parsed = parseReleaseManifest(text);
    if ("error" in parsed) throw new Error(parsed.error);
    const screenshot = safeBoardAssetName(parsed.record.screenshot);
    return {
        version: parsed.version,
        ...(screenshot ? { screenshot } : {}),
        ...(parsed.manifest.minAppVersion ? { minAppVersion: parsed.manifest.minAppVersion } : {}),
    };
}
```

  Order of checks is unchanged (JSON, object, normalize, version), so every input yields the same thrown message as
  before. All seven callers listed in Background keep working untouched.

- [x] **1.3 `refresh-flow.ts`: validate once in `createRelease`, keep the lookups in `releaseError`.**
  Replace `releaseError` with a helper that returns either an error or the normalized manifest, so `createRelease`
  gets both from one parse:

```typescript
// before: releaseError(data, location): string | undefined  (+ second parse in createRelease)
// after
function validateRelease(data: CatalogRepositoryData, location: CatalogRepositoryData["manifestLocations"][number]):
    { manifest: NormalizedBoardManifest } | { error: string } {
    if (location.error) return { error: location.error };
    if (!location.manifestBlobId) return { error: "board-manifest.json blob was not found." };
    const blobError = data.manifestErrors.get(location.manifestBlobId);
    if (blobError) return { error: blobError };
    const text = data.manifestTexts.get(location.manifestBlobId);
    if (text === undefined) return { error: "board-manifest.json blob is unavailable locally." };
    const parsed = parseReleaseManifest(text, location.version);
    return "error" in parsed ? { error: parsed.error } : { manifest: parsed.manifest };
}
```

  `createRelease` calls `validateRelease` once and spreads `{ error }` or `{ manifest }`; the `manifestText` lookup and
  the try/catch re-parse are deleted:

```typescript
const outcome = validateRelease(data, location);
return {
    id: location.id, version: location.version, tag: location.tag, commit: location.commit,
    ...(location.treeHash ? { treeHash: location.treeHash } : {}),
    ...(location.manifestBlobId ? { manifestBlobId: location.manifestBlobId } : {}),
    ...(tagInfo.date ? { date: tagInfo.date } : {}),
    ...(tagInfo.subject !== undefined ? { subject: tagInfo.subject } : {}),
    ...(tagInfo.body !== undefined ? { body: tagInfo.body } : {}),
    ..."error" in outcome ? { error: outcome.error } : { manifest: outcome.manifest },
};
```

  Property order in the object (and so in `refresh.json`) stays: `error` or `manifest` last, as before.

  Equivalence of the order of checks: location error, missing blob, blob error, missing text, then JSON, object,
  normalize, tag-version match; this is exactly today's `releaseError` sequence, and the tag-version text interpolates
  `location.version` as before. `createRelease` previously attached `manifest` only when `!error && manifest`, which is
  the `{ manifest }` branch (a normalizable manifest is guaranteed there, since step 3 returns an error otherwise).

- [x] **1.4 Drop the second and third parse in `refresh()`.** After 1.3 every error-free release already carries
  `release.manifest`. The per-board loop only prunes the manifests of releases that are not selected:

```typescript
// before
for (const release of releases) {
    const selected = release.version === newestStable || release.version === newestPrerelease;
    if (selected) {
        const text = release.manifestBlobId ? data.manifestTexts.get(release.manifestBlobId) : undefined;
        if (text) {
            const normalized = parseBoardManifest(JSON.parse(text) as unknown);
            if (normalized) release.manifest = normalized;
        }
    } else {
        delete release.manifest;
    }
}
// after
for (const release of releases) {
    const selected = release.version === newestStable || release.version === newestPrerelease;
    if (!selected) delete release.manifest;
}
```

  Why this is identical: a selected release is chosen from `validTags` (releases without `error`), and a release
  without `error` already has `manifest` set to the same normalized object from the same text. The old re-assignment
  therefore only rebuilt an equal object. An erroneous release never has `manifest` (before and after), and
  `delete` on it is a no-op. The `JSON.parse` here could throw only for text that already failed `releaseError`, so no
  error path is lost. Remove the now unused `parseBoardManifest` import from `refresh-flow.ts`; add
  `parseReleaseManifest` (from `../../shared/board/board-checkout`) and the `NormalizedBoardManifest` type import.
  Check the type's export location first (`board-manifest-schema.ts`).

- [x] **1.5 Do not touch** `catalogRefreshFlow` (the unused export, a different CAT-12 bullet), `catalog-repository.ts`,
  the Git runner or the `selectLatestCatalogReleases` flow.

### Part 2: `compareVersions` for the Git minimum (CAT-12 version bullet)

- [x] **2.1 `src/main/git-binary.ts`:** keep `parseVersion(output)` (it extracts the version out of the process output
  line, including the `.windows.2` suffix, which `version-utils` cannot do), keep `GitVersion.text`, drop `parts` and the
  loop, and compare through the shared function:

```typescript
// before
const MINIMUM_GIT_VERSION = [2, 23, 0] as const;
interface GitVersion { text: string; parts: readonly [number, number, number]; }
function parseVersion(output: string): GitVersion | undefined {
    const match = output.match(/\bgit version\s+(\d+)\.(\d+)\.(\d+)(?:\.[^\s]+)?/i);
    if (!match) return undefined;
    const parts = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
    return { text: parts.join("."), parts };
}
function isSupportedVersion(version: GitVersion): boolean { /* element-wise loop */ }

// after
import { compareVersions } from "../shared/version-utils";
const MINIMUM_GIT_VERSION = "2.23.0";
interface GitVersion { text: string; }
function parseVersion(output: string): GitVersion | undefined {
    const match = output.match(/\bgit version\s+(\d+)\.(\d+)\.(\d+)(?:\.[^\s]+)?/i);
    if (!match) return undefined;
    // Number() drops leading zeros so `text` is always strict SemVer for compareVersions.
    return { text: [match[1], match[2], match[3]].map(Number).join(".") };
}
function isSupportedVersion(version: GitVersion): boolean {
    // compareVersions(current, latest) is 1 when `latest` is newer, so 1 means the minimum is newer than this Git.
    return compareVersions(version.text, MINIMUM_GIT_VERSION) <= 0;
}
```

  The regex, the `text` value and the callers of `isSupportedVersion` (`probeExecutable`, `detectBundledGit`,
  `usable`) do not change. `GitVersion` is file-local (not exported), so removing `parts` has no outside effect
  (verified by search: no other file reads `.parts` of a Git version).

  Equivalence (both inputs are always strict SemVer, so `compareVersions` takes the exact `compareSemVer` path, which
  compares each of major/minor/patch by digit count then lexicographically, correct for integers without leading zeros):

  | Output version | Old result | `compareVersions("x", "2.23.0")` | New result |
  |----------------|-----------|-----------------------------------|-----------|
  | 2.23.0 | supported (all equal) | 0 | supported |
  | 2.22.9 | unsupported (minor 22 < 23) | 1 | unsupported |
  | 2.23.1 | supported | -1 | supported |
  | 2.100.0 | supported (100 > 23) | -1 (`"100"` is longer than `"23"`) | supported |
  | 3.0.0 | supported | -1 | supported |
  | 1.99.99 | unsupported | 1 | unsupported |
  | 2.47.1.windows.2 | text `2.47.1`, supported | `2.47.1` vs `2.23.0`: -1 | supported (4th part is dropped by the regex group, as before) |
  | 2.23.0.1 | text `2.23.0`, supported | 0 | supported |

  Edge: a part with more than 15 digits would lose precision in `Number()` in both old and new code and is not a real
  Git version; no change in behaviour.

## Concerns / Open questions

- None open. Decisions:
  - **`tagVersion` optional parameter instead of two functions.** One function with one parameter keeps the check order
    in a single place (the finding asked for `parseReleaseManifest(text, tagVersion)`); the two version rules are the
    only difference and are explicit in the function body.
  - **Result shape `{ manifest, record, version } | { error }`** (not throwing) because refresh persists the text and
    must not use exceptions for a normal "invalid release" outcome; checkout wraps it in a throw.
  - **Refresh keeps `manifest` on the release at creation time** (as it did) and the pruning loop only deletes, so
    memory use and the final `refresh.json` content are unchanged (non-selected releases still carry no manifest).
  - **No tests** (project rule). Verification is by search for the texts and by running the catalog refresh in a dev
    build (see acceptance criteria).

## Acceptance criteria

- [x] `rg "does not contain valid JSON|could not be normalized|must exactly match tag"` over `src/` finds each text
  only in `src/shared/board/board-checkout.ts` (`must contain a valid version` too); none remain in `refresh-flow.ts`.
- [x] `refresh-flow.ts` imports no `parseBoardManifest`, and no manifest blob is parsed more than once per refresh.
- [x] `parseBoardCheckoutManifest` has the same signature and throws the same four messages in the same order; all
  seven callers compile unchanged.
- [x] Refresh error strings are byte-identical for: missing blob, blob read error, blob unavailable, invalid JSON,
  non-object, non-normalizable manifest, version differing from the tag. A refresh of a catalog source with a valid
  release and one with `"version"` differing from its tag shows the same Board Info result as before; stored
  `refresh.json` for unchanged data has the same content.
- [x] `git-binary.ts` has no element-wise version loop; `isSupportedVersion` uses `compareVersions`; `GitVersion.text`
  is unchanged in the probe results; the table in 2.1 holds.
- [x] `npm run lint` and `npm run typecheck` pass (the import-zone rules in `eslint.config.mjs` still pass:
  `src/shared` imports nothing from main; main imports `src/shared`).

## Files Changed

| File | Change |
|------|--------|
| `src/shared/board/board-checkout.ts` | Add `ReleaseManifestParse` and `parseReleaseManifest`; `parseBoardCheckoutManifest` becomes a wrapper that throws its `error`; import the `NormalizedBoardManifest` type |
| `src/main/board-catalog/refresh-flow.ts` | `releaseError` becomes `validateRelease` (lookups plus `parseReleaseManifest(text, location.version)`); `createRelease` uses one result; the per-board loop only deletes non-selected manifests; swap the `parseBoardManifest` import for `parseReleaseManifest` |
| `src/main/git-binary.ts` | `MINIMUM_GIT_VERSION` becomes `"2.23.0"`; drop `GitVersion.parts`; `isSupportedVersion` uses `compareVersions`; import it from `../shared/version-utils` |

## Files that need NO changes

- `src/main/board-catalog/board-checkout.ts`, `board-publish.ts`, `board-release.ts` and
  `src/shared/board/board-publish.ts`: they call `parseBoardCheckoutManifest`, whose signature and thrown texts do not
  change.
- `src/shared/version-utils.ts`: `compareVersions` is used as is; do not add a Git-specific helper.
- `src/shared/board/board-manifest-schema.ts`, `catalog-result.ts`, `catalog-release.ts`: types and normalization are
  reused unchanged.
- `src/main/board-catalog/result-store.ts`, `catalog-service.ts`: the persisted `CatalogRelease` shape is unchanged.
- `src/main/board-catalog/catalog-repository.ts` and the Git runner: out of scope (changed by US-2329); this task
  only reads `CatalogRepositoryData` through its existing fields.
- `src/ipc/git-ipc.ts` and every consumer of `GitProbeResult`: `version` and `systemVersion` strings are unchanged.
- The other CAT-12 bullets (dead exports, tag format, `boardBranchRef`, `ensureClone`, dead ternary) and the rest of
  the CAT findings: other tasks and epics.
