# US-2359: Shared remote `.app` call timeout

**Epic:** [EPIC-240](../../epics/EPIC-240.md) (finding SCR-5 in
[06-scripting-ai-vision.md](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md))
**Status:** Planned. Independent of US-2355..2358 (see "Coordination").

## Goal

Both hosts of a page-authored AiVision model (the browser editor and the board editor) compute the four-level call
timeout, spell the agent path and build the timeout errors in one shared helper
(`scripting/ai-vision/remote-app-call.ts`), and project internal tabs into the script-facing `IBrowserTab` through one
function. Behaviour, error texts and `tabs` / `activeTab` output do not change.

## Background

### The duplicated timeout plumbing

`BrowserEditorFacade.getAiVisionProxy` (`src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`) and
`BoardEditorFacade.sendAiVision` (`src/renderer/scripting/api-wrapper/BoardEditorFacade.ts`) each repeat these steps for
every remote request:

1. `resolveBoardCallTimeout(perCall, declared, runtime)` with
   `perCall = isPositiveIntegerTimeout(callContext?.timeoutMs) ? callContext.timeoutMs : undefined`,
   `declared = isPositiveIntegerTimeout(request.timeoutMs) ? request.timeoutMs : undefined`,
   `runtime = appCallTimeout.explicit()` (`src/renderer/api/ai-vision-call-timeout.ts`).
2. Build the agent path: `pages[<JSON id>].editor.app.<path>` when the page has an id, else `app.<path>`; `path`
   falls back to `"<root>"` for an empty `request.path`.
3. Build the timeout error text.

Current browser code (`getAiVisionProxy`, inside the `createRemoteProxy` request callback):

```ts
const timeout = resolveBoardCallTimeout(
    isPositiveIntegerTimeout(this.callContext?.timeoutMs) ? this.callContext.timeoutMs : undefined,
    isPositiveIntegerTimeout(request.timeoutMs) ? request.timeoutMs : undefined,
    appCallTimeout.explicit(),
);
const pageId = this.model.page?.id;
const path = request.path || "<root>";
const agentPath = pageId
    ? `pages[${JSON.stringify(pageId)}].editor.app.${path}`
    : `app.${path}`;
const timeoutError = new Error(
    `AiVision request timed out at level ${timeout.level} (${timeout.label}) for path ${JSON.stringify(agentPath)}.`,
);
return this.model.pageRemote.request(registration, request, timeout.ms,
    this.callContext?.maxLength ?? request.maxLength ?? DEFAULT_MAX_LENGTH,
    this.callContext?.allowNavigation === true,
).catch((error: unknown) => {
    if (error instanceof BrowserPageRemoteTimeoutError) throw timeoutError;
    throw error;
});
```

Current board code (`sendAiVision`, inside the `this.editor.aiVision.request(request, incarnation, () => { ... })`
options callback) is identical up to the pageId source (`this.editor.page?.id`), and also returns the aggregate error:

```ts
return {
    timeoutMs: timeout.ms,
    timeoutError,
    aggregateTimeoutError: (views) => new Error(
        `AiVision elements aggregation timed out at level ${timeout.level} (${timeout.label}) `
            + `while querying views: ${views.join(", ")}.`,
    ),
};
```

The aggregate error is consumed by `BoardAiVisionChannel.readElements` (`options.aggregateTimeoutError(views)`,
`src/renderer/editors/board/model/BoardAiVisionChannel.ts`). The browser has no aggregate path.

### The exact texts (must stay byte-for-byte)

With page id `p1`, request path `state.x`, no per-call/declared/runtime timeout:

- Timeout: `AiVision request timed out at level 4 (built-in 30-second fallback) for path "pages[\"p1\"].editor.app.state.x".`
  (the path goes through `JSON.stringify`, so the inner quotes appear escaped with backslashes in the message).
- Aggregate (board only), views `main`, `inspector`:
  `AiVision elements aggregation timed out at level 4 (built-in 30-second fallback) while querying views: main, inspector.`

Without a page id the path is `"app.state.x"`; with an empty path it is `<root>`. The level labels come from
`resolveBoardCallTimeout` (`src/shared/ai-vision-timeout.ts`) and do not change. Only `qa/runs/2026-09-08-epic-097-remote-app.md`
and the two facades contain these strings today (grep `timed out at level`); no source test pins them, so the checks
below are manual.

### The duplicated tab projection

`toBrowserTab(tab: ITargetTab): IBrowserTab` is a private function at the bottom of `BoardEditorFacade.ts`:

```ts
function toBrowserTab(tab: ITargetTab): IBrowserTab {
    return {
        id: tab.id,
        ...(tab.url ? { url: tab.url } : {}),
        ...(tab.title ? { title: tab.title } : {}),
        loading: tab.loading,
        active: tab.active,
    };
}
```

`BrowserEditorFacade` hand-builds the same shape from browser tab state in `get tabs()` (from
`this.model.state.get().tabs`, `title` from `t.pageTitle`, `active: t.id === state.activeTabId`) and `get activeTab()`
(from `this.model.activeTab`, `active: true`).

`BrowserTargetModel` (`src/renderer/editors/browser/BrowserTargetModel.ts`, reached as `this.model.target`) already
projects the same state into `ITargetTab`:

- `get tabs()` returns `state.tabs.map(t => ({ id, url: t.url, title: t.pageTitle, loading: t.loading, active: t.id === state.activeTabId }))`
  **followed by popups** (`this.model.popups.list()`, each `active: false`). The facade's `tabs` getter does NOT list
  popups, so a direct swap would add popups to the browser `tabs`. Popups are filtered out with
  `this.model.target.isPopup(id)` (`popups.has(id)`).
- `get activeTab()` returns the active browser tab with `title: tab.pageTitle`, `active: true`; popups are never active.

Field-by-field comparison after the change (popups excluded for `tabs`):

| Field | Browser today | `toBrowserTab(target tab)` | Same? |
|-------|---------------|----------------------------|-------|
| `id` | `t.id` | `tab.id` (= `t.id`) | yes |
| `url` | omitted when `t.url` is falsy | omitted when `tab.url` falsy (`url: t.url`) | yes |
| `title` | `t.pageTitle`, omitted when falsy | `title: t.pageTitle`, omitted when falsy | yes |
| `loading` | `t.loading` | `t.loading` | yes |
| `active` | `t.id === state.activeTabId` / `true` | same expression inside `target.tabs` / `true` in `target.activeTab` | yes |

Both read `this.model.state.get()` / `this.model.activeTab` once per call, so snapshot timing is the same. Order is
`state.tabs` order in both (popups are appended after, then filtered).

### Where the helpers may live (ESLint import zones, `eslint.config.mjs`)

- `automationZone` (`automation/` imports only `api/`, `core/`, IPC and shared contracts; never `scripting/`) and the
  `uikit`/`components` zones are unaffected: the helper only has to be callable from `scripting/api-wrapper/`.
- `scripting/` may import `automation/`, `api/`, `shared/`, `editors/` (the facades already do all four).
- `remote-app-call.ts` goes in `scripting/ai-vision/` (as the epic fixes) and imports `appCallTimeout` from
  `src/renderer/api/ai-vision-call-timeout`, `resolveBoardCallTimeout` / `isPositiveIntegerTimeout` from
  `src/shared/ai-vision-timeout`, and the type `IAiCallContext` from `./root` (type-only; `root.ts` does not import
  the new module, so there is no cycle).

**Placement of `toBrowserTab`: a new file `src/renderer/scripting/api-wrapper/browser-tab-projection.ts`** (sibling of
`board-manifest-projection.ts`, which sets the precedent for a projection file). Reasons: (a) `IBrowserTab` is the
script API type in `api/types/browser-editor.d.ts`, and `automation/` currently imports nothing from it; putting the
function into `automation/types.ts` would add a script-API dependency to the automation layer and the first runtime
code to a types-only file; (b) the direction `ITargetTab` (internal) to `IBrowserTab` (script shape) is a scripting
concern and `scripting/` already imports `automation/`; (c) it is unrelated to the remote call, so it does not belong in
`remote-app-call.ts`. This deviates from the review's "same module or `automation/types.ts`" options on purpose; both
options pass the zones, this one keeps layering cleanest.

### Main-process side (checked, no change)

`remoteAppBridgeTimeout(path, perCallTimeoutMs)` in `src/main/mcp/tools/call-tools.ts` (used at line ~253) only
matches the path with `/(^|\.)editor\.app(?=$|[.[(])/` and adds 5 s to the per-call value (default 120 s). It does not
depend on the renderer helper's code, the message texts or the path spelling beyond `editor.app`, which the helper
keeps (`pages["<id>"].editor.app.<path>`). No change.

## Implementation plan

### 1. Add `src/renderer/scripting/ai-vision/remote-app-call.ts`

```ts
import type { IAiRemoteRequest } from "ai-vision";
import { appCallTimeout } from "../../api/ai-vision-call-timeout";
import { isPositiveIntegerTimeout, resolveBoardCallTimeout, type BoardCallTimeoutLevel } from "../../../shared/ai-vision-timeout";
import type { IAiCallContext } from "./root";

export interface IRemoteAppTimeout {
    readonly ms: number;
    readonly level: BoardCallTimeoutLevel;
    readonly label: string;
    /** Thrown when the remote `.app` request exceeds `ms`. */
    readonly error: Error;
    /** Thrown when a multi-view elements read exceeds `ms` (board). */
    aggregateError(views: readonly string[]): Error;
}

/**
 * The four-level timeout (per-call, remote-declared, boards.callTimeoutMs, 30 s) of one request to a
 * page-authored `.app` model, with the agent-visible errors for it. `pageId` spells the agent path
 * `pages["<id>"].editor.app.<path>`; without a page it is `app.<path>`.
 */
export function remoteAppTimeout(
    callContext: IAiCallContext | undefined,
    request: Pick<IAiRemoteRequest, "path" | "timeoutMs">,
    pageId: string | undefined,
): IRemoteAppTimeout {
    const timeout = resolveBoardCallTimeout(
        isPositiveIntegerTimeout(callContext?.timeoutMs) ? callContext.timeoutMs : undefined,
        isPositiveIntegerTimeout(request.timeoutMs) ? request.timeoutMs : undefined,
        appCallTimeout.explicit(),
    );
    const path = request.path || "<root>";
    const agentPath = pageId ? `pages[${JSON.stringify(pageId)}].editor.app.${path}` : `app.${path}`;
    return {
        ...timeout,
        error: new Error(
            `AiVision request timed out at level ${timeout.level} (${timeout.label}) for path ${JSON.stringify(agentPath)}.`,
        ),
        aggregateError: (views) => new Error(
            `AiVision elements aggregation timed out at level ${timeout.level} (${timeout.label}) `
                + `while querying views: ${views.join(", ")}.`,
        ),
    };
}
```

Notes: `isPositiveIntegerTimeout` is a type guard, so `callContext.timeoutMs` narrows after `callContext?.timeoutMs`
(verify with `npm run typecheck`; if narrowing on the optional chain does not hold, bind `const perCall = callContext?.timeoutMs`
first). The helper is called per request (not cached) exactly as today, because `appCallTimeout.explicit()` can change
between requests. Add `BoardCallTimeoutLevel` to the import only if it is exported (it is, in `ai-vision-timeout.ts`).

### 2. Browser facade: `getAiVisionProxy`

File `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`. Replace the timeout/path/error block, keep the
`pageRemote.request(...)` call and the `BrowserPageRemoteTimeoutError` catch:

```ts
// before
(request) => {
    const timeout = resolveBoardCallTimeout( ... );
    const pageId = this.model.page?.id;
    const path = request.path || "<root>";
    const agentPath = ...;
    const timeoutError = new Error(`AiVision request timed out ... ${JSON.stringify(agentPath)}.`);
    return this.model.pageRemote.request(registration, request, timeout.ms, ...)
        .catch((error: unknown) => { if (error instanceof BrowserPageRemoteTimeoutError) throw timeoutError; throw error; });
},
// after
(request) => {
    const timeout = remoteAppTimeout(this.callContext, request, this.model.page?.id);
    return this.model.pageRemote.request(registration, request, timeout.ms,
        this.callContext?.maxLength ?? request.maxLength ?? DEFAULT_MAX_LENGTH,
        this.callContext?.allowNavigation === true,
    ).catch((error: unknown) => {
        if (error instanceof BrowserPageRemoteTimeoutError) throw timeout.error;
        throw error;
    });
},
```

Imports in this file: add `import { remoteAppTimeout } from "../ai-vision/remote-app-call";`; remove
`import { appCallTimeout } from "../../api/ai-vision-call-timeout";` and
`import { isPositiveIntegerTimeout, resolveBoardCallTimeout } from "../../../shared/ai-vision-timeout";` (line 17-18;
grep shows no other use in this file, re-check with `rg "appCallTimeout|isPositiveIntegerTimeout|resolveBoardCallTimeout"`).
`DEFAULT_MAX_LENGTH` and `BrowserPageRemoteTimeoutError` stay imported.

### 3. Board facade: `sendAiVision`

File `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts`:

```ts
// after
private async sendAiVision(request: IAiRemoteRequest, incarnation: number): Promise<IAiRemoteResponse> {
    return this.editor.aiVision.request(request, incarnation, () => {
        const timeout = remoteAppTimeout(this.callContext, request, this.editor.page?.id);
        return {
            timeoutMs: timeout.ms,
            timeoutError: timeout.error,
            aggregateTimeoutError: timeout.aggregateError,
        };
    });
}
```

Imports: add `remoteAppTimeout`; remove `appCallTimeout` (line 60) and `isPositiveIntegerTimeout, resolveBoardCallTimeout`
(line 61); keep `IAiCallContext` (used by the constructor).

### 4. Shared `toBrowserTab`

Create `src/renderer/scripting/api-wrapper/browser-tab-projection.ts`:

```ts
import type { ITargetTab } from "../../automation/types";
import type { IBrowserTab } from "../../api/types/browser-editor";

/** Project an internal target tab into the script-facing tab (`url` / `title` omitted when empty). */
export function toBrowserTab(tab: ITargetTab): IBrowserTab {
    return {
        id: tab.id,
        ...(tab.url ? { url: tab.url } : {}),
        ...(tab.title ? { title: tab.title } : {}),
        loading: tab.loading,
        active: tab.active,
    };
}
```

`BoardEditorFacade.ts`: delete the private `toBrowserTab`, add `import { toBrowserTab } from "./browser-tab-projection";`,
remove `import type { ITargetTab } from "../../automation/types";` (line 52; it was used only by `toBrowserTab`). Keep the
`IBrowserTab` type import (the getters' return types).

`BrowserEditorFacade.ts`:

```ts
// before
get tabs(): IBrowserTab[] {
    const state = this.model.state.get();
    return state.tabs.map(t => ({
        id: t.id,
        ...(t.url ? { url: t.url } : {}),
        ...(t.pageTitle ? { title: t.pageTitle } : {}),
        loading: t.loading,
        active: t.id === state.activeTabId,
    }));
}
get activeTab(): IBrowserTab | undefined {
    const tab = this.model.activeTab;
    if (!tab) return undefined;
    return { id: tab.id, ...(tab.url ? { url: tab.url } : {}), ...(tab.pageTitle ? { title: tab.pageTitle } : {}),
        loading: tab.loading, active: true };
}
// after
get tabs(): IBrowserTab[] {
    const target = this.model.target;
    // `target.tabs` appends popup windows; the browser's `tabs` lists only tab-strip tabs.
    return target.tabs.filter(tab => !target.isPopup(tab.id)).map(toBrowserTab);
}
get activeTab(): IBrowserTab | undefined {
    const tab = this.model.target.activeTab;
    return tab ? toBrowserTab(tab) : undefined;
}
```

Add `import { toBrowserTab } from "./browser-tab-projection";`. Edit only these two getters and the imports in this
file. `summarize` (uses `this.tabs`, `this.activeTab`) and everything else stay.

### 5. Verify

- `npm run lint` (zones) and `npm run typecheck` (the strict-null gate covers `scripting/`; check the type-guard narrowing).
- `rg "timed out at level|aggregation timed out" src` shows the two message templates only in `remote-app-call.ts`.
- Grep that no `resolveBoardCallTimeout` / `appCallTimeout.explicit` call remains in the two facades.
- Manual: with a running Persephone, `call` a slow board `.app` member with `timeoutMs: 1000` and on a web page with an
  ai-vision remote; confirm the message text equals the strings under "The exact texts"; run a board elements read with
  an unreachable secondary view and confirm the aggregation message. Compare `pages[...].editor.tabs` and
  `.activeTab` on a browser page with two tabs plus an open popup (popup must not appear) and on a board page, before
  and after (`url`/`title` absent on a blank tab).

## Coordination

- US-2355 moves the descriptor tables out of `BrowserEditorFacade.ts`. This task touches only `getAiVisionProxy`, the
  `tabs` / `activeTab` getters and the import lines in that file, so the two merge in either order; resolve any import-block
  conflict by keeping both sets of changes.
- US-2356 adds a gate call to facade members, but not to `tabs`/`activeTab` (ungated by design) or the proxy request callback.

## Concerns

- **Popups in `tabs`:** `BrowserTargetModel.tabs` appends popups; the plan filters them with `isPopup`. Dropping the
  filter would silently expose popup windows in the browser `tabs` (behaviour change); keep it.
- **Resolved:** the helper's `error` is created per request, like today (one `Error` per call, including its stack).
- **Resolved:** no change to `src/main/mcp/tools/call-tools.ts` (`remoteAppBridgeTimeout`) or to the guides; texts do
  not change, so no `BOARD_BRIDGE_VERSION` bump (no `window.persephone` change).
- The dashboard entry for this task is not part of this document; add the linked Planned entry to `doc/active-work.md`
  under EPIC-240 if it is missing.

## Acceptance criteria

1. `remote-app-call.ts` is the only place that spells `AiVision request timed out at level` and
   `AiVision elements aggregation timed out at level`; the output strings equal today's byte for byte (examples above).
2. Neither facade imports `appCallTimeout`, `isPositiveIntegerTimeout` or `resolveBoardCallTimeout`.
3. `toBrowserTab` exists once (`browser-tab-projection.ts`) and backs the board's and the browser's `tabs` / `activeTab`.
4. Browser `tabs` excludes popups and `url` / `title` are omitted when empty, exactly as before; `activeTab` is
   unchanged.
5. `npm run lint` and `npm run typecheck` pass; the timeout and aggregate messages and the tab lists verified manually
   as in step 5.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/scripting/ai-vision/remote-app-call.ts` | New: `remoteAppTimeout`, `IRemoteAppTimeout` |
| `src/renderer/scripting/api-wrapper/browser-tab-projection.ts` | New: shared `toBrowserTab` |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | `getAiVisionProxy` uses the helper; `tabs` / `activeTab` use `toBrowserTab`; imports |
| `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` | `sendAiVision` uses the helper; private `toBrowserTab` and three imports removed |

## Files that need no change

- `src/shared/ai-vision-timeout.ts` (policy and labels), `src/renderer/api/ai-vision-call-timeout.ts` (`appCallTimeout`).
- `src/main/mcp/tools/call-tools.ts` (`remoteAppBridgeTimeout`), `src/main/board-host/rpc/app.ts`,
  `src/main/board-host/BoardBrowserSessions.ts` (main-side use of `resolveBoardCallTimeout`, a separate caller).
- `src/renderer/editors/board/model/BoardAiVisionChannel.ts` (already takes `timeoutError` / `aggregateTimeoutError`).
- `src/renderer/editors/browser/BrowserPageRemote.ts` (`BrowserPageRemoteTimeoutError`) and
  `BrowserTargetModel.ts` (its `tabs` / `activeTab` stay as they are).
- `src/renderer/automation/types.ts` (`ITargetTab`), `src/renderer/api/types/browser-editor.d.ts` (`IBrowserTab`),
  `eslint.config.mjs`, guides and `$help` texts.
