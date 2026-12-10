# US-2325: Shared call policy module; wait members on descriptors; bridge timeouts and startup restore

## Status

**Status:** Planned
**Priority:** High
**Epic:** [EPIC-234](../../epics/EPIC-234.md) (roadmap 1.1; findings SCR-1 and BUG-6 of
[06-scripting-ai-vision](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md))
**Started:**
**Completed:**

## Goal

Create the one owner of forwarded-call member facts, `src/shared/ai-vision-call-policy.ts`, and use it for the two
decisions made today by private path regexes: how long main's renderer bridge waits for a call, and whether the
renderer waits for startup restore before resolving it. Every wait member's descriptor row takes its `wait` from the
shared table, so a long automation wait works for every page spelling and every wait member, aliases included (BUG-6).

## Background

### The bug (BUG-6), verified against the code

`automationWaitBridgeTimeout` (`src/main/mcp/tools/call-tools.ts`, next to `AUTOMATION_WAITS`) extends the bridge
timeout only when the path matches `^pages\[[^\]]+\]\.editor\.` or `^window\.screen\.`, and only for nine method names:
`waitFor`, `waitForSelector`, `waitForNavigation`, `waitForURL`, `waitForResponse`, `navigateAndWait`, `back`,
`forward`, `wait`. Everything else gets the RPC default, `REQUEST_TIMEOUT_MS = 30_000` in `src/main/renderer-rpc.ts`
(passed as `timeoutMs ?? REQUEST_TIMEOUT_MS` to `pendingRequests.create`), and returns `Request timeout`
(`RENDERER_REQUEST_TIMEOUT_MESSAGE`) while the renderer is still waiting. Missed spellings: `page.editor.*`,
`app.pages[0].editor.*`, `pages.activePage.editor.*`, `pages.popoverPage.editor.*` and a call written in the path
(`pages[0].editor.waitFor({"time":40})`, whose in-path args the current code never reads, because it receives only the
`args` parameter). Missed members: `waitForDownload`, `reload`, and the Playwright aliases `goto`, `goBack`,
`goForward`, `waitForTimeout`.

Two further defects of the current function: with defaults (`requested = 10_000`) it returns **15 s**, which is
shorter than the 30 s default the call would otherwise get; and it matches by method name only, so
`pages[i].editor.back()` on the About editor (`AboutEditorFacade.back()`, no timeout) also gets 15 s.

### Inventory: every member that can wait on the automation hosts

Hosts: browser editor facade (`BrowserEditorFacade.ts`), board editor facade (`BoardEditorFacade.ts`), `window.screen`
(`namespaces/window-screen.ts`). The shared group `BROWSER_AUTOMATION_MEMBERS` is spread into all three; the other
rows live only in `BROWSER_EDITOR_MEMBERS` / `BROWSER_PLAYWRIGHT_ALIAS_MEMBERS` (browser). Board `reload()` takes no
options (`BoardEditorFacade.reload()`), so it is not a wait member of the board host.

Requested wait is the value read from the `call` arguments. "Renderer default" and "renderer max" are what the
renderer applies itself.

| Member (hosts) | Argument | Field and unit | Renderer default | Renderer max (clamp) | Evidence |
|---|---|---|---|---|---|
| `waitFor` (browser, board, screen) | 0 (options) | `time` in **seconds** (wins), else `timeout` ms | 10 000 ms (`time` mode ignores `timeout`) | `timeout`: 595 000; `time`: none | `automation/queries.ts` `waitFor`: `Math.min(options.timeout ?? 10_000, 595_000)`, `mode.seconds * 1000` unclamped; `AutomationSurface.waitFor` |
| `waitForSelector` (browser) | 1 (options) | `timeout` ms | 10 000 | 595 000 | `BrowserEditorFacade.waitForSelector` -> `queries.waitFor` |
| `waitForNavigation` (browser) | 0 (options) | `timeout` ms | 10 000 | 595 000 | `navigation.ts` `waitForNavigationEvents` (`options.timeout ?? 10_000`); `cdp-waits.ts` `armNavigationWait` clamps `[1, 595_000]` |
| `waitForURL` (browser) | 1 (options) | `timeout` ms | 10 000 | 595 000 | same path, `kind: "url"` |
| `waitForResponse` (browser, board, screen) | 1 (options) | `timeout` ms | 10 000 | 595 000 | `cdp-waits.ts` `armResponseWait` (default line `options.timeout === undefined ? 10_000`; timer `Math.min(timeout, 595_000)`) |
| `navigateAndWait` (browser) | 1 (options) | `timeout` ms | 10 000 | 595 000 | `navigation.ts` `navigateAndWait` -> `waitForNavigationEvents` |
| `back`, `forward`, `reload` (browser) | 0 (options) | `timeout` ms | 10 000 | 595 000 | `navigateBackAndWait` -> `waitForNavigationEvents` |
| `waitForDownload` (browser) | 0 (options) | `timeout` ms | 10 000 | 595 000 | `src/main/download-capture.ts` `validateTimeout` (`DEFAULT_DOWNLOAD_WAIT_TIMEOUT_MS`, `MAX_DOWNLOAD_WAIT_TIMEOUT_MS`) |
| `wait` (browser) | 0 (ms) | the argument itself, ms | none (`wait()` sleeps 0) | none | `BrowserEditorFacade.wait` is a bare `setTimeout(resolve, ms)` |
| `goto` (alias) | 1 (options) | = `navigateAndWait` | = target | = target | `browser-playwright-aliases.ts`: `host.navigateAndWait(url, options)` |
| `goBack`, `goForward` (alias) | 0 (options) | = `back` / `forward` | = target | = target | same file, `host.back(options)` / `host.forward(options)` |
| `waitForTimeout` (alias) | 0 (ms) | = `wait` | = target | = target | same file, `host.wait(ms)` |

Members that wait but are **not** added (and why):

- `waitForFunction` (shared group; argument 1, `timeout`): the renderer clamps at `MAX_TIMEOUT = 28_000`
  (`automation/wait-for-function.ts`; the descriptor help says "clamped at 28,000 ms"). 28 s is under the 30 s bridge
  default with a 2 s margin, and the guide states "This wait does not extend the outer request timeout". Keep the clamp,
  leave the member out of the table, note the margin in a comment above the table.
- Locator actions (`click`, `hover`, `type`, `select`, `focus`, `drag`, `mouseDown`, `wheel`, `pressKey`, ...) with a
  `timeout` option: `automation/locator.ts` clamps to `MAX_ACTION_TIMEOUT = 28_000` (default 5 000). They can wait
  past 25 s but never past 28 s, so the 30 s default covers them. Out of scope; same comment.
- `script.execute` / `script.result` (25 s long-poll, `SCRIPT_RUN_WAIT_MS` in `ai-vision/root.ts`), `events.wait`,
  `ui.guide.*` (`BLOCKING_RENDERER_PATHS`), capability agent calls and `.editor.app` calls keep their own branches.

Renderer-side gaps, recorded and **left as is** (conservative): `wait(ms)` and `waitFor({ time })` have no renderer
clamp, so a value above 595 s still gets the 600 s bridge cap and ends with `Request timeout` while the renderer sleeps.

### Startup restore today

`call-command.ts` `isPageDependentPath` is a regex: `^(?:app\.)?pages(?:\.|\[|$)`, `^(?:app\.)?page(?:\.|\[|$)`,
`^script\.execute(?:\.|$)`. `ScriptNode.execute` (`ai-vision/root.ts`) and `PageWrapper.runScript` also await
`pages.startupRestore.waitForSettled()` themselves because they run from scripts and board calls too; they stay.
`script.result(runId)` is **not** page dependent: a run id exists only after `execute` already waited for restore
(`ScriptNode.execute`), so it stays out. `script.execute(` written as a call segment is missed by the regex
(`(?:\.|$)` fails on `(`); the new classifier covers it, which only adds an idempotent wait.

### How `parsePath` represents a call (verified in `node_modules/ai-vision/dist/core/path-parser.js`)

- `pages[0].editor.waitFor` -> `member(pages) index(0) member(editor) member(waitFor)`.
- `pages[0].editor.waitFor({"time":40})` -> `... call(waitFor, args: [{time:40}])`. In-path args are JSON.
- `pages["id"].editor` -> `member(pages) index("id") member(editor)`; `editor()` would be a `call(editor, [])`.
- `$help` / `$describe` are terminal `help` / `describe` segments (never a call).
- The resolver (`resolver.js`) uses `isLast && request.args ? request.args : segment.args`: the `args` parameter wins when
  given; otherwise a last call segment's own args apply; a last bare member with no `args` only describes.
- A syntax error throws `PathSyntaxError` (`capabilityAgentBridgeTimeout` already catches it).

## Implementation plan

### 1. New module `src/shared/ai-vision-call-policy.ts` (the owner)

Imports only `ai-vision` (`parsePath`, `type IAiMember`, `type PathSegment`) and, if wanted, other `src/shared/` files.
`src/shared/ai-vision-timeout.ts` already imports `ai-vision`, so the `sharedBoundary` zone in `eslint.config.mjs`
(shared may import shared, ipc, node_modules) allows it. Main, renderer and test-host import `src/shared` freely: the
only zone with `src/shared` as a target is `sharedBoundary`, and there is no zone for `src/test-host`.

Contents, in order:

```ts
import { parsePath, type IAiMember, type PathSegment } from "ai-vision";

/** The renderer's own ceiling for an automation wait; cdp-waits, download-capture and automation/queries clamp to it. */
export const AUTOMATION_WAIT_MAX_MS = 595_000;
/** main's renderer RPC deadline when a call names none (src/main/renderer-rpc.ts). */
export const DEFAULT_BRIDGE_TIMEOUT_MS = 30_000;
/** Time the bridge allows beyond the requested wait for the renderer to answer with its own result. */
export const AUTOMATION_BRIDGE_ALLOWANCE_MS = 5_000;

export type CallPolicyHost = "browser" | "board" | "screen";

export interface ICallWaitField { readonly name: "timeout" | "time"; readonly unit: "ms" | "s" }

/** How a member's requested wait is read from its call arguments. */
export interface ICallWaitPolicy {
    /** Index of the argument that carries the wait. */
    readonly argIndex: number;
    /** `"value"`: the argument is the wait in ms. Otherwise the argument is an options object and the first
     *  finite number among these fields (in order) is the wait. */
    readonly read: "value" | readonly ICallWaitField[];
    /** The renderer's own default when no wait is given. */
    readonly defaultMs: number;
    /** The renderer's own clamp, when it is below AUTOMATION_WAIT_MAX_MS. Omit for the shared ceiling. */
    readonly maxMs?: number;
}

/** Filled by US-2326 (the seven kinds are listed in EPIC-234 "Design"). */
export type SensitiveMemberKind =
    | "storage-state" | "storage-set" | "init-script" | "apply-storage-state"
    | "clipboard-read" | "clipboard-write" | "clipboard-reset";

/** A Persephone-local descriptor row; the `ai-vision` package type is unchanged. */
export interface IPersephoneAiMember extends IAiMember {
    readonly wait?: ICallWaitPolicy;
    readonly sensitive?: SensitiveMemberKind;
}

export interface IMemberCallPolicy {
    /** Hosts whose descriptors carry this member row (read by the describe check, US-2328). */
    readonly hosts: readonly CallPolicyHost[];
    readonly wait?: ICallWaitPolicy;
    readonly sensitive?: SensitiveMemberKind;
}
```

The table, one declaration, keyed by the member path **under the host** (`"waitFor"`; US-2326 adds `"storageState"`,
`"storage.set"`, `"clipboard.readText"`, ...). Aliases share the target's policy object, so they cannot diverge:

```ts
const NAV_WAIT: ICallWaitPolicy = { argIndex: 1, read: [{ name: "timeout", unit: "ms" }], defaultMs: 10_000 };
const NAV_WAIT_FIRST: ICallWaitPolicy = { ...NAV_WAIT, argIndex: 0 };   // back, forward, reload, waitForNavigation
const SLEEP: ICallWaitPolicy = { argIndex: 0, read: "value", defaultMs: 0 };

export const CALL_MEMBER_POLICY: Readonly<Record<string, IMemberCallPolicy>> = {
    waitFor:           { hosts: ["browser", "board", "screen"], wait: { argIndex: 0, read: [{ name: "time", unit: "s" }, { name: "timeout", unit: "ms" }], defaultMs: 10_000 } },
    waitForSelector:   { hosts: ["browser"], wait: NAV_WAIT },
    waitForURL:        { hosts: ["browser"], wait: NAV_WAIT },
    waitForResponse:   { hosts: ["browser", "board", "screen"], wait: NAV_WAIT },
    navigateAndWait:   { hosts: ["browser"], wait: NAV_WAIT },
    goto:              { hosts: ["browser"], wait: NAV_WAIT },          // alias of navigateAndWait
    waitForNavigation: { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    back:              { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    goBack:            { hosts: ["browser"], wait: NAV_WAIT_FIRST },    // alias of back
    forward:           { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    goForward:         { hosts: ["browser"], wait: NAV_WAIT_FIRST },    // alias of forward
    reload:            { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    waitForDownload:   { hosts: ["browser"], wait: NAV_WAIT_FIRST },
    wait:              { hosts: ["browser"], wait: SLEEP },
    waitForTimeout:    { hosts: ["browser"], wait: SLEEP },             // alias of wait
};
```

Add a comment above the table: members bounded by a 28 s renderer clamp (`waitForFunction`, locator action `timeout`)
are not listed because the 30 s default covers them; raising either clamp past 25 s means adding it here.

Helpers (exported where the descriptor rows or other tasks need them):

```ts
/** The wait policy of a table member; throws at module load if a descriptor names a member the table lacks. */
export function callWaitPolicy(memberPath: string): ICallWaitPolicy;

/** Drops BOTH policy fields (`wait` and `sensitive`) so `$describe` output stays what agents see today. */
export function toAgentMember<T extends IPersephoneAiMember>(member: T): IAiMember;

export interface IClassifiedCall {
    /** Set only when the renderer call may outlive the 30 s default; never shorter than the default. */
    readonly bridgeTimeoutMs?: number;
    readonly needsStartupRestore: boolean;
    readonly sensitive?: SensitiveMemberKind;   // US-2326
}
export function classifyCall(path: string, args?: readonly unknown[]): IClassifiedCall;
```

Internal helper (guardrail 8): `parseCallTarget(path): { segments, rootName, afterHost?: PathSegment[] }` does steps 1
and 3 once: parse, strip `windows[i]` and `app`, name the root, and locate the host anchor (`window.screen` or the first
`editor` segment under a `page`/`pages` root) returning the segments after it. `classifyCall` and US-2326's sensitive
member matcher both use it; US-2326 must not add a second parser. Descriptor syntax stays parallel: `wait:
callWaitPolicy("x")` now, `sensitive: callSensitivePolicy("x")` added by US-2326 (it also defines the sensitive table
rows, `hosts: ["browser"]`, in this same `CALL_MEMBER_POLICY`; the `SensitiveMemberKind` union stays defined here).

`classifyCall` algorithm (parse once; a `PathSyntaxError` returns `{ needsStartupRestore: false }`, which is fine
because `aiCall` answers the syntax error itself without needing restored pages):

1. `segments = parsePath(path)`. Strip a leading `windows[<index>]` pair (main already strips it, the runner and request
   log may not). Strip a leading `app` member (`app.page`, `app.pages`).
2. `needsStartupRestore`: first remaining segment is a member named `page` or `pages`, **or** `script` followed by
   `execute` (member or call). Equals today's coverage, plus the `script.execute(` call spelling. Not `script.result`.
3. Host anchor, in this order:
   - `window` -> `screen`: member path = names of segments after `screen`.
   - `page` / `pages` root: find the first segment of type member or call named `editor` at index >= 1 (this accepts
     `page.editor`, `pages[i]`, `pages["id"]`, `pages.activePage`, `pages.popoverPage`, `page.grouped.editor`). Member
     path = names after `editor`.
   - Anything else (`capabilities`, `boards`, `events`, `ui`, `script`, ...): no member classification.
4. Member path = names of the following `member` / `call` segments joined by `.`. If the next segment is named `app`
   (remote model; keeps `remoteAppBridgeTimeout`), an `index`, `help` or `describe`, return no classification.
   Only the **last** segment may carry the invocation: a last `call` segment, or a last `member` when `args` is an array.
   A last bare member without args only describes, so it gets no bridge timeout (today's code extended it anyway).
5. Effective args: the `args` parameter if it is an array, else the last call segment's `args`.
6. Look up `CALL_MEMBER_POLICY[memberPath]`. For a `wait` policy compute `requestedMs`:
   `read === "value"`: `args[argIndex]` if a finite number, else `defaultMs`. Options: `args[argIndex]` if a plain object,
   first field whose value is a finite number, `time` multiplied by 1000, else `defaultMs`. Clamp to `[0, maxMs ?? AUTOMATION_WAIT_MAX_MS]`.
   (Non-numbers fall back to the default, as today; the renderer validates and rejects them itself.)
7. `bridge = Math.min(requestedMs + AUTOMATION_BRIDGE_ALLOWANCE_MS, AUTOMATION_WAIT_MAX_MS + AUTOMATION_BRIDGE_ALLOWANCE_MS)`
   (at most 600 000 ms). Return it only when `bridge > DEFAULT_BRIDGE_TIMEOUT_MS`, otherwise `undefined`
   (the call keeps the 30 s default). So `waitFor()` with defaults gives `undefined` (was 15 000), `wait(40000)` gives
   `45000`, `waitForDownload({ timeout: 595000 })` gives `600000`, and nothing is ever shorter than today's 30 s.

Constant naming (guardrail 8): `DEFAULT_BRIDGE_TIMEOUT_MS` is also the value `renderer-rpc.ts` spells as
`REQUEST_TIMEOUT_MS = 30_000`; make that file import it so the rule has one name (see step 3). Do not touch
`CAPABILITY_AGENT_BRIDGE_ALLOWANCE_MS` (capability limits, same 5 s value, different owner).

### 2. Descriptor rows take `wait` from the table

Type the three row tables with the local extension and add `wait: callWaitPolicy("<member>")` as a literal property
(the describe check `scripts/describe-tables-check.mjs` reads rows by `name` / `kind` properties through `satisfies`,
`as`, `.map` and spreads, so an added property keeps it working; US-2328 extends it to compare `wait` with the table).

`src/renderer/scripting/ai-vision/browser-automation-members.ts`: `waitFor` and `waitForResponse` rows (shared group;
the three hosts inherit):

```ts
// before
export const BROWSER_AUTOMATION_MEMBERS: readonly IAiMember[] = ([ ... ] satisfies IAiMember[]).map(...)
{ name: "waitFor", kind: "method", signature: "...", summary: "...", help: "..." },
// after
import { callWaitPolicy, type IPersephoneAiMember } from "../../../shared/ai-vision-call-policy";
export const BROWSER_AUTOMATION_MEMBERS: readonly IPersephoneAiMember[] = ([ ... ] satisfies IPersephoneAiMember[]).map(...)
{ name: "waitFor", kind: "method", signature: "...", summary: "...", help: "...", wait: callWaitPolicy("waitFor") },
{ name: "waitForResponse", ..., wait: callWaitPolicy("waitForResponse") },
```

`waitForFunction` gets no `wait` (see inventory).

`src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` `BROWSER_EDITOR_MEMBERS` (annotate
`readonly IPersephoneAiMember[]`): add `wait: callWaitPolicy("<name>")` to `waitForDownload`, `navigateAndWait`, `back`,
`forward`, `reload`, `waitForSelector`, `waitForNavigation`, `waitForURL`, `wait`. Also fix the `waitForDownload` help
sentence that is wrong after this task:

```ts
// before
help: "... timeout defaults to 10 s, at most 595 s (a longer wait needs a longer call timeout); files up to 32 MiB. ..."
// after
help: "... timeout defaults to 10 s, at most 595 s; files up to 32 MiB. ..."
```

(`timeoutMs` on `call` still affects only `.editor.app`; its schema text in `call-tools.ts` stays.)

`src/renderer/scripting/ai-vision/browser-playwright-aliases.ts` (`BROWSER_PLAYWRIGHT_ALIAS_MEMBERS`, annotate
`readonly IPersephoneAiMember[]`): `goto`, `goBack`, `goForward`, `waitForTimeout` get `wait: callWaitPolicy("<name>")`.
Because the table shares the target's policy object, an alias cannot drift from its target.

Type compatibility (check with `npm run typecheck`): `IPersephoneAiMember extends IAiMember`, so these arrays are still
assignable to `readonly IAiMember[]` wherever they are spread (`describeEditor` `members`, `describeWindowScreen`
`members`, board facade `members`). Excess-property checks fire only on fresh object literals with an annotated or
`satisfies` target, which is why the three annotations and the one `satisfies` above change to the local type. No other
`satisfies IAiMember[]` site contains a `wait` property, so none changes.

**Keep `$describe` unchanged for agents.** ai-vision's `buildDescription` returns `visibleMembers(descriptor.members)`
verbatim, so a `wait` property would appear in agent-visible `$describe` output. Strip at the two assembly points with
`toAgentMember`: `EditorFacadeBase.describeEditor` (`const members = description.members.map(toAgentMember)` instead of
`[...description.members]`; it serves the browser and board facades) and `describeWindowScreen` in
`namespaces/window-screen.ts` (`members: [...BROWSER_AUTOMATION_MEMBERS.map(toAgentMember), {...recording}]`). The
function returns the same object when neither field is present, so the other 24 facades are unaffected.

### 3. `src/main/mcp/tools/call-tools.ts` and `src/main/renderer-rpc.ts`

Delete `AUTOMATION_WAITS` and `automationWaitBridgeTimeout` (no other importer: grep finds only `call-tools.ts`; there
are no tests or scripts using them). Keep `BLOCKING_RENDERER_PATHS`, `isBlockingRendererCall`, `remoteAppBridgeTimeout`,
`capabilityAgentBridgeTimeout`, their precedence and the 25 s `script.execute` long-poll invariant comment
(renderer bound 25 s < default bridge 30 s) untouched.

```ts
// before
?? remoteAppBridgeTimeout(forward.path, params.timeoutMs)
?? automationWaitBridgeTimeout(forward.path, Array.isArray(params.args) ? params.args : []);
// after
?? remoteAppBridgeTimeout(forward.path, params.timeoutMs)
?? classifyCall(forward.path, Array.isArray(params.args) ? params.args : undefined).bridgeTimeoutMs;
```

`import { classifyCall } from "../../../shared/ai-vision-call-policy";` The `forward.path` is already stripped of
`windows[i]`. Update the doc comment above the table usage (if any) to say the decision lives in the shared policy.

`renderer-rpc.ts`: `const REQUEST_TIMEOUT_MS = DEFAULT_BRIDGE_TIMEOUT_MS;` (import from the shared module) so the 30 s
has one name.

### 4. `src/renderer/api/mcp/call-command.ts`

```ts
// before
if (isPageDependentPath(path)) {
    const { pages } = await import("../pages");
    await pages.startupRestore.waitForSettled(signal, timeoutMs);
}
...
function isPageDependentPath(path: string): boolean { ...three regexes... }
// after
import { pages } from "../pages";
import { classifyCall } from "../../../shared/ai-vision-call-policy";
if (classifyCall(path, args).needsStartupRestore) {
    await pages.startupRestore.waitForSettled(signal, timeoutMs);
}
```

Delete `isPageDependentPath`. SCR-11 item: the dynamic `import("../pages")` does not dodge a cycle. Evidence: sibling
`request-log.ts` imports `{ pages } from "../pages"` statically and both are loaded by `mcp-call-rpc.ts`; the
`import-x/no-restricted-paths` zones for `src/renderer/api/**` (`uiImportZone`, `apiBoardZone`) do not forbid
`api/pages`. Make it static, run `npm run lint` to confirm; if a zone or a real load-order cycle appears, revert that
one line and record the reason (do not use another dynamic import to dodge it). Leave `await import("../../scripting/ai-vision/call")`
alone (the recorded api -> scripting edge). `ScriptNode.execute` and `PageWrapper.runScript` keep their own waits.

### 5. One ceiling constant

Replace the literal `595_000` with `AUTOMATION_WAIT_MAX_MS` (import from the shared module):

- `src/main/cdp/cdp-waits.ts`: two sites, `Math.min(timeout, 595_000)` in `armResponseWait` and
  `Math.max(1, Math.min(request.timeout, 595_000))` in `armNavigationWait`.
- `src/main/download-capture.ts`: `const MAX_DOWNLOAD_WAIT_TIMEOUT_MS = 595_000;` becomes
  `= AUTOMATION_WAIT_MAX_MS` (or drop the local name and use the import in `validateTimeout`).
- `src/renderer/automation/queries.ts`: `Math.min(options.timeout ?? 10_000, 595_000)` in `waitFor`. The renderer
  `automation/` zone allows `src/shared` ("automation/ imports only api/, core/, IPC, and shared contracts").

### 6. Documentation

- `doc/architecture/scripting.md` (around the "automation waits" sentence near the end of the call-transport section):
  say the bridge deadline for automation waits comes from `classifyCall` in `src/shared/ai-vision-call-policy.ts`, and
  that wait members declare `wait` on their descriptor rows.
- `doc/architecture/key-files.md`: add a row for `src/shared/ai-vision-call-policy.ts` next to the
  `ai-vision-timeout.ts` row (remote AiVision timeout precedence).
- Guides (`assets/guides/`): no change. `agents/browser.md` and `agents/boards/bridge-versions-browser-automation.md`
  already state "595 seconds"; the 28 s `waitForFunction` text is unchanged. `mcp-setup/available-tools.md` talks about
  `timeoutMs` for `.app` calls only, still correct. No `npm run guides:check` run is needed.
- The only agent-facing text that changes is the `waitForDownload` help edit above (descriptor text standards:
  [ai-vision-descriptors.md](../../standards/ai-vision-descriptors.md) section 3, one owner per fact: the 595 s ceiling is
  stated by the member, not by a call-level knob).

### BOARD_BRIDGE_VERSION

**No change.** Nothing touches `window.persephone`; the work is main/renderer transport, shared constants and
descriptor rows.

## Concerns / Open questions (all resolved)

1. **Host discrimination is by member path only.** Main cannot know the editor kind from the path, so `back()` on the
   About editor reaches the same table entry. Resolved: harmless, a missing or small timeout yields `undefined`
   (default 30 s), and a stray `timeout` can only lengthen a bridge. The `hosts` field exists for the describe check.
2. **`wait` / `waitFor({ time })` above 595 s.** The bridge caps at 600 s, the renderer sleeps on. Resolved: leave the
   renderer unclamped (changing it is a behaviour change outside SCR-1); recorded above.
3. **Should `waitForFunction` and locator action timeouts be in the table?** Resolved: no. Both are clamped at 28 s,
   inside the 30 s default; adding them would lengthen their bridge to 33 s for no failure observed. Comment in the
   table says to add them if either clamp is raised.
4. **`script.result` restore?** Resolved: not page dependent (see Background); coverage stays as today.
5. **Syntax errors in `classifyCall`.** Resolved: return the empty classification, the resolver reports the error.
6. **`wait` leaking into `$describe`.** Resolved: stripped (both `wait` and `sensitive`) with `toAgentMember` at the two assembly points. US-2326 must apply it wherever its sub-facade descriptors (storage, clipboard) are assembled if they do not go through `describeEditor`.
7. **`sensitive` placeholder.** Resolved: the `SensitiveMemberKind` union and the `sensitive?: SensitiveMemberKind` fields exist now (empty); US-2326
   adds the entries and the summarizing rules. Nothing in this task writes a `sensitive` value.

## Acceptance criteria

- [x] `src/shared/ai-vision-call-policy.ts` exists with `AUTOMATION_WAIT_MAX_MS`, `ICallWaitPolicy`,
      `IPersephoneAiMember`, one `CALL_MEMBER_POLICY` table, `callWaitPolicy`, `toAgentMember`, `classifyCall`.
- [x] `AUTOMATION_WAITS` and `automationWaitBridgeTimeout` are gone; `call-tools.ts` uses `classifyCall(...).bridgeTimeoutMs`
      after the unchanged blocking, capability and remote-app branches.
- [x] `isPageDependentPath` is gone; `call-command.ts` uses `classifyCall(path, args).needsStartupRestore` with a static
      `pages` import (or a recorded reason it must stay dynamic).
- [x] No literal `595_000` remains in `src/` outside the shared module; `renderer-rpc.ts` takes the 30 s from the shared name.
- [x] Every wait member in the inventory has `wait: callWaitPolicy(...)` on its descriptor row; aliases share their target's policy.
- [x] `$describe` output of the browser editor, board editor and `window.screen` is byte-identical to before.
- [x] `npm run typecheck`, `npm run lint` (includes the describe-table check) pass.
- [ ] Live checks below pass.

## Verification (live, Persephone's MCP `call`)

Use a browser page the agent opened with `pages.openUrlInBrowserTab` (`args: ["https://example.com"]`; returns the page id), so the page is agent-owned.

1. `path: "page.editor.waitForTimeout", args: [40000]` returns normally after ~40 s (was `Request timeout` at 30 s).
2. `path: "pages[0].editor.waitForSelector", args: ["#does-not-exist", { timeout: 40000 }]` returns the renderer's
   `Timed out waiting for attached selector ... (timeout 40000 ms)` error, not `Request timeout`.
3. `path: "pages.activePage.editor.waitFor", args: [{ time: 35 }]` and the in-path spelling
   `pages[0].editor.waitFor({"time":35})` both succeed after ~35 s.
4. `pages[0].editor.waitForDownload`, `args: [{ timeout: 40000 }]` with no download: renderer timeout error
   (`Timed out waiting for a browser download.`) after ~40 s. `goto` / `goBack` with `{ timeout: 40000 }` on a hanging URL
   likewise end with the navigation timeout, not `Request timeout`.
5. `window.screen.waitFor`, `args: [{ time: 35 }]` and a board page `pages[i].editor.waitFor` succeed.
6. Regression: `page.editor.waitFor` with `args: [{ selector: "#x", timeout: 1000 }]` fails fast with the renderer error;
   `events.wait`, `script.execute` of a 30 s script (pending after 25 s) and a `.editor.app` call still behave as before;
   a plain `page.content` read is unchanged.
7. `pages[0].editor.$describe`: members carry no `wait` field.
8. Cold start: send `pages[0].content` immediately after launching the app; it waits for startup restore (unchanged).

No unit tests (project policy).

## Files Changed

| File | Change |
|---|---|
| `src/shared/ai-vision-call-policy.ts` | **New.** Owner: constants, `ICallWaitPolicy`, `IPersephoneAiMember`, table, `callWaitPolicy`, `toAgentMember`, `classifyCall` |
| `src/main/mcp/tools/call-tools.ts` | Remove `AUTOMATION_WAITS` / `automationWaitBridgeTimeout`; call `classifyCall` |
| `src/main/renderer-rpc.ts` | `REQUEST_TIMEOUT_MS` from `DEFAULT_BRIDGE_TIMEOUT_MS` |
| `src/renderer/api/mcp/call-command.ts` | Replace `isPageDependentPath`; static `pages` import |
| `src/main/cdp/cdp-waits.ts` | Import `AUTOMATION_WAIT_MAX_MS` (two sites) |
| `src/main/download-capture.ts` | Import `AUTOMATION_WAIT_MAX_MS` |
| `src/renderer/automation/queries.ts` | Import `AUTOMATION_WAIT_MAX_MS` |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | Local member type; `wait` on `waitFor`, `waitForResponse` |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | Local member type; `wait` on nine rows; `waitForDownload` help fix |
| `src/renderer/scripting/ai-vision/browser-playwright-aliases.ts` | Local member type; `wait` on `goto`, `goBack`, `goForward`, `waitForTimeout` |
| `src/renderer/scripting/api-wrapper/EditorFacadeBase.ts` | `describeEditor` strips policy fields with `toAgentMember` |
| `src/renderer/scripting/ai-vision/namespaces/window-screen.ts` | `describeWindowScreen` strips policy fields |
| `doc/architecture/scripting.md`, `doc/architecture/key-files.md` | Pointer to the policy module |

## Files that need NO changes

- `src/ipc/renderer-rpc.ts`, `src/main/mcp/tools/params.ts`, `src/main/mcp/server-factory.ts` (bridge params are unchanged).
- `src/shared/ai-vision-timeout.ts`, `src/shared/capability-limits.ts` (the `.app` and capability timeout rules stay).
- `src/renderer/scripting/ai-vision/root.ts` (`ScriptNode.execute` keeps its own restore wait and its dynamic import),
  `src/renderer/scripting/api-wrapper/PageWrapper.ts` (`runScript`), `ScriptRunner.ts`, `run-page-script.ts`.
- `src/renderer/automation/wait-for-function.ts`, `automation/locator.ts` (28 s clamps stay), `navigation.ts`.
- `src/renderer/api/mcp/request-log.ts`, `src/test-host/` (US-2326 / US-2327).
- `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts`, `board-editor-facade-definitions.ts`, `AutomationSurface.ts`,
  `src/renderer/api/window-screen.ts` (they inherit the shared rows).
- `scripts/describe-tables-check.mjs` (US-2328), `eslint.config.mjs` (zones already allow all imports above).
- `src/renderer/api/types/*.d.ts` (no member signature changes), `assets/guides/**` (no stated limit changes),
  `src/shared/board/` and `window.persephone` (no `BOARD_BRIDGE_VERSION` bump).
- The `ai-vision` npm package.
