# US-2367: Pending script result producer and small items

**Epic:** [EPIC-242](../../epics/EPIC-242.md) | **Findings:** SCR-7 and SCR-11 in
[06-scripting-ai-vision.md](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md)

## Goal

"A pending script result" gets one producer next to its existing check, and the five SCR-11 small items are closed
(four changed, one already done). No agent-visible text changes except two runner-only `--window` messages.

## Background

All symbols were verified in the code on 2026-12-11 (line numbers drift; search by symbol).

### SCR-7: what EPIC-233 already did and what is left

`src/shared/ai-vision-script-result.ts` already holds `PendingScriptReason`, `IPendingScriptResult` and the one strict
`isPendingScriptResult` (needs `pending === true`, string `runId`, `pendingReason` of `running` or `dialog`). It is used
by `scripting/ai-vision/call.ts` (`aiCall`, tip gating) and `src/main/mcp/tools/call-tools.ts` (tip gating in the
`call` handler, and `toCallResult`). The review's "loose check" bug (agent tips dropped for a board model's
`{ pending: true }`) is therefore **already fixed**. Left:

1. **Producer, three inline copies.** `ScriptNode.execute` (twice) and `ScriptNode.result` in
   `src/renderer/scripting/ai-vision/root.ts` build the object inline with `satisfies IPendingScriptResult`:
   - `execute`, dialog: `{ pending: true, runId, pendingReason: "dialog", attention: raced.attention }`
   - `execute`, timeout: `{ pending: true, runId, pendingReason: "running", message: \`Script is still running; await script.result(${JSON.stringify(runId)}).\` }`
   - `result`, timeout: the same "running" object, copy of the previous one.
2. **Marker re-spelled.** `toCallResult` in `call-tools.ts` emits the agent-visible marker block as
   `JSON.stringify({ pending: true, runId: scriptResult.runId, pendingReason: scriptResult.pendingReason }, null, 2)`.
   It is the same three keys, but it is a second spelling of the shape and of the key order. It drops `message` and
   `attention` on purpose (the message and attention are separate blocks). It should come from the shared module.
3. **One loose check still means "pending script".** `fillWindowIndex` in `src/main/mcp/tools/call-result-meta.ts`
   reads `envelope.result as { pending?: unknown; attention? }` and stamps the window index when `marker?.pending === true`.
   Any board model result with a `pending` field and an `attention` field would be stamped. Use `isPendingScriptResult`.

Other `pending` checks mean something else and **stay**:
- `ICallResult.pending` / `ICallEnvelope.pending` (`call.ts`, `toCallResult` `rest.pending`, `buildCallMeta`
  `source.pending`, `attention.ts`): the envelope-level "the action is waiting on a dialog" flag. It is a different
  concept from a pending script run (`PERSEPHONE_CALL_PENDING_META_KEY` kind `"dialog"` vs `"script"`).
- `src/test-host/browser-helpers.ts` `isPending` and `client.ts` `meta.pending`: the runner reads the decoded dialog flag.
- `src/test-host/context-operations.ts` (`script()` throws when `runId` or `pending` is present): the runner's own
  defensive read of a completed script's decoded text; a pending script already throws earlier in `client.ts`
  (`meta.pending` with kind `"script"` is never accepted). Out of scope.

### SCR-11: status of each item

| # | Item | Status |
|---|------|--------|
| 1 | `root.ts` `await import("../../api/pages")` in `ScriptNode.execute` | **Open.** Static import is safe (see below). |
| 2 | `api/mcp/call-command.ts` dynamic import of `api/pages` | **Already done.** `call-command.ts` imports `{ pages } from "../pages"` statically (line 5) and uses it in `handleCall`. The only `await import` left is `../../scripting/ai-vision/call` (`aiCall`), the recorded API -> scripting edge. Nothing to do; leave it. |
| 3 | `--window` in `test-window-operations.ts` errors | **Open.** |
| 4 | Playwright alias line in `BROWSER_EDITOR_HELP` | **Open.** |
| 5 | `openFolder` decision in `PageCollectionWrapper` | **Open.** |

**Item 1 import graph.** `root.ts` already imports `../renderer-script-target` statically (line 17), and
`renderer-script-target.ts` line 1 is `import { pages } from "../api/pages"`. So `api/pages` is already in `root.ts`'s
static graph; the dynamic import breaks no cycle. The reverse direction (`api/pages` reaching `scripting/ai-vision/root`)
does not exist: `api/` may not import `scripting/` (eslint zone near `eslint.config.mjs` line 696) and the one recorded
exception is the dynamic `aiCall` import in `call-command.ts`. Guardrail 5 therefore does not apply.

**Item 3.** `TestWindowOperations.selectTestWindow` (`src/main/mcp/ai-vision/test-window-operations.ts`) throws
`"--window requires a window index or title substring."` (empty or non-string selector) and
`"--window numeric index must be a non-negative safe integer."`. The runner side:
- CLI parser `src/main/test-mode/arguments.ts` already rejects an empty `--window` value with its own message
  (`"--window requires a window index or title substring."`, line ~145) before any call, so the first main-node message
  is unreachable from the runner CLI.
- `TestWindowOwner.start` in `src/test-host/test-window.ts` already words its own `--window ...` messages for the
  count results (`matched no open windows`, `matched 0 open windows`, `matched N open windows`).
- The unsafe-integer error (e.g. `--window 99999999999999999999`) is the only one that reaches the runner unprefixed.
  After neutralising the main text the runner must add the flag name itself.

**Item 4.** `BROWSER_EDITOR_HELP` (`scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`) contains:

```
Playwright names also work (not listed): dblclick, fill, press, goto, selectOption, setChecked,
textContent, inputValue, waitForTimeout, goBack, goForward.
```

`BROWSER_PLAYWRIGHT_ALIAS_MEMBERS` (`scripting/ai-vision/browser-playwright-aliases.ts`) holds the same eleven names in
the same order: dblclick, fill, press, goto, selectOption, setChecked, textContent, inputValue, waitForTimeout, goBack,
goForward. The first line is 95 characters; adding " textContent," would make 108. The other help lines are at most
about 100 characters. A greedy wrap at width 100 reproduces the existing break exactly. Import direction:
`BrowserEditorFacade.ts` (same `api-wrapper` layer) already imports `browser-playwright-aliases`, and the alias file
imports only `shared/ai-vision-call-policy` and `api/types`, so `browser-editor-facade-definitions.ts` importing it
adds no new zone edge and no cycle.

**Item 5.** `PageCollectionWrapper.openFolder` builds a `FileTreeProvider(fpDirname(folderPath))`, stats the folder, then:

```ts
const plainFolder = editorCatalog.resolveFolder(folderPath) === EditorId.categoryView;
const page = await this.pages.openPath(plainFolder ? folderPath : provider.getFolderNavigationUrl(folderPath));
```

`FileTreeProvider` (`content/tree-providers/FileTreeProvider.ts`) spells the "which editor claims this folder, else the
category view" rule twice: the module function `folderPresentation` and `getFolderNavigationUrl`
(`editorCatalog.resolveFolder(folderPath) ?? EditorId.categoryView`); the wrapper spells it a third time with
`=== EditorId.categoryView`. `getNavigationUrl(item)` (Explorer row) and `getFolderNavigationUrl` are the claimed-folder
branch. The plain-folder branch is **not** the same choice: in an Explorer panel a plain folder navigates the panel
(category link, correct there), whereas a script opening a folder in a new page must pass the bare path so the
resolver (`resolvers.ts`, `folder-page` action) gives it an Explorer page. So the single owner is a new
`FileTreeProvider` method for "the link that opens this folder as a new page", built on one private resolve function that
also feeds the other two sites. `pages.openFolder` has no implementation in `api/pages` (the `pages.d.ts` entry is
implemented by `PageCollectionWrapper`), so `api/pages` would be a new home; `FileTreeProvider` is already imported by
the wrapper and avoids a new `api/ -> content/` edge. Existing integration tests cover `pages.openFolder` for a plain
folder (`integration-test/tests/editors/folder/folder-view.test.mjs`) and a trusted board claim
(`integration-test/tests/boards/extensions/editors.test.mjs`); the agent runs them via the project's UI test flow only if
the user asks (no new tests; project rule).

## Implementation plan

Owners: the pending shape and its check/producer/marker are owned by `src/shared/ai-vision-script-result.ts` (existing
`isPendingScriptResult`, new `pendingScriptResult` and `pendingScriptMarker`). The folder open link is owned by
`FileTreeProvider`. The alias list is owned by `BROWSER_PLAYWRIGHT_ALIAS_MEMBERS`. The `--window` wording is owned by
the runner (`src/test-host/test-window.ts`) and `arguments.ts`.

### Step 1: shared producer and marker (SCR-7)

File: `src/shared/ai-vision-script-result.ts`. Add after `isPendingScriptResult`:

```ts
/**
 * The one producer of script.execute / script.result's pending marker. `running` carries the "await
 * script.result(...)" message; `dialog` carries the attention the agent must answer.
 */
export function pendingScriptResult(runId: string, reason: "running"): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: "dialog", attention: NonNullable<IPendingScriptResult["attention"]>): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: PendingScriptReason, attention?: IPendingScriptResult["attention"]): IPendingScriptResult {
    if (reason === "dialog") return { pending: true, runId, pendingReason: reason, attention };
    return { pending: true, runId, pendingReason: reason, message: `Script is still running; await script.result(${JSON.stringify(runId)}).` };
}

/** The agent-visible marker block of a pending script result: the three keys, in this order, nothing else. */
export function pendingScriptMarker(result: IPendingScriptResult): { pending: true; runId: string; pendingReason: PendingScriptReason } {
    return { pending: true, runId: result.runId, pendingReason: result.pendingReason };
}
```

Key order and message text are unchanged from today's inline objects. If `raced.attention` (type `ICallAttention` from
`attention.ts`) is not assignable to `IPendingScriptResult["attention"]`, it compiled before under `satisfies`, so it is.

### Step 2: use it in `root.ts` (SCR-7)

File: `src/renderer/scripting/ai-vision/root.ts`.
- Import: replace `import type { IPendingScriptResult } from "../../../shared/ai-vision-script-result";` with
  `import { pendingScriptResult } from "../../../shared/ai-vision-script-result";` (the type is no longer named here;
  drop the type import if nothing else uses it: search the file).
- `execute`:

```ts
// before
if (raced.kind === "dialog") return { pending: true, runId, pendingReason: "dialog", attention: raced.attention } satisfies IPendingScriptResult;
return { pending: true, runId, pendingReason: "running", message: `Script is still running; await script.result(${JSON.stringify(runId)}).` } satisfies IPendingScriptResult;
// after
if (raced.kind === "dialog") return pendingScriptResult(runId, "dialog", raced.attention);
return pendingScriptResult(runId, "running");
```
- `result`:

```ts
// before
return { pending: true, runId, pendingReason: "running", message: `Script is still running; await script.result(${JSON.stringify(runId)}).` } satisfies IPendingScriptResult;
// after
return pendingScriptResult(runId, "running");
```

### Step 3: marker and check in main (SCR-7)

- `src/main/mcp/tools/call-tools.ts`: change the import to
  `import { isPendingScriptResult, pendingScriptMarker } from "../../../shared/ai-vision-script-result";` and in
  `toCallResult`:

```ts
// before
add("marker", JSON.stringify({ pending: true, runId: scriptResult.runId, pendingReason: scriptResult.pendingReason }, null, 2));
// after
add("marker", JSON.stringify(pendingScriptMarker(scriptResult), null, 2));
```
  The emitted JSON text is byte-identical.
- `src/main/mcp/tools/call-result-meta.ts` `fillWindowIndex`: replace the structural cast and `pending === true` test:

```ts
// before
const marker = envelope.result as { pending?: unknown; attention?: { items?: readonly IAttentionItem[] } } | undefined;
if (marker?.pending === true) stamp(marker.attention);
// after
if (isPendingScriptResult(envelope.result)) stamp(envelope.result.attention);
```
  Change the existing `import type { IPendingScriptResult }` line to
  `import { isPendingScriptResult, type IPendingScriptResult } from "../../../shared/ai-vision-script-result";`.
  `IAttentionItem` stays imported (still used by `stamp`).
- Update the stale comment at the top of `toCallResult` only if it mentions the inline shape (it points to `root.ts`; keep).

### Step 4: SCR-11 item 1, static import in `root.ts`

File: `src/renderer/scripting/ai-vision/root.ts`.

```ts
// before (in ScriptNode.execute)
const { pages } = await import("../../api/pages");
await pages.startupRestore.waitForSettled();
// after: add at the top with the other imports
import { pages } from "../../api/pages";
// ... and in execute:
await pages.startupRestore.waitForSettled();
```

Check that no local variable named `pages` in `root.ts` shadows the import (search `pages`; the file also uses
`app.pages`-style members, which are unaffected). Run `npm run lint`; the error-level import zones and cycle rules must
pass. If lint reports a cycle (not expected, see Background), revert this one item and record the reason in the
file comment instead. Do not touch `call-command.ts` (item 2 is done).

### Step 5: SCR-11 item 3, neutral `--window` text

File: `src/main/mcp/ai-vision/test-window-operations.ts` `selectTestWindow`:

```ts
// before
throw new Error("--window requires a window index or title substring.");
throw new Error("--window numeric index must be a non-negative safe integer.");
// after
throw new Error("Window selector requires a window index, name: or title substring.");
throw new Error("Window selector numeric index must be a non-negative safe integer.");
```

Runner wording, `src/test-host/test-window.ts` `TestWindowOwner.start` (the only runner that surfaces this error):
wrap the call so a thrown selector error carries the flag name:

```ts
// before
const result = await client.call("windows.selectTestWindow", [selector]) as WindowIdentity | { count: number };
// after
let result: WindowIdentity | { count: number };
try {
    result = await client.call("windows.selectTestWindow", [selector]) as WindowIdentity | { count: number };
} catch (error) {
    throw new Error(`--window ${JSON.stringify(selector)}: ${errMessage(error)}`, { cause: error });
}
```

Add `import { errMessage } from "../shared/utils.js";` (the form used by `browser-helpers.ts`). The empty-selector case
cannot occur from the CLI (`arguments.ts` rejects it first), so `arguments.ts` needs no change. Do not alter the
existing count messages. Integration helpers and tests do not match on these strings (searched `integration-test` for
`--window`: no hits except a window-index helper).

### Step 6: SCR-11 item 4, build the alias line from the table

File: `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`.

- Add `import { BROWSER_PLAYWRIGHT_ALIAS_MEMBERS } from "../../ai-vision/browser-playwright-aliases";` (relative to
  `api-wrapper/browser/`, `../../ai-vision/` resolves to `scripting/ai-vision/`).
- Add above `BROWSER_EDITOR_HELP`:

```ts
const HELP_WIDTH = 100;

/** Greedy word wrap of `prefix` + comma-separated names + "." at HELP_WIDTH. */
function wrapNameList(prefix: string, names: readonly string[]): string {
    const lines: string[] = [];
    let line = prefix.trimEnd();
    names.forEach((name, index) => {
        const word = index === names.length - 1 ? `${name}.` : `${name},`;
        const candidate = line === prefix.trimEnd() ? `${prefix}${word}` : `${line} ${word}`;
        if (candidate.length > HELP_WIDTH && line !== prefix.trimEnd()) { lines.push(line); line = word; }
        else line = candidate;
    });
    lines.push(line);
    return lines.join("\n");
}

const PLAYWRIGHT_ALIAS_LINES = wrapNameList(
    "Playwright names also work (not listed): ",
    BROWSER_PLAYWRIGHT_ALIAS_MEMBERS.map(member => member.name),
);
```

  The implementer may simplify the helper, but the result must equal the old text (below).
- In the template literal replace the two hand-written lines with `${PLAYWRIGHT_ALIAS_LINES}`:

```
// before
Playwright names also work (not listed): dblclick, fill, press, goto, selectOption, setChecked,
textContent, inputValue, waitForTimeout, goBack, goForward.
// after
${PLAYWRIGHT_ALIAS_LINES}
```

**Verification (required):** the final `BROWSER_EDITOR_HELP` must equal the old string character for character. Before
editing, capture the old text (copy the two lines above); after editing, confirm with a throwaway script run through
`execute_script`/a scratch `node` evaluation that `PLAYWRIGHT_ALIAS_LINES ===
"Playwright names also work (not listed): dblclick, fill, press, goto, selectOption, setChecked,\ntextContent, inputValue, waitForTimeout, goBack, goForward."`.
Do not commit the check. Note: a future alias appended to the table re-wraps this block automatically (intended).

### Step 7: SCR-11 item 5, one owner for the folder open link

File: `src/renderer/content/tree-providers/FileTreeProvider.ts`.

```ts
// before
function folderPresentation(folderPath: string): Pick<...> {
    const target = editorCatalog.resolveFolder(folderPath) ?? EditorId.categoryView;
    ...
}
...
getFolderNavigationUrl(folderPath: string): string {
    const target = editorCatalog.resolveFolder(folderPath) ?? EditorId.categoryView;
    return folderEditorLinkFor(target, folderPath, this.sourceUrl);
}

// after
/** The editor a folder opens in: a claiming editor, else the category view. The one spelling of this rule. */
function folderTarget(folderPath: string): string {
    return editorCatalog.resolveFolder(folderPath) ?? EditorId.categoryView;
}

function folderPresentation(folderPath: string): Pick<...> {
    const target = folderTarget(folderPath);
    ...
}
...
getFolderNavigationUrl(folderPath: string): string {
    return folderEditorLinkFor(folderTarget(folderPath), folderPath, this.sourceUrl);
}

/**
 * The link that opens a folder as a NEW page (what `pages.openFolder` opens). A claimed folder (Git Tree, Mneme,
 * a board) opens in its own editor through the Explorer row link. A plain folder returns the bare path: the category
 * view only works beside an Explorer panel, and the bare path makes the link resolver give the folder an Explorer page.
 */
getFolderOpenUrl(folderPath: string): string {
    return folderTarget(folderPath) === EditorId.categoryView ? folderPath : this.getFolderNavigationUrl(folderPath);
}
```

Place `getFolderOpenUrl` right after `getFolderNavigationUrl`. Keep `getNavigationUrl(item)` as is (in-panel plain folders
stay category links; it already goes through `getFolderNavigationUrl`). `getFolderOpenUrl` is a class member, not on
`ITreeProvider` (`api/types/io.tree.d.ts` unchanged); only the wrapper calls it on a concrete `FileTreeProvider`.

File: `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` `openFolder`:

```ts
// before
const plainFolder = editorCatalog.resolveFolder(folderPath) === EditorId.categoryView;
const page = await this.pages.openPath(plainFolder ? folderPath : provider.getFolderNavigationUrl(folderPath));
// after
const page = await this.pages.openPath(provider.getFolderOpenUrl(folderPath));
```

Remove the now-unused comment block above it (its text moves to the method comment) and the imports
`EditorId` (`../../../shared/editor-ids`) and `editorCatalog` (`../../editors/base/editor-catalog`); both have no other
use in the file (verified). `fpDirname` and `FileTreeProvider` stay. No new import edge: `scripting/` already imports
`content/tree-providers/FileTreeProvider`, and the content zone rule that limits `content/` imports is unaffected
(`FileTreeProvider.ts` already imports `editorCatalog` and `EditorId`).

### Step 8: verify

- `npm run typecheck` and `npm run lint` pass.
- Search for leftovers: no `satisfies IPendingScriptResult` in `src/renderer`, no `pending === true` marker read in
  `call-result-meta.ts`, no `--window` in `test-window-operations.ts`, no hand-listed alias names in
  `browser-editor-facade-definitions.ts`, no `editorCatalog` / `EditorId` in `PageCollectionWrapper.ts`.
- Dashboard: the entry already exists under EPIC-242 in `doc/active-work.md`; do not edit it until completion.

## Overlap with other EPIC-242 tasks

- **`root.ts`:** US-2361 adds an origin to `IAiCallContext` (touches the `IAiCallContext` interface and `ScriptNode`
  constructor/`execute` call to `scriptRunner.runWithCapture`); US-2366 deletes `RESERVED_ROOT_NAMES` and derives the
  root rows. This task edits only the import lines, the first lines of `ScriptNode.execute` (the `pages` import), and the
  three pending returns. Apply on top of whichever lands first; the hunks do not intersect. Do not reformat other lines.
  If US-2361 changes `execute` to take an origin, keep `pendingScriptResult(runId, ...)` calls unchanged.
- **`call-tools.ts` / `call-result-meta.ts`:** US-2366 may touch route tables in `call-tools.ts`; this task edits only
  the import line and the `marker` line in `toCallResult`, and `fillWindowIndex`.
- **`PageCollectionWrapper.ts`:** US-2361/US-2368 edit `PageWrapper`, not this file's `openFolder`; US-2365 may edit the
  header only if it moves `AutomationSurface`. No expected conflict.
- **`browser-editor-facade-definitions.ts`:** US-2365 changes the automation member lists, not `BROWSER_EDITOR_HELP`.

## Concerns / Open questions

None open. Decisions:
- `pendingScriptResult` takes the `running` message itself, so the message text lives once; both dialog and running
  results keep their current key order (matters only to a raw `script.execute` reader such as a board's
  `persephone.call("script.execute")`).
- `fillWindowIndex` becomes strict: a result with `pending: true` but no `runId`/`pendingReason` is no longer
  stamped. Only script.execute produces markers with attention items, so no real result changes.
- Item 5 is a partial unification by design (the plain-folder branch differs by context); the doc comment on
  `getFolderOpenUrl` states why `getNavigationUrl` does not call it.
- The runner wording for the unsafe-integer error is wrapped for every error of that one call; a connection error would
  read `--window "<sel>": <message>`, which is still accurate and only visible to the runner user.

## Acceptance criteria

- [x] `pendingScriptResult` and `pendingScriptMarker` exist in `src/shared/ai-vision-script-result.ts`; `root.ts`
  builds no pending object inline; `toCallResult` and `fillWindowIndex` use the shared module.
- [x] The agent-visible results are unchanged: running message text, dialog result with attention, marker JSON block.
- [x] `root.ts` imports `api/pages` statically; `call-command.ts` unchanged (already static for `pages`).
- [x] `test-window-operations.ts` mentions no CLI flag; `test-window.ts` words `--window` for a thrown selector error.
- [x] `BROWSER_EDITOR_HELP` text identical to before, with the alias line derived from
  `BROWSER_PLAYWRIGHT_ALIAS_MEMBERS` (verified once by string comparison).
- [x] `FileTreeProvider` holds the one folder-target rule and `getFolderOpenUrl`; `PageCollectionWrapper.openFolder`
  calls it and imports neither `EditorId` nor `editorCatalog`.
- [x] `npm run typecheck` and `npm run lint` pass.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/ai-vision-script-result.ts` | Add `pendingScriptResult`, `pendingScriptMarker` |
| `src/renderer/scripting/ai-vision/root.ts` | Use producer (3 sites); static `api/pages` import |
| `src/main/mcp/tools/call-tools.ts` | Marker from `pendingScriptMarker`; import |
| `src/main/mcp/tools/call-result-meta.ts` | `fillWindowIndex` uses `isPendingScriptResult` |
| `src/main/mcp/ai-vision/test-window-operations.ts` | Neutral selector error text |
| `src/test-host/test-window.ts` | Runner words `--window` for a thrown selector error; `errMessage` import |
| `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts` | Alias line built from the table |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `folderTarget`, `getFolderOpenUrl` |
| `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` | `openFolder` calls `getFolderOpenUrl`; drop two imports |

## Files that need NO change

- `src/renderer/api/mcp/call-command.ts` (SCR-11 item 2 already done; the `aiCall` dynamic import is the recorded edge)
- `src/renderer/scripting/ai-vision/call.ts` (already uses `isPendingScriptResult`; `result.pending` is the dialog flag)
- `src/renderer/scripting/ai-vision/attention.ts`, `src/test-host/browser-helpers.ts`, `src/test-host/client.ts`,
  `src/test-host/context-operations.ts` (their `pending` means the dialog flag or a runner-side decode)
- `src/main/test-mode/arguments.ts` (already words and validates `--window` itself)
- `src/renderer/scripting/ai-vision/browser-playwright-aliases.ts`, `BrowserEditorFacade.ts` (table and consumer unchanged)
- `src/renderer/api/types/io.tree.d.ts`, `pages.d.ts` (no interface change), `src/renderer/content/folder-editor-link.ts`
- `eslint.config.mjs` (no new import edge or zone exception)
- Guides and i18n catalogs (no agent-visible or user-visible text change)
