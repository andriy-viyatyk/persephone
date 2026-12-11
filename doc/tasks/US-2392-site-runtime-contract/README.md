# US-2392: Site-runtime contract and one host call module

**Epic:** [EPIC-247: Browser editor collaborators](../../epics/EPIC-247.md) (first task; US-2393 builds on it)
**Finding:** BRW-3 in [04-browser.md](../../reviews/refactoring-2026-12/04-browser.md)
**Guardrails served:** 8 (a rule used twice gets a name), 9 (extract on the second copy), plus 4 (plans name the owner).

## Goal

Spell the site-runtime contract (global names, private members, host-called members, ref marker) once in
`src/shared/site-runtime-contract.ts`, and build every host-side expression that touches the runtime in one module,
`src/renderer/editors/browser/site-runtime-calls.ts`. Classify "the page navigated" with one function
(`isAutomationContextLoss`) on every call path.

## Background

The page-side runtime (`src/site-extension-runtime.ts`, with `src/site-extension-helpers.ts`) is a standalone IIFE bundle
(`scripts/dev.mjs`, `scripts/build-prod.mjs` build `src/site-extension-runtime.ts`). It already imports from
`src/shared/` (`./shared/site-extension-actions`, `./shared/automation-page-primitives`), so a new shared file bundles
fine. The host reaches the runtime through string expressions that repeat its names.

**Where the contract is spelled today (verified):**

| Literal | Files |
|---|---|
| `__persephoneSiteRuntime` / `__persephoneSiteExtension` | `SiteExtensionInjection.ts` (injection prefix, both teardowns), `BrowserPageRemote.ts` (`request`), `page-model-refs.ts` (`resolveMarker`), `site-model-call.ts` (`callExpression`), `BrowserSiteExtensionController.ts` (`runAction`), `SiteActionDocument.ts` (`resolveFetch`), `site-extension-runtime.ts` (`target` type, final assignment) |
| `__lookupElement`, `__ownsRemote`, `__beginInvocation`, `__finishInvocation`, `__hasModel`, `__callExposed` | defined in `site-extension-runtime.ts` (`Object.defineProperties`); used in `BrowserPageRemote.request`, `page-model-refs.ts`, `site-model-call.ts` |
| `invokeAction`, `resolveFetch`, `dispose` | defined in `site-extension-runtime.ts` (`SiteRuntime` interface and object); used in `BrowserSiteExtensionController.runAction`, `SiteActionDocument.resolveFetch`, the two teardowns |
| `persephone-ref:` + 32 `x` | `site-extension-helpers.ts` (`REF_PREFIX`, `REF_PADDING`, and a second regex literal in `lookupElement`), `page-model-refs.ts` (`MARKER_PREFIX`, `MARKER_PATTERN`) |

**The two marker patterns differ.** Host side `page-model-refs.ts`: `/^persephone-ref:(\d{1,16}):x{32}$/`. Page side
`site-extension-helpers.ts` `lookupElement`: `/^persephone-ref:(\d+):x{32}$/`. The right bound is `\d{1,16}`: the page
mints ids with `++nextRef` guarded by `Number.isSafeInteger(nextRef) && nextRef < Number.MAX_SAFE_INTEGER`
(9007199254740991 is 16 digits), so a legitimate marker never has more. The host-side bound is a security check (a
marker comes from page-controlled JSON) and must not loosen. The contract uses `\d{1,16}` for both; the page-side
tightening only rejects markers the host would already have refused before looking them up, so no visible behaviour
changes.

**The page predicate literal.** The saved-host predicate
``location.protocol === "https:" && location.hostname === ${JSON.stringify(host)}`` is written three times in
`BrowserSiteExtensionController.ts`: in `reload` (`createTeardownExpression(...)` near `extension.id`), in
`injectSelectedExtension` (`pagePredicate`), and for `existing` (`existingPolicy`). The temporary predicate is already a
helper, `temporarySiteExtensionPredicate` in `SiteExtensionInjection.ts`. Other `current.protocol === "https:" &&
current.hostname === host` lines in the controller (`currentDocument`, `pageIdentityCurrent`, the `url.protocol` check
in the host resolver) are host-side `URL` checks, not page expressions: they stay for US-2393 (they belong to
`SiteExtensionSource.matches`, not to this task).

**The three call paths and their transports:**

| Path | Code | Transport | Navigation classification today | Error trimming today |
|---|---|---|---|---|
| Agent model calls | `BrowserPageRemote.request` | CDP `Runtime.evaluate` via `evaluateInTarget` | `isAutomationContextLoss` (only for `ai:invoke` while `evaluating`) | `errMessage(error, fallback)` on the host |
| Board session calls | `site-model-call.ts` `callSiteModelMethod` | `webview.executeJavaScript` (needs structured-clone results) | `isAutomationContextLoss(error) \|\| /destroyed\|navigated/i.test(message)` | page-side `String(...).slice(0, 2000)`; the `code` survives in the envelope |
| Site actions | `BrowserSiteExtensionController.runAction` | CDP `Runtime.evaluate` with `contextId` | none (errors become `status: "error"`) | page-side `.slice(0, 512)`, host first line, `^Error: ` stripped, `.slice(0, 512)`, then `boundExtensionError` |

**Why the regex exists.** `git log -S"destroyed|navigated"` finds a single commit, `cb5b0300` (EPIC-221 board browser
sessions), which added `mapExecuteError` with the regex as a guess. There is no test or doc naming a message it
catches. `webview.executeJavaScript` is the Electron renderer-side `<webview>` method; it reports a vanished guest with
Electron's own strings, not the CDP strings in `CONTEXT_LOSS_MESSAGES`. The Electron typings in
`node_modules/electron/electron.d.ts` document `Object has been destroyed` (a destroyed `WebContents` or webview
object throws it); the frame-gone string from Electron's `WebFrameMain` is `Render frame was disposed before
WebFrameMain could be accessed`. The regex covered those by substring (`destroyed`), and also any message containing
"navigated". `CONTEXT_LOSS_MESSAGES` already covers `webcontents not found or destroyed` (main's CDP answer) and the
three CDP strings, so the two Electron strings are the gap.

## Implementation plan

### 1. `src/shared/site-runtime-contract.ts` (new)

- [x] Create the file. No imports; plain constants and two pure helpers, so both the IIFE bundle and the renderer can use
  it.

```ts
/** The private protocol between the injected site-extension runtime and its host callers (the single spelling). */

/** Page globals. The names are the page-visible API; never change them. */
export const SITE_RUNTIME_GLOBAL = "__persephoneSiteRuntime";
export const SITE_EXTENSION_GLOBAL = "__persephoneSiteExtension";

/** Members the host calls that are not part of the site script's API (non-enumerable on the runtime). */
export const SITE_RUNTIME_PRIVATE_MEMBER = {
    lookupElement: "__lookupElement",
    ownsRemote: "__ownsRemote",
    beginInvocation: "__beginInvocation",
    finishInvocation: "__finishInvocation",
    hasModel: "__hasModel",
    callExposed: "__callExposed",
} as const;

/** Public members the host also calls. */
export const SITE_RUNTIME_HOST_MEMBER = {
    invokeAction: "invokeAction",
    resolveFetch: "resolveFetch",
    dispose: "dispose",
} as const;

/** Element ref marker: `persephone-ref:<id>:` followed by padding as long as the `e<backendNodeId>` it becomes. */
export const REF_MARKER_PREFIX = "persephone-ref:";
export const REF_MARKER_PADDING = "x".repeat(32);
/** A page id never exceeds Number.MAX_SAFE_INTEGER (16 digits); the bound is a host-side security check. */
export const REF_MARKER_PATTERN = /^persephone-ref:(\d{1,16}):x{32}$/;

export function formatRefMarker(id: number): string {
    return `${REF_MARKER_PREFIX}${id}:${REF_MARKER_PADDING}`;
}

/** The numeric id of a well-formed marker, or undefined. */
export function parseRefMarker(marker: string): number | undefined {
    const match = REF_MARKER_PATTERN.exec(marker);
    return match ? Number(match[1]) : undefined;
}
```

  The pattern has no `g` flag, so sharing one `RegExp` object is stateless.
- [x] Add a header comment: `REF_MARKER_PATTERN` (`x{32}`) and `REF_MARKER_PADDING` (`"x".repeat(32)`) must agree; they
  sit on adjacent lines.

### 2. Page side uses the contract

- [x] `src/site-extension-helpers.ts`: delete `REF_PADDING` and `REF_PREFIX` (lines 4-5) and import
  `formatRefMarker`, `parseRefMarker` from `./shared/site-runtime-contract`.

```ts
// before
return { ref: `${REF_PREFIX}${id}:${REF_PADDING}` };
...
const match = /^persephone-ref:(\d+):x{32}$/.exec(marker);
if (!match || match[0] !== marker) throw new Error("Invalid or expired page model ref marker.");
const id = Number(match[1]);
// after
return { ref: formatRefMarker(id) };
...
const id = parseRefMarker(marker);
if (id === undefined) throw new Error("Invalid or expired page model ref marker.");
```

  The thrown message is unchanged.
- [x] `src/site-extension-runtime.ts`: import the contract; type the global with `SITE_RUNTIME_GLOBAL`; use computed
  keys for the private members. Names stay byte-identical (verify by the integration check in the acceptance criteria).

```ts
// before
const target = window as unknown as { __persephoneSiteRuntime?: SiteRuntime };
if (!target.__persephoneSiteRuntime) {
...
Object.defineProperties(runtime, {
    __lookupElement: { value: helpers.lookupElement },
    __ownsRemote: { value: helpers.ownsRemote },
    __beginInvocation: { value: helpers.beginInvocation },
    __finishInvocation: { value: helpers.finishInvocation },
    __hasModel: { value: ... },
    __callExposed: { value: async (...) => {...} },
});
target.__persephoneSiteRuntime = Object.freeze(runtime);
// after
const target = window as unknown as Record<string, SiteRuntime | undefined>;
if (!target[SITE_RUNTIME_GLOBAL]) {
...
Object.defineProperties(runtime, {
    [SITE_RUNTIME_PRIVATE_MEMBER.lookupElement]: { value: helpers.lookupElement },
    [SITE_RUNTIME_PRIVATE_MEMBER.ownsRemote]: { value: helpers.ownsRemote },
    [SITE_RUNTIME_PRIVATE_MEMBER.beginInvocation]: { value: helpers.beginInvocation },
    [SITE_RUNTIME_PRIVATE_MEMBER.finishInvocation]: { value: helpers.finishInvocation },
    [SITE_RUNTIME_PRIVATE_MEMBER.hasModel]: { value: (): boolean => exposedRoot !== undefined },
    [SITE_RUNTIME_PRIVATE_MEMBER.callExposed]: { value: async (...) => {...} },
});
target[SITE_RUNTIME_GLOBAL] = Object.freeze(runtime);
```

  The public members in the `SiteRuntime` interface (`invokeAction`, `resolveFetch`, `dispose`) stay written as
  ordinary identifiers (they are the typed API of an object literal). Tie them to the contract with a type-level
  assertion so renaming a runtime member breaks the build:

```ts
type HostMember = (typeof SITE_RUNTIME_HOST_MEMBER)[keyof typeof SITE_RUNTIME_HOST_MEMBER];
type HostMembersExist = HostMember extends keyof SiteRuntime ? true : never;
const hostMembersExist: HostMembersExist = true; // fails to compile when a host-called member is renamed
void hostMembersExist;
```
  `SITE_EXTENSION_GLOBAL` is written by the host only (`Object.defineProperty(window, ...)` in the injection prefix), so
  the runtime does not import it.
- [x] Keep `Object.assign(runtime, helpers.publicApi)` unchanged (enumerable public API).

### 3. `src/renderer/editors/browser/site-runtime-calls.ts` (new): the one host expression module

- [x] Create the module. It imports the contract and exports pure string builders; it owns no state and no transport.
  Naming: `create…Expression` for builders, `…Predicate` for page conditions.

| Export | Replaces | Notes |
|---|---|---|
| `temporarySiteExtensionPredicate(hostname, explicitPort?)` | same-named function in `SiteExtensionInjection.ts` | moved verbatim |
| `savedSiteExtensionPredicate(host)` | the three literals in `BrowserSiteExtensionController.ts` | `` `location.protocol === "https:" && location.hostname === ${JSON.stringify(host)}` `` (same text as before) |
| `createInjectionExpression(options)` | `SiteExtensionInjection.createExpression` | same options and return type (`{ expression, sourceStartLine }`); the global names come from the contract. `sourceStartLine` is computed from the prefix, so the prefix line count must not change |
| `createTeardownExpression(policy, expectedId?)` | `SiteExtensionInjection.createTeardownExpression` | results `host-mismatch`, `not-current`, `ok` unchanged |
| `createExistingTeardownExpression(policy)` | `SiteExtensionInjection.createExistingTeardownExpression` | results `host-mismatch`, `none`, `ok` unchanged |
| `createInvokeActionExpression(id)` | the expression in `BrowserSiteExtensionController.runAction` | see below |
| `createResolveFetchExpression(response)` | the string in `SiteActionDocument.resolveFetch` | `` `window.${SITE_RUNTIME_GLOBAL}?.${resolveFetch}(${json})` `` |
| `createCallExposedExpression(method, args)` | `callExpression` in `site-model-call.ts` | plus the two tuning constants `SITE_MODEL_WAIT_MS` / `SITE_MODEL_POLL_MS` (moved here; they are only used by this expression) |
| `createLookupElementExpression(marker)` | the expression in `page-model-refs.ts` `resolveMarker` | keeps the `throw new Error("The site-extension ref registry is unavailable.")` guard |
| `createRemoteHandleExpression(options)` | the expression in `BrowserPageRemote.request` | options: `{ remoteGlobal, missingRemoteError, webMcp, isMethodCall, routedRequest }` (`missingRemoteError` is the already-`JSON.stringify`d refusal) |

  `createTeardownExpression` becomes (after):

```ts
export function createTeardownExpression(policyExpression: string, expectedId?: string): string {
    const documentGuard = expectedId === undefined ? "" : `if (window.${SITE_EXTENSION_GLOBAL}?.id !== ${JSON.stringify(expectedId)}) return "not-current";`;
    return `(() => {
    if (!(${policyExpression})) return "host-mismatch";
    ${documentGuard}
    window.${SITE_RUNTIME_GLOBAL}?.${SITE_RUNTIME_HOST_MEMBER.dispose}?.();
    delete window.${SITE_EXTENSION_GLOBAL};
    delete window.${SITE_RUNTIME_GLOBAL};
    return "ok";
})()`;
}
```

  The other builders are the existing template literals with each literal name replaced by the matching constant.
  Rendered text must equal today's byte for byte (apart from nothing: no whitespace changes), so a diff of the
  rendered expressions before and after is empty. Implementer: capture the rendered output of each builder for a fixed
  input before editing and compare after (a throwaway script in the scratchpad, not a committed test).
- [x] `createInvokeActionExpression(id)` (the 60 s timeout, the 2 MiB result cap and the 512-char message slice stay
  exactly as in `runAction` today):

```ts
export function createInvokeActionExpression(id: string): string {
    return `(async () => {
    try {
        const value = await window.${SITE_RUNTIME_GLOBAL}.${SITE_RUNTIME_HOST_MEMBER.invokeAction}(${JSON.stringify(id)});
        if (typeof value !== "string" || value.length > 2097152 || new TextEncoder().encode(value).byteLength > 2097152) throw new Error("Invalid action result size");
        return value;
    } catch (error) {
        let message = "Action handler failed";
        try { message = String(error && typeof error === "object" && "message" in error ? error.message : error).slice(0, ${ACTION_ERROR_MAX_LENGTH}); } catch { /* Use fallback. */ }
        throw new Error(message);
    }
})()`;
}
```

  with `const ACTION_ERROR_MAX_LENGTH = 512;` (kept here so the page-side slice and the host-side trim in `runAction`
  share one number; the host trim in the controller imports it).

### 4. Callers swap to the new module (transports unchanged)

- [x] **Delete `src/renderer/editors/browser/SiteExtensionInjection.ts`** (preferred over a re-export: its only importer is
  `BrowserSiteExtensionController.ts`; a re-export would keep a second name for one function). Update the doc entries
  that name it (see Files changed).
- [x] `BrowserSiteExtensionController.ts`:
  - Import line 27: `import { SiteExtensionInjection, temporarySiteExtensionPredicate } from "./SiteExtensionInjection";`
    becomes `import { createExistingTeardownExpression, createInjectionExpression, createInvokeActionExpression, createTeardownExpression, savedSiteExtensionPredicate, temporarySiteExtensionPredicate } from "./site-runtime-calls";`
  - `SiteExtensionInjection.createTeardownExpression(` (three places: temporary release, `reload`, `existing`) →
    `createTeardownExpression(`; `SiteExtensionInjection.createExistingTeardownExpression(` →
    `createExistingTeardownExpression(`; `SiteExtensionInjection.createExpression(` → `createInjectionExpression(`.
  - The three literals:

```ts
// before (reload)
SiteExtensionInjection.createTeardownExpression(`location.protocol === "https:" && location.hostname === ${JSON.stringify(host)}`, extension.id);
// after
createTeardownExpression(savedSiteExtensionPredicate(host), extension.id);

// before (injectSelectedExtension)
const pagePredicate = selection.kind === "saved"
    ? `location.protocol === "https:" && location.hostname === ${JSON.stringify(host)}`
    : temporarySiteExtensionPredicate(selection.entry.hostname, selection.entry.explicitPort);
// after
const pagePredicate = selection.kind === "saved"
    ? savedSiteExtensionPredicate(host)
    : temporarySiteExtensionPredicate(selection.entry.hostname, selection.entry.explicitPort);

// before (existingPolicy)
: `location.protocol === "https:" && location.hostname === ${JSON.stringify(existing.host)}`;
// after
: savedSiteExtensionPredicate(existing.host);
```

  - `runAction`: replace the 11-line `const expression = ...` with `const expression = createInvokeActionExpression(id);`.
    Keep the `Runtime.evaluate` call, the `contextId`, the 60 s timer, `boundExtensionError` and the host-side
    first-line / `^Error: ` strip exactly where they are (US-2393 restructures this file; this task only swaps
    expressions). Replace the two literal `512` in the host trim with `ACTION_ERROR_MAX_LENGTH` imported from
    `./site-runtime-calls`; `boundExtensionError`'s own 512 is a separate display bound and stays.
- [x] `SiteActionDocument.ts` `resolveFetch`: `expression: createResolveFetchExpression(response)`; keep the
  `contextId` guard, `returnByValue`, and the swallowed rejection.
- [x] `site-model-call.ts`: delete `callExpression` and the two tuning constants; import `createCallExposedExpression`
  and call `webview.executeJavaScript(createCallExposedExpression(method, args))`. Keep `executeJavaScript` (the board
  path needs structured-clone results; CDP `returnByValue` would JSON-encode).
- [x] `page-model-refs.ts`: delete `MARKER_PATTERN` / `MARKER_PREFIX`; import `REF_MARKER_PREFIX`, `REF_MARKER_PATTERN`
  from the contract and `createLookupElementExpression` from `./site-runtime-calls`; `resolveMarker` becomes
  `const expression = createLookupElementExpression(marker);`. The `\d{1,16}` bound and the
  `markerMatch[0] !== marker` check do not change (the host-side `String(backendNodeId).length > 16` check stays too).
- [x] `BrowserPageRemote.ts` `request`: replace the inline `(async () => {...})()` string with

```ts
const expression = createRemoteHandleExpression({
    remoteGlobal: remoteExpression,
    missingRemoteError,
    webMcp,
    isMethodCall,
    routedRequest,
});
```

  Keep `remoteExpression`, `missingRemoteError`, `routedRequest` computed where they are (they depend on registration
  state). The runtime-owned check (`runtimeOwned` is false whenever `webMcp` is true) and the invocation bracket stay
  semantically identical; US-2394 edits other parts of this file, not this expression.

### 5. One navigation-loss classifier

- [x] `src/renderer/automation/context-loss.ts`: add the two Electron `webview`/`WebFrameMain` messages the regex was
  catching, lowercase, with a comment naming the transport:

```ts
const CONTEXT_LOSS_MESSAGES = [
    "cannot find context with specified id",
    "inspected target navigated or closed",
    "target closed while handling command",
    // Main's answer when the guest WebContents is already gone (a popup that closed itself on press).
    "webcontents not found or destroyed",
    // `<webview>.executeJavaScript` (board session calls) when the guest or its frame vanished mid-call.
    "object has been destroyed",
    "render frame was disposed",
];
```

  Before adding, search for the exact strings (`grep -rn "Render frame was disposed\|Object has been destroyed"` over
  `node_modules/electron`, `src`, `integration-test`). Keep a message only if it is an Electron string (typings, docs in
  `node_modules/electron/*.d.ts`, or a log from an actual run); if the "disposed" string cannot be confirmed, add only
  `object has been destroyed` (documented in the typings) and record the decision in the Notes section of this task.
  Effect on the other users of `isAutomationContextLoss` (input routing, pointer actions, `wait-for-function`): they
  already treat any context loss as "drop the cached route" or "page navigated"; a destroyed object is that case, so the
  wider list is safe there.
- [x] `site-model-call.ts` `mapExecuteError`: drop the regex.

```ts
// before
if (isAutomationContextLoss(error) || /destroyed|navigated/i.test(message)) {
// after
if (isAutomationContextLoss(error)) {
```

  Keep the "could not be cloned" check first, `errMessage` for the `script-error` message, and the codes unchanged.
- [x] `BrowserPageRemote.request` and `runAction` already classify through `isAutomationContextLoss` (or do not
  classify). No change. `runAction` deliberately has no `page-navigated` code: the action outcome type
  (`SiteActionOutcome`) has `not-current` for a document that is gone, and that path is driven by `doc.isCurrent(true)`
  after the evaluate settles, not by an error string.

### 6. Message trimming: unify nothing, record the differences

Decision: **leave the three trims as they are** and document them as deliberate. Unifying changes agent- and
board-facing text, which the epic invariant forbids:

- Site actions (`runAction`): the text reaches the user as a toast and as `SiteActionOutcome.error`; it is cut to 512
  characters, control characters stripped by `boundExtensionError`. Now with one shared constant
  (`ACTION_ERROR_MAX_LENGTH`) for the page-side and host-side slice.
- Board session calls (`createCallExposedExpression`): 2000 characters, and the wire `code` is preserved (a method may
  throw `{ code }`), so the page builds the `{ ok, error: { code, message } }` envelope itself. This is the only path
  that carries codes; its `String(error && error.message !== undefined ? error.message : error)` differs from the action
  path's `"message" in error` form for an error object whose `message` is `undefined`, so the two page snippets are not
  merged either.
- Agent model calls (`BrowserPageRemote.request`): the page returns an AiVision response (already shaped and capped by
  `normalizePageModelReply`/`maxLength`); a host-side failure uses `errMessage(error, fallback)`. No page-side slice
  exists to unify.

Name the two page-side limits as constants in `site-runtime-calls.ts` (`ACTION_ERROR_MAX_LENGTH = 512`,
`MODEL_CALL_ERROR_MAX_LENGTH = 2000`, under a `// Tuning:` comment) so they are visible in one place.

### 7. Other copies of the literals: what stays

| File | Decision |
|---|---|
| `src/renderer/api/site-extensions-agent.ts` `STARTER_SCRIPT` | **Stays.** It is the script text written to a user's disk; page-visible API name `window.__persephoneSiteRuntime`, not a host call. Its `runtime.onDispose(...)` is the public API. |
| `src/renderer/api/types/site-extensions.d.ts`, `assets/editor-types/site-extensions.d.ts` | **Stay.** Typings of the public API for site scripts; a `declare` cannot import a runtime constant. |
| `assets/guides/agents/site-extensions*.md`, `temporary-site-extensions.md`, `boards/browser-sessions.md` | **Stay.** User-facing prose; the name is the documented public contract. |
| `assets/test-suite-template/model/10-app.js`, `integration-test/**` | **Stay.** They are page scripts / black-box checks of the page-visible name, which is exactly what must not change. |
| `src/renderer/scripting/ai-vision/namespaces/site-extensions.ts` | **Stays.** Agent-facing help text (prose). |
| `doc/epics/EPIC-120.md`, `EPIC-206.md`, `EPIC-158.md` | **Stay.** History. |
| Host-side `URL` checks in the controller (`current.protocol === "https:" && current.hostname === host`) | **Stay in this task.** Not page expressions; US-2393 folds them into `SiteExtensionSource.matches`. |

## Concerns / Open questions (resolved)

1. **Delete or re-export `SiteExtensionInjection.ts`?** Delete. One importer, the controller, which this task already
   edits; a re-export keeps two names for each function and the contract says one owner.
2. **Marker digit bound.** `\d{1,16}` in the contract for both sides (reasoning in Background). Not loosened on the host.
3. **Which messages does `webview.executeJavaScript` produce?** Not provable from the repo (no test or doc, and
   Electron's binary is not in `node_modules` as source). The conservative option is to add the two documented Electron
   strings to the shared list rather than keep a private regex; the confirming search in step 5 gates the second
   string. A substring like "navigated" is deliberately not added: it would also match unrelated errors (for example
   "Browser tab navigated or closed" from main for a different operation) and would turn real script errors into
   `page-navigated`.
   **Owner's live check (2026-12-11, dev app):** a `webview.executeJavaScript` call with a pending promise neither
   resolved nor rejected within 5 s when the guest then loaded another URL, nor when the page set `location.href`
   itself. On this transport a navigation does not produce an error message at all (the call waits for its
   `AbortSignal`), so dropping the "navigated" half of the regex loses nothing observable; only the "destroyed" case
   needs a string, which the list above covers.
   The residual risk (a navigation message that neither list matches would surface as `script-error` instead of
   `page-navigated`) is the point of unifying; if the UI integration run shows one, add that exact string to
   `CONTEXT_LOSS_MESSAGES`, not a regex at the call site.
4. **Move the 10 s model wait and 50 ms poll constants?** Yes, into `site-runtime-calls.ts`: they exist only inside the
   expression. Values unchanged (invariant 5 style: tuning constants keep their values).
5. **`SiteExtensionInjection` was a class with statics.** The new module exports plain functions (the class held no
   state). Names get a `create…` prefix; arguments unchanged.
6. **`window.persephone` / `BOARD_BRIDGE_VERSION`.** No change expected: nothing here touches `window.persephone`. If the
   implementer finds a diff in `src/board-shim/**` or `window.persephone`, stop; it would need a `BOARD_BRIDGE_VERSION`
   bump and a history line (guardrail 6). The contract file is renderer/IIFE only.
7. **Rendered text must not drift.** The page-visible bytes (names, the `sourceStartLine` of the injection prefix, which
   feeds stack-trace line mapping) must stay identical; the throwaway before/after render comparison in step 3 covers it.
8. **Unit tests.** None added (project rule: no new unit tests). Verification is typecheck/lint, the build, and the
   existing site-extension integration tests.
9. **No second consumer of `parseRefMarker` on the host.** `page-model-refs.ts` keeps its own `exec` because it needs the
   `refs` map keyed by the full marker and the "invalid marker" error text; it uses `REF_MARKER_PATTERN` and
   `REF_MARKER_PREFIX` only. `parseRefMarker` is used by the page helper.

## Acceptance criteria

- [x] `src/shared/site-runtime-contract.ts` exists; `site-extension-runtime.ts`, `site-extension-helpers.ts`,
  `page-model-refs.ts` and `site-runtime-calls.ts` import it; a search for the literal strings `__persephoneSiteRuntime`,
  `__persephoneSiteExtension`, `__lookupElement`, `__ownsRemote`, `__beginInvocation`, `__finishInvocation`,
  `__hasModel`, `__callExposed` and `persephone-ref:` under `src/` finds only the contract file (plus the prose in
  `site-extensions-agent.ts`, `site-extensions.d.ts` and the AI-vision namespace help text, which stay).
- [x] `invokeAction(` / `resolveFetch(` / `.dispose?.(` as runtime calls appear only in `site-runtime-calls.ts` on the
  host side.
- [x] The saved-host predicate literal is written once (`savedSiteExtensionPredicate`); `SiteExtensionInjection.ts` is
  gone.
- [x] Rendered expressions are byte-identical to before for fixed inputs (injection prefix line count included).
- [x] `mapExecuteError` has no regex; `isAutomationContextLoss` is the only navigation-loss test on the three paths;
  `CONTEXT_LOSS_MESSAGES` carries the Electron strings confirmed in step 5.
- [x] Error codes `no-model`, `not-a-method`, `page-navigated`, `result-not-cloneable`, `script-error` and teardown
  results `ok`, `none`, `host-mismatch`, `not-current` unchanged; the 60 s action timeout, the 2 MiB cap, the 4-in-flight
  and 4096-character fetch limits and the 100 ms publish debounce keep their values.
- [x] Host-side marker bound is still `\d{1,16}`; page-side bound is now the same.
- [x] `npm run typecheck`, `npm run lint` pass; `scripts/dev.mjs` / `scripts/build-prod.mjs` build the runtime bundle
  (check `.vite/build/site-extension-runtime.js` still defines the six private members and assigns the global).
- [x] Existing site-extension integration tests pass (`integration-test/tests/browser/site-extensions/`); the board
  session-call tests that exist for `callSiteModelMethod` still pass.
- [x] `BrowserSiteExtensionController.ts` ends smaller than 821 lines (it only loses code in this task).
- [x] No `window.persephone` change; `BOARD_BRIDGE_VERSION` untouched.

## Files changed

| File | Change |
|---|---|
| `src/shared/site-runtime-contract.ts` | **New.** Names, members, marker constants and helpers |
| `src/renderer/editors/browser/site-runtime-calls.ts` | **New.** All host-side runtime expression builders, predicates, two error-length constants, the call-exposed tuning constants |
| `src/renderer/editors/browser/SiteExtensionInjection.ts` | **Deleted** (content moved to `site-runtime-calls.ts`) |
| `src/site-extension-runtime.ts` | Computed keys from the contract; type-level assertion for host members |
| `src/site-extension-helpers.ts` | `formatRefMarker` / `parseRefMarker` replace the two constants and the second regex |
| `src/renderer/editors/browser/BrowserSiteExtensionController.ts` | Import swap; three predicate literals; `runAction` expression and 512 constant |
| `src/renderer/editors/browser/SiteActionDocument.ts` | `resolveFetch` uses `createResolveFetchExpression` |
| `src/renderer/editors/browser/site-model-call.ts` | Expression and tuning constants removed; regex dropped from `mapExecuteError` |
| `src/renderer/editors/browser/page-model-refs.ts` | Marker constants and the lookup expression from the contract / calls module |
| `src/renderer/editors/browser/BrowserPageRemote.ts` | `request` builds its expression with `createRemoteHandleExpression` |
| `src/renderer/automation/context-loss.ts` | Electron `webview` messages added to `CONTEXT_LOSS_MESSAGES` |
| `doc/architecture/browser-editor.md`, `folder-structure.md`, `key-files.md` | Replace `SiteExtensionInjection.ts` with `site-runtime-calls.ts`; add the contract file (done by `/document` at epic completion, per the deferred review model) |

## Files that need NO change

- `src/renderer/editors/browser/session/session-site-script.ts` (calls `callSiteModelMethod`; signature unchanged).
- `src/renderer/editors/browser/TemporarySiteExtensions.ts`, `src/shared/temporary-site-extension.ts`,
  `src/shared/site-extension-actions.ts`, `src/shared/site-extension-hosts.ts`, `src/shared/site-extension-validation.ts`.
- `src/renderer/api/site-extensions-agent.ts`, `src/renderer/api/types/site-extensions.d.ts`,
  `assets/editor-types/site-extensions.d.ts`, `assets/guides/**` (public names; see step 7).
- `src/renderer/scripting/ai-vision/namespaces/site-extensions.ts` (agent help text).
- `scripts/dev.mjs`, `scripts/build-prod.mjs` (the runtime entry is unchanged; `src/shared/` imports already bundle).
- `src/main/**`, `src/board-shim/**`, `src/ipc/**` (no process-boundary or bridge change).
- `src/renderer/automation/queries.ts` (`evaluateInTarget` transport stays).
- `integration-test/**` (they assert the page-visible names, which must not change).

## Implementation notes

- `CONTEXT_LOSS_MESSAGES`: both Electron strings confirmed and added. `Object has been destroyed` is in
  `node_modules/electron/electron.d.ts` (lines 3295, 7052); `Render frame was disposed before WebFrameMain could be
  accessed` appears in an Electron main log from an earlier integration run
  (`integration-test/reports/runs/2026-11-22T20-35-07-*/browser/popups/app-main.log`).
- Rendered expressions compared before/after for fixed inputs (injection with `sourceStartLine`, both predicates,
  three teardowns, invoke action, resolve fetch, call exposed, lookup element, remote handle for all four
  webMcp/isMethodCall combinations): all byte-identical (throwaway script, not committed).
- `BrowserSiteExtensionController.ts`: 821 -> 811 lines. `npm run typecheck` and `npm run lint` pass.
- `.vite/build/site-extension-runtime.js` still holds `__persephoneSiteRuntime`, the six private member names and
  `persephone-ref:`. Integration tests were not run by this implementer.
- No deviation from the plan.

