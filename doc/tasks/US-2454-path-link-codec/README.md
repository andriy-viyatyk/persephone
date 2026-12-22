# US-2454: One codec for path links

Epic: [EPIC-254](../../epics/EPIC-254.md). Finding: CORE-B13 and CORE-6 in
[04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md).

## Goal

Git Tree, Mneme wiki, board and toolset links work for any folder path. Saved links still open. All `scheme://base64(JSON)`
links share one codec, so a new scheme cannot repeat the bug.

## Background

Confirmed in the code. `btoa()` accepts only code points up to U+00FF. Four encoders pass JSON straight to it.

| File (`src/renderer/content/`) | Scheme | Writes today | Reads today |
|------|--------|--------------|-------------|
| `git-tree-link.ts` | `git-tree://` | Latin-1, no prefix | Latin-1 |
| `mneme-folder-link.ts` | `mneme-folder://` | Latin-1, no prefix | Latin-1 |
| `persephone-board-link.ts` | `persephone-board://` | Latin-1, no prefix | Latin-1 |
| `persephone-toolset-link.ts` | `persephone-toolset://` | Latin-1, no prefix | Latin-1 |
| `folder-editor-link.ts` | `folder-editor://` | UTF-8, no prefix | UTF-8 (fatal) |
| `tree-providers/tree-provider-link.ts` | `tree-category://` | `v1.` + UTF-8 | `v1.` UTF-8, or old Latin-1 |

No other copy exists in `src/`, `scripts/`, `launcher/`, `boards-assets/` or the board templates. The `btoa` / base64 calls
elsewhere (data URLs, certificates, encryption) are not path links.

### What the user sees today (Cyrillic, Greek or CJK path)

| Action | Path | Result |
|--------|------|--------|
| Click `.git` or `.mneme` in Explorer | `ExplorerEditorModel.openItem` → `FileTreeProvider.getNavigationUrl` → `folderEditorLinkFor` | Throws after the row is selected. Nothing opens. A second click returns early. |
| `pages.openFolder(".git")` | `getFolderOpenUrl` | Call rejects with `InvalidCharacterError`. |
| Explorer "Open Board" icon, Boards panel, `boards.openBoard` | `openBoardForPage` / `boards.openBoard` | Throws. Nothing opens. |
| Explorer "Open Toolset" icon, Tools hub | `openToolsetForPage` → `openToolset` | The register dialog works, then nothing opens. |
| Folder rows, folder-editor boards | `encodeCategoryLink`, `encodeFolderEditorLink` | Work already. |

### After the fix: is anything else broken behind the error?

Traced from click to editor and through a restart. No further break was found by reading. The tests prove it.

- The parser (`builtin-schemes.ts` `parseVirtual`) does not read the payload. `canonicalizeScheme` lowercases only the
  scheme name. Nothing calls `new URL` or `decodeURIComponent` on these links. `.` and `/` in a payload are harmless.
- Each `newEditorModel` (`editors/{git-tree,mneme-root,toolset,board}/index.ts`, `category/index.ts`) decodes the link.
- Restore: Git, Mneme, board and toolset restore from plain state (`repoRoot`, `rootFolder`, `boardRoot`, `toolsetRoot`).
  Category decodes `state.filePath`. History decodes `folder-editor://`.
  `descriptor-migrations.ts` `repairBoardLink` **re-encodes every saved board link on every restore**.
- Board files: `board-root-hashes.ts` hashes the UTF-8 root. `serveBoardFile` uses `pathToFileURL`. Both are safe.
- Out of scope: non-ASCII file names in Git working-copy output (MAIN-2, EDT-4, roadmap 2.6). Test repositories here
  keep ASCII file names.

### Where links are compared as strings

`fileIdentity` returns a virtual path unchanged. It is used by `findPageByFilePath`, `PageNavigator` and `PageHistory`.
`recent.add` removes duplicates by exact string. `hrefKey` lowercases on Windows but only compares.
The `matchesNavigationTarget` of Git, Mneme, board and toolset compares decoded roots.

**So the encoder must keep the exact bytes of every link that can exist today.** That is every payload with no character
above U+00FF, not only ASCII. With that rule an `é` path gives the same string before and after the fix, and no
canonicalization is needed. `v1.` is used only where `btoa` throws today, where no saved link can exist.

## Implementation Plan

### 1. New file `src/renderer/content/link-payload.ts` (owner of the payload rule)

No imports. No knowledge of schemes.

```ts
const UTF8_MARK = "v1.";   // "." is not in the base64 alphabet, so the mark is never ambiguous

function utf8Base64(json: string): string { /* TextEncoder, String.fromCharCode loop, btoa */ }

/** Git, Mneme, board, toolset: the saved Latin-1 form while it can hold the text, else `v1.` UTF-8. */
export function encodePathPayload(value: unknown): string {
    const json = JSON.stringify(value);
    return /[^\u0000-\u00ff]/.test(json) ? UTF8_MARK + utf8Base64(json) : btoa(json);
}
/** tree-category: always `v1.` UTF-8. */
export function encodeMarkedPayload(value: unknown): string { return UTF8_MARK + utf8Base64(JSON.stringify(value)); }
/** folder-editor: UTF-8 without a mark. */
export function encodeUtf8Payload(value: unknown): string { return utf8Base64(JSON.stringify(value)); }

/** `unmarked` says how this scheme wrote a payload without `v1.`. Throws on an invalid payload. */
export function decodeLinkPayload(payload: string, unmarked: "latin1" | "utf8"): unknown {
    // "v1." → strip it and decode as UTF-8. Otherwise use `unmarked`.
    // UTF-8 decoding uses new TextDecoder("utf-8", { fatal: true }).
}
```

If the `no-control-regex` lint rule rejects the regex, use a `charCodeAt` loop.

### 2. The six wrappers

Keep every exported name, signature, type guard and `try/catch → null`. Only the body of encode/decode changes.

```ts
// before (git-tree-link.ts; mneme, board and toolset look the same)
return GIT_TREE_PREFIX + btoa(JSON.stringify({ repoRoot }));
return JSON.parse(atob(raw.slice(GIT_TREE_PREFIX.length))) as { repoRoot: string };
// after
return GIT_TREE_PREFIX + encodePathPayload({ repoRoot });
return decodeLinkPayload(raw.slice(GIT_TREE_PREFIX.length), "latin1") as { repoRoot: string };
```

- `folder-editor-link.ts`: `encodeUtf8Payload`, `decodeLinkPayload(..., "utf8")`.
- `tree-provider-link.ts`: `encodeMarkedPayload`, `decodeLinkPayload(..., "latin1")`; delete `UTF8_LINK_PREFIX`.
- Fix the header comments that say "Base64-of-JSON so any path round-trips".

Leave `openToolset()` where it is. CORE-6 suggests moving it, but the bug does not need that.

### 3. Tests first: `integration-test/tests/core/path-links/path-links.test.mjs` (new module)

No module owns link encoding, so it gets its own. Each test makes its folders under `ctx.fixture("us-2454/<case>")`,
removes them first, closes its pages, and restores changed settings and the recent list.
Folder name `U = "Тест Ω 漢字"`. Old-form payloads are built in the test with `Buffer.from(json, "latin1" | "utf8")`.

A fake repository is enough: write `.git/HEAD` (`ref: refs/heads/main\n`) and make `.git/objects`. `isGitRepoDir` needs
nothing else, so no git program and no `git` tag. Set `git.enabled` true. The history view may show an error; the test
asserts only `editor.id` and `repoRoot`. Reuse `tests/helpers/boards.mjs` (`trustFixtureBoard`, `untrustBoard`) and copy
the files of `fixtures/boards/lifecycle/foreign` into `U`. Reuse the toolset manifest shape of `agent-tools.test.mjs`.

| Test name | Steps | Failure without the fix |
|-----------|-------|-------------------------|
| `Git Tree opens from Explorer under a non-Latin-1 path` | `pages.openFile(repo)`; click the `.git` tree row | wait for editor `git-tree` times out |
| `a board opens from the Explorer icon under a non-Latin-1 path` | trust; `pages.openFile(root)`; click `[data-name="explorer-open-board"]`; wait `frameReady`; read `h1` | wait for the board editor times out |
| `openBoard records a v1 link for a non-Latin-1 root and the old form for an é root` | `boards.openBoard` for `U` and for `café`; read `recent.files` | `openBoard(U)` rejects with `InvalidCharacterError` |
| `a toolset opens from the Explorer icon under a non-Latin-1 path` | `pages.openFile(root)`; click `[data-name="explorer-open-toolset"]`; click "Register toolset" | wait for `toolset-view` times out |
| `a wiki folder opens from Explorer under a non-Latin-1 path` (`requires: ["mneme"]`) | enable Mneme on port 17700 as `mneme.test.mjs` does; click the `.mneme` row; read `rootFolder` | wait for `mneme-root` times out |
| `saved unprefixed links still open` | write a `.link.json`, open it, click each item | passes (guard) |
| `path link pages restore after a restart` (`requires: ["launch"]`) | open Git Tree, board, toolset and a subfolder view under `U`, and a board from an old `é` link; `restartApp()`; check each root | fails at the first open |

For the `é` root in test 3 assert the exact string
`"persephone-board://" + Buffer.from(JSON.stringify({ boardRoot }), "latin1").toString("base64")`; for `U` assert the
prefix `persephone-board://v1.`.

The implemented test opens each saved link with `pages.openUrl` (the same pipeline as a link click) instead of
writing a `.link.json`. `folder-editor://` carries only board folder editors (`createEditorFromFolder` rejects a
built-in id), so its case uses `fixtures/boards/extensions/ext-board` with a `folder-target` anchor.
In the restart test the subfolder view is opened from its Explorer row: `pages.openFolder` on a plain folder gives an
empty workspace tab.

`saved unprefixed links still open` covers, for an ASCII folder and an `é` folder: `git-tree`, `mneme-folder`,
`persephone-board`, `persephone-toolset` and `tree-category` (Latin-1), and `folder-editor` (UTF-8). Each case asserts the
exact decoded root or category, so a decoder that reads Latin-1 as UTF-8 fails it. A `mneme-folder://` link opens without
Mneme enabled; assert `rootFolder` only. An untrusted toolset or board link still carries its root; assert the root.
This test passes on the unfixed code. That is expected: it guards the fix.

### 4. Developer docs

- `doc/architecture/folder-structure.md`: add `link-payload.ts` next to the link files.
- `doc/architecture/key-files.md`: add a row "Payload codec of `scheme://base64(JSON)` links".

### Checklist

- [x] Write the test module and run it alone on the unfixed code (`--area core/path-links --with mneme`)
- [x] Add `link-payload.ts`
- [x] Switch the six wrappers
- [x] Run the module again; all pass
- [x] Update the two developer docs

### Test results

Unfixed code: 1 passed (`saved unprefixed links still open`, the guard), 6 failed. Literal lines:

```
openBoard records a v1 link ... Error: Failed to execute 'btoa' on 'Window': The string to be encoded contains characters outside of the Latin1 range. (resolved up to "boards")
path link pages restore after a restart ... Error: Failed to execute 'btoa' on 'Window': The string to be encoded contains characters outside of the Latin1 range. (resolved up to "pages")
Git Tree / board / toolset / wiki from Explorer ... Timed out after 15000 ms waiting for callback (no editor page appears)
Integration tests: 1 passed, 6 failed, 0 skipped.
```

After the fix, twice: `Integration tests: 7 passed, 0 failed, 0 skipped.`

## Concerns (resolved)

- **When to write `v1.`.** Only when a character is above U+00FF. Rejected: "any non-ASCII character". It would change
  `é` links that work today, so a saved link and a new one would differ (two recent entries, no "already open" match,
  and board links rewritten on restore).
- **Old Latin-1 `tree-category://` against a new `v1.` link.** The strings already differ today. Not changed here.
- **Unpaired surrogate in a name.** `JSON.stringify` writes it as the ASCII text `\ud800`, so the payload is plain
  base64, nothing throws and the exact string comes back (checked with `node -e`). Whether Node can then reach such a
  file on disk is outside the codec and was not tested.
- **Damaged payload.** UTF-8 decoding is fatal, so the result is `null`, never another path with replacement characters.
  This is new only for `tree-category://`.
- **Older Persephone versions.** They cannot read a `v1.` Git, Mneme, board or toolset link. They could not make one.
- **`requires: ["mneme"]`.** A wiki folder is claimed only with Mneme enabled, which starts the Mneme program.

## Acceptance Criteria

- Git Tree, wiki, board and toolset open from Explorer under a Cyrillic, Greek and CJK folder, and survive a restart.
- For a path with no character above U+00FF, all six schemes produce the same bytes as before.
- Unprefixed links of all six schemes open the exact saved path.
- Only `link-payload.ts` calls `btoa`/`atob` for path links.
- No new UI text, guide change or `BOARD_BRIDGE_VERSION` bump.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/content/link-payload.ts` | New codec |
| `src/renderer/content/git-tree-link.ts` | Use codec |
| `src/renderer/content/mneme-folder-link.ts` | Use codec |
| `src/renderer/content/persephone-board-link.ts` | Use codec |
| `src/renderer/content/persephone-toolset-link.ts` | Use codec |
| `src/renderer/content/folder-editor-link.ts` | Use codec |
| `src/renderer/content/tree-providers/tree-provider-link.ts` | Use codec |
| `integration-test/tests/core/path-links/path-links.test.mjs` | New tests |
| `doc/architecture/folder-structure.md`, `doc/architecture/key-files.md` | New file entry |

## Files that need no change

All callers keep the same functions and get the same strings for existing paths:

- Encoders: `FileTreeProvider`, `ArchiveTreeProvider`, `ProxyTreeProvider`, `LinkTreeProvider`, `CategoryEditorModel`,
  `GitTreeEditorModel`, `MnemeConfigEditorModel`, `board-lifecycle.ts`, `board-page-router.ts`, `boards.ts`,
  `creatable-items.ts`, `app-startup.ts`, `BoardsPanelEditorModel`, `BoardsSecondaryView`, `BoardInfoEditorModel`,
  Tools hub views, `PageTabsView`, `EditorCategoriesPopoverView`, `TrustedToolsListView`.
- Decoders: `builtin-schemes.ts`, `descriptor-migrations.ts`, `PageHistory.ts`, `BoardEditorModel`, `ToolsetEditorModel`,
  `MnemeRootEditorModel`, `PageTabView`, the editor `index.ts` modules.
- `parsers.ts`, `link-utils.ts`, `href-utils.ts`, `src/main/`, `assets/guides/`.
