# US-2329: `src/main/git/` runner and output parsers; one object-id and source-key rule; every catalog service runs Git through it

**Epic:** [EPIC-235: Main Git plumbing](../../epics/EPIC-235.md)
**Finding:** CAT-3 ([area report 01](../../reviews/refactoring-2026-12/01-board-catalogs.md))
**Status:** Done (EPIC-235, 2026-12-10)
**Order:** first task of the epic. US-2330 (board index store) and US-2331 (tree builder, remote update) build on the
files this task creates; US-2332 is independent.

## Goal

Create `src/main/git/` with one bounded Git runner and the pure output parsers, and make every file under
`src/main/board-catalog/` run Git and read its output through them. Give the object-id rule, the catalog source-key
rule and the two size limits one owner each, so main, renderer and shared code stop spelling them by hand.

## Background

Refactoring guardrails that apply (see [agents-common.md](../../agents-common.md) and review §6): 3 (god files only
shrink; every file here gets shorter), 4 (plans name the owner), 5 (import direction), 8 (a rule used twice gets a
name), 9 (extract on the second copy). No new protocol code is added; the runner is the existing one, extended.

### What exists today (verified in code, 2026-12-10)

**Three ways to run Git** (all end in `catalogGit()` from `src/main/git-binary.ts`, which builds a bundled-Git
simple-git instance; `GIT_INDEX_FILE` and `GIT_NO_LAZY_FETCH` are set from its options):

| Copy | Where | What it adds / lacks |
|------|-------|----------------------|
| `runCatalogGit` | `board-catalog/catalog-git-runner.ts` | `--git-dir` + `--work-tree`, index file, input, deadline, 64 MiB output cap, 256 KiB `gitOutput` error tail |
| `runBounded` | `catalog-repository.ts:72` | cwd = repo (no `--git-dir`), 32 MiB cap (tag listing only), no tail, original error rethrown |
| `withNetworkGit` | `catalog-repository.ts:96` | cwd as given (the parent folder for `clone`), deadline, no cap, no tail |
| inline | `catalog-repository.ts` `fetchMissingBlobs`, `runWithInput`, `binaryWithInput`, `readManifestTexts` | input as a function of args; `git.binaryCatFile` for the Buffer result; bare `git.raw` for everything else |
| inline | `board-publish.ts` `setGitIdentity` (`config --global`), `board-publish-review.ts` `gitIgnoredPaths` (`init --bare`) | call `catalogGit` directly |

Files that already use `runCatalogGit`: `board-checkout.ts`, `board-publish.ts`, `board-release.ts`,
`board-publish-review.ts`, `board-index-location.ts`, `board-index-omissions.ts`, `host-pull-request.ts`. The deadline
constants `CATALOG_FETCH_DEADLINE_MS` / `CATALOG_PUSH_DEADLINE_MS` are imported by `catalog-repository.ts`,
`catalog-service.ts`, `refresh-flow.ts`, `board-checkout.ts`, `board-publish.ts`, `board-release.ts`,
`host-pull-request.ts`.

**simple-git constraint for the Buffer result.** `git.binaryCatFile(options)` runs `git cat-file ...options` (simple-git
prepends `cat-file`). Global flags such as `--git-dir` cannot be placed before it, and `GIT_DIR` is not in the allowed
environment list in `createGit`. Today the batch read therefore works by running with cwd = the bare repo directory
(Git discovers it). The runner keeps exactly that for the Buffer path.

**Object-id rules.** `board-checkout.ts:20`, `board-index-location.ts:7`, `board-publish.ts:26`, `board-release.ts:24`
and `src/shared/board/board-publish.ts:181` use `/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i` (40 or 64). `catalog-repository.ts:17`
(`OBJECT_ID`, 8 uses), its tree-diff metadata regex at `:166`, and the renderer
`board-install-registry.ts:73-74` and `board-published-install.ts:138` use `{40,64}` (also accepts 41 to 63).
`board-checkout.ts:28` wraps its regex as `validObjectId`.

**Source-key rule** `/^[a-f0-9]{16}$/` is spelled at `catalog-service.ts:99,130,142,223`, `catalog-repository.ts:64`,
`result-store.ts:6` (`KEY_PATTERN`, used at `:74`), `source-registry.ts:20` (`KEY_PATTERN`, used at `:38` and `:101`),
`board-checkout.ts:229`, `board-publish.ts:149`, `board-release.ts:196`, and (with `/i`) in the renderer at
`board-install-registry.ts:72`. Keys are produced by `catalogSourceKey()` (`source-registry.ts:27`: sha256 hex, first
16 characters, always lowercase).

**Size limits.** 4 MiB manifest: `board-checkout.ts:21`, `board-publish.ts:27`, `catalog-repository.ts:15`. 1 MiB catalog:
`catalog-format.ts:13` (private `MAX_CATALOG_BYTES`), `catalog-repository.ts:14`, and the literal `1024 * 1024` at
`board-publish.ts:280`.

**Parsers.**

| Parser | Copies |
|--------|--------|
| NUL list | `parseNul` `board-checkout.ts:30`; `nulValues` `board-publish.ts:41`, `board-release.ts:29`, `board-publish-review.ts:10`; inline `tracked.split("\0").filter(Boolean)` `board-index-omissions.ts:13` |
| Tree entry (`<mode> <type> <oid>\t<name>`, one `ls-tree -z` record) | `treeEntry` `board-publish.ts:47`, `board-release.ts:35`; `parseTreeEntry` `catalog-repository.ts:110`; inline `board-checkout.ts:306-309` |
| `cat-file --batch-check` rows | `parseObjectChecks` `catalog-repository.ts:119`; the `/^\S+ blob (\d+)\s*$/` matches `board-checkout.ts:311,315` |
| Empty-tree ids | `EMPTY_TREE_SHA1/SHA256` and `catalogFormatForObjectId` `catalog-repository.ts:19-20,505` |

Differences between the copies (all verified):

- NUL list: the four `parseNul`/`nulValues` copies are identical (`""` gives `[]`, one trailing `""` is dropped). The
  inline one in `board-index-omissions.ts` also drops any empty element in the middle. `ls-files -z` never emits an
  empty path, so the shared function gives the same result there.
- Tree entry: `board-publish.ts` and `catalog-repository.ts` test `!output` first and then strip one trailing NUL;
  `board-release.ts` strips first and then tests. They differ only for the input `"\0"`, which `ls-tree` never
  produces (the publish and catalog copies would throw "malformed", the release copy returns `undefined`).
  **The shared function keeps the release order (strip the NUL, then return `undefined` when nothing is left):** it is
  the more lenient order, so no caller that works today can start to throw. `board-checkout.ts:306` does not call a
  parser: it works on the raw line and throws `Board tree has no ordinary board-manifest.json blob.` when the line is
  empty or lacks a tab; see step 7 for how that message is kept.
- Batch-check rows: `parseObjectChecks` splits `oid type [size]` and keeps a size only when it is all digits. The
  checkout regex accepts exactly `<anything> blob <digits>` for a single input line. For the one object checkout asks
  about, "type is `blob` and size is a number" is the same condition.

**Path containment by hand** (all three are the same shape: `path.resolve` then `path.relative`, reject empty, `..`,
`..<sep>...`, absolute):

- `board-checkout.ts:368-370` `cleanupCreatedInstall`, plus a second ad-hoc check at `:383`
  (`parent.startsWith(location.root.path) && parent !== location.root.path`, which is a string prefix test)
- `board-publish.ts:191-193` `buildFolderTree`
- `board-publish-review.ts:79-81` `walkSelectedDirectory`

`isPathInside(parent, child, options)` is in `src/main/utils.ts:15` and delegates to `isKeyInside` in
`src/shared/path-containment.ts`. The option is `PathContainmentOptions.allowSame`; `allowSame: false` rejects the same
path. Equivalence (checked against `path.relative` semantics): the same path is rejected; `..` segments are normalized
by `path.resolve` inside `comparePathKey`, so an escape is rejected; a name that merely starts with `..` (`..foo`) is
inside in both; Windows compares case-insensitively in both (`path.relative` on win32 and `pathsAreCaseInsensitive =
isWindows`); a different drive gives an absolute `relative` (rejected) and a non-matching key prefix (rejected); a
trailing separator on the root is stripped by `resolvedPathCompareKey`.

**Target built by hand.** `{ repo, root: location.root.path, index }` at `board-checkout.ts:246,260,264`,
`board-publish.ts:317,326`, `board-release.ts:270,338,352`, plus the `{ ..., pin }` variant and the three
`{ repo: temporary.repo, root: temporary.root.path, index: temporary.index }` literals in `board-checkout.ts:143,353`.
`BoardIndexTarget` is declared in both `board-index-location.ts:9` and `board-index-omissions.ts:6`.

### Design decisions (resolves the epic's open points; owners per guardrail 4)

| Rule | Owner | Notes |
|------|-------|-------|
| Run Git (target, deadline, cap, input, tail, Buffer result), deadline constants | `src/main/git/git-runner.ts` | generic; imports only `../git-binary` and `../../shared/utils` |
| Parse Git output (NUL list, tree entry, batch-check rows, empty-tree ids) | `src/main/git/git-output.ts` | pure functions, no imports |
| Object-id rule | `src/shared/git-object-id.ts` (`isGitObjectId`) | shared because the renderer and `shared/board/board-publish.ts` need it; main imports it directly, no re-export |
| Source-key rule | `src/shared/board/catalog-source.ts` (`isCatalogSourceKey`, `assertCatalogSourceKey`) | next to `catalogSourceIdentity`; lowercase only (epic decision) |
| 4 MiB board-manifest limit | `src/shared/board/board-checkout.ts` (`MAX_BOARD_MANIFEST_BYTES`) | that file owns `parseBoardCheckoutManifest`; main already imports from it |
| 1 MiB catalog limit | `src/shared/board/catalog-format.ts` (`MAX_CATALOG_BYTES`, now exported) | same file that enforces it in `parseCatalog` |
| `catalogGitTarget(location)`, `boardIndexTarget(location)`, `BoardIndexTarget` | `src/main/board-catalog/board-index-location.ts` | board rules (pin, root key) stay in board-catalog; US-2330 later folds this file into `board-index-store.ts` |

`src/main/git/` never imports `src/main/board-catalog/` or `src/shared/board/` (epic design). `catalogGitTarget` takes a
structural `{ repo, root: BoardRoot, index }`, so it adds no dependency from `git/` on board code.

## Implementation plan

Do the steps in order; each keeps the app compiling.

### 1. `src/shared/git-object-id.ts` (new)

```ts
const GIT_OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

/** A full Git object id: 40 hex characters (SHA-1) or 64 (SHA-256). Abbreviated or odd-length ids are not ids. */
export function isGitObjectId(value: unknown): boolean {
    return typeof value === "string" && GIT_OBJECT_ID.test(value);
}
```

Returns a plain `boolean` (not a type predicate) on purpose: with a predicate, `if (!isGitObjectId(x)) { ... x ... }`
narrows a `string` to `never` in the false branch.

`typeof value === "string"` is a small tightening: the old `RegExp.test` coerced non-strings (`test(undefined)` tested
the text "undefined" and failed anyway; an array holding a valid id would have passed). No valid caller passes one.

### 2. Shared constants and the source-key rule

- `src/shared/board/catalog-source.ts`, after `catalogSourceIdentity`:

```ts
const CATALOG_SOURCE_KEY = /^[a-f0-9]{16}$/;

/** A catalog source key as produced by `catalogSourceKey` (main): 16 lowercase hex characters. */
export function isCatalogSourceKey(value: unknown): boolean {
    return typeof value === "string" && CATALOG_SOURCE_KEY.test(value);
}

export function assertCatalogSourceKey(value: unknown): void {
    if (!isCatalogSourceKey(value)) throw new TypeError("Invalid catalog source key.");
}
```

- `src/shared/board/catalog-format.ts:13`: `const MAX_CATALOG_BYTES` becomes `export const MAX_CATALOG_BYTES`
  (value unchanged, `1024 * 1024`).
- `src/shared/board/board-checkout.ts`: add `export const MAX_BOARD_MANIFEST_BYTES = 4 * 1024 * 1024;` next to
  `parseBoardCheckoutManifest`. Do not change the parser (US-2332 owns manifest validation). The error strings
  `board-manifest.json exceeds the 4 MiB size limit.` stay as literals at each call site.
- `src/shared/board/board-publish.ts:181` (`boardPullRequestBranch`):

```ts
// before
if (!isSafeBoardId(boardId) || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(commit)) throw new TypeError("Invalid pull-request branch input.");
// after
if (!isSafeBoardId(boardId) || !isGitObjectId(commit)) throw new TypeError("Invalid pull-request branch input.");
```
  plus `import { isGitObjectId } from "../git-object-id";`. `src/shared` is a strict folder; both new shared functions
  are plain and strict-clean.

### 3. `src/main/git/git-runner.ts` (new, replaces `board-catalog/catalog-git-runner.ts`)

Exports (names are final):

```ts
export interface GitTarget {
    repo: string;     // --git-dir; also the process cwd
    root?: string;    // --work-tree; omit for a bare repository
    index?: string;   // GIT_INDEX_FILE; omit when the command needs no index
}

export interface GitRunOptions {
    noLazyFetch: boolean;
    input?: string | Buffer;
    deadlineMs?: number;
    maxOutputBytes?: number;   // default MAX_GIT_OUTPUT_BYTES (64 MiB)
}

export const GIT_FETCH_DEADLINE_MS = 120_000;   // was CATALOG_FETCH_DEADLINE_MS
export const GIT_PUSH_DEADLINE_MS = 300_000;    // was CATALOG_PUSH_DEADLINE_MS

/** Bounded Git against a repository; the mapped (work tree + index) and bare (repo only) cases are one function. */
export function runGit(target: GitTarget, args: string[], options: GitRunOptions): Promise<string>;

/** Bounded Git with no --git-dir: `clone` from the parent folder, `config --global`, `init --bare`. `directory` is the cwd and must exist. */
export function runGitInDirectory(directory: string, args: string[], options: GitRunOptions): Promise<string>;

/** `git cat-file <catFileArgs>` returning raw bytes (for `--batch`). `repoDirectory` is a bare repo and the cwd. */
export function runGitCatFileBinary(repoDirectory: string, catFileArgs: string[], options: GitRunOptions): Promise<Buffer>;

export function gitErrorOutput(error: unknown): string;   // was catalogGitErrorOutput
```

Implementation: one private executor holds the existing body of `runCatalogGit` and the three public functions only
differ in how they pick the cwd, the index file and the call on the simple-git instance. Sketch:

```ts
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_OUTPUT_BYTES = 256 * 1024;

async function execute<T>(cwd: string, indexFile: string | undefined, options: GitRunOptions, binary: boolean,
    invoke: (git: SimpleGit) => Promise<T>): Promise<T> {
    const limit = options.maxOutputBytes ?? MAX_GIT_OUTPUT_BYTES;
    const controller = new AbortController();
    const deadline = options.deadlineMs === undefined ? undefined : setTimeout(() => controller.abort(), options.deadlineMs);
    let outputBytes = 0; let exceeded = false; let outputTail = "";
    try {
        const git = await catalogGit(cwd, {
            ...(indexFile === undefined ? {} : { indexFile }),
            noLazyFetch: options.noLazyFetch, abort: controller.signal,
            ...(options.input === undefined ? {} : { input: () => options.input }),
        });
        git.outputHandler((_command, stdout, stderr) => {
            const count = (chunk: Buffer | string, keepTail: boolean): void => {
                outputBytes += Buffer.byteLength(chunk);
                if (keepTail) outputTail = `${outputTail}${chunk.toString()}`.slice(-MAX_ERROR_OUTPUT_BYTES);
                if (outputBytes > limit && !exceeded) { exceeded = true; controller.abort(); }
            };
            stdout.on("data", (chunk) => count(chunk, !binary));   // a binary stdout is not text; stderr always keeps its tail
            stderr.on("data", (chunk) => count(chunk, true));
        });
        return await invoke(git);
    } catch (error) {
        if (exceeded) throw new Error(`Git output exceeded the ${limit} byte limit.`, { cause: error });
        const failure = new Error(errMessage(error), { cause: error }) as Error & { gitOutput: string };
        failure.gitOutput = outputTail;
        throw failure;
    } finally { if (deadline !== undefined) clearTimeout(deadline); }
}
```

- `runGit`: `execute(target.repo, target.index, options, false, (git) => git.raw([`--git-dir=${target.repo}`, ...(target.root === undefined ? [] : [`--work-tree=${target.root}`]), ...args]))`. Identical argv to today when `root` is set.
- `runGitInDirectory`: `execute(directory, undefined, options, false, (git) => git.raw(args))`.
- `runGitCatFileBinary`: `execute(repoDirectory, undefined, options, true, async (git) => Buffer.from(await git.binaryCatFile(catFileArgs) as Buffer))`. This keeps today's behaviour exactly: cwd discovery of the bare repo, a Buffer result. The runner does **not** decode text, which is what lets `decodeManifest` detect a non-UTF-8 manifest; do not route this through `git.raw`.
- Keep the error shape: `Error(errMessage(error))` with `cause`, plus `gitOutput`; keep `Git output exceeded the N byte limit.` where N is the effective limit (it prints 32 MiB for the tag listing, as `runBounded` did).
- Keep `gitErrorOutput` as it is today (`gitOutput` if present, else `errMessage`).

**Input as a function of args (`fetchMissingBlobs`).** Today it passes
`input: (args) => args.includes("--stdin") ? `${missing.join("\n")}\n` : undefined`. The function form is only a guard:
the single `git fetch ... --stdin` process that simple-git spawns for that `raw` call always contains `--stdin`, so
the function always returned the same text. The runner takes a constant `input` (the existing `() => options.input`
wrapper), so the equivalent is `{ noLazyFetch: true, deadlineMs: GIT_FETCH_DEADLINE_MS, input: `${missing.join("\n")}\n` }`.
No `input` function option is added to the runner.

**Behaviour changes in the runner (the documented ones).**

- `catalog-repository.ts` Git calls now run through the same `execute`: network calls (`clone`, `fetch`) get the 64 MiB
  output cap and errors get the `gitOutput` tail; the tag listing keeps its 32 MiB cap through `maxOutputBytes`.
- Text calls on a repo-only target pass `--git-dir=<repo>` explicitly instead of relying on cwd discovery. For a
  bare catalog clone this is the same repository; for a damaged one Git still reports `not a git repository` /
  `bad config`, which is what `assertHealthy` matches, and it can no longer discover a parent repository by accident.
- The Buffer call (`--batch`) is now capped at 64 MiB. It is already inside a `try` whose `catch` falls back to one
  `cat-file blob <id>` per manifest (each limited to 4 MiB before it is read), so an oversized batch degrades to the
  slower path instead of failing the refresh.

Add `src/main/git/git-runner.ts` imports: `import type { SimpleGit } from "simple-git"`, `catalogGit` from
`../git-binary`, `errMessage` from `../../shared/utils`.

### 4. `src/main/git/git-output.ts` (new, pure)

```ts
export interface GitTreeEntry { mode: string; type: string; object: string; name: string; }
export interface GitObjectCheck { type: string; size?: number; }

/** Split NUL-terminated `-z` output; one trailing terminator is not an element. */
export function parseNulList(output: string): string[] {
    if (!output) return [];
    const values = output.split("\0");
    if (values[values.length - 1] === "") values.pop();
    return values;
}

/** One `ls-tree -z` record (the output of a single-path query); undefined when there is none. */
export function parseTreeEntry(output: string): GitTreeEntry | undefined {
    const record = output.replace(/\0$/, "");
    if (!record) return undefined;
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error("Git returned a malformed tree entry.");
    const [mode, type, object] = record.slice(0, tab).split(" ");
    return { mode, type, object, name: record.slice(tab + 1) };
}

/** `cat-file --batch-check` rows (`<oid> <type> [<size>]`, `<oid> missing`), keyed by the object name Git printed. */
export function parseBatchCheck(output: string): Map<string, GitObjectCheck> {
    const objects = new Map<string, GitObjectCheck>();
    for (const line of output.trim().split(/\r?\n/)) {
        if (!line) continue;
        const [oid, type, size] = line.split(" ");
        objects.set(oid, { type, ...(size && /^\d+$/.test(size) ? { size: Number(size) } : {}) });
    }
    return objects;
}

export const GIT_EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const GIT_EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

/** The empty tree id in the same hash format as `objectId` (64 hex characters means SHA-256). */
export function emptyTreeIdFor(objectId: string): string {
    return objectId.length === 64 ? GIT_EMPTY_TREE_SHA256 : GIT_EMPTY_TREE_SHA1;
}
```

The bodies are the existing ones (`parseNul`, release's `treeEntry`, `parseObjectChecks`, `catalogFormatForObjectId`),
moved without behaviour change. The parsers that stay where they are, because they parse a different shape and have a
single owner: `parseTagOutput` and `parseManifestBatch` and `parseTreeDiffOutput` and `parseBoardTreeChecks` in
`catalog-repository.ts`; the fixed-width `%x00` record loops in `board-checkout.ts` `listCommits` / `listBranches`.

### 5. `board-catalog/board-index-location.ts` (owner of the target helpers)

```ts
// before
import { runCatalogGit } from "./catalog-git-runner";
const OBJECT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;
export interface BoardIndexTarget { repo: string; root: string; index: string; pin: string; }

// after
import { runGit, type GitTarget } from "../git/git-runner";
import { isGitObjectId } from "../../shared/git-object-id";
export interface BoardIndexTarget { repo: string; root: string; index: string; pin: string; }   // the only declaration

/** The Git target for a mapped board root: catalog clone, board folder as work tree, private index. */
export function catalogGitTarget(location: { repo: string; root: BoardRoot; index: string }): GitTarget {
    return { repo: location.repo, root: location.root.path, index: location.index };
}

/** `catalogGitTarget` plus the installed pin, for index and pin operations. */
export function boardIndexTarget(location: { repo: string; root: BoardRoot; index: string; pin: string }): BoardIndexTarget {
    return { repo: location.repo, root: location.root.path, index: location.index, pin: location.pin };
}
```
`BoardRoot` is already imported there as a type. In `resolveBoardIndexPin`: `runCatalogGit(` becomes `runGit(`, and
`!OBJECT_ID.test(commit) || !OBJECT_ID.test(treeHash)` becomes `!isGitObjectId(commit) || !isGitObjectId(treeHash)`.

### 6. `board-catalog/board-index-omissions.ts`

Delete the local `BoardIndexTarget`; `import { type BoardIndexTarget } from "./board-index-location";`. Replace
`runCatalogGit` with `runGit` (import from `../git/git-runner`). The inline parse:

```ts
// before
const paths = tracked.split("\0").filter(Boolean);
// after
const paths = parseNulList(tracked);
```
Nothing else in this file changes (US-2330 merges it into the store). `board-index-location.ts` imports no omissions
code, so there is no cycle.

### 7. `board-catalog/catalog-repository.ts`

Remove: the `SimpleGit` import, `catalogGit` import, `OBJECT_ID`, `EMPTY_TREE_*`, `MAX_CATALOG_BYTES`,
`MAX_MANIFEST_BYTES`, `NETWORK_DEADLINE_MS`, `run`, `runBounded`, `withNetworkGit`, `runWithInput`, `binaryWithInput`,
`parseTreeEntry`, `parseObjectChecks`, `catalogFormatForObjectId`, and the local `/^[a-f0-9]{16}$/` check. Keep
`MAX_TAG_OUTPUT_BYTES` (a repository-specific cap).

Imports added: `runGit`, `runGitInDirectory`, `runGitCatFileBinary`, `GIT_FETCH_DEADLINE_MS`, `type GitTarget` from
`../git/git-runner`; `parseTreeEntry`, `parseBatchCheck`, `emptyTreeIdFor` from `../git/git-output`;
`isGitObjectId` from `../../shared/git-object-id`; `assertCatalogSourceKey` from `../../shared/board/catalog-source`
(joins the existing `isValidCatalogBranch` import); `MAX_CATALOG_BYTES` from `../../shared/board/catalog-format`
(joins `parseCatalog`); `MAX_BOARD_MANIFEST_BYTES` from `../../shared/board/board-checkout`.

```ts
// before
export function catalogRepositoryDirectory(key: string): string {
    if (!/^[a-f0-9]{16}$/.test(key)) throw new TypeError("Invalid catalog source key.");
    return path.join(getDataFolder(), "board-sources", key, "catalog.git");
}
// after
export function catalogRepositoryDirectory(key: string): string {
    assertCatalogSourceKey(key);
    return path.join(getDataFolder(), "board-sources", key, "catalog.git");
}
```

One local helper replaces the three private runners (the `noLazyFetch: true` that every call passed is the default
here):

```ts
function local(target: GitTarget, args: string[], options: Omit<GitRunOptions, "noLazyFetch"> = {}): Promise<string> {
    return runGit(target, args, { noLazyFetch: true, ...options });
}
const repoTarget = (key: string): GitTarget => ({ repo: catalogRepositoryDirectory(key) });
```

Call-site mapping (each keeps its arguments):

| Today | After |
|-------|-------|
| `withNetworkGit(parent, ["clone", ...], deadlineMs)` (two places) | `runGitInDirectory(parent, ["clone", ...], { noLazyFetch: true, deadlineMs })`; `deadlineMs` defaults to `GIT_FETCH_DEADLINE_MS` where `NETWORK_DEADLINE_MS` was the default |
| `withNetworkGit(repoPath, ["fetch", ...], deadlineMs)` (four places) | `local({ repo: repoPath }, ["fetch", ...], { deadlineMs })` with the same default |
| `const git = await catalogGit(repoPath, ...); run(git, [...])` in `preparePublishTip`, `prepareBoardBranch`, `assertHealthy`, `readSnapshot` | `local({ repo: repoPath }, [...])`; drop the `git` locals |
| `runBounded(key, [...for-each-ref...], MAX_TAG_OUTPUT_BYTES)` | `local(repoTarget(key), [...], { maxOutputBytes: MAX_TAG_OUTPUT_BYTES })` |
| `this.runWithInput(key, args, input, prefix?)` | `local(target, args, { input })` |
| `this.binaryWithInput(key, ["--batch"], input)` | `runGitCatFileBinary(catalogRepositoryDirectory(key), ["--batch"], { noLazyFetch: true, input })` |
| `Buffer.from(await git.binaryCatFile(["blob", objectId]) as Buffer)` | `runGitCatFileBinary(catalogRepositoryDirectory(key), ["blob", objectId], { noLazyFetch: true })` |
| `OBJECT_ID.test(x)` (8 places incl. `parseBoardTreeChecks`) | `isGitObjectId(x)` |
| `MAX_CATALOG_BYTES` (private) | the imported shared constant |
| `MAX_MANIFEST_BYTES` | `MAX_BOARD_MANIFEST_BYTES` (the message `${MAX / (1024 * 1024)} MiB` stays) |
| `catalogFormatForObjectId(tags[0].commit)` | `emptyTreeIdFor(tags[0].commit)` |
| `parseObjectChecks(...)` | `parseBatchCheck(...)` |

`fetchMissingBlobs` takes a target instead of a `prefix` array, because the runner owns the `--git-dir` /
`--work-tree` flags:

```ts
// before
async fetchObjectBlobs(key, objectIds, worktreePath?) {
    const prefix = worktreePath === undefined ? [] : [`--git-dir=${catalogRepositoryDirectory(key)}`, `--work-tree=${worktreePath}`];
    await this.fetchMissingBlobs(key, objectIds, prefix);
}
// after
async fetchObjectBlobs(key, objectIds, worktreePath?) {
    await this.fetchMissingBlobs({ repo: catalogRepositoryDirectory(key), ...(worktreePath === undefined ? {} : { root: worktreePath }) }, objectIds);
}
private async fetchMissingBlobs(target: GitTarget, objectIds: string[], deadlineMs = GIT_FETCH_DEADLINE_MS): Promise<void> {
    if (objectIds.length === 0) return;
    const checks = parseBatchCheck(await local(target, ["cat-file", "--batch-check"], { input: `${objectIds.join("\n")}\n` }));
    const missing = objectIds.filter((oid) => checks.get(oid)?.type === "missing");
    if (missing.length === 0) return;
    await local(target, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--no-tags", "--no-write-fetch-head",
        "--recurse-submodules=no", "origin", "--stdin"], { deadlineMs, input: `${missing.join("\n")}\n` });
}
```
`readSnapshot` calls `this.fetchMissingBlobs(repoTarget(key), [..], deadlineMs)`. The runner prepends the global
options, so the argv order (`--git-dir`, `--work-tree`, then `-c ...`, then `fetch`) is the same as before.
The tree-diff metadata regex at `:166` becomes field checks that use the shared rule:

```ts
// before
const match = /^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]{40,64}) ([a-f0-9]{40,64}) ([A-Z][0-9]*)$/i.exec(metadata);
if (!match) throw new Error("Git returned a malformed tree diff entry.");
entries.push({ mode: match[2], objectId: match[4], name: ... });
// after
const fields = metadata.split(" ");   // :<old mode> <new mode> <old oid> <new oid> <status>
if (fields.length !== 5 || !/^:[0-7]{6}$/.test(fields[0]) || !/^[0-7]{6}$/.test(fields[1])
    || !isGitObjectId(fields[2]) || !isGitObjectId(fields[3]) || !/^[A-Z][0-9]*$/i.test(fields[4])) {
    throw new Error("Git returned a malformed tree diff entry.");
}
entries.push({ mode: fields[1], objectId: fields[3], name: ... });
```
(The `/i` on the status keeps the old regex's case-insensitive match.) This is the only place the object id is part of
a larger pattern; splitting is exact because the fields are single-space separated and contain no spaces.

### 8. `board-catalog/board-checkout.ts`

- Delete `OBJECT_ID`, `MAX_MANIFEST_BYTES`, `validObjectId`, `parseNul`. Imports: `runGit`, `GIT_FETCH_DEADLINE_MS`
  from `../git/git-runner`; `parseNulList`, `parseTreeEntry`, `parseBatchCheck`, `type GitObjectCheck` from
  `../git/git-output`; `isGitObjectId`; `isCatalogSourceKey` (joins the `catalog-source` import);
  `MAX_BOARD_MANIFEST_BYTES` (joins the `shared/board/board-checkout` import); `isPathInside` from `../utils`;
  `catalogGitTarget`, `boardIndexTarget` from `./board-index-location`.
- `validObjectId(x)` (9 call sites: lines 200, 219, 278, 287, 295, 299, 304, 309, 336) becomes `isGitObjectId(x)`;
  `parseNul(...)` (5 sites) becomes `parseNulList(...)`.
- `location()` (`:229`): `!/^[a-f0-9]{16}$/.test(request.sourceKey)` becomes `!isCatalogSourceKey(request.sourceKey)`; the message stays `Invalid board checkout request.`
- Targets: `runBounded` and `networkRaw` become

```ts
private async runBounded(location: BoardLocation, noLazyFetch: boolean, args: string[], input?: string): Promise<string> {
    return runGit(catalogGitTarget(location), args, { noLazyFetch, ...(input === undefined ? {} : { input }) });
}
private async networkRaw(location: BoardLocation, args: string[]): Promise<string> {
    return runGit(catalogGitTarget(location), args, { noLazyFetch: true, deadlineMs: GIT_FETCH_DEADLINE_MS });
}
```
  `currentCheckout` passes `boardIndexTarget(location)` to `resolveBoardIndexPin`; the two `markBoardIndexOmissions({ repo: temporary.repo, root: temporary.root.path, index: temporary.index }, ...)` calls pass `catalogGitTarget(temporary)`.
- Manifest lookup in `resolve()` (the inline tree-entry and `/^\S+ blob (\d+)\s*$/` code):

```ts
// before
const manifestLine = await this.raw(location, true, ["ls-tree", "-z", treeHash, "--", "board-manifest.json"]);
const tab = manifestLine.indexOf("\t");
const [mode, type, blobId] = manifestLine.slice(0, tab).split(" ");
if (tab < 0 || !["100644", "100755"].includes(mode) || type !== "blob" || !validObjectId(blobId)) throw new Error("Board tree has no ordinary board-manifest.json blob.");
let sizeText = await this.rawInput(location, true, ["cat-file", "--batch-check"], `${blobId}\n`);
let sizeMatch = /^\S+ blob (\d+)\s*$/.exec(sizeText);
if (!sizeMatch && fetchManifest && ref.kind !== "release") { ...fetch...; sizeText = ...; sizeMatch = ...; }
if (!sizeMatch) { if (fetchManifest) throw new Error("board-manifest.json is unavailable locally."); return { commit, treeHash, version, ...(tag ? { tag } : {}) }; }
if (Number(sizeMatch[1]) > MAX_MANIFEST_BYTES) throw new Error("board-manifest.json exceeds the 4 MiB size limit.");

// after
const entry = parseTreeEntry(await this.raw(location, true, ["ls-tree", "-z", treeHash, "--", "board-manifest.json"]));
if (!entry || !["100644", "100755"].includes(entry.mode) || entry.type !== "blob" || !isGitObjectId(entry.object)) throw new Error("Board tree has no ordinary board-manifest.json blob.");
const blobId = entry.object;
const blobSize = async (): Promise<number | undefined> => {
    const check: GitObjectCheck | undefined = parseBatchCheck(await this.rawInput(location, true, ["cat-file", "--batch-check"], `${blobId}\n`)).get(blobId);
    return check?.type === "blob" ? check.size : undefined;
};
let size = await blobSize();
if (size === undefined && fetchManifest && ref.kind !== "release") { ...same fetch...; size = await blobSize(); }
if (size === undefined) { if (fetchManifest) throw new Error("board-manifest.json is unavailable locally."); return { commit, treeHash, version, ...(tag ? { tag } : {}) }; }
if (size > MAX_BOARD_MANIFEST_BYTES) throw new Error("board-manifest.json exceeds the 4 MiB size limit.");
```
  Messages are unchanged for every output Git can produce. Only a line with no tab at all (never emitted by
  `ls-tree -z`) now gives `Git returned a malformed tree entry.` instead of the "no ordinary blob" text.
  `.get(blobId)` is safe because `blobId` comes from `ls-tree` (lowercase) and `--batch-check` prints the same name.
- `cleanupCreatedInstall` containment:

```ts
// before
const target = path.resolve(location.root.path, relativePath);
const relative = path.relative(location.root.path, target);
if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
...
while (parent.startsWith(location.root.path) && parent !== location.root.path) {
// after
const target = path.resolve(location.root.path, relativePath);
if (!isPathInside(location.root.path, target, { allowSame: false })) continue;
...
while (isPathInside(location.root.path, parent, { allowSame: false })) {
```
  The `while` condition is a second hand-written containment test (string prefix, case-sensitive, accepts a sibling
  `<root>2`); `target` is already inside the root, so the loop walks up to the root exactly as before and stops there.
  `path` stays imported (other uses).
- `listBranches`: `validObjectId(commit)` becomes `isGitObjectId(commit)`.

### 9. `board-catalog/board-publish.ts`

- Delete `OBJECT_ID`, `MAX_MANIFEST_BYTES`, `nulValues`, `treeEntry`, the `catalogGit` import. Imports: `runGit`,
  `runGitInDirectory`, `gitErrorOutput`, `GIT_PUSH_DEADLINE_MS`; `parseNulList`, `parseTreeEntry`; `isGitObjectId`;
  `isCatalogSourceKey`; `MAX_BOARD_MANIFEST_BYTES`; `MAX_CATALOG_BYTES`; `isPathInside` from `../utils`;
  `catalogGitTarget`, `boardIndexTarget`.
- Replace: `nulValues(` with `parseNulList(` (2), `treeEntry(` with `parseTreeEntry(` (4), `OBJECT_ID.test(x)` with
  `isGitObjectId(x)` (6 sites: 219 twice, 223, 229, 239, 258, 269), `catalogGitErrorOutput` with `gitErrorOutput`,
  `CATALOG_PUSH_DEADLINE_MS` with `GIT_PUSH_DEADLINE_MS`.
- `location()` (`:149`): `!isCatalogSourceKey(request.sourceKey)`; message unchanged.
- `readCatalogAtTip` (`:280`): `Number(check) > MAX_CATALOG_BYTES` (replaces the literal `1024 * 1024`).
- `setGitIdentity`:

```ts
// before
const git = await catalogGit(process.cwd(), { noLazyFetch: true });
await git.raw(["config", "--global", "user.name", identity.name]);
await git.raw(["config", "--global", "user.email", identity.email]);
// after
await runGitInDirectory(process.cwd(), ["config", "--global", "user.name", identity.name], { noLazyFetch: true });
await runGitInDirectory(process.cwd(), ["config", "--global", "user.email", identity.email], { noLazyFetch: true });
```
- `run()` (public, keeps its signature for now; US-2331 restructures): `runGit(catalogGitTarget(location), args, { noLazyFetch, ...(input === undefined ? {} : { input }), ...(deadlineMs === undefined ? {} : { deadlineMs }) })`.
- `refreshAndLink` passes `boardIndexTarget(location)` to `installBoardIndexAndPin`.
- `buildFolderTree` containment:

```ts
// before
const fullPath = path.resolve(location.root.path, relative);
const rel = path.relative(location.root.path, fullPath);
if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new TypeError(`Unsafe publish path "${relative}".`);
// after
const fullPath = path.resolve(location.root.path, relative);
if (!isPathInside(location.root.path, fullPath, { allowSame: false })) throw new TypeError(`Unsafe publish path "${relative}".`);
```

### 10. `board-catalog/board-release.ts`

- Delete `OBJECT_ID`, `nulValues`, `treeEntry`. Imports: `runGit`, `gitErrorOutput`, `GIT_PUSH_DEADLINE_MS`;
  `parseNulList`, `parseTreeEntry`; `isGitObjectId`; `isCatalogSourceKey`; `catalogGitTarget`, `boardIndexTarget`.
- Replace `nulValues(` (5), `.map(treeEntry)` / `treeEntry(` (2) with the shared parsers; `OBJECT_ID.test(` (4: lines
  52, 197 twice, 320) with `isGitObjectId(`; `CATALOG_PUSH_DEADLINE_MS` with `GIT_PUSH_DEADLINE_MS`;
  `catalogGitErrorOutput` with `gitErrorOutput`.
- `location()` (`:196`): `!isCatalogSourceKey(request.sourceKey)` (message `Invalid board push request.` unchanged).
- `run()` (`:351`) becomes `runGit(catalogGitTarget(location), args, { noLazyFetch, ...(deadlineMs === undefined ? {} : { deadlineMs }) })`.
- `baseCommit` and `link` pass `boardIndexTarget(location)` instead of the hand-built `{ repo, root, index, pin }`.

### 11. `board-catalog/board-publish-review.ts`

- Delete `nulValues` and the `catalogGit` import; import `parseNulList`, `runGit`, `runGitInDirectory`, `isPathInside`.
- `runCatalogGit(target, ...)` becomes `runGit(target, ...)` (3 calls; the `{ repo, root, index }` literals stay as they
  are: the review builds a throwaway index in a temp folder, not a `BoardLocation`, so `catalogGitTarget` does not apply).
- `gitIgnoredPaths`: replace the `catalogGit` + `git.raw(["init", "--bare", gitDirectory])` pair with
  `await runGitInDirectory(gitDirectory, ["init", "--bare", gitDirectory], { noLazyFetch: true });` (the old
  `indexFile` option only set `GIT_INDEX_FILE`, which `init` ignores).
- `walkSelectedDirectory` containment:

```ts
// before
const contained = path.relative(root, absolute);
if (!contained || contained === ".." || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) throw new TypeError("Selected path escapes the board root.");
// after
if (!isPathInside(root, absolute, { allowSame: false })) throw new TypeError("Selected path escapes the board root.");
```

### 12. Remaining board-catalog files

- `host-pull-request.ts`: `import { GIT_PUSH_DEADLINE_MS, runGit } from "../git/git-runner";` and the credential call
  becomes `runGit({ repo: input.gitDirectory }, ["credential", "fill"], { noLazyFetch: true, input: ..., deadlineMs: GIT_PUSH_DEADLINE_MS })`.
  The old target passed `--work-tree=<git dir>` and a made-up `credential-index` path; `credential fill` reads only the
  repository config, so the repo-only target is equivalent (listed as a review risk below).
  The `AbortSignal.timeout(CATALOG_PUSH_DEADLINE_MS)` uses `GIT_PUSH_DEADLINE_MS`.
- `catalog-service.ts`: import `GIT_PUSH_DEADLINE_MS` from `../git/git-runner` (`:18`, used at `:255`). Key checks:
  `:99` `assertCatalogSourceKey(key);` (message identical: `Invalid catalog source key.`); `:130`
  `if (!isCatalogSourceKey(key) || typeof enabled !== "boolean")`; `:142`
  `if (!isCatalogSourceKey(key) || (direction !== "up" && direction !== "down"))`; `:223`
  `!isCatalogSourceKey(entry.name)`. Add `assertCatalogSourceKey`, `isCatalogSourceKey` to the existing
  `../../shared/board/catalog-source` import. The other messages stay.
- `refresh-flow.ts`: `CATALOG_FETCH_DEADLINE_MS` becomes `GIT_FETCH_DEADLINE_MS` imported from `../git/git-runner`
  (`:10`, used at `:144`, `:148`).
- `result-store.ts`: delete `KEY_PATTERN` (`:6`); `storeFor` (`:74`) becomes `assertCatalogSourceKey(key);`; import it
  with the existing `parseCatalogSource` import.
- `source-registry.ts`: delete `KEY_PATTERN` (`:20`); `:38` `!isCatalogSourceKey(entry.key)`; `:101`
  `if (!isCatalogSourceKey(key)) return undefined;`. Import `isCatalogSourceKey` with the existing `catalog-source` import.

### 13. Renderer

- `src/renderer/api/boards/board-install-registry.ts:72-74`:

```ts
// before
if (typeof entry.source !== "string" || !/^[a-f0-9]{16}$/i.test(entry.source)
    || typeof entry.commit !== "string" || !/^[a-f0-9]{40,64}$/i.test(entry.commit)
    || typeof entry.treeHash !== "string" || !/^[a-f0-9]{40,64}$/i.test(entry.treeHash)) return false;
// after
if (typeof entry.source !== "string" || !isCatalogSourceKey(entry.source)
    || typeof entry.commit !== "string" || !isGitObjectId(entry.commit)
    || typeof entry.treeHash !== "string" || !isGitObjectId(entry.treeHash)) return false;
```
  Imports: `isCatalogSourceKey` joins the existing `../../../shared/board/catalog-source` import (`:21`);
  `import { isGitObjectId } from "../../../shared/git-object-id";`.
- `src/renderer/api/boards/board-published-install.ts:138`: `&& isGitObjectId(release.commit);` with
  `import { isGitObjectId } from "../../../shared/git-object-id";`.
- Tightening to state in the epic notes at completion: an `installedBoards.json` entry whose `source` has uppercase
  hex, or whose commit/tree has 41 to 63 characters, is now invalid and is dropped by the existing
  `isValidEntry` filter. Persephone never writes such values (`catalogSourceKey` is lowercase; Git ids are 40 or 64).
  Main already refused an uppercase key, so such an entry could not have worked.

### 14. Delete `src/main/board-catalog/catalog-git-runner.ts`

After steps 5 to 13 nothing imports it. Check with
`rg "catalog-git-runner|runCatalogGit|catalogGitErrorOutput|CATALOG_(FETCH|PUSH)_DEADLINE_MS" src` (expect no matches).

### 15. Strict folder list

Run `npm run typecheck` with `"src/main/git"` temporarily added to `strictDirectories` in
`scripts/typecheck-strict.mjs`. The two files are small and use `unknown` and optional properties explicitly, and the
script checks only diagnostics located in listed folders, so they are expected to pass. If there are zero errors,
keep the entry (add it after `"src/ipc"`); if not, fix the declared types first (guardrail 7), and only if a fix
would change a runtime condition leave the folder out and record the reason in the epic notes. `src/main/git` does not
match `src/main/git-binary.ts` or `git-service.ts` (the script matches by directory).

### 16. Verification

1. `npm run typecheck` and `npm run lint` (the import zones for `src/main` must pass).
2. Greps, all expected empty: `rg "a-f0-9\]\{(40|16)" src --glob "!src/main/session-src-protocol.ts"` (the
   `isGitObjectId` and `isCatalogSourceKey` definitions are the only allowed matches), `rg "\{40,64\}" src`,
   `rg "catalogGit" src/main/board-catalog`, `rg "nulValues|parseNul\b|treeEntry\(|OBJECT_ID|validObjectId|MAX_MANIFEST_BYTES = |KEY_PATTERN" src/main`
   (`parseTreeEntry` and `MAX_BOARD_MANIFEST_BYTES` are the only allowed owners).
3. Live check in the running dev Persephone through MCP (no unit tests; per the project rule): refresh the default
   catalog source (clone/fetch/tag listing/batch manifest read all run through the runner); install one release of a
   published board and then a specific commit (both go through `resolve`); open the Publish file review for a local
   board; run Push on a board with no changes. `cleanupCreatedInstall` only runs when an install fails; verify it by
   reading.
   Do not run `setGitIdentity` live: it writes the user's global Git config. Verify it by reading.

## Concerns / Open questions

All resolved; recorded here so the reviewer knows the intent.

1. **Buffer path keeps cwd discovery.** simple-git's `binaryCatFile` prepends `cat-file`, so `--git-dir` cannot go
   first. `runGitCatFileBinary` takes the bare repo directory as cwd, exactly what the code does today. The text runs
   use `--git-dir`. Both address the same directory.
2. **Output cap on network calls.** `clone` and `fetch` now have the 64 MiB cap. With `-q` or no TTY they print little;
   a blob-less fetch prints nothing near that. The cap exists to stop runaway output, and the epic asks for it
   (finding CAT-3: "no output cap and no `gitOutput` tail").
3. **Error identity.** Errors from `catalog-repository.ts` used to be the original simple-git error; they are now a new
   `Error` with the same `message`, a `cause` and a `gitOutput` tail. Everything downstream reads `errMessage(error)`
   (`assertHealthy` regexes, `classifyCatalogError`, `board-publish-review.ts` `exit code 1`), so classification is
   unchanged. Nothing checks `instanceof GitError` (grep confirmed).
4. **`isGitObjectId` rejects 41 to 63 characters.** Safe: Git writes only 40 or 64. See step 13 for the persisted-file
   effect.
5. **Source-key checks keep their own messages.** Only the three pure checks use `assertCatalogSourceKey`; the combined
   checks (`Invalid catalog enable operation.`, `Invalid board push request.` and so on) keep their text, because
   `isCatalogSourceKey` returns a boolean.
6. **`BoardIndexTarget` and the target helpers live in `board-index-location.ts`** rather than a new module, so
   US-2330 has one file to fold into `board-index-store.ts` and this task creates no short-lived module.
7. **Out of scope (other tasks, do not start):** the board index store (US-2330); tree builder, push-with-retry,
   restructuring Publish/Push/Release, and the duplicated temp-index naming `${index}.${pid}.${Date.now()}.*`
   (US-2331); release-manifest validation and Git version compare (US-2332); `boardBranchRef`, `catalogRefreshFlow`,
   `ensureClone`, `CatalogService` guards, error-code lists (roadmap 2.1). `simple-git` in `src/main/git-service.ts`
   stays.
8. **Documentation at completion** (not part of the implementation): `/document` updates `doc/architecture/key-files.md`
   (the rows at `:727` and `:729` name `catalog-git-runner.ts`) and `doc/architecture/folder-structure.md` (new
   `src/main/git/` folder). No user-facing text changes, so no translations and no `/userdoc` changes.

## Risk areas for the reviewer

Read these after implementation, against this document:

- `src/main/git/git-runner.ts`: `execute`'s tail handling for the binary run (stdout must not be decoded into the
  tail), the `--git-dir` / optional `--work-tree` argv, and that a missing `index` sets no `GIT_INDEX_FILE`.
- `catalog-repository.ts` `fetchMissingBlobs` and `readManifestTexts`: argv order (`--git-dir`, `--work-tree`, `-c`,
  `fetch`), the constant `input`, and that a failing `--batch` still falls back to per-blob reads and a non-UTF-8
  manifest still reports `board-manifest.json is not valid UTF-8.` (the Buffer must not pass through a string).
- `board-checkout.ts` `resolve()`: the rewritten manifest-size lookup (a missing blob must still trigger the lazy
  fetch for non-release refs and still throw `board-manifest.json is unavailable locally.`), and `cleanupCreatedInstall`
  (only files that match their index blob are removed; empty parent folders removed bottom-up; the root only when
  `removeRoot`).
- `host-pull-request.ts`: the repo-only credential target (credential helper config is still read).
- The tree-diff field parsing in `parseTreeDiffOutput`.
- Anything under `src/main/board-catalog/` that still imports `../git-binary` (there must be none).

## Acceptance criteria

- [x] `src/main/git/git-runner.ts` and `src/main/git/git-output.ts` exist with the exports listed above;
      `src/main/board-catalog/catalog-git-runner.ts` is deleted.
- [x] No file under `src/main/board-catalog/` imports `catalogGit` or `../git-binary`; `catalog-repository.ts`,
      `board-publish.ts` (`setGitIdentity`), `board-publish-review.ts` and `host-pull-request.ts` run Git through the
      runner.
- [x] `catalog-repository.ts` has no private runner (`run`, `runBounded`, `withNetworkGit`, `runWithInput`,
      `binaryWithInput`); the tag listing keeps its 32 MiB cap; the manifest batch read still yields bytes, and a
      non-UTF-8 manifest is still reported per release.
- [x] `isGitObjectId` is the only object-id test in `src` (main, renderer and shared); `isCatalogSourceKey` /
      `assertCatalogSourceKey` the only source-key test; `src/main/session-src-protocol.ts` untouched.
- [x] The 4 MiB manifest limit is defined once (`MAX_BOARD_MANIFEST_BYTES`) and the 1 MiB catalog limit once
      (`MAX_CATALOG_BYTES`, exported); no `1024 * 1024` or `4 * 1024 * 1024` literals remain in `board-catalog/`.
- [x] One `parseNulList`, one `parseTreeEntry`, one `parseBatchCheck`, one empty-tree helper; no copies remain.
- [x] `catalogGitTarget` and `boardIndexTarget` replace every hand-built `{ repo, root: ...root.path, index }` for a
      `BoardLocation`/`PublishLocation`; `BoardIndexTarget` is declared once.
- [x] The three hand-written containment checks (and the `startsWith` loop in `cleanupCreatedInstall`) use
      `isPathInside(root, candidate, { allowSame: false })`.
- [x] `src/main/git` is in the strict list of `scripts/typecheck-strict.mjs`, or the epic notes say why not.
- [x] `npm run typecheck` and `npm run lint` pass; the live checks in step 16 behave as before.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/git-object-id.ts` | New: `isGitObjectId` |
| `src/shared/board/catalog-source.ts` | Add `isCatalogSourceKey`, `assertCatalogSourceKey` |
| `src/shared/board/catalog-format.ts` | Export `MAX_CATALOG_BYTES` |
| `src/shared/board/board-checkout.ts` | Add `MAX_BOARD_MANIFEST_BYTES` |
| `src/shared/board/board-publish.ts` | `boardPullRequestBranch` uses `isGitObjectId` |
| `src/main/git/git-runner.ts` | New: `GitTarget`, `GitRunOptions`, `runGit`, `runGitInDirectory`, `runGitCatFileBinary`, `gitErrorOutput`, `GIT_FETCH_DEADLINE_MS`, `GIT_PUSH_DEADLINE_MS` |
| `src/main/git/git-output.ts` | New: `parseNulList`, `parseTreeEntry`, `parseBatchCheck`, `emptyTreeIdFor`, empty-tree constants, `GitTreeEntry`, `GitObjectCheck` |
| `src/main/board-catalog/catalog-git-runner.ts` | Deleted |
| `src/main/board-catalog/board-index-location.ts` | Runner and object-id imports; add `catalogGitTarget`, `boardIndexTarget`; keep the single `BoardIndexTarget` |
| `src/main/board-catalog/board-index-omissions.ts` | Import `BoardIndexTarget`, `runGit`, `parseNulList`; drop the local interface |
| `src/main/board-catalog/catalog-repository.ts` | Remove the private runners and parsers; use runner, parsers, shared rules and limits |
| `src/main/board-catalog/board-checkout.ts` | Runner, parsers, `isGitObjectId`, `isCatalogSourceKey`, target helpers, `isPathInside`, limit constant |
| `src/main/board-catalog/board-publish.ts` | Same; `setGitIdentity` and the catalog limit literal |
| `src/main/board-catalog/board-release.ts` | Same |
| `src/main/board-catalog/board-publish-review.ts` | Runner, `parseNulList`, `isPathInside`, `runGitInDirectory` for `init --bare` |
| `src/main/board-catalog/host-pull-request.ts` | Runner import, repo-only target, renamed deadline |
| `src/main/board-catalog/catalog-service.ts` | Renamed deadline import; four source-key checks |
| `src/main/board-catalog/refresh-flow.ts` | Renamed deadline import |
| `src/main/board-catalog/result-store.ts` | `assertCatalogSourceKey`; drop `KEY_PATTERN` |
| `src/main/board-catalog/source-registry.ts` | `isCatalogSourceKey`; drop `KEY_PATTERN` |
| `src/renderer/api/boards/board-install-registry.ts` | `isCatalogSourceKey`, `isGitObjectId` in `isValidEntry` |
| `src/renderer/api/boards/board-published-install.ts` | `isGitObjectId` in `isValidExplicitRelease` |
| `scripts/typecheck-strict.mjs` | Add `src/main/git` (if it reports zero errors) |

### Files that need NO changes

- `src/main/git-binary.ts`: `catalogGit` stays the single place that builds the bundled-Git instance (its version
  compare belongs to US-2332).
- `src/main/git-service.ts`: the working-copy `simple-git` usage is unrelated.
- `src/main/session-src-protocol.ts`, `board-storage.ts`, `clipboard-service.ts`, `mcp/private-session-endpoints.ts`,
  `BoardPageStateStore.ts`: their 64-hex values are unrelated handles and hashes.
- `src/main/utils.ts` and `src/shared/path-containment.ts`: `isPathInside` and `allowSame` already exist.
- `src/main/board-catalog/board-branch-ref.ts`, `catalog-operation-queue.ts`, `catalog-scheduler.ts`: no Git plumbing.
- `src/shared/board/catalog-release.ts`, `catalog-error.ts`, `catalog-result.ts`: no object-id or key rules.
- The rest of the renderer (`board-git-catalog.ts`, `board-git-install.ts`, `board-git-adoption.ts`, and so on) derive
  or pass keys and ids but never validate them by pattern.
- Persisted formats and wire results: `refresh.json`, `board-catalog-sources.json`, `installedBoards.json`, the
  `catalog.git/board-index/<sha256(root key)>` layout, and the ref namespaces are untouched.
