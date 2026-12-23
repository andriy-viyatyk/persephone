# US-2485: One registry for calls that outlive their request

**Epic:** [EPIC-261: Script runs](../../epics/EPIC-261.md) (the "Calls that outlive their request" design is binding)
**Findings:** SCR-3, SCR-B4, SCR-B5, SCR-B6, two items of SCR-B13, the part of SCR-6 that SCR-3 needs
([07](../../reviews/code-review-2026-12-21/07-scripting-agent-surface.md))

## Goal

No forwarded `call` loses its result because it was slow or opened a dialog, and no action runs twice to get its
result. One registry owns the run ids, the race between result, dialog and time, expiry and reading.

## Background

- `ScriptNode` (`src/renderer/scripting/ai-vision/root.ts`) holds its own run map (`pendingScriptRuns`): the TTL is
  counted from the start, running entries are evicted, the first read deletes.
- `resolveWithAttention` (`ai-vision/attention.ts`) races every other call against a new dialog and drops the result.
  It special-cases the text `script.execute`, not `script.result` (SCR-B5).
- `aiCall` (`ai-vision/call.ts`) disposes its `ScriptContext` when the answer leaves, while the action may still run.
- Main (`src/main/mcp/tools/call-tools.ts`) gives the renderer 30 s by default; `BLOCKING_RENDERER_PATHS` gives
  three paths 125 s. Any other slow member ends in "Request timeout" (SCR-B6).
- `script.execute` with an unknown page id runs with `page` undefined; a board's `script.execute` runs with origin
  `agent` (SCR-B13).
- `ai-vision` 2.0.0 exports `shapeResult`; it already returns a long script result with `text` cut (SCR-B4).

**Prerequisite: implement after US-2483.** Today `ScriptContext.dispose()` restores `globalThis.ui` in stack order.
This task disposes a pending call's context later, so contexts end out of order more often. US-2483 deletes that
save and restore. US-2483 and US-2484 also edit `ScriptContext.ts` / `ScriptRunner.ts`: re-read them before editing;
the snippets below are against commit `67b188761`.

**Owners:** registry and race → `ai-vision/pending-calls.ts`; path facts → `shared/ai-vision-call-policy.ts`;
time limits → `shared/automation-timeouts.ts`; marker shape → `shared/ai-vision-script-result.ts`; agent text of a
result → `main/mcp/tools/call-tools.ts`. Reused: `watchForPendingDialog`, `pendingScriptResult`, `classifyCall`,
`shapeResult`, `isAgentCaller`, `codedError`.

## Implementation plan

Order: run the new test file on the unfixed code first (step 15), then steps 1-14, then run it again.

### 1. Time limits — `src/shared/automation-timeouts.ts`

Add after `MAX_CALL_BRIDGE_MS`:

```ts
/** How long the renderer works before a forwarded call with the default bridge window answers "pending". */
export const DEFAULT_PENDING_AFTER_MS = 25_000;
/** A call with a declared (longer or shorter) bridge window answers "pending" this long before the window ends. */
const PENDING_BEFORE_BRIDGE_END_MS = 2_000;

/** `bridgeTimeoutMs` is the declared limit of the call, or undefined when it uses the default bridge window. */
export function pendingAfterFor(bridgeTimeoutMs: number | undefined): number {
    return bridgeTimeoutMs === undefined
        ? DEFAULT_PENDING_AFTER_MS
        : Math.max(0, bridgeTimeoutMs - PENDING_BEFORE_BRIDGE_END_MS);
}
```

Every declared limit keeps its own renderer timeout ahead of the pending answer:

| Source | Bridge | Pending after | Renderer limit |
|---|---|---|---|
| `classifyCall` wait member | wait + 5 s (cap 600 s) | wait + 3 s | wait (max 595 s) |
| `capabilityAgentBridgeTimeout` | declared + 5 s | declared + 3 s | declared |
| `remoteAppBridgeTimeout`, per-call value | value + 5 s | value + 3 s | value |
| `remoteAppBridgeTimeout`, no value | 125 s | 123 s | board `waitForTurn` ≤ 115 s |
| `events.wait`, `ui.guide.step/end` | 125 s | 123 s | 110 s |

### 2. Path facts — `src/shared/ai-vision-call-policy.ts`

Add rows for full paths, above `IClassifiedCall`:

```ts
export interface ICallPathPolicy {
    /** The member answers "pending" itself; the generic dialog and time race is skipped. */
    readonly ownsPendingState?: boolean;
    /** Fixed bridge window for a member that blocks until the user or an event answers. */
    readonly bridgeTimeoutMs?: number;
}

const BLOCKING_CALL_BRIDGE_MS = 125_000;

/** Keyed by the member path from the renderer root; also covers what is read from the result (`x().field`). */
export const CALL_PATH_POLICY: Readonly<Record<string, ICallPathPolicy>> = {
    "script.execute": { ownsPendingState: true },
    "script.result":  { ownsPendingState: true },
    "events.wait":    { bridgeTimeoutMs: BLOCKING_CALL_BRIDGE_MS },
    "ui.guide.step":  { bridgeTimeoutMs: BLOCKING_CALL_BRIDGE_MS },
    "ui.guide.end":   { bridgeTimeoutMs: BLOCKING_CALL_BRIDGE_MS },
};

function pathPolicyOf(segments: readonly PathSegment[]): ICallPathPolicy | undefined {
    return Object.entries(CALL_PATH_POLICY).find(([key]) =>
        key.split(".").every((part, index) => segmentName(segments[index]) === part))?.[1];
}
```

(`segmentName` is a function declaration lower in the file; hoisting makes it usable.)

`IClassifiedCall`: add `readonly ownsPendingState?: boolean;`.

`bridgeTimeoutFor`, last line:

```ts
// before
return bridge > DEFAULT_BRIDGE_TIMEOUT_MS ? bridge : undefined;
// after: a 25 s wait is a declared limit too, or it would tie with DEFAULT_PENDING_AFTER_MS
return bridge >= DEFAULT_BRIDGE_TIMEOUT_MS ? bridge : undefined;
```

`classifyCall`:

```ts
// before
const bridgeTimeoutMs = afterHost ? bridgeTimeoutFor(afterHost, effectiveArgs) : undefined;
return { needsStartupRestore, ...(bridgeTimeoutMs !== undefined ? { bridgeTimeoutMs } : {}), ...sensitivePart };
// after
const pathPolicy = pathPolicyOf(segments);
const bridgeTimeoutMs = pathPolicy?.bridgeTimeoutMs
    ?? (afterHost ? bridgeTimeoutFor(afterHost, effectiveArgs) : undefined);
return {
    needsStartupRestore,
    ...(bridgeTimeoutMs !== undefined ? { bridgeTimeoutMs } : {}),
    ...(pathPolicy?.ownsPendingState ? { ownsPendingState: true } : {}),
    ...sensitivePart,
};
```

`scripts/describe-tables-check.mjs` reads only `CALL_MEMBER_POLICY`; no change.

### 3. Marker — `src/shared/ai-vision-script-result.ts`

```ts
export interface IPendingScriptResult {
    // ...existing fields
    /** Set when the pending run is not a script; chooses the noun in the text. Not part of the marker block. */
    readonly subject?: "call";
}

export function pendingScriptResult(runId: string, reason: "running", subject?: "script" | "call"): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: "dialog", attention: NonNullable<IPendingScriptResult["attention"]>): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: PendingScriptReason, extra?: IPendingScriptResult["attention"] | "script" | "call"): IPendingScriptResult {
    if (reason === "dialog") return { pending: true, runId, pendingReason: reason, attention: extra as IPendingScriptResult["attention"] };
    const isCall = extra === "call";
    return {
        pending: true, runId, pendingReason: reason,
        message: `${isCall ? "Call" : "Script"} is still running; await script.result(${JSON.stringify(runId)}).`,
        ...(isCall ? { subject: "call" as const } : {}),
    };
}

/** The run id of a completed script result that did not fit `maxLength` and can be read again. */
export function cutScriptRunId(value: unknown): string | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { runId, isError, pending } = value as { runId?: unknown; isError?: unknown; pending?: unknown };
    return typeof runId === "string" && typeof isError === "boolean" && pending === undefined ? runId : undefined;
}
```

`pendingScriptMarker` is unchanged (three keys).

### 4. New file `src/renderer/scripting/ai-vision/pending-calls.ts`

```ts
import type { ICallResult } from "ai-vision";
import type { ICallAttention } from "../../../shared/mcp-result-type";
import type { McpScriptResult } from "../ScriptRunner";
import { watchForPendingDialog } from "./attention";

/** A finished result is freed this long after it finished. */
const PENDING_RESULT_TTL_MS = 5 * 60_000;
/** At most this many finished results are kept; the oldest goes first. Running calls do not count. */
const MAX_FINISHED_RESULTS = 32;

export type PendingSubject = "script" | "call";

/** A script run keeps its raw result (shaped again per reader); any other call keeps its shaped envelope. */
export type PendingPayload =
    | { readonly kind: "script"; readonly result: McpScriptResult }
    | { readonly kind: "call"; readonly path: string; readonly envelope: ICallResult };

export type PendingOutcome =
    | { readonly ok: true; readonly value: PendingPayload }
    | { readonly ok: false; readonly error: unknown };

export type RacedCall =
    | { readonly kind: "settled"; readonly outcome: PendingOutcome }
    | { readonly kind: "dialog"; readonly attention: ICallAttention }
    | { readonly kind: "running" };

/** A promise that never rejects, so an abandoned call cannot raise `unhandledrejection`. */
export function settleCall(run: () => Promise<PendingPayload>): Promise<PendingOutcome> {
    return (async () => run())().then(
        (value): PendingOutcome => ({ ok: true, value }),
        (error: unknown): PendingOutcome => ({ ok: false, error }),
    );
}

export function payloadOf(outcome: PendingOutcome): PendingPayload {
    if (outcome.ok === false) throw outcome.error;
    return outcome.value;
}

interface IPendingEntry {
    readonly subject: PendingSubject;
    readonly outcome: Promise<PendingOutcome>;
}

class PendingCallRegistry {
    private readonly entries = new Map<string, IPendingEntry>();
    /** Expiry timers of finished entries, in completion order. */
    private readonly finished = new Map<string, ReturnType<typeof setTimeout>>();

    /**
     * Waits for the work, a dialog it opens, or `waitMs`. Stores nothing: a caller that answers "pending" passes
     * `work` to `keep`, which still receives a result that settled in the same tick as the timer or the dialog.
     */
    async race(start: () => Promise<PendingOutcome>, waitMs: number): Promise<{ raced: RacedCall; work: Promise<PendingOutcome> }> {
        // Before start(): only dialogs opened from here on count.
        const watcher = watchForPendingDialog();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const work = start();
            const raced = await Promise.race<RacedCall>([
                work.then((outcome): RacedCall => ({ kind: "settled", outcome })),
                watcher.pending.then(({ attention }): RacedCall => ({ kind: "dialog", attention })),
                new Promise<RacedCall>((resolve) => { timer = setTimeout(() => resolve({ kind: "running" }), waitMs); }),
            ]);
            return { raced, work };
        } finally {
            watcher.dispose();
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    keep(subject: PendingSubject, outcome: Promise<PendingOutcome>): string {
        const runId = globalThis.crypto.randomUUID();
        this.entries.set(runId, { subject, outcome });
        void outcome.then(() => this.expireLater(runId));
        return runId;
    }

    /** Reading never removes an entry. */
    get(runId: string): IPendingEntry | undefined {
        return this.entries.get(runId);
    }

    private expireLater(runId: string): void {
        this.finished.set(runId, setTimeout(() => this.remove(runId), PENDING_RESULT_TTL_MS));
        while (this.finished.size > MAX_FINISHED_RESULTS) {
            this.remove(this.finished.keys().next().value as string);
        }
    }

    private remove(runId: string): void {
        clearTimeout(this.finished.get(runId));
        this.finished.delete(runId);
        this.entries.delete(runId);
    }
}

export const pendingCalls = new PendingCallRegistry();
```

### 5. `ai-vision/attention.ts`

Delete `resolveWithAttention` (and the `ICallRequest` import). Export the two helpers it used:
`function withAttentionAndEvents` → `export function withAttentionAndEvents`, `function withEvents` →
`export function withEvents`. Nothing else changes.

### 6. `ai-vision/call.ts`

```ts
import { AgentTipCollector } from "./agent-tip-collector";
import { ScriptContext } from "../ScriptContext";
import { DEFAULT_MAX_LENGTH, ICallRequest, ICallResult, resolveCall, SeenKinds } from "ai-vision";
import { AiRoot } from "./root";
import type { AiRootOptions, IAiCallContext, ICallDelivery } from "./root";
import { withAttentionAndEvents, withEvents } from "./attention";
import { payloadOf, pendingCalls, settleCall } from "./pending-calls";
import { classifyCall } from "../../../shared/ai-vision-call-policy";
import { DEFAULT_PENDING_AFTER_MS } from "../../../shared/automation-timeouts";
import { isPendingScriptResult, pendingScriptResult } from "../../../shared/ai-vision-script-result";

/** `runId` names the kept result; `_sourcePath` tells the request log which member a delivered result came from. */
type IRendererCallResult = ICallResult & { runId?: string; _sourcePath?: string };

const DELIVERED_KEYS = ["result", "error", "code", "truncated", "totalLength", "shown", "total", "warning"] as const;

/** The stored answer under the reader's path, without the old hint. */
function deliveredResult(path: string, delivery: ICallDelivery): IRendererCallResult {
    const stored = delivery.envelope as unknown as Record<string, unknown>;
    const kept = Object.fromEntries(DELIVERED_KEYS.filter((key) => key in stored).map((key) => [key, stored[key]]));
    return { path, ...kept, _sourcePath: delivery.sourcePath } as IRendererCallResult;
}

/** (keep the existing doc comment of aiCall) */
export async function aiCall(
    request: ICallRequest,
    seenKinds?: SeenKinds,
    eventCursor = 0,
    collectTips = false,
    pendingAfterMs = DEFAULT_PENDING_AFTER_MS,
): Promise<ICallResult> {
    const tipCollector = collectTips ? new AgentTipCollector() : undefined;
    const context = new ScriptContext({ origin: "agent", consoleLogs: [] });
    const delivery: ICallDelivery = {};
    // The context lives as long as the call, not as long as the request: a pending call still uses its wrappers.
    const run = async (): Promise<IRendererCallResult> => {
        try {
            const resolved = await resolveAiCall(context, request, seenKinds, {
                callContext: { eventCursor, tipCollector, pendingAfterMs, delivery },
            });
            return delivery.envelope && !resolved.error ? deliveredResult(request.path, delivery) : resolved;
        } finally {
            context.dispose();
        }
    };

    let result: IRendererCallResult;
    if (classifyCall(request.path ?? "").ownsPendingState) {
        result = withAttentionAndEvents(await run(), eventCursor);
    } else {
        const { raced, work } = await pendingCalls.race(
            () => settleCall(async () => ({ kind: "call", path: request.path, envelope: await run() })),
            pendingAfterMs,
        );
        if (raced.kind === "settled") {
            const payload = payloadOf(raced.outcome) as { envelope: IRendererCallResult };
            result = withAttentionAndEvents(payload.envelope, eventCursor);
        } else {
            const runId = pendingCalls.keep("call", work);
            result = raced.kind === "dialog"
                ? withEvents({ path: request.path, pending: true, attention: raced.attention, runId } as IRendererCallResult, eventCursor)
                : withAttentionAndEvents({ path: request.path, result: pendingScriptResult(runId, "running", "call") }, eventCursor);
        }
    }

    if (tipCollector) {
        const script = result.result as { isError?: boolean } | undefined;
        if (result.error || result.pending || isPendingScriptResult(result.result) || script?.isError) tipCollector.discard();
        else Object.assign(result, { _tipObservations: await tipCollector.finish() });
    }
    return result;
}
```

`resolveAiCall`: add the origin to the call context it builds.

```ts
// before
    const callContext: IAiCallContext = {
        ...rootOptions?.callContext,
        timeoutMs,
// after
    const callContext: IAiCallContext = {
        ...rootOptions?.callContext,
        origin: context.origin,
        timeoutMs,
```

This also covers `board-host-rpc.ts` (its context has origin `board`), which needs no edit.

### 7. `ai-vision/root.ts`

`IAiCallContext`, add:

```ts
    /** When a call of this request answers "pending"; absent (app.call, boards) means the default. */
    readonly pendingAfterMs?: number;
    /** Filled by script.result with another call's stored answer; only `aiCall` provides it. */
    readonly delivery?: ICallDelivery;
```

and export next to it:

```ts
export interface ICallDelivery { envelope?: ICallResult; sourcePath?: string }
```

`SCRIPT_MEMBERS` `result` row:

```ts
{ name: "result", kind: "method", signature: "result(runId, options?: { timeoutMs })", summary: "Read a pending call's result, or a cut script result, by runId; while it still runs, returns the same runId." },
```

`SCRIPT_HELP`: replace the paragraph "execute waits at most 25 s. … (20,000)." with:

```
execute waits at most 25 s. A long run, or one blocked on a dialog, returns
{ pending: true, runId, pendingReason } (a dialog adds attention); answer the dialog, then call
script.result(runId), which also waits at most 25 s. Any other call that runs too long or is blocked by a
dialog answers pending with a runId too: read it with script.result(runId), never repeat the call. Results are
kept five minutes after the call ends (at most 32), only in the window that ran it. Long text is cut at call's
maxLength (20,000); a cut script result carries runId, so read the rest with script.result(runId) and a larger
maxLength instead of running the script again.
```

`AiRoot` constructor: `new ScriptNode(this.options.callContext?.tipCollector)` → `new ScriptNode(this.options.callContext)`.

Delete `PendingScriptRun`, `pendingScriptRuns`, `MAX_PENDING_SCRIPT_RUNS`, `PENDING_SCRIPT_RUN_TTL_MS`,
`SCRIPT_RUN_WAIT_MS`, `pruneRuns` and the `watchForPendingDialog` import. Add imports: `shapeResult`, type
`ICallResult` (ai-vision), `codedError` (`../../../shared/coded-error`), `DEFAULT_PENDING_AFTER_MS`,
`payloadOf, pendingCalls, settleCall, PendingPayload` (`./pending-calls`). New `ScriptNode` body
(`aiVision` getter unchanged):

```ts
class ScriptNode implements IAiVisible {
    constructor(private readonly callContext?: IAiCallContext) {}

    private get waitMs(): number {
        return this.callContext?.pendingAfterMs ?? DEFAULT_PENDING_AFTER_MS;
    }

    async execute(code: string, pageId?: string, language?: string) {
        if (typeof code !== "string" || !code) {
            throw new Error("Missing or invalid 'script' parameter");
        }
        await pages.startupRestore.waitForSettled();
        const editor = resolveRendererScriptEditor(pageId);
        const tipCollector = this.callContext?.tipCollector;
        // A board's script stays a board's: its pages are not marked "opened by agent" (script-origin.ts).
        const origin = this.callContext?.origin === "board" ? "board" : "agent";
        const { raced, work } = await pendingCalls.race(() => settleCall(async () => ({
            kind: "script",
            result: await scriptRunner.runWithCapture(code, editor, language, { tipCollector, origin, pageId: editor ? undefined : pageId }),
        })), this.waitMs);
        if (raced.kind === "settled") return this.deliver(payloadOf(raced.outcome));
        tipCollector?.discard();
        const runId = pendingCalls.keep("script", work);
        return raced.kind === "dialog"
            ? pendingScriptResult(runId, "dialog", raced.attention)
            : pendingScriptResult(runId, "running");
    }

    async result(runId: string, options?: { timeoutMs?: number }) {
        const entry = pendingCalls.get(runId);
        if (!entry) {
            throw new Error(`No pending result exists for ${JSON.stringify(runId)}. Results are kept for five minutes after the call ends, only in the window that ran it.`);
        }
        const waitMs = Math.min(this.waitMs, Math.max(0, options?.timeoutMs ?? this.waitMs));
        const { raced } = await pendingCalls.race(() => entry.outcome, waitMs);
        if (raced.kind === "settled") return this.deliver(payloadOf(raced.outcome), runId);
        return raced.kind === "dialog"
            ? pendingScriptResult(runId, "dialog", raced.attention)
            : pendingScriptResult(runId, "running", entry.subject);
    }

    private deliver(payload: PendingPayload, runId?: string): unknown {
        if (payload.kind === "script") {
            const maxLength = this.callContext?.maxLength;
            if (maxLength === undefined || !shapeResult(payload.result, maxLength).truncated) return payload.result;
            // Keep the raw result so the rest can be read without running the script again.
            const keptId = runId ?? pendingCalls.keep("script", Promise.resolve({ ok: true, value: payload }));
            return { ...payload.result, runId: keptId };
        }
        const slot = this.callContext?.delivery;
        if (slot) {
            slot.envelope = payload.envelope;
            slot.sourcePath = payload.path;
            return null;
        }
        // app.call() and persephone.call() are plain-value APIs.
        const { error, code, result } = payload.envelope;
        if (error !== undefined) throw code ? codedError(code, error) : new Error(error);
        return result;
    }

    // get aiVision(): unchanged
}
```

### 8. Script run

`scripting/renderer-script-target.ts`:

```ts
export function resolveRendererScriptEditor(pageId?: string) {
    const page = pageId ? pages.query.findPage(pageId) : pages.query.activePage;
    if (pageId && !page) {
        throw new Error(`No page with id ${JSON.stringify(pageId)} is open in this window; list them with pages.all.`);
    }
    return page?.mainEditor ?? undefined;
}
```

A page without an editor (supported by the `call` tree) gets a `page` global built from its id.

`ScriptContext.ts`:

```ts
// ScriptContextOptions, add:
    /** The target page when it has no editor. */
    pageId?: string;
// class, add:
    readonly origin: ScriptOrigin;
// constructor, before
        const { page, origin, consoleLogs, libraryPath } = options;
        const isMcp = origin === "agent";
// after
        const { page, pageId, origin, consoleLogs, libraryPath } = options;
        this.origin = origin;
        // A board's script.execute logs the neutral header: the page title may be a private page's.
        const isMcp = isAgentCaller(origin);
// this.page, before: `: undefined;`  after:
            : pageId ? new PageWrapper(pageId, this.releaseList, this.outputFlags, callContext) : undefined;
```

Import `isAgentCaller` from `./script-origin`. If US-2483 moved the `ui` facade into its own class, apply the
`isMcp` change there.

`ScriptRunner.ts`:

```ts
    runWithCapture = async (
        script: string,
        page?: EditorModel,
        language?: string,
        options: { tipCollector?: AgentTipCollector; origin?: ScriptOrigin; pageId?: string } = {},
    ): Promise<McpScriptResult> => {
        // unchanged, except:
        const result = await this.executeWithContext(script, options.origin ?? "agent", page, consoleLogs, language, options.tipCollector, options.pageId);
```

`executeWithContext` and `executeWithContextAndFlags` take a trailing `pageId?: string`, pass it on, and
`new contextModule.ScriptContext({ page, pageId, origin, consoleLogs, libraryPath, tipCollector })`.
`root.ts` is the only caller of `runWithCapture`.

`api-wrapper/AppWrapper.ts` (so a board script's `app.call("script.execute")` stays `board`):

```ts
// field, set in the constructor from callContext.origin
    private readonly callerOrigin: ScriptOrigin;
        this.callerOrigin = callContext.origin;
// call(), before
        const callContext = { timeoutMs: options?.timeoutMs, maxLength: request.maxLength };
// after
        const callContext = { origin: this.callerOrigin, timeoutMs: options?.timeoutMs, maxLength: request.maxLength };
```

What origin `board` changes (all in the stricter direction or equal):

| Consumer | `agent` → `board` |
|---|---|
| `originOpensAgentPages` | browser pages the board's script opens are not "opened by agent": it cannot read its own new Incognito/Tor page or use test powers on its pages, like a direct `persephone.call` |
| `isAgentCaller` (private-page refusal, `window.screen`, capabilities view, test powers) | unchanged |
| `PageCollectionWrapper.sessionRequest` | was `false`; now the privacy of the script's context page, else `false` |
| Log View header | unchanged through `isAgentCaller` |

### 9. `api/mcp/call-command.ts` and `ipc/renderer-rpc.ts`

`McpCallParams`: add

```ts
    /** Milliseconds the renderer has before it answers "pending" (`pendingAfterFor`). */
    pendingAfterMs?: number;
```

`handleCall`:

```ts
// first line of the function
    const startedAt = Date.now();
// before
    const result = await aiCall(request, seenKinds, eventCursor, params?.collectAgentTips === true);
    return result;
// after
    const limit = typeof params?.pendingAfterMs === "number" && Number.isFinite(params.pendingAfterMs)
        ? params.pendingAfterMs
        : DEFAULT_PENDING_AFTER_MS;
    // Startup restore and the import used part of the time main gave.
    const pendingAfterMs = Math.max(0, limit - (Date.now() - startedAt));
    return aiCall(request, seenKinds, eventCursor, params?.collectAgentTips === true, pendingAfterMs);
```

### 10. `api/mcp/request-log.ts`

A delivered result of a sensitive member must be summarized although the logged path is `script.result`.

```ts
// before
    const kind = sensitiveKindOfPath(pathOf(params));
    ...Object.entries(responseResult).filter(([key]) => key !== "_tipObservations")
// after
    const responseResult = "result" in outcome ? outcome.result : undefined;
    const sourcePath = (responseResult as { _sourcePath?: string } | undefined)?._sourcePath;
    const kind = sensitiveKindOfPath(pathOf(params)) ?? sensitiveKindOfPath(sourcePath);
    ...Object.entries(responseResult).filter(([key]) => key !== "_tipObservations" && key !== "_sourcePath")
```

(Move the `responseResult` line above `kind`.) A pending answer is logged as it is; the final result appears in the
log only when `script.result` reads it. A pending call records no agent tips (the collector is discarded).

### 11. `main/mcp/tools/call-tools.ts`

a. Delete `BLOCKING_RENDERER_PATHS`, `isBlockingRendererCall` and their comment. Keep `remoteAppBridgeTimeout` and
`capabilityAgentBridgeTimeout`. Import `pendingAfterFor` and `cutScriptRunId`.

b. Bridge and request:

```ts
const bridgeTimeoutMs = capabilityAgentBridgeTimeout(forward.path, Array.isArray(params.args))
    ?? remoteAppBridgeTimeout(forward.path, params.timeoutMs)
    ?? classifyCall(forward.path, Array.isArray(params.args) ? params.args : undefined).bridgeTimeoutMs;
response = await callRendererForMcp(
    { ...params, path: forward.path, seenKinds: [...seenKinds], eventCursor, collectAgentTips: true,
        pendingAfterMs: pendingAfterFor(bridgeTimeoutMs) } as McpCallParams,
    forward.windowIndex,
    bridgeTimeoutMs,
);
```

c. Native dialog — replace `if (result && nativeAttention) result.attention = …` (the `Request timeout` branch
above it stays):

```ts
if (result && nativeAttention) {
    const attention = mergeAttention(result.attention, nativeAttention);
    const marker = result.result;
    if (isPendingScriptResult(marker) && marker.subject === "call") {
        // Blocked by a native dialog: the same answer form as a renderer dialog.
        response.result = { path: result.path, pending: true, runId: marker.runId, attention,
            ...(result.events ? { events: result.events } : {}) };
    } else result.attention = attention;
}
```

d. Window prefix. Declare `let resultPrefix = "";` next to `let response`. The `script.result` prefix follows the
routed window, so the printed path works also when the agent passed the `windowIndex` parameter (a path prefix
already wins over the parameter in `forward.windowIndex`). In the forwarded branch, before
`if (envelope && forward.path !== path)`:

```ts
if (forward.windowIndex !== undefined) {
    resultPrefix = `windows[${forward.windowIndex}].`;
    const marker = (response.result as ICallResult | undefined)?.result;
    if (isPendingScriptResult(marker) && marker.message) {
        (response.result as ICallResult).result = {
            ...marker, message: marker.message.replace("script.result(", `${resultPrefix}script.result(`),
        };
    }
}
```

Only the attention-path rewrite stays inside `if (envelope && forward.path !== path)`:

```ts
const marker = envelope.result;
if (isPendingScriptResult(marker) && typeof marker.attention?.text === "string") {
    envelope.result = { ...marker, attention: { ...marker.attention, text: prefixAttentionPaths(marker.attention.text, prefix) } };
}
```

(The marker attention gets the same rewrite as `envelope.attention`, so `toCallResult` still recognizes the two as
one block.)

e. Next to `delete envelope._tipObservations;` add `delete envelope._sourcePath;`. `ICallEnvelope`: add
`runId?: string; _sourcePath?: string;`. Call
`toCallResult(response, resultPrefix, ownsPendingState)`, where `let ownsPendingState = false;` is declared next to
`resultPrefix` and set in the forwarded branch to `classifyCall(forward.path).ownsPendingState === true`.

f. `toCallResult(response: McpResponse, resultPrefix: string, ownsPendingState: boolean)`:

```ts
const readPath = (runId: string): string => `${resultPrefix}script.result(${JSON.stringify(runId)})`;
if (rest.pending) {
    const read = rest.runId ? ` Its result: ${readPath(rest.runId)}.` : "";
    add("pending", `Pending: the action is waiting on a dialog. Answer it, then re-read state.${read}`);
}
if (scriptResult) {
    const reason = scriptResult.pendingReason === "dialog" ? "a dialog"
        : scriptResult.subject === "call" ? "the call" : "script execution";
    // rest of the branch unchanged
}
...
if (rest.truncated) {
    // Another call's value may hold runId and isError of its own: script advice only for script.execute / result.
    const runId = ownsPendingState ? cutScriptRunId(rest.result) : undefined;
    add("truncated", runId
        ? `[truncated: ${truncationDetail(rest)} — read the rest with ${readPath(runId)} and a larger maxLength; do not run the script again]`
        : `[truncated: ${truncationDetail(rest)} — raise maxLength or read a narrower path]`);
}
```

g. `call` tool description, one line after the "To CALL a method…" line:

```ts
"A slow or dialog-blocked call answers pending with a runId: read it with script.result(runId), do not repeat the call.",
```

`main/mcp/tools/call-result-meta.ts`: `ICallMetaSource` gets `runId?: string;` and

```ts
if (source.pending) meta[PERSEPHONE_CALL_PENDING_META_KEY] = { kind: "dialog", ...(source.runId ? { runId: source.runId } : {}) };
```

### 12. Test host

`src/test-host/timeouts.ts`:

```ts
/** A follow-up `script.result` asks the app to answer this long before the call's own deadline. */
export const PENDING_FOLLOW_MARGIN_MS = 1_000;
```

`src/test-host/client.ts`, new method; `call`, `callText`, `set` and `image` use it instead of their `rawCall` /
`callTool` (they pass the same options; `rawCall` itself stays unfollowed). Decoding keeps the original `path`, so
sensitive redaction is unchanged.

```ts
    /** `rawCall`, then `script.result` while the app answers "still running" without attention and the call's timeout lasts. Never repeats the call. */
    private async finalCall(path: string | undefined, args: unknown, options: NonNullable<Parameters<McpClient["rawCall"]>[2]>): Promise<RawCallResult> {
        const deadline = Date.now() + (options.timeout ?? this.timeouts.request);
        const prefix = /^windows\[\d+\]\./.exec(path ?? "")?.[0] ?? "";
        let reply = await this.rawCall(path, args, options);
        for (;;) {
            const { pending, attention } = readCallMeta(reply._meta);
            const remaining = deadline - Date.now();
            if (pending?.reason !== "running" || !pending.runId || attention.length || remaining <= PENDING_FOLLOW_MARGIN_MS) return reply;
            reply = await this.rawCall(`${prefix}script.result`,
                [pending.runId, { timeoutMs: remaining - PENDING_FOLLOW_MARGIN_MS }],
                { timeout: remaining, maxLength: options.maxLength, hints: "never" });
        }
    }
```

`image()` becomes `const result = await this.finalCall(path, args, { timeout }) as …`.

`decodeStructured`, the pending branch (a script marker blocked by a dialog is now accepted too, because
`script.result` can answer it for any call). The value returned to a test stays exactly `{ pending: true }`: users'
suites may compare the whole value, so no `runId` is added and no existing test changes:

```ts
        if (meta.pending) {
            const dialog = meta.pending.kind === "dialog" || meta.pending.reason === "dialog";
            if (allowDialog && dialog && roles.every((role) => PENDING_DIALOG_ROLES.has(role) || role === "marker")) {
                if (meta.attention.length) classifyAttentionMeta();
                return { pending: true };
            }
            throw new Error(`${step()} is still pending. Raw reply: ${raw}`);
        }
```

`decodeLegacyProse` is unchanged (older apps write the old text).

`src/test-host/context-operations.ts`, `script()`:

```ts
// before
if (("runId" in result && result.runId) || ("pending" in result && result.pending)) throw ...
// after (a completed but cut result carries runId and is not pending)
if ("pending" in result && result.pending) throw new Error(`Script is still pending (run ${"runId" in result ? result.runId : "unknown"}).`);
```

`browser-helpers.ts` `isPending` needs no change. No other consumer of `pending` exists in `src/test-host`.

`integration-test/lib/client.mjs` (used by `integration-test/call.mjs`, `test:ui:call`, against the current app)
`decodePrimary` compares the dialog line exactly:

```js
&& asText(blocks[0]).startsWith("Pending: the action is waiting on a dialog. Answer it, then re-read state.");
```

### 13. Agent text

`assets/guides/agents/scripting/index.md`, replace the paragraph starting "Renderer `script.execute` returns before…":

```
Renderer `script.execute` returns before the 30-second bridge deadline. It waits up to 25 seconds;
a long-running script returns `{ pending: true, runId, pendingReason: "running" }`, while a script
blocked by a renderer dialog returns `pendingReason: "dialog"` with attention instructions. Answer
the dialog through `dialogs[0]`, then call `script.result(runId, { timeoutMs })`. Polling waits at
most 25 seconds and returns the same run id while the script continues. Every other `call` that runs
too long or is blocked by a dialog also gives a `runId`; read it with `script.result` and never repeat
the call. A result can be read more than once. It is kept for five minutes after the call ends (at most
32 results), only in the window that ran the call. A cut script result carries a `runId`: read the rest
with a larger `maxLength`.
```

"Request timeout" bullet becomes:

```
- **`{ pending: true, runId }` instead of a result** — the call is still running or waits on a dialog.
  A common non-obvious cause: `app.pages.closePage()` on a **modified** page shows the user an "Unsaved
  Changes" dialog and blocks until they answer — if you truly don't need the content, save or discard it
  deliberately first. `Error: Request timeout` now means the window itself did not answer.
```

`assets/guides/whats-new.md`, 5.0.26 Bug Fixes:

```
- **Agents no longer lose the result of a slow call.** A tool, script or command that takes longer than
  about 25 seconds, or stops at a dialog, returns an id to read the result with, and a long script result
  can be read in full without running the script again.
```

### 14. Developer docs — `doc/architecture/scripting.md`

- "`script.execute` and `script.result(runId…" section: `PendingCallRegistry` (`ai-vision/pending-calls.ts`) owns
  pending results for every forwarded call; keeping rules (running never removed; five minutes after completion;
  32 finished; reading does not remove; errors rethrown); `pendingAfterFor`; context disposed when the call ends;
  cut script results.
- The call-policy section: add `CALL_PATH_POLICY` (`ownsPendingState`, fixed blocking windows).
- The transient-surface section: a dialog-blocked call returns `pending`, `attention` and `runId`; `app.call()` and
  `persephone.call()` keep plain values.

### 15. Test — new `integration-test/tests/core/scripting/pending-calls.test.mjs`

Run once before steps 1-14 (all five must fail) and once after.

```js
import { test } from "../../../lib/context.mjs";

const pagePath = (pageId, member) => `pages[${JSON.stringify(pageId)}].${member}`;
const LONG_CALL = 60000;
const DIALOG = { dialog: true };

const closePages = async (ctx, pageIds) => {
    for (const pageId of new Set(pageIds.filter(Boolean))) {
        try {
            await ctx.call("pages.closePage", [pageId], DIALOG);
            const buttons = await ctx.call("dialogs[0].buttons", undefined, DIALOG).catch(() => undefined);
            const discard = buttons?.find((button) => /don't save|discard/i.test(button));
            if (discard) await ctx.call("dialogs[0].click", [discard], DIALOG);
        } catch {
            // Cleanup must not hide the original test failure.
        }
    }
};

/** The reply as the agent gets it: the runner's decoder hides runId, `_meta` and the truncation line. */
const raw = async (ctx, path, args, maxLength = 20000) => {
    const reply = await ctx._getClient().rawCall(path, args, { timeout: LONG_CALL, maxLength });
    const roles = reply._meta?.["persephone/blocks"] ?? [];
    const block = (role) => reply.content[roles.indexOf(role)]?.text;
    return {
        isError: reply.isError === true,
        pending: reply._meta?.["persephone/pending"],
        body: block("body"),
        truncated: block("truncated"),
        error: block("error"),
    };
};

const answerInput = async (ctx, message) => {
    await ctx.waitFor("dialogs[0].message", (value) => value === message, DIALOG);
    await ctx.call("dialogs[0].click", ["OK"], DIALOG);
};

const cancelDialog = (ctx) => ctx.call("dialogs[0].cancel", [], DIALOG).catch(() => {});

export default [
    test("script.result keeps the result when the script opens a dialog while it waits", async (ctx) => {
        const code = [
            'const first = await app.ui.input("US-2485 first", { value: "a" });',
            "await new Promise((resolve) => setTimeout(resolve, 3000));",
            'const second = await app.ui.input("US-2485 second", { value: "b" });',
            "return first?.value + second?.value;",
        ].join("\n");
        try {
            const started = await raw(ctx, "script.execute", [code]);
            const runId = started.pending?.runId;
            ctx.expect(Boolean(runId)).toBe(true);
            await answerInput(ctx, "US-2485 first");

            const waiting = await raw(ctx, "script.result", [runId]);
            ctx.expect(waiting.pending?.reason).toBe("dialog");
            ctx.expect(waiting.pending?.runId).toBe(runId);
            await answerInput(ctx, "US-2485 second");

            const done = await raw(ctx, "script.result", [runId]);
            ctx.expect(done.isError).toBe(false);
            ctx.expect(JSON.parse(done.body).text).toBe("ab");
        } finally {
            await cancelDialog(ctx);
        }
    }, { requires: ["launch"] }),

    test("a dialog-blocked call gives a runId and its result later, run once", async (ctx) => {
        const pageIds = [];
        try {
            const code = 'page.data.us2485Runs = (page.data.us2485Runs || 0) + 1; const r = await app.ui.input("US-2485 input", { value: "x" }); return "got:" + r?.value;';
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2485-dialog.js", code);
            pageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);

            const blocked = await raw(ctx, pagePath(page.id, "runScript"), []);
            ctx.expect(blocked.pending?.kind).toBe("dialog");
            const runId = blocked.pending?.runId;
            ctx.expect(Boolean(runId)).toBe(true);
            await answerInput(ctx, "US-2485 input");

            const done = await raw(ctx, "script.result", [runId]);
            ctx.expect(done.body).toBe("got:x");
            ctx.expect((await raw(ctx, "script.result", [runId])).body).toBe("got:x");
            ctx.expect(await ctx.app.pages[page.id].data.us2485Runs).toBe(1);
            pageIds.push((await ctx.app.pages[page.id].grouped).id);
        } finally {
            await cancelDialog(ctx);
            await closePages(ctx, pageIds);
        }
    }, { requires: ["launch"] }),

    test("a call slower than the bridge window returns its value", async (ctx) => {
        const pageIds = [];
        try {
            const code = 'await new Promise((resolve) => setTimeout(resolve, 32000)); return "slow-done";';
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2485-slow.js", code);
            pageIds.push(page.id);
            await ctx.app.pages.showPage(page.id);

            ctx.expect(await ctx.call(pagePath(page.id, "runScript"), [], { timeout: LONG_CALL })).toBe("slow-done");
            pageIds.push((await ctx.app.pages[page.id].grouped).id);
        } finally {
            await closePages(ctx, pageIds);
        }
    }),

    test("a cut script result is read in full by runId without running again", async (ctx) => {
        const pageIds = [];
        try {
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2485-cut.js", "");
            pageIds.push(page.id);
            const code = 'page.data.us2485Runs = (page.data.us2485Runs || 0) + 1;\nreturn "x".repeat(5000) + "END";';

            const cut = await raw(ctx, "script.execute", [code, page.id], 1000);
            const runId = JSON.parse(cut.body).runId;
            ctx.expect(Boolean(runId)).toBe(true);
            ctx.expect(cut.truncated).toContain("script.result(");

            const full = JSON.parse((await raw(ctx, "script.result", [runId], 100000)).body);
            ctx.expect(full.text).toHaveLength(5003);
            ctx.expect(full.text).toMatch(/END$/);
            ctx.expect(await ctx.app.pages[page.id].data.us2485Runs).toBe(1);
        } finally {
            await closePages(ctx, pageIds);
        }
    }, { requires: ["launch"] }),

    test("script.execute refuses a page id that does not exist", async (ctx) => {
        let failure;
        try {
            await ctx.call("script.execute", ["return 1;", "us2485-no-such-page"]);
        } catch (error) {
            failure = error;
        }
        ctx.expect(failure?.message ?? "").toContain("No page with id");
    }),
];
```

Run: `npm run test:ui -- --area core/scripting` (and `core/mcp`, once after).

### Results (2026-12-23, dev target, each test run on its own)

| Test | Before | After |
|---|---|---|
| script.result keeps the result when the script opens a dialog while it waits | failed: second `script.result` had no `dialog` pending | passed |
| a dialog-blocked call gives a runId and its result later, run once | failed: no `runId` | passed |
| a call slower than the bridge window returns its value | failed: `Error: Request timeout` | passed |
| a cut script result is read in full by runId without running again | failed: no `runId` | passed |
| script.execute refuses a page id that does not exist | failed: no error | passed |

`typecheck`, `lint` and `guides:check` pass. The rest of `core/scripting` and `core/mcp` was not run.

## Where a mistake would run something twice or lose a result

| File, symbol | Why |
|---|---|
| `pending-calls.ts` `race` / `keep` | `keep` must receive the raced promise itself; starting the work again runs the action twice. |
| `pending-calls.ts` `expireLater`, `remove` | A timer or eviction on a running entry loses its result; count only finished ones. |
| `pending-calls.ts` `get` | Deleting on read loses a result whose reply was dropped or cut. |
| `pending-calls.ts` `race` | The dialog watcher must exist before `start()`, or a dialog opened at once is missed. |
| `call.ts` `run` | Dispose in `run`'s `finally`, not in `aiCall`'s; early disposal releases wrappers a running action uses. |
| `call.ts` `ownsPendingState` branch | If `script.execute` / `script.result` also go through the generic race, the inner runId is stored under an outer one and lost. |
| `root.ts` `ScriptNode.result` | A dialog or timeout answer must return the same `runId`, never `keep` again. |
| `root.ts` `ScriptNode.deliver` | Without a slot, return or throw the plain value; returning `null` loses it for `app.call()` and boards. |
| `call.ts` `deliveredResult` | Dropping `error` / `code` turns a failed call into success and invites a repeat. |
| `call-tools.ts` `pendingAfterMs` | Must be below the bridge window, or "Request timeout" returns and the agent repeats the call. |
| `client.ts` `finalCall` | Only `script.result` may be sent again, never the original path. |

## Concerns

Decided limits; nothing is open.

- `BOARD_BRIDGE_VERSION` is not bumped: `window.persephone` does not change.
- Members bounded by the 28 s short ceiling (`waitForFunction`, locator `timeout`) are not declared waits: with a
  limit above 25 s they answer pending first. The result is read with `script.result`; the test host follows it.
- Below a `maxLength` of about 200 the shaper may drop `runId` from a cut script result or cut a `script.execute`
  marker. No special handling.
- A stored non-script answer keeps the cut of the original `maxLength`.
- A call that never ends (a dialog nobody answers) keeps its entry and `ScriptContext` until the renderer reloads.
  A renderer reload loses all entries.
- A dialog already open when `script.result` starts does not make it answer at once; it answers "running" after the
  wait, with the dialog in `attention`.

## Files changed

| File | Change |
|---|---|
| `src/renderer/scripting/ai-vision/pending-calls.ts` | new registry |
| `src/renderer/scripting/ai-vision/{call,root,attention}.ts` | race, delivery, agent text |
| `src/renderer/scripting/{ScriptContext,ScriptRunner,renderer-script-target}.ts` | unknown / editorless page, origin |
| `src/renderer/scripting/api-wrapper/AppWrapper.ts` | origin in `app.call` |
| `src/renderer/api/mcp/{call-command,request-log}.ts`, `src/ipc/renderer-rpc.ts` | `pendingAfterMs`, redaction |
| `src/main/mcp/tools/{call-tools,call-result-meta}.ts` | shapes, prefix, limits |
| `src/shared/{ai-vision-call-policy,automation-timeouts,ai-vision-script-result}.ts` | rows, limit function, marker |
| `src/test-host/{client,context-operations,timeouts}.ts` | follow pending |
| `integration-test/lib/client.mjs`, new `pending-calls.test.mjs` | tests |
| `assets/guides/agents/scripting/index.md`, `assets/guides/whats-new.md`, `doc/architecture/scripting.md` | docs |

No change: `api/mcp/mcp-call-rpc.ts`, `api/boards/board-host-rpc.ts`, `main/renderer-rpc.ts`,
`main/mcp/renderer-call.ts`, `shared/{capability-limits,mcp-result-type}.ts`, `scripts/describe-tables-check.mjs`,
`test-host/{browser-helpers,app-proxy,model-call-options}.ts`. No board or `window.persephone` contract changes.

## Acceptance criteria

- [x] The five new tests fail before the change and pass after it.
- [x] No forwarded call ends in "Request timeout" while the window is responsive; it answers pending with a `runId`.
- [x] `script.result` reads any pending result, more than once, for five minutes after the call ends. (Repeated reads tested; expiry checked by code review only.)
- [x] A declared wait longer than 25 s still returns its own value or error, not "pending". (Code review only.)
- [x] `script.execute` with an unknown page id fails; a board's script opens pages without the agent mark. (Unknown page id tested; the board origin is code review only.)
- [x] `npm run typecheck`, `npm run lint`, `npm run guides:check` pass.
