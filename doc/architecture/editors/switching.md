# Editor resolution and switching

Which editor opens a file or folder, and how a page changes its editor. Boards that claim files are in [custom-editor boards](custom-editor-boards.md).

## Owner-Orchestrated Switching

Editor switching is initiated by the owner (the page), not by the editor itself. `PageModel.switchMainEditor(newEditorId)` — implemented in [`editor-switch.ts`](../../../src/renderer/editors/base/editor-switch.ts), reached through a thin dynamic-import delegate on the page — resolves the catalog candidate and runs the first matching strategy (see [Editor Switching](#editor-switching)). The host-transfer strategy creates the new editor via `editorRegistry.createEditor` and hands it the old one:

```typescript
const newEditor = await editorRegistry.createEditor(newEditorId);
await transferHostInto(page, oldEditor, newEditor);   // switchFrom → restore → setMainEditor
```

`transferHostInto` (`editors/base/host-transfer.ts`) is the only owner of that sequence. A failure
before the install gives the host back to the old editor and disposes the new one without letting it
write into the document.

A new editor that is loaded after a wait is installed by the same file. `installLoadedEditor`
disposes it when the page closed or got another main editor meanwhile (`transferHostInto` ends with
it). Rebuild-over-file and the folder strategies, which load a new editor instead of transferring a
host, go through `replaceMainEditor`: it asks to leave the old document and loads, and when that
document changed during the load it disposes the new editor, asks and loads again.

For non-text editors (Image, Browser, etc.) without `CONTENT_HOST_TRAIT`, there is no host to transfer — switching builds the target over the file path (`rebuildOverFileStrategy`).

When the **source** is host-less but the **target** is a built-in file editor, a plain create+swap is not enough — the target has no host to adopt and its `switchFrom` would have nothing to build over. This happens when switching back from the Board Info install page ("+"), or from the host-less Archive viewer that claims zip-based files (`.xlsx`/`.docx`/`.pptx`). In that case `switchMainEditor` dispose-and-rebuilds the target over the file (`createEditorFromFile(filePath, …)`), reading the source editor's `filePath` (which host-less editors like Archive expose via a getter override). The Board Info target itself is exempt — its tolerant `switchFrom` captures the source's `filePath` so the install page can still match catalog editors and keep the file name.

Folder editors are a second host-less switching case. `category-view`, `git-tree`, and
`mneme-root` expose a verified `folderAnchor` and return the registered folder candidates for
that directory from `findCompatibleEditors()`. When switching between those candidates, the
switcher asks the target module's `newEditorModelForFolder(anchorFolder)` factory to preserve
the editor-specific interpretation of the same directory. Switching to Folder View builds its
category link from the page's matching Explorer provider, preserving the provider type and
source URL needed by the category editor; a self-rooted file provider is the fallback outside
Explorer pages. An editor whose marker no longer resolves simply has no compatible folder
switch options.

Trusted or bundled boards can join this host-less folder family independently of their file association. A
board declares `folderEditorMasks` to match the folder itself and optional `folderEditorPriority`
to compete for the default folder editor; these fields are a separate manifest axis from
`folderMasks`, which only narrows file associations. The merged folder resolver compares trusted
board claims with the built-in resolver (strictly-greater priority; built-ins win ties), while the
switch list keeps built-ins first and appends matching board candidates in registry order. A resolved
board uses the generic `folder-editor://` link, which carries `{ editorId, anchorFolder }` as
UTF-8-safe base64 JSON; its lifecycle path validates the current trusted claim before constructing
the board.

## Editor Resolution

When a file is opened:

```
File path → editorRegistry.resolve(filePath) → EditorModule → createEditor() / newEditorModel(filePath) → Render
```

`resolve` uses the `file` matcher axis and chooses the highest nonnegative tier; equal tiers keep
registration order. Named tiers are defined once in `editor-matchers.ts`: Monaco's file fallback
is 0, Markdown's default is 10, specialized file names are 20, exclusive viewers are 100, and
`tree-category://` pseudo-paths are 200. Markdown sits at 10 because Persephone is used far more
as a documentation *viewer* than as a Markdown editor, and its extension set comes from the shared
Monaco language table (`getLanguageByExtension`). Content detection does not affect file-open
resolution.

All editor registration is in `/src/renderer/editors/register-editors.ts`; matcher rules are in
`/src/renderer/editors/base/editor-matchers.ts`. `EditorMatcher` has one contract: optional
`file`, `language`, `content`, `folder`, and `host` rules. An absent tier means no claim. Language
results can separately express support without a switch offer or reject a language. The
`EditorRegistry.QUERY_RULES` table declares each query's axes, score direction, selection and tie
rule; `rank()` evaluates the matcher rules and owns the single stable sort.

The query rules preserve the distinct callers: file open sorts file claims descending and selects the
first; language switch sorts language tiers ascending; preview excludes Monaco, requires a language
tier and rejects files that fail an existing file matcher, then selects the last ascending result;
language validation falls back only on explicit `valid: false`; folder open selects the first
highest-tier claim and folder switch returns all claims ascending.

Folder matchers are synchronous: Category View claims every directory at tier 0, while Git Tree
and Mneme claim enabled, marker-verified `.git` and `.mneme` directories at tier 20. The marker
probe is isolated in `/src/renderer/editors/base/folder-markers.ts` because the registry contract
is synchronous. `resolveForFolder` selects the highest tier, with registration order breaking
ties; `getFolderEditors` returns all claimants in ascending tier order.

The Git Tree view remembers its column order/width layout and bottom-panel height through
the global UI-preference cache. The editor model keeps page-local state for the current instance;
the view seeds only missing values for a newly opened page and writes settled splitter values after
a moved gesture.

`FileTreeProvider` uses the resolved id and its optional `folderIcon` metadata for tree rows,
while `folder-editor-link.ts` maps the id and
anchor to the existing category, Git Tree, or Mneme link scheme.

## Editor Switching

`EditorCatalog` composes the built-in registry with registered `EditorSource`s. The built-in
source adapts registry resolution and candidates; `BoardEditorSource` keeps trust and manifest
matching in the board module. The catalog selects a resolution by strict priority comparison
(built-in wins an exact tie) and composes switch candidates in source-registration order, removes
duplicate IDs, includes the current editor if needed, and moves the install action to the end.
The board source is registered by the renderer startup table before page restore.

Text-bearing editors (those with `contentHost` + `CONTENT_HOST_TRAIT`) support switching views (e.g., JSON text -> Grid view):

```typescript
// Get candidates for the active editor and its page context
const candidates = editorCatalog.switchCandidates(editor);
if (candidates.length > 1) {
    // Render switch buttons in the toolbar
}
```

`PageModel.switchMainEditor(newEditorId)` resolves the catalog candidate, then dispatches to the
first matching registered `EditorSwitchStrategy`. Base strategies handle folder factories,
content-host transfer, and rebuild-over-file; Board Info, Category, and Board modules register
their own strategies. Strategy ordering preserves special-case precedence, including Board Info
before generic file rebuilds. Host transfer still uses `switchFrom(oldEditor)` (see
[Owner-Orchestrated Switching](#owner-orchestrated-switching)).

For a text-host page, the built-in source starts with `model.findCompatibleEditors()`, which calls
`editorRegistry.findEditorsAccepting(host)`. The registry supplies the live host language and its
file path, falling back to the title when there is no path. The `host-switch` query ranks the
`host`, `file`, `language`, and `content` axes using the first matching axis tier, then sorts
descending; ties keep registration order. This lets language-only editors appear on extensionless
or untitled pages while filename-gated editors retain their safeguards. Monaco's host tier is 50,
Git Diff's host tier is 25 only when `gitRepo` is set, specialized file tiers are 20, language
switch tiers are 10, and detected content is 60. Thus a content-detected Log View precedes Monaco.

Because the toolbar observes `host.state`, including language and git detection, its candidates
are recomputed when that state changes. This is how every text editor inherits the File Diff
switch without per-editor UI code (see [state-management.md](../state-management.md#host-centric-git-detection)).

### Content-Based Editor Detection

The Link editor embeds a `"type"` property in its JSON content:
- `"type": "link-editor"` → link-view

This allows the correct switch button to appear even when the file name does not match its
expected pattern. Detection uses fast regex checks (no JSON parse) through the matcher `content`
rule. The Link editor detects its JSON marker; Log View detects its JSONL marker. In host-switch
ranking, the named `CONTENT_DETECTED` tier (60) outranks Monaco's `MONACO_HOST` tier (50). The
bundled REST Client board independently recognizes its collection marker through manifest
`contentMasks`; board content matching remains outside file-open resolution.
