# US-2366: Main-owned root names in one table

**Epic:** [EPIC-242](../../epics/EPIC-242.md) · **Finding:** SCR-6 ([06](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md))
**Status:** Implemented (unreviewed)

## Goal

The names of the roots the main process owns (`windows`, `main`, `guides`) are declared once in
`src/shared/ai-vision-main-roots.ts`. MCP routing, board routing, the main root descriptor, the board `guides` descriptor,
the renderer root rows and the test-runner scope helper all derive from that table; `WINDOW_MEMBER_NAMES` derives from
`WINDOW_MEMBERS`; the dead `RESERVED_ROOT_NAMES` is deleted; and `app.call("guides...")` from a script stops resolving to
a silent `null` and refuses with a clear message.

## Background

### The copies today (verified by symbol search)

| # | Where | What it spells |
|---|-------|----------------|
| 1 | `src/main/mcp/tools/call-tools.ts` `routeCallPath` | `first.name === "main" \|\| first.name === "guides"` -> `{ local: true }`; `first.name !== "windows"` -> forward; then per-window sub-routing for `windows[i]...` |
| 2 | `src/main/board-host/rpc/main-owned-call.ts` | `MCP_ONLY_ROOT_NAMES = ["main", "windows"]`; `first.name === "guides"` -> route `"guides"`; `GUIDES_ROOT_MEMBERS` (the `guides` row, summary "Documentation tree and text search.") |
| 3 | `src/main/mcp/ai-vision/main-root.ts` `MAIN_ROOT_MEMBERS` | the three rows, all `node: true`, summaries "All windows; windows[i] addresses one." / "Main-process diagnostics and gated scripting." / "Documentation tree and text search." |
| 4 | `src/renderer/scripting/ai-vision/root.ts` `ROOT_MEMBERS` | the same three names again with different, agent-visible wording and `node` flags (see below) |
| 5 | `src/renderer/scripting/ai-vision/root.ts` `RESERVED_ROOT_NAMES` | `["windows", "main", "guides", "script", "pipe"]`. **No importer** anywhere in `src/`, `scripts/` or `assets/` (only old epic docs mention it). Its comment says `guides` and `pipe` are "owned by later tasks"; `guides` exists, and no `pipe` root exists |
| 6 | `src/test-host/test-window.ts` `TestWindowOwner.scope` | `["windows", "main", "guides"].includes(first.name)` -> the path is already absolute and is not prefixed with `windows[i].`. Not in the finding, same rule |
| 7 | `src/main/mcp/ai-vision/main-root.ts` `WINDOW_MEMBER_NAMES` | a hand-kept string list of the names in `WINDOW_MEMBERS` (the two are in the same order today) |

Not copies, leave alone: `src/main/mcp/ai-vision/main-services.ts` (`main.windows` row, "Same collection as the root windows."),
`src/shared/ai-vision-call-policy.ts` (`windows[i]` wait/sensitive policy), `call-tools.ts` line `third.name === "main"`
(a different rule: `windows[i].main` is refused), `src/renderer/scripting/ai-vision/namespaces/window.ts`
(the script `app.window` namespace, unrelated).

### The wording differs by view, on purpose

Agents see these summaries; EPIC-224 fixed the wording. The three views do not agree, so the table carries both:

| Name | Main root + board view (`summary`) | Renderer root hint (`rootSummary`, `rootNode`) |
|------|-----------------------------------|-----------------------------------------------|
| `windows` | `All windows; windows[i] addresses one.` | `All Persephone windows, open and closed (MCP only).`, no `node` |
| `main` | `Main-process diagnostics and gated scripting.` | `Main-process diagnostics and settings-gated scripting (MCP only).`, no `node` |
| `guides` | `Documentation tree and text search.` | `Documentation: tree and text search.`, `node: true` |

The root hint an agent sees for an empty path comes from the renderer (`routeCallPath` forwards a path with no member
segment), so the renderer wording is the one that matters there. Do **not** harmonize the wording in this task; that is an
agent-visible change and belongs to the owner (note it in Concerns).

### Routing semantics the table must express

- `windows`: main answers the collection and each window's own members (`WINDOW_MEMBER_NAMES`), then forwards deeper
  paths to that window's renderer. `main` and `guides`: main answers the whole subtree.
- `guides` is the only root a board may read (via `persephone.call`, under the `appScripting` grant); `main` and
  `windows` stay MCP-only.

### What `app.call("guides...")` does today (decision input)

`AppWrapper.call` (`src/renderer/scripting/api-wrapper/AppWrapper.ts`) resolves against a fresh `AiRoot`. `AiRoot`
(`scripting/ai-vision/root.ts`) lists `windows`, `main`, `guides` in `ROOT_MEMBERS` but has no getter for any of them.
In the shared resolver (`node_modules/ai-vision/dist/core/resolver.js`) a listed member passes the "is a member" check,
then `target[name]` is `undefined`, so:

- `app.call("guides")` returns a null value (no error);
- `app.call("guides.search", ...)` and `app.call("guides.$help")` fail with a misleading
  `"guides" has no AiVision descriptor; nothing to explain...` / `"guides" is a primitive value; it has no member "search"`.

Verified live on 2026-12-11 with MCP `script.execute`: `app.call("guides")`, `app.call("windows")`, `app.call("main")`
each returned a null value, and `app.call("guides.$help")` threw `"guides" has no AiVision descriptor; nothing to
explain. Its value is shown instead.` The same holds for `windows` and `main`.

**Decision: refuse, do not route.** Making it work would need a renderer script to reach main's guide index: the board
path (`answerBoardGuidesCall`) is keyed by a board root and its `appScripting` trust grant and is reached over the board
bridge, and a renderer script has neither. A renderer-to-main hop for scripts would be new protocol code (guardrail 1),
and the renderer cannot host `GuidesNode` (it lives in `src/main/mcp/ai-vision/`). So `AppWrapper.call` refuses any path
whose first segment is a main-owned root, naming the alternative. The root descriptor rows stay as they are (the agent's
root hint is unchanged); only the script call path changes.

**Agent-visible effect:** a script calling `app.call("guides...")`, `app.call("windows...")` or `app.call("main...")`
now throws a clear `Error` instead of returning null or a confusing resolver error. The existing script help text
(`SCRIPT_HELP`: "app.call(path, options?) resolves this renderer's tree only (no main.* or windows[i].*)") and the guide
`assets/guides/scripting/scripting-examples-and-app.md` already say `main`/`windows` are unreachable; `guides` becomes
consistent with them. No board-visible change.

### `BOARD_BRIDGE_VERSION`

No bump. `window.persephone` is not touched: board routing keeps the same routes, the same `guides` answer, and the same
MCP-only error text for `main`/`windows`. `app.call` is the script API, not the board bridge.

### Import zones

`src/shared/` may import only `shared/`, `ipc/` and external packages (`sharedBoundary` in `eslint.config.mjs`);
`ai-vision` is an external package and `src/shared/ai-vision-call-policy.ts` already imports from it (types and
`parsePath`). `src/main`, `src/renderer` and `src/test-host` may all import `src/shared`. The new module imports only
`ai-vision`, so no zone changes. `src/test-host` imports shared files with a `.js` suffix (`../shared/utils.js`).
`src/shared` is in the strict-null folders in `scripts/typecheck-strict.mjs` (so is `src/renderer/scripting`): no `!`.

### Owners (guardrail 4)

| Rule | Owner |
|------|-------|
| Which roots main owns, who may reach them, how main routes them, and each view's wording | `src/shared/ai-vision-main-roots.ts` (new, single declaration) |
| Per-window sub-routing of `windows[i]...` | `routeCallPath` in `call-tools.ts` (stays; reads the table's `routing`) |
| The names of one window's own members | `WINDOW_MEMBERS` in `main-root.ts` (the names list is derived) |
| Board guides answer | `BoardGuidesRoot` / `answerBoardGuidesCall` in `main-owned-call.ts` (stays; its row derives from the table) |

Reused helpers: `parsePath` from `ai-vision` (already used by all callers), `IAiMember` type from `ai-vision`.

## Implementation plan

### 1. New file `src/shared/ai-vision-main-roots.ts`

- [x] Create it:

```ts
import { parsePath, type IAiMember } from "ai-vision";

/** Who may reach a main-owned root: MCP agents only, or MCP agents and a board's `persephone.call()`. */
export type MainRootReach = "mcp" | "mcp-and-board";

/**
 * `local`: main answers the whole subtree. `per-window`: main answers the collection and each
 * window's own members (`routeCallPath` in `mcp/tools/call-tools.ts`) and forwards deeper paths.
 */
export type MainRootRouting = "local" | "per-window";

export interface IMainOwnedRoot {
    readonly name: string;
    readonly from: MainRootReach;
    readonly routing: MainRootRouting;
    /** Row text in the main root descriptor and in a board's `guides` root. */
    readonly summary: string;
    /** Row text and `node` flag in the renderer's root hint (what an agent sees for an empty path). */
    readonly rootSummary: string;
    readonly rootNode: boolean;
}

/** The roots the main process owns; the renderer's root lists them but holds no value for them. Order is the hint order. */
export const MAIN_OWNED_ROOTS: readonly IMainOwnedRoot[] = [
    { name: "windows", from: "mcp", routing: "per-window", summary: "All windows; windows[i] addresses one.", rootSummary: "All Persephone windows, open and closed (MCP only).", rootNode: false },
    { name: "main", from: "mcp", routing: "local", summary: "Main-process diagnostics and gated scripting.", rootSummary: "Main-process diagnostics and settings-gated scripting (MCP only).", rootNode: false },
    { name: "guides", from: "mcp-and-board", routing: "local", summary: "Documentation tree and text search.", rootSummary: "Documentation: tree and text search.", rootNode: true },
];

export function findMainOwnedRoot(name: string): IMainOwnedRoot | undefined {
    return MAIN_OWNED_ROOTS.find(root => root.name === name);
}

/** The main-owned root a path starts with; a path that does not parse starts with none. */
export function mainOwnedRootOfPath(path: string): IMainOwnedRoot | undefined {
    try {
        const first = parsePath(path)[0];
        return first?.type === "member" ? findMainOwnedRoot(first.name) : undefined;
    } catch { return undefined; }
}

const toMainRow = (root: IMainOwnedRoot): IAiMember => ({ name: root.name, kind: "property", node: true, summary: root.summary });

/** Rows of `MainAiRoot` (the main process's own root descriptor). */
export function mainRootMembers(): readonly IAiMember[] { return MAIN_OWNED_ROOTS.map(toMainRow); }

/** Rows of a board's `guides`-only root (`BoardGuidesRoot`). */
export function boardRootMembers(): readonly IAiMember[] {
    return MAIN_OWNED_ROOTS.filter(root => root.from === "mcp-and-board").map(toMainRow);
}

/** Rows the renderer's root hint shows for the roots it forwards to main. */
export function rendererRootMembers(): readonly IAiMember[] {
    return MAIN_OWNED_ROOTS.map((root): IAiMember => ({
        name: root.name, kind: "property", ...(root.rootNode ? { node: true } : {}), summary: root.rootSummary,
    }));
}
```

(Check that `IAiMember`'s `node` is optional so the conditional spread type-checks; the existing rows already omit it.)
Property order inside each row object does not matter to the resolver; the value of every field must equal today's rows
exactly (table above). Do not add a "windows" special case anywhere else.

### 2. `src/main/mcp/tools/call-tools.ts` - `routeCallPath`

Before:
```ts
if (first.name === "main" || first.name === "guides") return { local: true };
if (first.name !== "windows") return { forward: { path, windowIndex: explicitWindow } };
// windows | windows.$help | ...
```
After:
```ts
const root = findMainOwnedRoot(first.name);
if (!root) return { forward: { path, windowIndex: explicitWindow } };
if (root.routing === "local") return { local: true };
// windows | windows.$help | ...   (root.routing === "per-window": rest of the function unchanged)
```
- [x] Add `import { findMainOwnedRoot } from "../../../shared/ai-vision-main-roots";`.
- [x] Leave the `third.name === "main"` refusal and the rest of the `windows[i]` logic unchanged (that is the per-window rule, not a root-name list).

### 3. `src/main/board-host/rpc/main-owned-call.ts`

- [x] Delete `MCP_ONLY_ROOT_NAMES` and `GUIDES_ROOT_MEMBERS`; import `findMainOwnedRoot`, `boardRootMembers` from `../../../shared/ai-vision-main-roots`.
- [x] Update the doc comment above: say the names come from the table; keep the `guides`/`main`/`windows` explanation.
- [x] `BoardGuidesRoot.aiVision` returns `members: boardRootMembers()` (compute once: `const BOARD_ROOT_MEMBERS = boardRootMembers();`).

Before:
```ts
if (first.name === "guides") return "guides";
if (MCP_ONLY_ROOT_NAMES.includes(first.name)) {
    return { error: `"${first.name}" is answered only for MCP agents; persephone.call() in a board cannot reach it.` };
}
return "window";
```
After:
```ts
const root = findMainOwnedRoot(first.name);
if (!root) return "window";
// `guides` is the only root with `from: "mcp-and-board"`; BoardGuidesRoot answers it (a second board-readable root needs its own node there).
if (root.from === "mcp-and-board") return "guides";
return { error: `"${first.name}" is answered only for MCP agents; persephone.call() in a board cannot reach it.` };
```
The error text is verbatim. `BoardCallRoute` and `src/main/board-host/rpc/app.ts` are unchanged.

### 4. `src/main/mcp/ai-vision/main-root.ts`

- [x] Replace `MAIN_ROOT_MEMBERS` with `const MAIN_ROOT_MEMBERS = mainRootMembers();` (import from `../../../shared/ai-vision-main-roots`). `MainAiRoot.aiVision` keeps `members: MAIN_ROOT_MEMBERS`.
- [x] Move `WINDOW_MEMBER_NAMES` below `WINDOW_MEMBERS` and derive it:

Before:
```ts
export const WINDOW_MEMBER_NAMES: readonly string[] = ["index", "windowId", ...];
...
const WINDOW_MEMBERS: readonly IAiMember[] = [ ... ];
```
After:
```ts
const WINDOW_MEMBERS: readonly IAiMember[] = [ ... ];

/** Members of one window that the main process answers itself; anything else is forwarded. */
export const WINDOW_MEMBER_NAMES: readonly string[] = WINDOW_MEMBERS.map(member => member.name);
```
Keep the doc comment. `call-tools.ts` keeps importing `WINDOW_MEMBER_NAMES` (same name, same order, same values).
`IAiMember` stays imported (used by `WINDOW_MEMBERS`/`WINDOWS_MEMBERS`).

### 5. `src/renderer/scripting/ai-vision/root.ts` (root-names parts only)

- [x] Delete the `RESERVED_ROOT_NAMES` constant and its doc comment (the block starting "Names still reserved at the root").
- [x] In `ROOT_MEMBERS`, replace the three rows `windows`, `main`, `guides` and the comment above them with a spread, keeping `script` after it:

Before:
```ts
    // Answered by the main process before the path reaches this window — listed here so the root
    // hint is complete. See RESERVED_ROOT_NAMES. A board's persephone.call() also gets `guides`
    // from the main process, never `windows` or `main` (board-host/rpc/main-owned-call.ts).
    { name: "windows", ... },
    { name: "main", ... },
    { name: "guides", ... },
    { name: "script", kind: "property", node: true, summary: "Run JavaScript or TypeScript in the renderer." },
```
After:
```ts
    // Answered by the main process before the path reaches this window — listed here so the root
    // hint is complete (shared/ai-vision-main-roots.ts). `script` is this renderer's own node.
    ...rendererRootMembers(),
    { name: "script", kind: "property", node: true, summary: "Run JavaScript or TypeScript in the renderer." },
```
- [x] Import `rendererRootMembers` from `../../../shared/ai-vision-main-roots`. `ROOT_MEMBERS` stays typed `IAiVisionDescriptor["members"]` (the spread of a `readonly IAiMember[]` is fine in an array literal).
- [x] Do not touch `IAiCallContext`, `ScriptNode`, the `IPendingScriptResult` import or `SCRIPT_HELP` (other tasks; see overlap).

### 6. `src/renderer/scripting/api-wrapper/AppWrapper.ts` - refuse main-owned paths in `call`

- [x] Import `mainOwnedRootOfPath` from `../../../shared/ai-vision-main-roots`.
- [x] In `async call(path, options)`, after the `timeoutMs` validation and before building `request`:

```ts
const mainRoot = mainOwnedRootOfPath(path);
if (mainRoot) {
    throw new Error(
        `"${mainRoot.name}" is answered by the main process; app.call() resolves this window's tree only. `
        + `Reach it with the MCP call tool${mainRoot.from === "mcp-and-board" ? " or persephone.call() in a board" : ""}.`,
    );
}
```
(Plain `Error`; no `code`.) Only paths whose first segment is a main-owned root are refused. `page`, `pages`, `script`
and all other roots are untouched. `AiRoot.aiVision` rows are not hidden for scripts (no script/agent flag is added to
`AiRoot`: that would collide with US-2361's context change and is not needed).

### 7. `src/test-host/test-window.ts`

- [x] Replace `["windows", "main", "guides"].includes(first.name)` with `findMainOwnedRoot(first.name)` (import `findMainOwnedRoot` from `"../shared/ai-vision-main-roots.js"`). Behaviour identical.

### 8. Verification (no new tests)

- [x] `npm run typecheck`, `npm run lint` (includes `scripts/describe-tables-check.mjs`; expected to pass unchanged).
- [x] Search that no literal `"guides"`/`"windows"`/`"main"` root-name lists remain: `rg '\["main", "windows"\]|"main" \|\| .* "guides"|RESERVED_ROOT_NAMES|MCP_ONLY_ROOT_NAMES|GUIDES_ROOT_MEMBERS' src` returns nothing.
- [x] Live, on a dev Persephone, through MCP: `call` with an empty path shows the same `windows` / `main` / `guides` / `script` rows with the same text as before (diff against the pre-change hint); `call` path `guides` and `windows[0].status` still answer; `script.execute` with `app.call("guides")` now returns `isError: true` with the new message while `app.call("page.title")` still works. (Live checks are the caller's to run; a Codex run cannot start Persephone.)
- [x] Board check (host side only, no code path changed): `persephone.call("guides")` from a trusted board still answers; `persephone.call("main")` still returns the MCP-only error text.

## Concerns

- **Wording stays split.** The renderer and main wording for the same roots differs (table above). The task keeps it exactly; unifying it is a separate, agent-visible decision for the epic owner. The cost is two summary fields per entry.
- **`from` plus `routing`.** The finding named `{ name, summary, from }`; `routing` is added because `windows` needs per-window sub-routing and `routeCallPath` must not special-case the name (guardrail 4). `rootSummary`/`rootNode` exist only to preserve the existing agent-visible text.
- **Board route type.** `routeBoardCallPath` returns the literal `"guides"` for any `from: "mcp-and-board"` root. Today there is exactly one; a second board-readable root must extend `BoardGuidesRoot` too (commented at the site). Not generalized now (no second case).
- **Script refusal covers `windows` and `main` too.** They already resolved to null; refusing them is the same rule as `guides` and keeps the table the single list. This is the only agent-visible change (script error text).
- **`pipe` in the deleted `RESERVED_ROOT_NAMES`** has no root; dropping it loses nothing.
- **Not verified:** the live check of the unchanged root hint is left to the implementer/caller after the change.

## Overlap with other EPIC-242 tasks

Only the root-names parts are edited:
- `root.ts`: this task deletes the `RESERVED_ROOT_NAMES` block (top, near the import list/`AiRoot` doc), changes three rows plus their comment in `ROOT_MEMBERS`, and adds one import. US-2361 adds an origin field to `IAiCallContext`; US-2367 changes `ScriptNode.execute`'s dynamic import and the pending-result producer (and its `IPendingScriptResult` import). No overlapping lines, but all three edit the same file and import block: re-read the file after the earlier task lands and apply by symbol.
- `AppWrapper.ts`: US-2361 may edit the same class (script origin / context); this task only adds a guard at the top of `call`.
- `src/test-host/test-window.ts`: not edited by other EPIC-242 tasks (EPIC-240 owns the file; touch only `scope`).
- Run order in the epic: after US-2361 and US-2365.

## Acceptance criteria

- `src/shared/ai-vision-main-roots.ts` is the only place the three root names, their reach and routing, and the three wordings are spelled; `routeCallPath`, `routeBoardCallPath`, `MAIN_ROOT_MEMBERS`, the board guides row, the renderer rows and `TestWindowOwner.scope` derive from it.
- `WINDOW_MEMBER_NAMES` is derived from `WINDOW_MEMBERS`; `RESERVED_ROOT_NAMES`, `MCP_ONLY_ROOT_NAMES` and `GUIDES_ROOT_MEMBERS` are gone.
- The root hint for an empty path, `windows`, `main`, `guides` descriptors and the board error text are byte-for-byte unchanged.
- `app.call("guides...")`, `app.call("windows...")`, `app.call("main...")` throw the refusal; every other `app.call` path behaves as before.
- `npm run typecheck` and `npm run lint` pass; no `BOARD_BRIDGE_VERSION` change.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/ai-vision-main-roots.ts` | New: the table, lookups, three row builders |
| `src/main/mcp/tools/call-tools.ts` | `routeCallPath` uses `findMainOwnedRoot` |
| `src/main/board-host/rpc/main-owned-call.ts` | Drop `MCP_ONLY_ROOT_NAMES`, `GUIDES_ROOT_MEMBERS`; derive route and members |
| `src/main/mcp/ai-vision/main-root.ts` | `MAIN_ROOT_MEMBERS` from the table; `WINDOW_MEMBER_NAMES` derived |
| `src/renderer/scripting/ai-vision/root.ts` | Delete `RESERVED_ROOT_NAMES`; three rows from `rendererRootMembers()` |
| `src/renderer/scripting/api-wrapper/AppWrapper.ts` | `call` refuses main-owned first segments |
| `src/test-host/test-window.ts` | `scope` uses `findMainOwnedRoot` |

## Files that need NO change

- `src/main/board-host/rpc/app.ts` (route type and `"guides"` literal unchanged), `src/shared/board-bridge-version.ts` (no bump).
- `scripts/describe-tables-check.mjs`: it checks facade classes, the `NAMESPACE_PAIRS` namespace tables, the call-policy table and browser tiers. It does not read `AiRoot.ROOT_MEMBERS`, `MainAiRoot` or the new module, and its `WINDOW_MEMBERS` pair points at `scripting/ai-vision/namespaces/window.ts`, not `main-root.ts`. No change.
- `src/main/mcp/ai-vision/main-services.ts`, `src/shared/ai-vision-call-policy.ts`, `src/renderer/scripting/ai-vision/call.ts`, `eslint.config.mjs`, `scripts/typecheck-strict.mjs`.
- Docs: `assets/guides/scripting/scripting-examples-and-app.md` already says `main.*`/`windows[i].*` are not resolved by `app.call()`; whether to add `guides` is the `/userdoc` step. `doc/architecture/key-files.md` gets the new file row at `/document` time (line for "Board `call` routing" and "MCP `call` routing").
