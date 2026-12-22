# US-2440: One publish exclusion rule that ignores case

Epic: [EPIC-252](../../epics/EPIC-252.md). Findings: CAT-B7 and CAT-6 in
[03-catalogs-tools.md](../../reviews/code-review-2026-12-21/03-catalogs-tools.md).

## Goal

A `.env*` path, in any letter case and at any depth, is never published with a board, a toolset or a site extension. The
exclusion and refusal rules live once in `src/shared/catalog/catalog-publish.ts` and are enforced in main-process code
that every publish, push, release and pull-request flow passes through.

## Background

### The bug (confirmed)

1. **Case.** `isDefaultCatalogPublishExcluded` (`src/shared/catalog/catalog-publish.ts`), `isToolsetPublishSecretPath` and
   the site extension predicate (`src/main/catalog/catalog-publish-kinds.ts`) all use `startsWith(".env")`. With
   `core.ignorecase=true` (Windows) `git ls-files --exclude .env*` matches `.ENV`, so it is returned by the `--ignored`
   query in `CatalogPublishFileReview.readReviewRows`, and `list` marks it `included: true` because the predicate does not
   match. It is preselected. Reproduced with a throwaway bare repository: `.ENV`, `Data/` and `x.DB` are returned by the
   ignored query.
2. **Folder with only excluded files (worse than the review states, no case difference needed).** The ignored query uses
   `--directory`, so a folder whose whole content is excluded is returned as one row (`config/` holding only
   `config/.env`; reproduced). The row does not match any pattern, so it is preselected, and
   `CatalogPublishFileReview.walkSelectedDirectory` adds every file in it. Toolsets skip `.env*` there through
   `rejectPath`; **boards and site extensions publish a lower-case `config/.env` by default.** `*.log` and `*.db` files in
   such a folder are published by all three kinds.
3. **No refusal for boards and site extensions.** Their policies have no `rejectPath` and their tree builders no
   `validateSelectedPath`. Ticking a `.env` row, or passing it in `include` (Board Info facade `publish` / `push` /
   `release`, `main.script` `boardPublishService` / `boardReleaseService`), publishes it.
4. **Tracked files.** `CatalogTreeBuilder.snapshotFolder` always re-includes every file tracked under the catalog folder,
   so a `.env` that reached a board or site extension folder earlier is pushed again with its current local content. For
   toolsets `validateSelectedPath` throws even when the user has deleted the local file, so the app offers no way to
   remove it from the catalog.

### Where every publish passes

- Review and selection: `CatalogPublishFileReview.list` / `expandSelection` (one class, used by boards through
  `boardPublishFileReview` and by the other kinds through `reviewFor`).
- Commit content: `CatalogTreeBuilder.buildFolderTree` is the only place that turns local files into git objects for all
  three kinds (`board-tree-builder.ts` delegates to it). `buildCommit` only takes its tree. No `git add` is used.
- Publish (`publishCatalog`), push (`pushCatalogFolderUpdate`), release (`releaseCatalogFolder`), their pull-request
  branches, the "identical content" link and the tag-only release all build the tree through `buildFolderTree` first.

So the builder is the enforcement point and no kind, dialog, facade or script can skip it.

### Other paths checked

- **Symlink / junction:** `walkSelectedDirectory` throws on any symbolic link, `buildFolderTree` refuses a non-regular file
  and a linked parent directory. A link with a harmless name that targets `.env` is therefore refused. No change.
- **Name aliases:** `include` entries must equal a review row, and review, walk and tree names come from git or `readdir`,
  so 8.3 short names cannot be introduced. Trailing dots and spaces are stripped before comparison.
- **Index / disk case differences:** the new predicate ignores case, so either spelling is refused.
- **`.gitignore`:** used only to hide rows; it cannot add a file. `assets/tool-template/.gitignore` ignores `.env`; no
  change. No publish template exists for boards.
- **UI:** `CatalogPublishCoordinator.loadFiles` and `BoardPublishModel.loadFiles` preselect `file.included`. Rows are never
  disabled. No renderer change is needed.

### Install side

`toolset-checkout-policy.ts` (`treeTracksRootDotEnv`, used by install and version switch) protects the local root `.env`
of a toolset: the only file `loadDotEnv` (`src/renderer/api/tools/dotenv.ts`, `fpJoin(toolsetRoot, ".env")`) reads. On
Windows a release with `.ENV` is already refused, because `resolvedPathCompareKey` ignores case there. On Linux it is not
refused; `loadDotEnv` does not read `.ENV` there either.

Persephone reads no `.env` file in a board or a site extension, so they need **no** install-side check.

## Implementation plan

Keep the files' CRLF line endings.

### 1. Rules: `src/shared/catalog/catalog-publish.ts` (owner of every publish path rule)

`DEFAULT_CATALOG_PUBLISH_EXCLUDES` stays the one git pattern list. Replace `isDefaultCatalogPublishExcluded`:

```ts
// before
/** Match the default exclusions at every path depth. */
export function isDefaultCatalogPublishExcluded(relativePath: string): boolean {
    return relativePath.split("/").some((segment) => segment === ".git" || segment === "node_modules" || segment === "data"
        || segment.startsWith(".env") || /\.(?:log|db|sqlite|sqlite3|db-journal|db-wal|db-shm)$/.test(segment));
}
```

```ts
// after
/** Path segments as Windows compares them: either separator, any case, no trailing dots or spaces. */
function publishPathSegments(relativePath: string): string[] {
    return relativePath.split(/[\\/]/).map((segment) => segment.toLowerCase().replace(/[. ]+$/, ""));
}

/** A secrets file or folder. It is never published, for any catalog kind. */
export function isSecretPath(relativePath: string): boolean {
    return publishPathSegments(relativePath).some((segment) => segment.startsWith(".env"));
}

/** The one file Persephone loads secrets from (`loadDotEnv`); a release must not own it. */
export function isDotEnvFileName(name: string): boolean {
    return publishPathSegments(name).join("/") === ".env";
}

export function isGitMetadataPath(relativePath: string): boolean {
    return publishPathSegments(relativePath).includes(".git");
}

export function assertNotSecretPath(relativePath: string): void {
    if (isSecretPath(relativePath)) throw new TypeError(`.env files are never published: ${relativePath}`);
}

/** Match the default exclusions at every path depth. */
export function isDefaultCatalogPublishExcluded(relativePath: string): boolean {
    return isSecretPath(relativePath) || isGitMetadataPath(relativePath)
        || publishPathSegments(relativePath).some((segment) => segment === "node_modules" || segment === "data"
            || /\.(?:log|db|sqlite|sqlite3|db-journal|db-wal|db-shm)$/.test(segment));
}
```

`isDefaultBoardPublishExcluded` and `BOARD_PUBLISH_EXCLUDES` in `shared/board/board-publish.ts` already delegate.

### 2. Review: `src/main/catalog/catalog-publish-review.ts`

- Delete the `CatalogPublishSelectionPolicy` interface. The constructor becomes
  `constructor(private readonly folderLabel: string) {}`; replace `this.policy.folderLabel` with `this.folderLabel`.
- Import `DEFAULT_CATALOG_PUBLISH_EXCLUDES`, `isDefaultCatalogPublishExcluded`, `isSecretPath`, `isGitMetadataPath`,
  `assertNotSecretPath` from the shared module.
- `list`: replace the `.git` test with `isGitMetadataPath(relativePath)`; `included: !isDefaultCatalogPublishExcluded(relativePath)`.
- `readReviewRows`: build `--exclude` arguments from `DEFAULT_CATALOG_PUBLISH_EXCLUDES`.
- `expandSelection`: first statement of the loop is `assertNotSecretPath(relative);` (refuses a path selected by name).
  A directory row becomes:

```ts
else await this.walkSelectedDirectory(location.root.path, relative, selected, !isDefaultCatalogPublishExcluded(relative));
```

- `walkSelectedDirectory(root, directory, selected, skipExcluded)`, inside the loop:

```ts
// before
if (relative.split("/").includes(".git") || this.policy.rejectPath?.(relative)) continue;
// after
// Secrets and git metadata never go in. A folder that is not itself excluded also leaves out excluded content;
// ticking an excluded folder (node_modules, data) takes the rest of it.
if (isSecretPath(entry.name) || isGitMetadataPath(entry.name)
    || (skipExcluded && isDefaultCatalogPublishExcluded(entry.name))) continue;
```

  Pass `skipExcluded` to the recursive call.

### 3. Enforcement: `src/main/catalog/catalog-tree-builder.ts`

- Remove `validateSelectedPath` from `CatalogTreeBuilderPolicy`.
- `buildFolderTree`, in the `for (const relative of files)` loop:

```ts
// before
this.policy.validateSelectedPath?.(relative);
if (relative.split(/[\\/]/).includes(".git")) throw new TypeError("The .git directory cannot be published.");
// after
assertNotSecretPath(relative);
if (isGitMetadataPath(relative)) throw new TypeError("The .git directory cannot be published.");
```

- `snapshotFolder`: delete `this.policy.validateSelectedPath?.(relative);` and use `isGitMetadataPath(relative)` for the
  `.git` skip. Tracked files that exist on disk reach `buildFolderTree` and are refused there; a tracked secret file the
  user deleted locally is removed from the catalog tree, which is the remedy. A `preserved` (skip-worktree) entry keeps the
  blob already in the repository and reads nothing local, so it is not checked.

### 4. Kind adapters

`src/main/catalog/catalog-publish-kinds.ts`: delete `isToolsetPublishSecretPath`, `toolsetPublishSelectionPolicy`,
`siteExtensionPublishSelectionPolicy` and the `CatalogPublishSelectionPolicy` import.

`src/main/catalog/catalog-publish-kind-service.ts`:

- `reviewFor`: `return new CatalogPublishFileReview(kind === "toolset" ? "toolset" : "site extension");`
- `treeBuilder`: delete the `validateSelectedPath` property.
- Delete `selectToolsetSafeFiles` and its comment. Both call sites (`publish`, `release`) become
  `await selectCatalogPublishFiles(location, request.include, descriptor(request.kind).manifestFile, review)`.
- Update the imports.

`src/main/board-catalog/board-publish-review.ts` becomes:

```ts
import { CatalogPublishFileReview } from "../catalog/catalog-publish-review";

export const boardPublishFileReview = new CatalogPublishFileReview("board");
```

### 5. Install side: `src/main/catalog/toolset-checkout-policy.ts`

```ts
// before
return entries.split("\0").filter(Boolean).some((entry) => {
    const separator = entry.indexOf("\t");
    if (separator < 0) return false;
    const entryPath = path.resolve(target.root, entry.slice(separator + 1));
    return resolvedPathCompareKey(entryPath) === resolvedPathCompareKey(path.join(target.root, ".env"));
});
```

```ts
// after (remove the `path` and `resolvedPathCompareKey` imports)
return entries.split("\0").filter(Boolean).some((entry) => {
    const separator = entry.indexOf("\t");
    return separator >= 0 && isDotEnvFileName(entry.slice(separator + 1));
});
```

The install check deliberately uses `isDotEnvFileName`, not `isSecretPath`: it protects the one file that is read and
overwritten, and refusing every `.env*` name would block a hand-published release that ships `.env.example`.

### 6. Guides

- `assets/guides/catalog-repositories.md` ("Publish and release an item"): files and folders whose name starts with
  `.env`, in any letter case, are never published, also when ticked. If the catalog folder already contains one, Push and
  Release are refused until the local file is deleted or renamed.
- `assets/guides/boards/published-boards.md` ("Publishing a board you built") and
  `assets/guides/agents/boards/published-boards.md` (after the `publish` / `push` bullets): one sentence each with the
  same rule.
- `npm run guides:check`.

## Behavior changes

- `.env*` in any case (`.env`, `.ENV`, `.env.example`, `.envrc`, `.env.json`, a folder `.env/`) is refused for boards and
  site extensions when selected, as it already was for toolsets. `.env.example` is not exempted: one rule, no list of
  "safe" names.
- A board or site extension whose catalog folder already tracks such a file cannot be pushed or released while the local
  file exists. Deleting or renaming it removes it from the catalog on the next push.
- A toolset in that state can now be fixed the same way (before, it was refused even after deletion).
- `node_modules`, `data`, `*.log`, `*.db`, `*.sqlite*` are unticked in any case (`Data/`, `X.LOG`).
- Ticking a folder row that is not itself excluded no longer publishes excluded files inside it.
- Linux: a toolset release with a root `.ENV` is now refused.

No English message keys are added or changed. The refusal is a main-process error text, as today, now with the path.
(`tools.catalogPublishEnvExcluded` is unused today and stays as is.)

## UI tests (need `--with git`)

Run: `npm run test:ui -- --area boards/catalog,tools/catalog,browser/site-extensions --with git --test "<name>"`.
Tree assertions use `not.toMatch(/\/\.env/i)` on `git ls-tree -r --name-only`.

1. `tests/boards/catalog/publish-release.test.mjs`, "Board Info publish and release preserve catalog behavior".
   - `makeBoardReady`: replace `.env` with `.ENV`; add `config/.Env.local` (the only file in `config/`), `notes.LOG` and
     `Data/private.txt`.
   - In the review: the `.ENV` row is unticked. Tick it, submit, expect `board-publish-error` to contain
     "never published" and `refs/heads/main` to be unchanged. Untick it and publish.
   - Assert the tree has no `.env` path, no `notes.LOG` and no `Data/private.txt`.
   - In the first Release dialog: tick `.ENV`, submit, expect the same error, no tag; untick and release.
   - Tick a row with a `window.screen.evaluate` that finds the row whose `textContent.trim()` equals the path and clicks
     its `[data-name="board-publish-file"]` (a text selector would also match `config/.Env.local`).
   - Fails without the fix: `.ENV` is preselected, `config/.Env.local` is published, explicit selection succeeds.
2. `tests/tools/catalog/publish-release.test.mjs`, "Tools tab publishes a local toolset ...".
   - Write `.ENV` and `nested/.Env.local` instead of `.env` and `nested/.env.local`; update the existence and row
     assertions. Before the first successful publish, tick `.ENV`, submit, expect "never published" and an unchanged ref,
     then untick.
   - Fails without the fix: both files are published.
3. `tests/browser/site-extensions/catalog-publish.test.mjs`, "Site Extensions tab publishes ...".
   - Add `.ENV`, `config/.env` (only file there) and `Debug.LOG`. Before the successful publish tick `.ENV` (rows are
     `[data-type="catalog-publish-file-row"]`), submit, expect "never published", untick. Assert the published and the
     released trees have none of the three.
   - Fails without the fix: `.ENV` and `config/.env` are published.
4. `tests/tools/catalog/catalog-install.test.mjs`, "refuses a release tree that tracks the root .env": write the tracked
   file as `.ENV`. This locks the case rule; it already passes on Windows without the fix.

## Concerns / Open questions

None open.

- A secret copied into a file with another name cannot be detected; review of the file list remains the user's step.
- Secrets already pushed stay in git history. Removing them and rotating the values is the repository owner's job.

## Acceptance criteria

- [x] `.ENV` and a folder holding only `.env*` files are never preselected into a publish and never arrive in the catalog
      repository, for all three kinds.
- [x] Naming a `.env*` path in any case is refused for publish, push and release, from the dialog and from the facades.
- [x] A tracked `.env*` file present on disk blocks push and release; deleting it removes it from the catalog.
- [x] The patterns are written once and the predicate once, in `shared/catalog/catalog-publish.ts`.
- [x] A toolset release with a root `.ENV` is refused.
- [x] The listed UI tests, `npm run typecheck`, `npm run lint` and `npm run guides:check` pass.

## Files changed

| File | Change |
|------|--------|
| `src/shared/catalog/catalog-publish.ts` | Case-insensitive predicate, `isSecretPath` and sibling rules |
| `src/main/catalog/catalog-publish-review.ts` | Uses the shared rules; refuses named secrets; safe folder walk |
| `src/main/catalog/catalog-tree-builder.ts` | Unconditional refusal when building the tree |
| `src/main/catalog/catalog-publish-kinds.ts` | Remove the duplicate policies |
| `src/main/catalog/catalog-publish-kind-service.ts` | Remove the toolset-only filtering |
| `src/main/board-catalog/board-publish-review.ts` | Single instance of the shared review |
| `src/main/catalog/toolset-checkout-policy.ts` | `isDotEnvFileName` |
| `assets/guides/catalog-repositories.md`, `assets/guides/boards/published-boards.md`, `assets/guides/agents/boards/published-boards.md` | State the rule |
| `integration-test/tests/boards/catalog/publish-release.test.mjs`, `tools/catalog/publish-release.test.mjs`, `tools/catalog/catalog-install.test.mjs`, `browser/site-extensions/catalog-publish.test.mjs` | Extended as above |

No change needed: `src/main/catalog/catalog-publish.ts`, `catalog-release.ts`, `catalog-install-service.ts`,
`src/main/board-catalog/board-publish.ts`, `board-release.ts`, `board-tree-builder.ts`,
`src/shared/board/board-publish.ts`, the renderer publish models, coordinator and dialogs, the script facades, i18n files.
