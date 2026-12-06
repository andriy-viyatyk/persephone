# US-2293: Catalog format rules and source registry

## Goal

Define the shared, pure rules for Git board catalogs and source identity for [EPIC-226](../../epics/EPIC-226.md).

## Background

`src/shared/board/board-data-id.ts` owns `isSafeBoardId()`, which accepts ASCII letters and digits at both ends and letters, digits, dot, underscore or hyphen inside. `boardDataIdFromRoot()` uses the final root segment. `src/shared/board/board-root.ts` handles absolute installed roots, not Git paths. `src/shared/board/board-manifest-schema.ts` owns `parseBoardManifest()`; it is a forgiving normalizer, not a release-version validator.

`src/shared/version-utils.ts` owns `parseVersion()` and `compareVersions(current, latest)`: the latter returns positive when the second argument is newer and currently compares numeric, semver-like components. Preserve its existing callers and permissive compatibility requirements while extending this owner for strict SemVer and prerelease precedence. `src/shared/` is in the strict-null-check gate.

## Implementation Plan

- [x] Add `src/shared/board/catalog-format.ts` owning `Catalog`, `CatalogBoard` and `parseCatalog(text)` with a 1 MiB UTF-8 byte cap and 10,000 board cap. Check size before parsing, schemaVersion exactly `1`, `boards` an array, and each entry an object with string `id` and `path`. Reuse `isSafeBoardId(id)`; cap each id at 255 characters and each path at 1024. Paths use `/` only, have no empty, `.` or `..` segment, leading slash, backslash, colon, control characters or absolute/drive form; final segment equals the exact id. Reject duplicate ids and duplicate paths. Reject the **whole** catalog with a descriptive error on any invalid entry: partial catalogs can silently hide boards or misattribute releases. Empty catalogs are valid. Check UTF-8 length using a browser-safe `TextEncoder`, not Node.
- [x] Add `src/shared/board/catalog-release.ts` owning `parseCatalogReleaseTag(tag, catalogIds)`. For each listed id require the exact `${id}-v` prefix and parse the **entire** remainder using strict SemVer 2.0 core and optional prerelease; reject build metadata for catalog releases so each `(id, version)` has exactly one tag and precedence cannot tie. Enforce no leading zero in numeric core or numeric prerelease identifiers, nonempty ASCII alphanumeric/hyphen prerelease identifiers, and exactly three core components. `foo-v2-v1.0.0` matches `foo-v2` only; malformed, unlisted and prefix-only matches return undefined. No Git glob decides ownership.
- [x] Extend `src/shared/version-utils.ts` as the single version-comparison owner: add strict SemVer parsing and extend `compareVersions(current, latest)` to apply SemVer precedence when both inputs are strict; otherwise retain existing `parseVersion()` numeric fallback and sign convention. Compare arbitrarily long numeric identifiers as digit strings, then prerelease identifiers numerically vs numerically, numeric before nonnumeric, ASCII lexical for nonnumeric, shorter equal-prefix list first; stable beats prerelease. Build metadata is ignored by generic SemVer precedence even though catalog tags reject it. Keep `normalizeVersionRequirement()` and existing loose callers unchanged. `catalog-release.ts` reuses this parser/comparer to select highest valid stable and highest valid prerelease separately; no Git version sort.
- [x] Add `src/shared/board/catalog-source.ts` owning `CatalogSource { url: string; branch: string }`, source validation, normalization and `DEFAULT_CATALOG_SOURCE` (`https://github.com/andriy-viyatyk/persephone-boards`, `main`). There is no shared repository constant today: `src/main/published-boards-service.ts` embeds a raw-content URL, so define the Git URL in shared rather than import main or change the ZIP service. Accept only HTTPS URLs with host and no username/password, query or fragment, and SSH `ssh://[user@]host[:port]/path` or SCP-style `[user@]host:path`; the SSH username is a login identity, not a password. Reject passwords, whitespace/control characters, leading `-`, local paths, `file:`, `ext::`, all other schemes, unsafe/empty hosts and paths, and invalid ports. Preserve case-sensitive repository paths and SSH users; lowercase scheme/host, remove default ports and redundant trailing slash, and canonicalize equivalent SSH forms only where their absolute/relative path semantics agree. Keep `.git` suffix distinct: servers need not treat it as an alias. Validate branch with Git ref-name constraints as a pure shared rule, disallow option-like/empty names and `HEAD`; do not shell-interpolate it. The hash itself belongs to main (US-2294); normalize URL plus exact branch for identity.
- [x] Preserve import boundaries: shared may depend on shared and IPC, never main/renderer; pure board rules stay in `src/shared/board/`. `npm run lint` and `npm run typecheck` (including strictNullChecks) pass.

Example of the intended change:

```ts
// Before: parseInt-based compare treats 1.2.0-beta.1 as numeric pieces.
compareVersions("1.2.0-beta.1", "1.2.0");
// After: > 0; stable is newer, while old loose inputs retain their existing behavior.
```

## Concerns

- No open design decisions remain. Generic compare callers use loose forms; preserve their behavior and manually inspect the existing compatibility and update call sites after extending the comparator.
- Source normalization deliberately avoids assuming that SSH and HTTPS or `.git` aliases identify the same repository; the resulting separate keys are safe and predictable.

## Acceptance Criteria

- Invalid schema, oversize input, bad path, invalid id or duplicate rejects the catalog; valid nested `apps/bar` is accepted only for `bar`.
- Exact tags distinguish `foo` from `foo-v2`, ignore malformed/unlisted tags, and order `1.2.0-beta.1` below `1.2.0`; stable and prerelease selections are independent.
- Validated default and SSH/HTTPS sources work; dangerous transports, embedded HTTPS credentials, passwords and option-like inputs fail. Key inputs are deterministic.
- Shared strict typecheck and lint pass; no tests or test harnesses are added.

## Files Changed

| File | Change |
|---|---|
| `src/shared/board/catalog-format.ts` | New catalog schema and path rules |
| `src/shared/board/catalog-release.ts` | New exact tag matching and selection |
| `src/shared/board/catalog-source.ts` | New source rules and default |
| `src/shared/version-utils.ts` | Extend the existing comparer and add strict parser |
| `src/shared/board/board-data-id.ts`, `src/shared/board/board-root.ts`, `src/shared/board/board-manifest-schema.ts` | No changes; reuse their existing responsibilities |
| `src/main/published-boards-service.ts`, `src/ipc/main/board-handlers.ts`, `window.persephone` | No changes; ZIP path and bridge stay intact |
