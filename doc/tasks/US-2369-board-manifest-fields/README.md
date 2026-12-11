# US-2369: Board manifest script fields in one table

**Epic:** [EPIC-242](../../epics/EPIC-242.md) · **Finding:** SCR-9 in
[06-scripting-ai-vision.md](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md) · **Priority:** P2 · **Effort:** S

## Goal

The script-visible board manifest fields are declared once, in one ordered table in
`board-manifest-projection.ts`. `projectBoardManifest` (the `IBoardManifest` that `app.boards` / `BoardEditorFacade.getManifest()`
return) and Board Info `properties` (`IBoardInfoProperties`) both get their manifest fields from that table, and there is
exactly one `copyDefined`. Agent-visible behaviour, including JSON key order of both outputs, is unchanged.

## Background

### Owner and reuse (guardrail 4)

- **Owner of the rule "which manifest fields scripts see, and how each is copied":**
  `src/renderer/scripting/api-wrapper/board-manifest-projection.ts` (already the owner; `doc/architecture/key-files.md:306`).
  The new table lives there.
- **Reused helpers (no new ones):** `BoardGrant.from(...).clone()` (`src/shared/board/board-grant.ts`),
  `isBoardEditorKind` (`src/shared/board/board-manifest-schema.ts`), and the existing nested projectors
  `projectBoardContentProvider`, `projectBoardCapability`, `projectBoardLinkHandler`, `projectBoardSetting`,
  `projectBoardSecondaryView` in the same file.
- **`BoardInfoEditorFacade` keeps owning** only the facts that are not manifest fields: `manifestVersion`, permission
  lines (`boardPermissionLines`), `proposedPermissions*`, `permissionChanges`, `permissionChangePending`,
  `bridgeCompatibilityReason`, `registrationIssues`, `root`, `trusted` (`boardRegistry.isTrusted`), `isCatalogInstall`, and
  the catalog fields.
- Guardrail 8/12 from the review do not apply (no new rule, no platform branch).

### Current state (verified in code)

`board-manifest-projection.ts` lists the fields four times:

1. `type BoardManifestFieldsSource` (`Partial<Pick<NormalizedBoardManifest, ...27 keys>>`).
2. `projectBoardManifest`: two `copyDefined(fields, [...])` key lists plus `schemaVersion` and `version`.
3. `projectBoardManifestFields`: 27 `if (...) Object.assign(copy, {...})` lines, in order.
4. `copyDefined` (private, module bottom).

`BoardInfoEditorFacade.ts` re-lists the order in the `properties` getter (nine `copyDefined` calls) and defines its own private
`copyDefined` (identical body, near line 113). A field added to the projection does not reach Board Info unless a
second list is edited.

Consumers (grep over `src`, `scripts`, `doc`): `projectBoardManifest` is used only by
`BoardEditorFacade.ts:265` (`getManifest`, import at `:57`); `projectBoardManifestFields` only by
`BoardInfoEditorFacade.ts` (import `:25-27`, use in `get properties`). The nested projectors are exported but used only
inside `board-manifest-projection.ts` (re-check with grep before editing; do not change their signatures).
`scripts/*` does not mention the projection.

### Recorded key orders (code-derived; not verified live)

`IBoardManifest` from `projectBoardManifest` (a key appears only when defined):

```
schemaVersion, name, description, author, repository, version,
standalone, minAppVersion, permissions, minBridgeVersion, service,
singleInstance, singleInstanceMasks,
contentProviders, capabilities, linkHandlers, settings,
fileMasks, browserUrlMasks, contentMasks, folderMasks, folderEditorMasks, folderEditorPriority,
editorPriority, editorName, editorKind, editorSources,
secondaryViews, guides
```

Board Info `properties` (`IBoardInfoProperties`):

```
name (always), description, author, repository,
manifestVersion,
permissions, permissionLines, proposedPermissions, proposedPermissionLines, permissionChanges, permissionChangePending,
standalone, singleInstance, singleInstanceMasks, minAppVersion, minBridgeVersion, service,
bridgeCompatibilityReason,
fileMasks, browserUrlMasks, contentMasks, folderMasks, folderEditorMasks, folderEditorPriority,
editorPriority, editorName, editorKind, editorSources,
contentProviders, capabilities, linkHandlers, settings, secondaryViews, guides,
registrationIssues,
root, trusted, isCatalogInstall, catalogId, sourceKey, sourceDisplayName, sourceUrl, sourceBranch, installedVersion, missing
```

Differences that a single order cannot absorb: in the manifest `permissions` sits between `minAppVersion` and
`minBridgeVersion`, `singleInstance*` come after `service`, and the declaration arrays (`contentProviders` ... `settings`)
come before the masks; Board Info puts `singleInstance*` before `minAppVersion`, the masks before the declaration
arrays, and interleaves its own extras at three points (after `repository`, after `service`, after `guides`).
`version` is manifest-only (`BoardPropsInfo` has no `version`; it has `manifestVersion`). `permissions` is emitted in both,
but Board Info builds it in its own block with `permissionLines`.

The server was not queried: a dev Persephone was not used for this document. The acceptance steps below capture the before
and after values live.

### Design: one table, manifest order, with a Board Info slot per entry

The table is in **manifest order** (so `projectBoardManifestFields` iterates it directly). Each entry also declares, in a
required `info` property, either `null` (not emitted by the shared Board Info projection) or `{ segment, rank }`, its place
in Board Info's order: three **segments** separate by the places where Board Info inserts its own extras; `rank` is the
global Board Info order (sorted once at module load). Required `info` means a new table entry cannot compile without a
decision about Board Info, which is the drift SCR-9 describes. Board Info order is therefore declared once, next to
the field, not in a second list.

Segments: `identity` (before `manifestVersion` / permission extras), `limits` (before `bridgeCompatibilityReason`), `claims`
(before `registrationIssues` / `root`).

## Implementation plan

All edits are in two files. No behaviour change; no new files.

### 1. `src/renderer/scripting/api-wrapper/board-manifest-projection.ts`

- [x] Add `"version"` to the `BoardManifestFieldsSource` pick (type only; `NormalizedBoardManifest.version?: string`).
  Keep the `Partial<Pick<...>>` alias; it remains the source-shape contract (a plain structural type that both
  `NormalizedBoardManifest` and `BoardPropsInfo` satisfy).
- [x] Add the table type and table (before the projection functions):

```ts
type BoardManifestScriptKey = keyof BoardManifestFieldsSource;
type BoardInfoSegment = "identity" | "limits" | "claims";

interface IBoardManifestScriptField {
    readonly key: BoardManifestScriptKey;
    /** Returns the script-facing copy, or undefined to omit the key. */
    readonly project: (source: BoardManifestFieldsSource) => unknown;
    /** Board Info `properties` placement, or null when Board Info does not take this key from the table. */
    readonly info: { readonly segment: BoardInfoSegment; readonly rank: number } | null;
}
```

  Helper builders in the file (private, one line each) keep the table readable; each returns an `IBoardManifestScriptField`
  and uses exactly today's tests:
  `stringField(key, info)` (`typeof v === "string" ? v : undefined`), `booleanField` (`typeof === "boolean"`),
  `numberField` (`typeof === "number"`), `listField` (`v !== undefined ? [...v] : undefined`),
  `mappedField(key, info, mapper)` (`v !== undefined ? v.map(mapper) : undefined`), plus inline entries for
  `singleInstance` (`source.singleInstance` as is, `!== undefined`), `permissions`
  (`BoardGrant.from(v).clone()` when `!== undefined`), `editorKind` (`isBoardEditorKind(v) ? v : undefined`),
  `editorSources` (`"local" | "any"` only), `guides` (as is when `!== undefined`).

  Table order (this is the manifest order) and Board Info slots (rank is the Board Info position):

| # | key | info |
|---|-----|------|
| 1 | name | identity, 1 |
| 2 | description | identity, 2 |
| 3 | author | identity, 3 |
| 4 | repository | identity, 4 |
| 5 | version | null (manifest only) |
| 6 | standalone | limits, 5 |
| 7 | minAppVersion | limits, 8 |
| 8 | permissions | null (Board Info builds it with its lines) |
| 9 | minBridgeVersion | limits, 9 |
| 10 | service | limits, 10 |
| 11 | singleInstance | limits, 6 |
| 12 | singleInstanceMasks | limits, 7 |
| 13 | contentProviders | claims, 21 |
| 14 | capabilities | claims, 22 |
| 15 | linkHandlers | claims, 23 |
| 16 | settings | claims, 24 |
| 17 | fileMasks | claims, 11 |
| 18 | browserUrlMasks | claims, 12 |
| 19 | contentMasks | claims, 13 |
| 20 | folderMasks | claims, 14 |
| 21 | folderEditorMasks | claims, 15 |
| 22 | folderEditorPriority | claims, 16 |
| 23 | editorPriority | claims, 17 |
| 24 | editorName | claims, 18 |
| 25 | editorKind | claims, 19 |
| 26 | editorSources | claims, 20 |
| 27 | secondaryViews | claims, 25 |
| 28 | guides | claims, 26 |

  Ranks run 1..26 contiguously over the non-null entries (limits 5-10, claims 11-26). A one-line comment above the table
  states: "Array order is the `IBoardManifest` key order; `info.rank` is the Board Info `properties` key order. Both are
  agent-visible JSON order." Per-entry mapper: `contentProviders` -> `projectBoardContentProvider`, `capabilities` ->
  `projectBoardCapability`, `linkHandlers` -> `projectBoardLinkHandler`, `settings` -> `projectBoardSetting`,
  `secondaryViews` -> `projectBoardSecondaryView`. These functions are declared below the table with `function`
  declarations (hoisted), so the table may reference them.

- [x] Replace the two projection functions. **Before** (`projectBoardManifest`, lines ~44-59):

```ts
return {
    schemaVersion: manifest.schemaVersion,
    ...copyDefined(fields, ["name", "description", "author", "repository"]),
    ...(typeof manifest.version === "string" ? { version: manifest.version } : {}),
    ...copyDefined(fields, [ /* 23 keys */ ]),
} as IBoardManifest;
```

  **After:**

```ts
export function projectBoardManifest(manifest: NormalizedBoardManifest): IBoardManifest | undefined {
    if (typeof manifest.schemaVersion !== "number") return undefined;
    return { schemaVersion: manifest.schemaVersion, ...projectBoardManifestFields(manifest) } as IBoardManifest;
}

/** Project the table fields in manifest order. */
export function projectBoardManifestFields(source: BoardManifestFieldsSource): Partial<BoardManifestFieldsSource> {
    return projectFields(BOARD_MANIFEST_SCRIPT_FIELDS, source);
}

/** Board Info order: the table fields that Board Info takes from the table, grouped by where Board Info's own extras go. */
export function projectBoardInfoFieldSegments(source: BoardManifestFieldsSource): Record<BoardInfoSegment, Partial<BoardManifestFieldsSource>> {
    return {
        identity: projectFields(BOARD_INFO_SEGMENT_FIELDS.identity, source),
        limits: projectFields(BOARD_INFO_SEGMENT_FIELDS.limits, source),
        claims: projectFields(BOARD_INFO_SEGMENT_FIELDS.claims, source),
    };
}

function projectFields(fields: readonly IBoardManifestScriptField[], source: BoardManifestFieldsSource): Partial<BoardManifestFieldsSource> {
    const copy: Partial<BoardManifestFieldsSource> = {};
    for (const field of fields) {
        const value = field.project(source);
        if (value !== undefined) Object.assign(copy, { [field.key]: value });
    }
    return copy;
}
```

  `BOARD_INFO_SEGMENT_FIELDS` is a module constant built once from the table: for each of the three segments,
  `BOARD_MANIFEST_SCRIPT_FIELDS.filter(f => f.info?.segment === segment).sort((a, b) => a.info!.rank - b.info!.rank)`
  (write it without `!`: filter with a small type guard or map to `{ field, rank }` first). The old `projectBoardManifest`
  call kept `schemaVersion` first and `version` after `repository`; `version` is now table entry 5, so the order is preserved.

- [x] Export the single `copyDefined` (change `function copyDefined` at the bottom to `export function copyDefined`;
  keep its body and generic signature). `projectBoardManifest` no longer uses it; Board Info does (for `manifestVersion`,
  `permissionChangePending`, `bridgeCompatibilityReason`, and the catalog fields).
- [x] Do not change the nested projector signatures, `projectBoardCapability` etc., or `cloneJson`.

### 2. `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts`

- [x] Delete the local `copyDefined` function (lines ~113-119).
- [x] Imports: `import { copyDefined, projectBoardInfoFieldSegments } from "./board-manifest-projection";` (replace the
  `projectBoardManifestFields` import).
- [x] Rewrite the `properties` getter. **After** (same key order as the recorded one):

```ts
get properties(): IBoardInfoProperties | undefined {
    const properties = this.editor.state.get().props;
    if (!properties) return undefined;
    const { identity, limits, claims } = projectBoardInfoFieldSegments(properties);
    return {
        name: properties.name,
        ...identity,
        ...copyDefined(properties, ["manifestVersion"]),
        ...(properties.permissions !== undefined
            ? {
                permissions: BoardGrant.from(properties.permissions).clone(),
                permissionLines: projectPermissionLines(properties.permissions),
            }
            : {}),
        ...(properties.proposedPermissions !== undefined
            ? { proposedPermissions: ..., proposedPermissionLines: ... }   // unchanged
            : {}),
        ...(properties.permissionChanges !== undefined ? { /* unchanged */ } : {}),
        ...copyDefined(properties, ["permissionChangePending"]),
        ...limits,
        ...copyDefined(properties, ["bridgeCompatibilityReason"]),
        ...claims,
        ...(properties.registrationIssues !== undefined ? { /* unchanged */ } : {}),
        root: properties.root,
        trusted: properties.missing ? false : boardRegistry.isTrusted(properties.root),
        isCatalogInstall: properties.isCatalogInstall,
        ...copyDefined(properties, ["catalogId", "sourceKey", "sourceDisplayName", "sourceUrl", "sourceBranch", "installedVersion", "missing"]),
    };
}
```

  Equivalence notes: `name: properties.name` first, then `...identity` re-assigns `name` only when it is a string (same value
  as the old `projected.name ?? properties.name`); the key stays first. `permissions` was `projected.permissions ??
  clone(properties.permissions)` and `projected.permissions` is that same clone whenever it is defined, so the direct clone is
  identical. Keep the unchanged blocks byte-for-byte (copy from the current file).

### 3. Docs (done by `/document` at completion, not now)

- `doc/architecture/scripting.md` (~line 781) says Board Info properties are projected through `projectBoardManifest()`;
  change to the table-based wording. `doc/architecture/key-files.md:306` stays correct.

## Concerns

- **Board Info order cannot be derived from the manifest order** (they differ, see above); hence the `info` slot per entry.
  The alternative, re-ordering Board Info to match the manifest, would change visible JSON key order and was rejected by the
  epic policy. If the owner later accepts a reorder, `info` and the segment function disappear and Board Info spreads
  `projectBoardManifestFields` once.
- **Hand-numbered ranks.** Mitigation: `info` is required on every entry (compile error for a new field); ranks are checked
  by the live key-order comparison in the acceptance criteria.
- **No `BOARD_BRIDGE_VERSION` bump** (confirmed: no `window.persephone` change; the `.d.ts` types
  `IBoardManifest` in `src/renderer/api/types/board-editor.d.ts` and `IBoardInfoProperties` in
  `src/renderer/api/types/board-info-editor.d.ts` are not edited because the output shape and optionality are unchanged).
- **`scripts/describe-tables-check.mjs`** (part of `npm run lint`) compares descriptor tables with facade class members, namespace
  interfaces and call-policy keys. It does not read the projection file, `properties` getter internals or module-level
  functions, so it is not affected. Run `npm run lint` anyway.
- Typing: `project` returns `unknown` and `projectFields` assigns via `Object.assign`, as the current code does; no new casts
  beyond the existing `as IBoardManifest`.

## Acceptance criteria

- [x] `board-manifest-projection.ts` has exactly one ordered field table; no other list of the script-visible manifest keys
  exists in `board-manifest-projection.ts` or `BoardInfoEditorFacade.ts` (apart from the `copyDefined` calls for Board Info's own
  extras).
- [x] `copyDefined` is defined once (exported from the projection file); `BoardInfoEditorFacade.ts` imports it.
- [x] Before/after live comparison (use the dev Persephone; one board with all fields, one minimal board): run
  `JSON.stringify(Object.keys(await boards...getManifest()))` for a board page (`pages[i].editor.getManifest()`) and
  `Object.keys(editor.properties)` for a Board Info page of an installed catalog board, a local board and a board with a
  pending permission change; capture before the change and after, and compare the key arrays and the full JSON. They must be identical
  (including key order and omitted keys). If a live check is not possible, say "not verified live".
  Result (2026-12-11): `getManifest()` identical for 7 open boards (12–17 keys each); Board Info `properties` identical
  for the local Demo Board with a pending permission change. A catalog-installed board's Board Info was not verified live
  (its extra keys come after the table segments and were not touched).
- [x] `npm run typecheck` and `npm run lint` pass (describe-tables check included).
- [x] No change to any `.d.ts` under `src/renderer/api/types/`, to descriptor text, or to `BOARD_BRIDGE_VERSION`.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/scripting/api-wrapper/board-manifest-projection.ts` | Add `BOARD_MANIFEST_SCRIPT_FIELDS` table, `projectBoardInfoFieldSegments`, `projectFields`; shrink `projectBoardManifest` / `projectBoardManifestFields`; export `copyDefined` |
| `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` | Remove local `copyDefined`; `properties` getter uses the segments |
| `doc/architecture/scripting.md` | Wording fix at completion (`/document`) |

## Files that need NO change

- `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` (calls `projectBoardManifest`, signature unchanged).
- `src/renderer/api/types/board-editor.d.ts`, `src/renderer/api/types/board-info-editor.d.ts` (shape unchanged).
- `src/shared/board/board-manifest-schema.ts`, `src/shared/board/board-grant.ts`,
  `src/renderer/editors/board-info/BoardInfoEditorModel.ts` (`BoardPropsInfo` is still structurally accepted by `BoardManifestFieldsSource`).
- `scripts/describe-tables-check.mjs`, `doc/architecture/key-files.md`, `BOARD_BRIDGE_VERSION`, guides in `assets/guides/`.
