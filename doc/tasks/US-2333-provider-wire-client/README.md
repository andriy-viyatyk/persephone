# US-2333: Typed provider wire: one result parser, one renderer client, wire types and status copy declared once

**Epic:** [EPIC-236: Typed provider wire and one write session](../../epics/EPIC-236.md) (first of three tasks)
**Finding:** TREE-4 in [02-tree-providers.md](../../reviews/refactoring-2026-12/02-tree-providers.md); roadmap item 1.3
(§3.4 of the [2026-12 review](../../reviews/refactoring-review-2026-12.md)). Guardrails 1-12 apply.

## Goal

The renderer validates each provider-wire result once, in one parser (`src/ipc/provider-wire.ts`), and sends every
provider request through one client (`providerRequest` in `src/renderer/content/providers/provider-client.ts`).
`moduleService.requestTree` and the three hand-written request/validate/map blocks disappear. The wire types
(`ProviderTreeLinkKind`, `ProviderTreeCapabilities`, the tree implementation interface) and `copyProviderStatus` are
declared once. Behaviour (error codes, messages, mappings) is unchanged for host-originated traffic.

## Background (verified against the code, branch `upcoming-v5.0.25`)

### Where the renderer talks to the wire today

| Caller | Code | What it does |
|--------|------|--------------|
| `ProxyProvider.request` | `src/renderer/content/providers/ProxyProvider.ts` | `moduleService.request`, envelope check (`isRecord`, `kind`, `ok`), `providerResultError`, catch + `mapProviderRequestError(this.type, e)`. Callers then re-check `result.operation` and `isUint8Array(result.data)` (readBinary, readRange), and `stat` fields (`exists`, `size` finite and >= 0, `mtime` string). |
| `moduleService.requestTree` | `src/renderer/api/module-service.ts` | `request()` plus envelope check, error-shape check, `operation` echo, treeList shape (`items` is an array, `truncated` boolean, `readOnly` optional boolean), treeStat shape (`exists`/`isDirectory` booleans, `linkKind` in the 4-value set, `href` string, `deleteMode` in 2 values, `size` safe integer >= 0, `mtime` string). Throws plain coded `provider-invalid-result` errors. |
| `ProxyTreeProvider.request` | `src/renderer/content/tree-providers/ProxyTreeProvider.ts` | Calls `requestTree`, throws `Error("Board tree request was cancelled.")` if its controller aborted, re-checks the envelope (`isRecord`, `kind`, `ok`), `providerResultError`, `result.operation`, then in its catch converts a coded `provider-invalid-result` back into `invalidProviderResult(operation)` and everything else into `mapProviderRequestError`. Every caller (`list`, `listTransferChildren`, `statTransferPath`, `resolveTransferHref`, `stat`) re-checks `!result.ok \|\| result.operation !== ...`. |
| `beginProxyWriteSession` | `src/renderer/content/providers/proxy-write-session.ts` | Local `request` closure: `moduleService.request`, `providerResultError`, then `kind/ok/operation/writeId` echo check, catch + `mapProviderRequestError`. |

Shared helpers live in `src/renderer/content/providers/proxy-provider-errors.ts`: `ProviderOperationError`,
`providerResultError`, `invalidProviderResult(operation)` (message `Provider operation "X" returned a malformed result.`),
`providerUnavailableError`, `mapProviderRequestError` (passes `ProviderOperationError` through, wraps everything else in
`ProviderUnavailableError` with `cause`).

Host side: `src/module-service-host/tree-provider-dispatch.ts` `copyTreeItems` / `copyTreeStat` are the strict copy-out
(size limits, path rules, href/credential rules, ISO timestamps). `src/module-service-host/provider-dispatch.ts` builds
all other results.

### Duplicated wire types and helpers (finding corrected where the code moved)

- Link-kind union `"file" | "directory" | "file-symlink" | "directory-symlink"`: `ipc/module-service-channels.ts`
  (`ProviderTreeStat.linkKind`), `module-service-host/service-api.ts` (`TreeProviderStatResult.linkKind`),
  `module-service-host/tree-provider-dispatch.ts` `copyTreeStat` (runtime array), `module-service.ts requestTree`
  (runtime array), `renderer/content/tree-providers/tree-provider-capabilities.ts` (`TransferNodeKind`),
  `FileTreeProvider.ts statTransferPath` (inline return type). The finding listed `module-service.ts:432` which is the
  runtime array; there is no type spelling in `ProxyTreeProvider`.
- `{ mkdir: boolean; rename: boolean; delete: boolean }`: `ProviderCapabilities.tree` in channels,
  `TreeProviderDispatch.capabilities` return type and its implementation in `tree-provider-dispatch.ts`,
  `ServiceLeaseClient.treeCapabilities` and `providerTreeCapabilities` return type in `module-service.ts`.
- Tree implementation interface twice: `TreeProviderImplementation` (`tree-provider-dispatch.ts`, loose `unknown`
  returns, runtime-validated by `isTreeProviderImplementation`) and `TreeProviderImplementationDeclaration`
  (`service-api.ts`, typed returns via `TreeProviderStatResult` / `TreeProviderListResult`). Checked: the
  `Declaration`, `TreeProviderStatResult` and `TreeProviderListResult` names are referenced **only inside
  `service-api.ts`** (`PersephoneHostApi.treeProviders.register`). They are not a typings source for board authors (no
  generated `.d.ts`, nothing under `assets/` or `doc/` references them). Board authors write JS against the guides.
- `isUint8Array`: host `provider-dispatch.ts` (adds `byteLength >= 0`, always true for a real `Uint8Array`) and
  `ProxyProvider.ts`. `isRecord`: `src/shared/utils.ts` (loose, accepts arrays), `src/module-service-host/validation.ts`
  (rejects arrays; host input checks such as `isRecord(message.config)` depend on that), `ProxyProvider.ts` and
  `ProxyTreeProvider.ts` (reject arrays).
- `copyProviderStatus`: host `provider-dispatch.ts` (truncates `text` to 120 and `detail` to 512) and `ProxyProvider.ts`
  (rejects longer text/detail). Everything else is identical. The host also owns `PROVIDER_STATUS_STATES` /
  `isProviderStatusState` and exports `ProviderStatusSnapshot` (imported by `renderer-lease.ts`).

### Import zones (checked in `eslint.config.mjs`)

- `src/shared` may import `shared/`, `ipc/` (`sharedBoundary`). So `shared/provider-status.ts` may `import type` from
  `ipc/module-service-channels`.
- `src/ipc` has no restricting zone, but the epic fixes it to import only `ipc/` and `shared/`; `provider-wire.ts`
  does.
- `src/renderer/content` may not import `components/`, `scripting/`, `ui/`, or `editors/` except 3 files; it may import
  `ipc/`, `shared/`, `api/`, `core/`. `provider-client.ts` imports `../../api/module-service`, `../../../ipc/...`,
  `../registry`, all already used by `ProxyProvider`/`proxy-provider-errors`.
- Strict folders (`scripts/typecheck-strict.mjs`): `src/shared`, `src/ipc`, `src/module-service-host`,
  `src/renderer/content`, `src/renderer/api` are all strict, so **every file touched here must stay
  `strictNullChecks`-clean**; no `!` needed in this plan.

## Design decisions (resolved)

1. **Parser contract.** `parseProviderResult(request, value)` never throws. It returns the typed success, the typed
   failure (`ok: false`), or `undefined` for a malformed value. The client turns `undefined` into
   `invalidProviderResult(operation)`. This removes the "catch a coded error and rebuild it" step: the only
   malformed-result message is the existing `Provider operation "X" returned a malformed result.`
2. **Renderer check strength = union of today's renderer checks, never weaker.** The parser performs: envelope
   (non-array record, `kind === "provider-result"`, boolean `ok`); failure shape (`error.kind === "provider-error"`,
   known `code`, string `message`); `operation` equals the requested operation; per-operation shape (below).
   For treeList it additionally checks each item's basic types (the old renderer only checked `Array.isArray`), which
   can only reject more, never accept more. Host-only rules stay host-only: item count, name/path/href rules,
   duplicate detection, ISO timestamps, URL parse and credential rejection in `copyTreeItems`/`copyTreeStat`. The
   renderer-only owned-href / accepted-scheme check stays in `ProxyTreeProvider` (TREE-3 territory, not moved).
3. **Failure error code check.** Today an unknown `error.code` string passes through. The parser validates against a
   single `PROVIDER_WIRE_ERROR_CODES` list (the host only emits those). A non-host sender returning another code now
   gets `provider-invalid-result` (stricter, never looser).
4. **Status copy rule.** One shared rule with host truncation (epic Design). Side effect: a non-host sender's
   over-long `text`/`detail` is now truncated and accepted instead of rejected. Accepted because the output is bounded
   by the same 120/512 caps, and the host already truncates, so host traffic is unchanged.
5. **`isRecord`.** `shared/utils.ts` `isRecord` stays as is (loose; many callers). Add `isPlainRecord` (rejects
   arrays) and `isUint8Array` to `src/shared/utils.ts`. Host `validation.ts` re-exports `isPlainRecord` as `isRecord`
   (keeps all host call sites and the array-rejecting semantics, drops the duplicate body). Renderer copies are
   removed. This avoids changing `isRecord(message.config)` (an array config must stay rejected).
6. **Ack checks in `module-service.ts`.** `isWatchAcknowledgement` / `isStatusAcknowledgement` are replaced by one
   tiny helper using the parser: `parseProviderResult(message, result)?.ok === true`. Same outcome (ok:true + matching
   operation), no new rule.
7. **`TreeProviderImplementation` is canonical in `tree-provider-dispatch.ts` (loose, runtime-validated).**
   `service-api.ts` imports it for `treeProviders.register` and the typed `Declaration` / `TreeProviderStatResult` /
   `TreeProviderListResult` interfaces are deleted (no other reference exists). Typing the dispatch interface more
   strictly was rejected: it would add narrowing noise to `execute()` while the runtime validator stays the real gate.
8. **Cancelled tree request.** `ProxyTreeProvider.request` keeps its own post-response check
   `controller.signal.aborted`; it throws `providerUnavailableError(this.type, new Error("Board tree request was cancelled."))`,
   which is exactly what the old catch produced (`mapProviderRequestError` wrapped the plain `Error` in
   `ProviderUnavailableError` with that cause). A cancel that rejects the transport request (`provider-cancelled`) is
   mapped by the client the same as before.
9. **Error helpers.** `ProviderOperationError`, `invalidProviderResult`, `providerUnavailableError` stay in
   `proxy-provider-errors.ts` (that file no longer needs `providerResultError`); `mapProviderRequestError` moves into
   `provider-client.ts` and is exported for nothing else. The failure-to-error conversion is inline in the client.

## Implementation plan

### Step 1. Wire constants and types in `src/ipc/module-service-channels.ts`

- [x] Add before `ProviderTreeItem`:

```ts
export const PROVIDER_TREE_LINK_KINDS = ["file", "directory", "file-symlink", "directory-symlink"] as const;
export type ProviderTreeLinkKind = (typeof PROVIDER_TREE_LINK_KINDS)[number];
/** Which optional mutations a tree provider implements; announced in `ProviderCapabilities.tree`. */
export interface ProviderTreeCapabilities { mkdir: boolean; rename: boolean; delete: boolean }
```

- [x] Replace the `ProviderWireErrorCode` union with a derived type:

```ts
export const PROVIDER_WIRE_ERROR_CODES = [
    "provider-not-registered", "provider-read-only", "provider-range-unsupported",
    "provider-invalid-result", "provider-failed", "provider-payload-too-large",
] as const;
export type ProviderWireErrorCode = (typeof PROVIDER_WIRE_ERROR_CODES)[number];
```

- [x] `ProviderTreeStat.linkKind?: "file" | ...` becomes `linkKind?: ProviderTreeLinkKind;`
- [x] `ProviderCapabilities.tree: { mkdir: boolean; ... }` becomes `tree: ProviderTreeCapabilities;`

(`module-service-channels.ts` already has runtime imports from `shared/` only; the new constants add no import.)

### Step 2. Shared helpers in `src/shared/utils.ts`

- [x] After `isRecord` add:

```ts
/** A non-array object record (the wire and host-input shape check; `isRecord` above also accepts arrays). */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A real `Uint8Array` (not a Buffer-like impostor with a mismatched length). */
export function isUint8Array(value: unknown): value is Uint8Array {
    return value instanceof Uint8Array && Number.isInteger(value.byteLength) && value.byteLength === value.length;
}
```

- [x] `src/module-service-host/validation.ts`: replace the `isRecord` function body with
  `export { isPlainRecord as isRecord } from "../shared/utils";`. Other host files keep `import { isRecord } from "./validation"`
  (`validation.ts` uses `isRecord` internally, so also `import { isPlainRecord as isRecord } from "../shared/utils";` at the top, or
  keep one `import` + one `export { ... }` line).

### Step 3. `src/shared/provider-status.ts` (new)

- [x] Move `copyProviderStatus` and the status-state list from `provider-dispatch.ts` (host rule: truncate
  `text` to 120, `detail` to 512, otherwise unchanged validation). Do NOT move `ProviderStatusSnapshot`: it has the
  same shape as the ipc `ProviderWireStatus`, so it is deleted (guardrail 8, one named type) and `ProviderWireStatus`
  is used in its place.

```ts
import type { ProviderWireStatus } from "../ipc/module-service-channels";
import { isPlainRecord } from "./utils";

const STATUS_STATES: ReadonlySet<string> = new Set(["idle", "connecting", "active", "done", "error"]);
const MAX_STATUS_TEXT = 120;
const MAX_STATUS_DETAIL = 512;

/** Validating copy of a provider status; over-long text/detail is truncated, anything malformed returns undefined. */
export function copyProviderStatus(value: unknown): ProviderWireStatus | undefined {
    // body = the existing host function (provider-dispatch.ts copyProviderStatus), with isRecord -> isPlainRecord and
    // isProviderStatusState(value.state) -> typeof value.state === "string" && STATUS_STATES.has(value.state)
}
```

  Cast `value.state as ProviderWireStatus["state"]` after the set check (the set is untyped).

- [x] `src/module-service-host/provider-dispatch.ts`: delete `ProviderStatusSnapshot`, `PROVIDER_STATUS_STATES`
  (line ~60), `isProviderStatusState`, `copyProviderStatus` (end of file); add
  `import { copyProviderStatus } from "../shared/provider-status";`, keep the `ProviderWireStatus` import (from
  `../ipc/module-service-channels`) and use it where `ProviderStatusSnapshot` was (`send = (status: ProviderWireStatus)`). Replace the local `isUint8Array` function with
  `import { errMessage, isUint8Array } from "../shared/utils";`. Nothing else in this file changes (US-2335 owns the split).
- [x] `src/module-service-host/renderer-lease.ts`: `import type { ProviderWireStatus } from "../ipc/module-service-channels";`
  and `pending?: ProviderWireStatus;` (was `ProviderStatusSnapshot` from `./provider-dispatch`).
- [x] `src/renderer/content/providers/ProxyProvider.ts`: delete local `isRecord`, `isUint8Array`, `copyProviderStatus`;
  `import { copyProviderStatus } from "../../../shared/provider-status";`. `IPipeStageStatus` still used for the field types;
  `ProviderWireStatus` is assignable to it.

### Step 4. `src/ipc/provider-wire.ts` (new): the one result parser

```ts
import {
    PROVIDER_TREE_LINK_KINDS, PROVIDER_WIRE_ERROR_CODES,
    type ProviderOperation, type ProviderResult,
} from "./module-service-channels";
import { isPlainRecord, isUint8Array } from "../shared/utils";

export type ProviderFailure = Extract<ProviderResult, { ok: false }>;
/** The success member(s) of ProviderResult for operation(s) Op. */
export type ProviderSuccess<Op extends ProviderOperation = ProviderOperation> =
    Extract<ProviderResult, { ok: true }> extends infer R
        ? R extends { operation: infer O } ? ([Extract<O, Op>] extends [never] ? never : R) : never
        : never;

export interface ProviderResultRequest<Op extends ProviderOperation> { operation: Op; writeId?: string }

type Check = (value: Record<string, unknown>, request: ProviderResultRequest<ProviderOperation>) => boolean;

const isSafeSize = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isFiniteSize = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;   // content stat (today's ProxyProvider rule)
const isOptional = (v: unknown, test: (x: unknown) => boolean) => v === undefined || test(v);
const isString = (v: unknown) => typeof v === "string";

function isTreeItem(item: unknown): boolean {      // basic types only; name/path/href RULES stay host-only
    return isPlainRecord(item) && isString(item.name) && isString(item.path) && isString(item.href)
        && typeof item.isDirectory === "boolean"
        && isOptional(item.size, isSafeSize) && isOptional(item.mtime, isString);
}

function isTreeStat(stat: unknown): boolean {
    return isPlainRecord(stat) && typeof stat.exists === "boolean" && typeof stat.isDirectory === "boolean"
        && isOptional(stat.linkKind, (v) => (PROVIDER_TREE_LINK_KINDS as readonly unknown[]).includes(v))
        && isOptional(stat.href, isString)
        && isOptional(stat.deleteMode, (v) => v === "recursive" || v === "empty-only")
        && isOptional(stat.size, isSafeSize) && isOptional(stat.mtime, isString);
}

const hasBytes: Check = (v) => isUint8Array(v.data);
const echoesWriteId: Check = (v, r) => typeof v.writeId === "string" && v.writeId === r.writeId;
const noPayload: Check = () => true;

const SUCCESS_CHECKS: Record<ProviderOperation, Check> = {
    readBinary: hasBytes, readRange: hasBytes,
    writeBinary: noPayload,
    writeBegin: echoesWriteId, writeChunk: echoesWriteId, writeCommit: echoesWriteId, writeAbort: echoesWriteId,
    stat: (v) => isPlainRecord(v.stat) && typeof v.stat.exists === "boolean"
        && isOptional(v.stat.size, isFiniteSize) && isOptional(v.stat.mtime, isString),
    watchSubscribe: noPayload, watchUnsubscribe: noPayload, statusSubscribe: noPayload, statusUnsubscribe: noPayload,
    treeList: (v) => Array.isArray(v.items) && v.items.every(isTreeItem) && typeof v.truncated === "boolean"
        && isOptional(v.readOnly, (x) => typeof x === "boolean"),
    treeStat: (v) => isTreeStat(v.stat),
    treeMkdir: noPayload, treeRename: noPayload, treeDelete: noPayload,
};

function isWireError(error: unknown): boolean {
    return isPlainRecord(error) && error.kind === "provider-error" && isString(error.message)
        && (PROVIDER_WIRE_ERROR_CODES as readonly unknown[]).includes(error.code);
}

/**
 * The single renderer-side check of a provider wire result. Host `copyTreeItems`/`copyTreeStat` keep the strict
 * copy-out (limits, path and href rules); this checks the envelope, the operation echo and the result shape.
 * @returns the typed success, the typed failure, or undefined when the value is malformed.
 */
export function parseProviderResult<Op extends ProviderOperation>(
    request: ProviderResultRequest<Op>,
    value: unknown,
): ProviderSuccess<Op> | ProviderFailure | undefined {
    if (!isPlainRecord(value) || value.kind !== "provider-result" || typeof value.ok !== "boolean") return undefined;
    if (value.ok === false) return isWireError(value.error) ? (value as unknown as ProviderFailure) : undefined;
    if (value.operation !== request.operation) return undefined;
    return SUCCESS_CHECKS[request.operation](value, request) ? (value as unknown as ProviderSuccess<Op>) : undefined;
}
```

Notes for the implementer: the returned object is the received value, not a copy (same as today). The writeId echo is
only enforced for the four write-session operations (`writeBinary` has no id). Item `href`/`path` strings that are
empty/invalid are still caught by the renderer owned-href check and by the host, exactly as today.
Strictness comparison with today: every old renderer check is present (treeList `items`/`truncated`/`readOnly`;
treeStat all fields; content stat all fields; `data` is Uint8Array; operation echo; writeId echo; envelope); the only
differences are extra rejections (item basic types, error `code` membership, error object shape for the
`ProxyProvider` and write-session paths).

### Step 5. `src/renderer/content/providers/provider-client.ts` (new)

```ts
import { moduleService } from "../../api/module-service";
import type { ProviderOperation, ProviderRequest } from "../../../ipc/module-service-channels";
import { parseProviderResult, type ProviderSuccess } from "../../../ipc/provider-wire";
import { invalidProviderResult, ProviderOperationError, providerUnavailableError } from "./proxy-provider-errors";

/** A provider-operation error passes through; any transport/lease failure becomes ProviderUnavailableError. */
function mapProviderRequestError(type: string, error: unknown): Error {
    return error instanceof ProviderOperationError ? error : providerUnavailableError(type, error);
}

/** The one renderer client for the provider wire: transport, result check, error mapping. */
export async function providerRequest<Op extends ProviderOperation>(
    boardRoot: string,
    message: ProviderRequest & { operation: Op },
    signal?: AbortSignal,
): Promise<ProviderSuccess<Op>> {
    try {
        const value: unknown = await moduleService.request(boardRoot, message, signal);
        const result = parseProviderResult(message, value);
        if (!result) throw invalidProviderResult(message.operation);
        if (result.ok === false) throw new ProviderOperationError(result.error.code, result.error.message);
        return result;
    } catch (error: unknown) {
        throw mapProviderRequestError(message.type, error);
    }
}
```

If `result` does not narrow to `ProviderSuccess<Op>` after the `ok === false` guard (generic conditional type), cast once:
`return result as ProviderSuccess<Op>`. If the object literal passed from `ProxyTreeProvider` does not infer `Op`
(see Step 8), annotate the message at the call site.

### Step 6. `src/renderer/content/providers/proxy-provider-errors.ts`

- [x] Delete `providerResultError` and `mapProviderRequestError` (moved to the client / inlined). Keep
  `ProviderOperationError`, `invalidProviderResult`, `providerUnavailableError`. Remove the now-unused
  `ProviderResult` import.

### Step 7. `ProxyProvider.ts`

- [x] Imports: drop `moduleService.request` use (keep `moduleService` for `providerWritable` etc.), `ProviderResult`,
  `mapProviderRequestError`, `providerResultError`; add `import { providerRequest } from "./provider-client";` and
  `type ProviderSuccess` from `../../../ipc/provider-wire`.
- [x] Make `requestMessage` and `request` generic:

```ts
// before
private async request(operation: ProviderOperation, extras = {}, signal?): Promise<Extract<ProviderResult, { ok: true }>> {
    try { const result: unknown = await moduleService.request(...); ...envelope..., providerResultError ... }
    catch (error) { if (error instanceof ProviderOperationError) throw error; throw mapProviderRequestError(this.type, error); }
}
// after
private requestMessage<Op extends ProviderOperation>(operation: Op, extras: ... = {}): ProviderRequest & { operation: Op } {
    return { kind: "provider", operation, type: this.type, config: this.config, ...extras };
}
private request<Op extends ProviderOperation>(operation: Op, extras: ... = {}, signal?: AbortSignal): Promise<ProviderSuccess<Op>> {
    return providerRequest(this.boardRoot, this.requestMessage(operation, extras), signal);
}
```

  (`watch()` / `startStatusSubscription()` call `requestMessage` with `"watchSubscribe"` / `"statusSubscribe"`; the
  `ProviderRequest & {operation}` result is still assignable to `ProviderRequest`.)

- [x] `readBinary`: remove `result.operation !== "readBinary" || !isUint8Array(result.data)` check and the
  `invalidProviderResult("readBinary")` throw; keep the `MAX_BUFFERED_PIPE_BYTES` check (size policy is renderer-owned).
- [x] `writeBinary`: `await this.request("writeBinary", { data: new Uint8Array(data) });` (drop the operation check).
- [x] `fetchRange`: remove the operation/`isUint8Array` check; keep the `requestedLength` check.
- [x] `stat`: `const result = await this.request("stat", {}, options?.signal); return result.stat;` (all field checks now in the parser).
- [x] Remove unused `invalidProviderResult` import if no use remains; keep the `export { ProviderOperationError }` re-export.

### Step 8. `src/renderer/content/tree-providers/ProxyTreeProvider.ts`

- [x] Imports: remove local `isRecord`, `ProviderResult`, `ProviderOperationError`, `mapProviderRequestError`,
  `providerResultError`; add `providerRequest` from `../providers/provider-client`, `type ProviderSuccess` from
  `../../../ipc/provider-wire`, and `providerUnavailableError` from `../providers/proxy-provider-errors` (keep
  `invalidProviderResult`; `moduleService` stays for `providerTreeCapabilities`/`providerWritable`).
- [x] Replace `request`:

```ts
private async request<Op extends TreeProviderOperation>(
    accepted: AcceptedProvider, operation: Op, path: string, newPath?: string,
): Promise<ProviderSuccess<Op>> {
    const current = this.currentAcceptedProvider();
    if (!current || !BoardRoot.tryFrom(current.boardRoot)?.equals(accepted.boardRoot)) {
        throw new ProviderUnavailableError(this.type, providerDeclarationFor(this.type));
    }
    const controller = operation === "treeList" || operation === "treeStat" ? new AbortController() : undefined;
    if (controller) this.requests.add(controller);
    const message = {
        kind: "provider" as const, operation, type: this.type,
        config: this.config as Record<string, unknown>, path, newPath,
    };
    try {
        const result = await providerRequest(accepted.boardRoot, message, controller?.signal);
        if (controller?.signal.aborted) {
            throw providerUnavailableError(this.type, new Error("Board tree request was cancelled."));
        }
        return result;
    } finally {
        if (controller) this.requests.delete(controller);
    }
}
```

- [x] Delete the `result.ok`/`result.operation` re-checks in callers (results are now typed per operation):
  `list` (the `if (!result.ok || result.operation !== "treeList") throw ...` block), `listTransferChildren`
  (becomes `if (result.truncated) throw new Error(...)`), `statTransferPath`, `stat`. `resolveTransferHref` becomes
  `if (!result.stat.href) throw new Error(...)`. `runWrite` / `deleteByHref` keep `await this.request(...)`.
- [x] Do **not** touch `validateOwnedHref`, `rememberListedItems`, the scheme/owner check in `list`,
  `validateTransferName`, `currentAcceptedProvider`, `requireAcceptedProvider` (TREE-3 / roadmap 2.2).

### Step 9. `proxy-write-session.ts` (request path only; the state machine belongs to US-2334)

```ts
// before: local request closure with try/catch, moduleService.request, providerResultError, kind/ok/operation/writeId check
// after
import { providerRequest } from "./provider-client";
const request = async (operation: "writeBegin" | "writeChunk" | "writeCommit" | "writeAbort",
                       requestSignal?: AbortSignal, data?: Uint8Array): Promise<void> => {
    await providerRequest(boardRoot,
        { kind: "provider", operation, type, config, writeId, ...(data ? { data } : {}) }, requestSignal);
};
```

  Remove the imports of `moduleService`, `ProviderResult`, `invalidProviderResult`, `mapProviderRequestError`,
  `providerResultError`, and `ProviderOperationError` only if no longer used (the `ProxyWriteSession.write` oversize
  check still uses `ProviderOperationError`, so keep that import). The `writeId` echo check is performed by the parser
  (`request.writeId`); `ProviderRequest.writeId` is passed through the message. Do not alter `ProxyWriteSession`.

### Step 10. `src/renderer/api/module-service.ts`

- [x] Delete `TreeProviderSuccess`, `TreeProviderFailure`, `requestTree`, and `requestTree` in the exported
  `moduleService` object. Remove now-unused imports (`ProviderResult`, `TreeProviderRequest`, `TreeProviderOperation`).
- [x] Replace `isWatchAcknowledgement` / `isStatusAcknowledgement` with one helper:

```ts
import { parseProviderResult } from "../../ipc/provider-wire";
function isAcknowledged(message: ProviderRequest, result: unknown): boolean {
    return parseProviderResult(message, result)?.ok === true;
}
```

  Call sites: `isWatchAcknowledgement(result)` -> `isAcknowledged(intent.request, result)` / `isAcknowledged(requestMessage, result)`
  (those requests carry `operation: "watchSubscribe"`); `isStatusAcknowledgement(result, "statusSubscribe")` ->
  `isAcknowledged(intent.request /* or requestMessage */, result)`. The unsubscribe replays spread `...intent.request`
  with a new operation but only the original subscribe request is passed to `isAcknowledged`.
- [x] Use `ProviderTreeCapabilities`: `treeCapabilities: Map<string, { registered: boolean; capabilities: ProviderTreeCapabilities }>`
  and `providerTreeCapabilities(...): ProviderTreeCapabilities | undefined`.

### Step 11. Host `tree-provider-dispatch.ts`

- [x] Import `PROVIDER_TREE_LINK_KINDS`, `type ProviderTreeCapabilities` (runtime import from `../ipc/module-service-channels`;
  that module imports only `shared/` at runtime).
- [x] `capabilities(type): ProviderTreeCapabilities | undefined` in both the interface and the implementation.
- [x] `copyTreeStat`: `!(PROVIDER_TREE_LINK_KINDS as readonly unknown[]).includes(value.linkKind)` instead of the inline array.
- [x] Leave `copyTreeItems`, `copyTreeStat` rules, `validTreeHref`, and the duplicated credential check as they are
  (TREE-3).

### Step 12. `service-api.ts`

- [x] `import type { TreeProviderImplementation } from "./tree-provider-dispatch";` (it already imports
  `TreeProviderDispatch` from there; extend that line).
- [x] Delete `TreeProviderStatResult`, `TreeProviderListResult`, `TreeProviderImplementationDeclaration`.
- [x] `treeProviders?: { register(type: string, implementation: TreeProviderImplementation): void };`

### Step 13. Renderer-side coincidental types

- [x] `tree-provider-capabilities.ts`: `import type { ProviderTreeLinkKind } from "../../../ipc/module-service-channels";`
  `export type TransferNodeKind = ProviderTreeLinkKind;`
- [x] `FileTreeProvider.ts statTransferPath` return type: `kind: TransferNodeKind` (add `TransferNodeKind` to the existing
  `import type { ... } from "./tree-provider-capabilities"` line).
- [x] `TreeTransfer.ts` and other consumers use string literals only; no change.

### Step 14. Verify

- [x] `grep -rn "requestTree\|providerResultError\|TreeProviderImplementationDeclaration" src` returns nothing.
- [x] `grep -rn "function isRecord\|function isUint8Array\|function copyProviderStatus" src` shows only
  `src/shared/utils.ts` (isRecord) and the new shared definitions (no host or renderer copies; `module-service-host/validation.ts` re-exports).
- [x] `npm run typecheck` (includes strictNullChecks gate), `npm run lint` (import zones).
- [x] Manual checks below.

## Concerns / open questions (all resolved)

| Concern | Decision |
|---------|----------|
| Where does malformed vs failure show up? | Parser returns `undefined` / `ProviderFailure` / success, never throws (Design 1). |
| Rejected today, accepted after? | None in the parser (Design 2, 3). Only status text/detail truncation (Design 4), mandated by the epic; bounded. |
| Accepted today, rejected after? | Yes, for a non-host sender only: malformed treeList item basics, unknown `error.code`, malformed `error` on the content/write paths (those used to surface a `TypeError`-driven `ProviderUnavailableError`, now `provider-invalid-result`). Host output is unaffected (it already satisfies all of these). |
| "Board tree request was cancelled." path | Kept in `ProxyTreeProvider.request`, mapped identically (Design 8). |
| `ProxyTreeProvider` owned-href / accepted-owner logic | Untouched (TREE-3). Abort controllers stay in the provider. |
| Generic typing of `ProviderSuccess<Op>` / message literal inference | The `Extract<O, Op>` formulation keeps multi-operation members (`writeChunk \| writeCommit \| writeAbort`) selectable. If TS fails to infer `Op` from an object literal in a caller, annotate the message `as ProviderRequest & { operation: Op }`; no runtime change. |
| `src/ipc` -> `src/shared` import | `ipc/provider-wire.ts` imports `shared/utils`; `shared/provider-status.ts` imports a type from `ipc/`. Both directions are allowed (`sharedBoundary`); the shared->ipc edge is type-only, so there is no runtime cycle. |
| Is `TreeProviderImplementationDeclaration` a public typing? | No: referenced only in `service-api.ts` (verified in `src`, `assets`, `doc`). Deleted. |
| Module-service transport / correlator | Out of scope; `request`, leases, subscriptions, capability caches stay. No new correlator, ack window or envelope (guardrail 1). |
| `window.persephone` change | None, so no `BOARD_BRIDGE_VERSION` bump. The board-facing registration contract and error codes are unchanged. |
| Unit tests | None (project rule). |

## Acceptance criteria

- `src/ipc/provider-wire.ts` and `src/renderer/content/providers/provider-client.ts` exist; `ProxyProvider`,
  `ProxyTreeProvider` and `beginProxyWriteSession` call `providerRequest`; no caller re-checks `result.operation`.
- `moduleService.requestTree` is gone; `module-service.ts` keeps only transport, lease, subscriptions and capability caches.
- `ProviderTreeLinkKind` and `ProviderTreeCapabilities` are declared once in `module-service-channels.ts`; no other file
  spells the 4-value union or the `{ mkdir; rename; delete }` shape for the wire; `service-api.ts` uses
  `TreeProviderImplementation`.
- `copyProviderStatus` lives only in `src/shared/provider-status.ts`; host and renderer import it.
- No duplicate `isUint8Array` / renderer `isRecord`.
- `npm run typecheck` and `npm run lint` pass (all touched folders are strict; import zones clean).
- Manual (dev Persephone, a trusted board with a tree provider, e.g. the bundled test board): expand and list a board
  tree folder (list, truncated warning if any, expand again), select an item to confirm stat; open a file from the
  tree (a board content read, including a ranged read if the board supports it); create a file, a folder and rename and
  delete through the tree (a board file write through the tree, and a chunked write if the provider supports it);
  stop the board service mid-listing and confirm the "provider unavailable" error rather than a crash; status badge
  still updates for a board provider that publishes status.

## Files changed

| File | Change |
|------|--------|
| `src/ipc/module-service-channels.ts` | Add `PROVIDER_TREE_LINK_KINDS`, `ProviderTreeLinkKind`, `ProviderTreeCapabilities`, `PROVIDER_WIRE_ERROR_CODES` (derived `ProviderWireErrorCode`); use them in `ProviderTreeStat` and `ProviderCapabilities` |
| `src/ipc/provider-wire.ts` | New: `parseProviderResult`, `ProviderSuccess`, `ProviderFailure` |
| `src/shared/utils.ts` | Add `isPlainRecord`, `isUint8Array` |
| `src/shared/provider-status.ts` | New: `copyProviderStatus` (host rule), returns `ProviderWireStatus` |
| `src/renderer/content/providers/provider-client.ts` | New: `providerRequest`, `mapProviderRequestError` |
| `src/renderer/content/providers/proxy-provider-errors.ts` | Remove `providerResultError`, `mapProviderRequestError` |
| `src/renderer/content/providers/ProxyProvider.ts` | Use client; drop local helpers and re-checks |
| `src/renderer/content/providers/proxy-write-session.ts` | `request` closure calls `providerRequest` |
| `src/renderer/content/tree-providers/ProxyTreeProvider.ts` | `request` calls client; drop result re-checks and local `isRecord` |
| `src/renderer/content/tree-providers/tree-provider-capabilities.ts` | `TransferNodeKind = ProviderTreeLinkKind` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `statTransferPath` return kind uses `TransferNodeKind` |
| `src/renderer/api/module-service.ts` | Delete `requestTree`; ack helper via parser; `ProviderTreeCapabilities` |
| `src/module-service-host/provider-dispatch.ts` | Import shared `copyProviderStatus`/`isUint8Array`; delete local copies and `ProviderStatusSnapshot` (use `ProviderWireStatus`) |
| `src/module-service-host/renderer-lease.ts` | `pending?: ProviderWireStatus` (import from ipc) |
| `src/module-service-host/tree-provider-dispatch.ts` | `ProviderTreeCapabilities`, `PROVIDER_TREE_LINK_KINDS` |
| `src/module-service-host/service-api.ts` | Use `TreeProviderImplementation`; delete the Declaration and result types |
| `src/module-service-host/validation.ts` | `isRecord` re-exported from `shared/utils` `isPlainRecord` |

## Files that need NO changes

- `src/shared/provider-operation-policy.ts` (operation list and deadlines are unchanged).
- `src/renderer/api/module-service-status.ts`, `module-service-tree-availability.ts` (transport side).
- `src/module-service-host/provider-write-sessions.ts`, `provider-watch-subscriptions.ts` (US-2334 / US-2335).
- `src/renderer/content/providers/file-write-session.ts` (US-2334).
- `src/renderer/content/tree-providers/board-tree-watches.ts`, `TreeTransfer.ts`, `tree-provider-identity.ts`, `tree-provider-link.ts`.
- `src/renderer/content/registry.ts`, `scheme-registry.ts` (TREE-3 owns the owned-href / accepted-provider rules).
- `src/shared/board/board-tree-path.ts`, `src/shared/coded-error.ts`, `src/shared/wire-error.ts`.
- `src/board-shim.ts`, `src/shared/board-bridge-version.ts` (no `window.persephone` change).
- Guides under `assets/guides/` and the i18n catalogs (no user-facing text change).

## Follow-ups for the `/document` step (not edited here)

Developer docs do not reference `requestTree`, `copyProviderStatus` or `TreeProviderImplementationDeclaration`
(grep of `doc/` finds them only in the epic, the review and this task). Docs that mention the touched files and should
get a pointer to the new modules:

- `doc/architecture/key-files.md` (rows near lines 215 and 228 for the board tree provider / provider delegate, and line ~959 for the module-service protocol types): add `provider-client.ts`, `ipc/provider-wire.ts`, `shared/provider-status.ts`.
- `doc/architecture/folder-structure.md` (`content/providers/` listing near lines 394-431 and the `ipc/` listing near line 1374).
- `doc/architecture/overview.md` (~line 470: "`ProxyTreeProvider` validates returned ..." now goes through the shared parser).
